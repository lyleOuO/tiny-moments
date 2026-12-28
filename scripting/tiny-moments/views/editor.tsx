// 发布 / 编辑页（PRD v1.5 §11.9.4 / §11.9.5）
// - 正文 TextField axis="vertical" 多行输入（Markdown 原文，不做富文本与预览）。
// - 图片队列：相册多选（总量 ≤12），逐张串行压缩 + 上传，逐张状态 / 失败重试 /
//   移除 / 上移下移调序；每图幂等键在加入队列时生成、重试复用。
// - 「仅自己可见」Toggle、动态日期 DatePicker（可补发，不可选未来）。
// - 发布幂等键按请求指纹复用；提交中禁用按钮防重复点击。
// - 本地草稿自动暂存 Storage（节流），重开提示恢复 / 丢弃；失败保留全部输入。

import {
  Button,
  DatePicker,
  HStack,
  Image,
  Label,
  List,
  Navigation,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { ApiError, MOOD_OPTIONS, errorMessage, type ApiClient, type Post } from "../api"
import {
  MAX_IMAGES_PER_POST,
  compressPickedImage,
  formatBytes,
  pickImages,
  type CompressedImage,
} from "../images"
import { clearDraft, loadDraft, newUuid, saveDraft, type LocalDraft } from "../store"
import { Thumb } from "./thumb"

type QueueStatus = "waiting" | "compressing" | "uploading" | "ready" | "failed"

type QueueItem = {
  localId: string
  status: QueueStatus
  /** 上传成功或既有图片的 media_id */
  mediaId: string | null
  /** 既有 / 已上传图片的 thumb 地址（预览经带 Token 下载） */
  thumbUrl: string | null
  /** 本地选图的 thumb 预览 */
  preview: UIImage | null
  /** 选图结果（内存中保留供失败重试重新解码；草稿不保存，恢复时需重选） */
  pickerResult: PHPickerResult | null
  /** 已压缩双版本（上传失败重试时复用同一字节，保证同幂等键同内容） */
  compressed: CompressedImage | null
  idempotencyKey: string
  error: string | null
}

const STATUS_LABEL: Record<QueueStatus, string> = {
  waiting: "等待处理",
  compressing: "压缩中…",
  uploading: "上传中…",
  ready: "已就绪",
  failed: "失败",
}

function itemsFromPost(post: Post): QueueItem[] {
  return post.images.map((img) => ({
    localId: newUuid(),
    status: "ready",
    mediaId: img.id,
    thumbUrl: img.thumbUrl,
    preview: null,
    pickerResult: null,
    compressed: null,
    idempotencyKey: newUuid(),
    error: null,
  }))
}

function itemsFromDraft(draft: LocalDraft): QueueItem[] {
  return draft.images.map((img) => ({
    localId: newUuid(),
    status: "ready",
    mediaId: img.mediaId,
    thumbUrl: img.thumbUrl,
    preview: null,
    pickerResult: null,
    compressed: null,
    idempotencyKey: newUuid(),
    error: null,
  }))
}

export function EditorView({
  client,
  post,
  onSaved,
  onDeleted,
  onUnauthorized,
}: {
  client: ApiClient
  /** null 表示新建动态 */
  post: Post | null
  onSaved: (saved: Post, isNew: boolean) => void
  onDeleted: (postId: string) => void
  onUnauthorized: () => void
}) {
  const dismiss = Navigation.useDismiss()
  const [targetId, setTargetId] = useState<string | null>(post?.id ?? null)
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(post?.updatedAt ?? null)
  const [content, setContent] = useState(post?.content ?? "")
  const [isPrivate, setIsPrivate] = useState(post?.visibility === "private")
  const [isPinned, setIsPinned] = useState(post?.pinned === true)
  const [mood, setMood] = useState<string | null>(post?.mood ?? null)
  const [city, setCity] = useState(post?.city ?? "")
  const [dateMs, setDateMs] = useState(() => {
    const parsed = post ? Date.parse(post.createdAt) : NaN
    return Number.isFinite(parsed) ? parsed : Date.now()
  })
  const [dateTouched, setDateTouched] = useState(false)
  const [queue, setQueue] = useState<QueueItem[]>(() => (post ? itemsFromPost(post) : []))
  const [submitting, setSubmitting] = useState(false)
  const [cooldownUntil, setCooldownUntil] = useState(0)
  const [draftChecked, setDraftChecked] = useState(false)

  const queueRef = useRef<QueueItem[]>(queue)
  queueRef.current = queue
  const processingRef = useRef(false)
  const cancelledRef = useRef<Set<string>>(new Set())
  const publishKeyRef = useRef<{ key: string; fingerprint: string } | null>(null)
  const dirtyRef = useRef(false)

  const isNew = targetId === null
  const readyCount = queue.filter((item) => item.status === "ready").length
  const busyCount = queue.filter(
    (item) => item.status === "waiting" || item.status === "compressing" || item.status === "uploading",
  ).length
  const failedCount = queue.filter((item) => item.status === "failed").length

  function patchItem(localId: string, patch: Partial<QueueItem>) {
    setQueue((prev) => prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item)))
  }

  // —— 草稿恢复提示（仅首次进入时检查一次）——
  useEffect(() => {
    let alive = true
    ;(async () => {
      const draft = loadDraft()
      if (draft && alive) {
        const sameTarget = draft.postId === (post?.id ?? null)
        const summary = draft.postId ? "一份未保存的编辑草稿" : "一份未发布的草稿"
        const restore = await Dialog.confirm({
          title: "恢复草稿？",
          message: sameTarget
            ? `检测到${summary}（正文 ${draft.content.length} 字、已上传图片 ${draft.images.length} 张）。未上传的本地选图无法恢复，需重新选择。`
            : `检测到${summary}，与当前打开的动态不同。恢复将切换到草稿内容；丢弃将删除草稿。`,
          cancelLabel: "丢弃草稿",
          confirmLabel: "恢复草稿",
        })
        if (!alive) return
        if (restore) {
          setTargetId(draft.postId)
          setBaseUpdatedAt(draft.baseUpdatedAt)
          setContent(draft.content)
          setIsPrivate(draft.isPrivate)
          setIsPinned(draft.isPinned === true)
          setMood(draft.mood ?? null)
          setCity(draft.city ?? "")
          setDateMs(draft.dateMs)
          setDateTouched(draft.dateTouched)
          setQueue(itemsFromDraft(draft))
          if (draft.publishKey && draft.publishFingerprint) {
            publishKeyRef.current = { key: draft.publishKey, fingerprint: draft.publishFingerprint }
          }
          dirtyRef.current = true
        } else {
          clearDraft()
        }
      }
      if (alive) setDraftChecked(true)
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // —— 草稿自动暂存（节流 800ms；仅在用户实际改动后写入，避免覆盖待恢复草稿）——
  useEffect(() => {
    if (!draftChecked || !dirtyRef.current) return
    const timer = setTimeout(() => {
      saveDraft({
        version: 1,
        postId: targetId,
        baseUpdatedAt,
        content,
        isPrivate,
        isPinned,
        mood,
        city: city.trim() || null,
        dateMs,
        dateTouched,
        images: queueRef.current
          .filter((item) => item.status === "ready" && item.mediaId)
          .map((item) => ({ mediaId: item.mediaId as string, thumbUrl: item.thumbUrl })),
        publishKey: publishKeyRef.current?.key ?? null,
        publishFingerprint: publishKeyRef.current?.fingerprint ?? null,
        savedAt: Date.now(),
      })
    }, 800)
    return () => clearTimeout(timer)
  }, [draftChecked, targetId, baseUpdatedAt, content, isPrivate, isPinned, mood, city, dateMs, dateTouched, queue])

  function markDirty() {
    dirtyRef.current = true
  }

  // —— 图片队列处理：逐张串行压缩 + 上传 ——
  async function processQueue() {
    if (processingRef.current) return
    processingRef.current = true
    try {
      for (;;) {
        const next = queueRef.current.find((item) => item.status === "waiting")
        if (!next) break
        if (cancelledRef.current.has(next.localId)) {
          patchItem(next.localId, { status: "failed", error: "已取消" })
          continue
        }
        try {
          let compressed = next.compressed
          if (!compressed) {
            patchItem(next.localId, { status: "compressing", error: null })
            if (!next.pickerResult) throw new Error("原图已不在内存中，请移除后重新选择")
            compressed = await compressPickedImage(next.pickerResult)
            patchItem(next.localId, { compressed, preview: compressed.preview })
          }
          patchItem(next.localId, { status: "uploading", error: null })
          const uploaded = await client.uploadMedia({
            displayData: compressed.displayData,
            thumbData: compressed.thumbData,
            width: compressed.width,
            height: compressed.height,
            thumbWidth: compressed.thumbWidth,
            thumbHeight: compressed.thumbHeight,
            idempotencyKey: next.idempotencyKey,
          })
          if (cancelledRef.current.has(next.localId)) continue
          patchItem(next.localId, {
            status: "ready",
            mediaId: uploaded.id,
            thumbUrl: uploaded.thumbUrl,
            // 上传成功后释放压缩字节与选图引用，控制内存
            compressed: null,
            pickerResult: null,
            error: null,
          })
          markDirty()
        } catch (error) {
          if (error instanceof ApiError && error.isRateLimited && error.retryAfterSeconds) {
            setCooldownUntil(Date.now() + error.retryAfterSeconds * 1000)
          }
          patchItem(next.localId, { status: "failed", error: errorMessage(error) })
          if (error instanceof ApiError && error.isUnauthorized) {
            await handleUnauthorized()
            break
          }
        }
      }
    } finally {
      processingRef.current = false
    }
  }

  async function addImages() {
    const remaining = MAX_IMAGES_PER_POST - queueRef.current.length
    if (remaining <= 0) {
      await Dialog.alert({ title: "已达上限", message: `每条动态最多 ${MAX_IMAGES_PER_POST} 张图片` })
      return
    }
    let results: PHPickerResult[]
    try {
      results = await pickImages(remaining)
    } catch {
      await Dialog.alert({ title: "无法打开相册", message: "请在系统设置中允许 Scripting 访问照片后重试" })
      return
    }
    if (results.length === 0) return
    markDirty()
    const items: QueueItem[] = results.map((result) => ({
      localId: newUuid(),
      status: "waiting",
      mediaId: null,
      thumbUrl: null,
      preview: null,
      pickerResult: result,
      compressed: null,
      idempotencyKey: newUuid(),
      error: null,
    }))
    setQueue((prev) => [...prev, ...items].slice(0, MAX_IMAGES_PER_POST))
    // 等状态落盘后再启动流水线（processQueue 读取 queueRef）
    setTimeout(() => void processQueue(), 0)
  }

  function retryItem(item: QueueItem) {
    if (Date.now() < cooldownUntil) return
    cancelledRef.current.delete(item.localId)
    patchItem(item.localId, { status: "waiting", error: null })
    setTimeout(() => void processQueue(), 0)
  }

  function removeItem(item: QueueItem) {
    markDirty()
    cancelledRef.current.add(item.localId)
    setQueue((prev) => prev.filter((entry) => entry.localId !== item.localId))
  }

  function moveItem(index: number, delta: number) {
    const target = index + delta
    if (target < 0 || target >= queue.length) return
    markDirty()
    setQueue((prev) => {
      const next = [...prev]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return next
    })
  }

  async function handleUnauthorized() {
    await Dialog.alert({
      title: "Token 无效或已吊销",
      message: "草稿已保存在本机。重新配置 Token 后可继续编辑发布。",
    })
    onUnauthorized()
  }

  // —— 发布 / 保存 ——
  async function submit() {
    if (submitting) return
    if (Date.now() < cooldownUntil) {
      const seconds = Math.ceil((cooldownUntil - Date.now()) / 1000)
      await Dialog.alert({ title: "请求过于频繁", message: `请 ${seconds} 秒后再试，草稿已保留` })
      return
    }
    const trimmed = content.trim()
    if (!trimmed && queue.length === 0) {
      await Dialog.alert({ title: "内容为空", message: "正文与图片不能同时为空" })
      return
    }
    if (busyCount > 0) {
      await Dialog.alert({ title: "图片处理中", message: `还有 ${busyCount} 张图片未处理完成，请稍候` })
      return
    }
    if (failedCount > 0) {
      await Dialog.alert({
        title: "有图片处理失败",
        message: `有 ${failedCount} 张图片失败，请重试或移除后再${isNew ? "发布" : "保存"}`,
      })
      return
    }
    if (dateMs > Date.now() + 5 * 60 * 1000) {
      await Dialog.alert({ title: "日期不正确", message: "动态日期不能晚于现在" })
      return
    }
    if (dateMs < Date.parse("2000-01-01T00:00:00+08:00")) {
      await Dialog.alert({ title: "日期不正确", message: "动态日期不能早于 2000-01-01" })
      return
    }

    const mediaIds = queue
      .filter((item) => item.status === "ready" && item.mediaId)
      .map((item) => item.mediaId as string)
    const visibility = isPrivate ? "private" : "public"
    const cityValue = city.trim() || null
    // 新建且未改日期：不提交日期，用服务端当前时间；其余情况提交所选日期
    const dateIso = isNew && !dateTouched ? undefined : new Date(dateMs).toISOString()

    setSubmitting(true)
    try {
      let saved: Post
      if (isNew) {
        const fingerprint = JSON.stringify({ content, mediaIds, visibility, pinned: isPinned, mood, city: cityValue, dateIso: dateIso ?? null })
        if (!publishKeyRef.current || publishKeyRef.current.fingerprint !== fingerprint) {
          publishKeyRef.current = { key: newUuid(), fingerprint }
          markDirty()
        }
        saved = await client.createPost(
          { content, mediaIds, visibility, pinned: isPinned, mood, city: cityValue, dateIso },
          publishKeyRef.current.key,
        )
      } else {
        saved = await client.updatePost(targetId as string, {
          content,
          mediaIds,
          visibility,
          pinned: isPinned,
          mood,
          city: cityValue,
          dateIso,
          baseUpdatedAt,
        })
      }
      clearDraft()
      dirtyRef.current = false
      onSaved(saved, isNew)
      dismiss()
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthorized) {
        await handleUnauthorized()
      } else if (error instanceof ApiError && error.status === 409 && !isNew) {
        const reload = await Dialog.confirm({
          title: "动态已被修改",
          message: `${error.message}\n\n重新载入将放弃当前编辑内容（草稿保留，可稍后恢复）。`,
          cancelLabel: "继续编辑",
          confirmLabel: "重新载入",
        })
        if (reload && targetId) {
          try {
            const fresh = await client.getPost(targetId)
            setContent(fresh.content)
            setIsPrivate(fresh.visibility === "private")
            setIsPinned(fresh.pinned === true)
            setMood(fresh.mood ?? null)
            setCity(fresh.city ?? "")
            const parsed = Date.parse(fresh.createdAt)
            if (Number.isFinite(parsed)) setDateMs(parsed)
            setDateTouched(false)
            setBaseUpdatedAt(fresh.updatedAt)
            setQueue(itemsFromPost(fresh))
          } catch (reloadError) {
            await Dialog.alert({ title: "载入失败", message: errorMessage(reloadError) })
          }
        }
      } else {
        if (error instanceof ApiError && error.isRateLimited && error.retryAfterSeconds) {
          setCooldownUntil(Date.now() + error.retryAfterSeconds * 1000)
        }
        const title =
          error instanceof ApiError && error.isForbidden
            ? "权限不足"
            : error instanceof ApiError && error.isNetwork
              ? "网络连接失败"
              : isNew
                ? "发布失败"
                : "保存失败"
        const hint =
          error instanceof ApiError && error.isForbidden
            ? "当前 Token 缺少 write 权限，请生成勾选了 write 的 Token 后重新配置。草稿已保留。"
            : "草稿与已上传图片已保留，可直接重试。"
        await Dialog.alert({ title, message: `${errorMessage(error)}\n\n${hint}` })
      }
    } finally {
      setSubmitting(false)
    }
  }

  async function deleteCurrent() {
    if (!targetId || submitting) return
    const confirmed = await Dialog.confirm({
      title: "删除这条动态？",
      message: "删除后网页与客户端立即不可见，图片将异步清理。此操作不可撤销。",
      cancelLabel: "取消",
      confirmLabel: "删除",
    })
    if (!confirmed) return
    setSubmitting(true)
    try {
      await client.deletePost(targetId)
      clearDraft()
      dirtyRef.current = false
      onDeleted(targetId)
      dismiss()
    } catch (error) {
      if (error instanceof ApiError && error.isUnauthorized) {
        await handleUnauthorized()
      } else {
        const message =
          error instanceof ApiError && error.isForbidden
            ? "当前 Token 无删除权限，请生成勾选了 delete 的 Token 后重新配置"
            : errorMessage(error)
        await Dialog.alert({ title: "删除失败", message })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <List
      navigationTitle={isNew ? "新建动态" : "编辑动态"}
      toolbar={{
        confirmationAction: (
          <Button
            title={submitting ? "提交中…" : isNew ? "发布" : "保存"}
            disabled={submitting}
            action={() => void submit()}
          />
        ),
      }}
    >
      <Section header={<Text>正文（Markdown）</Text>}>
        <TextField
          title="正文"
          value={content}
          onChanged={(value: string) => {
            markDirty()
            setContent(value)
          }}
          prompt="记录这一刻…"
          axis="vertical"
          lineLimit={{ min: 4, max: 12 }}
        />
      </Section>

      <Section
        header={<Text>{`图片（${queue.length}/${MAX_IMAGES_PER_POST}，已就绪 ${readyCount}）`}</Text>}
        footer={<Text>图片将压缩为 JPEG 双版本上传（高清 ≤1920px / 缩略 ≤640px），并清除 EXIF/GPS。透明图将以白底压平。</Text>}
      >
        {queue.map((item, index) => (
          <HStack key={item.localId} spacing={10}>
            {item.preview ? (
              <Image
                image={item.preview}
                resizable
                scaleToFill
                aspectRatio={{ value: 1, contentMode: "fill" }}
                frame={{ width: 52, height: 52 }}
              />
            ) : (
              <Thumb client={client} url={item.thumbUrl} size={52} />
            )}
            <VStack alignment="leading" spacing={2}>
              <Text>{`第 ${index + 1} 张 · ${STATUS_LABEL[item.status]}`}</Text>
              {item.compressed ? (
                <Text>{`高清 ${formatBytes(item.compressed.displayBytes)} · 缩略 ${formatBytes(item.compressed.thumbBytes)}`}</Text>
              ) : null}
              {item.error ? <Text>{item.error}</Text> : null}
              <HStack spacing={12}>
                <Button title="上移" disabled={index === 0} action={() => moveItem(index, -1)} />
                <Button
                  title="下移"
                  disabled={index === queue.length - 1}
                  action={() => moveItem(index, 1)}
                />
                {item.status === "failed" ? (
                  <Button title="重试" action={() => retryItem(item)} />
                ) : null}
                <Button title="移除" role="destructive" action={() => removeItem(item)} />
              </HStack>
            </VStack>
            <Spacer />
          </HStack>
        ))}
        <Button
          title="从相册添加图片"
          systemImage="photo.on.rectangle.angled"
          disabled={queue.length >= MAX_IMAGES_PER_POST}
          action={() => void addImages()}
        />
      </Section>

      <Section header={<Text>可见性、置顶与日期</Text>}>
        <Toggle
          title="仅自己可见"
          value={isPrivate}
          onChanged={(value: boolean) => {
            markDirty()
            setIsPrivate(value)
          }}
        />
        <Toggle
          title="置顶"
          value={isPinned}
          onChanged={(value: boolean) => {
            markDirty()
            setIsPinned(value)
          }}
        />
        <DatePicker
          title="动态日期"
          value={dateMs}
          endDate={Date.now()}
          onChanged={(value: number) => {
            markDirty()
            setDateTouched(true)
            setDateMs(value)
          }}
        />
      </Section>

      <Section
        header={<Text>心情 / 天气与地点（可选）</Text>}
        footer={<Text>地点只填城市名（如武汉），不保存坐标；留空不显示。网易云/B站链接在网页端显示为卡片，客户端保持普通链接。</Text>}
      >
        {MOOD_OPTIONS.map((option) => (
          <Button
            key={option.value}
            title={`${mood === option.value ? "✓ " : ""}${option.icon} ${option.label}`}
            action={() => {
              markDirty()
              setMood(mood === option.value ? null : option.value)
            }}
          />
        ))}
        <TextField
          title="城市"
          value={city}
          onChanged={(value: string) => {
            markDirty()
            setCity(value)
          }}
          prompt="如：武汉（可留空）"
        />
      </Section>

      <Section>
        <Button
          title={submitting ? "提交中…" : isNew ? "发布" : "保存修改"}
          systemImage={isPrivate ? "lock.fill" : "paperplane.fill"}
          disabled={submitting}
          action={() => void submit()}
        />
        {!isNew ? (
          <Button
            title="删除这条动态"
            systemImage="trash"
            role="destructive"
            disabled={submitting}
            action={() => void deleteCurrent()}
          />
        ) : null}
        <Label title="草稿自动保存在本机，发布成功后清除" systemImage="doc.text" />
      </Section>
    </List>
  )
}
