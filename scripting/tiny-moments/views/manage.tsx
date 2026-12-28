// 动态管理（v1.1.1）：搜索（含私密）、多选批量、单条置顶/私密快捷切换、历史入口。
// 批量删除不可撤销（API 删除语义），执行前二次确认；其余批量动作逐条反馈成败。

import {
  Button,
  HStack,
  Image,
  Label,
  LazyVGrid,
  List,
  NavigationLink,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useState,
} from "scripting"
import {
  errorMessage,
  formatShanghaiDateTime,
  moodLabel,
  type ApiClient,
  type BatchAction,
  type Post,
} from "../api"
import { EditorView } from "./editor"
import { HistoryView } from "./history"
import { Thumb } from "./thumb"

const PAGE_LIMIT = 30

function firstLine(post: Post): string {
  const line = post.content
    .split("\n")
    .map((part) => part.replace(/[#>*`\-]/g, "").trim())
    .find((part) => part.length > 0)
  if (!line) return post.images.length > 0 ? "图片动态" : "（无正文）"
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

export function ManageView({
  client,
  onChanged,
  onUnauthorized,
}: {
  client: ApiClient
  onChanged: () => void
  onUnauthorized: () => void
}) {
  const [keyword, setKeyword] = useState("")
  const [searching, setSearching] = useState(false)
  const [posts, setPosts] = useState<Post[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  async function loadAll() {
    setLoading(true)
    try {
      const page = await client.listPosts(null, PAGE_LIMIT)
      setPosts([...page.pinnedPosts, ...page.posts])
      setNextCursor(page.nextCursor)
      setSearching(false)
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function loadMore() {
    if (!nextCursor || busy) return
    setBusy(true)
    try {
      if (searching) {
        const page = await client.searchPosts(keyword.trim(), nextCursor, PAGE_LIMIT)
        setPosts((prev) => [...prev, ...page.posts.filter((p) => !prev.some((x) => x.id === p.id))])
        setNextCursor(page.nextCursor)
      } else {
        const page = await client.listPosts(nextCursor, PAGE_LIMIT)
        setPosts((prev) => [...prev, ...page.posts.filter((p) => !prev.some((x) => x.id === p.id))])
        setNextCursor(page.nextCursor)
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function search() {
    const q = keyword.trim()
    if (!q) {
      await loadAll()
      return
    }
    setLoading(true)
    try {
      const page = await client.searchPosts(q, null, PAGE_LIMIT)
      setPosts(page.posts)
      setNextCursor(page.nextCursor)
      setSearching(true)
      setSelected([])
      setError(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  function replacePost(updated: Post) {
    setPosts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
    onChanged()
  }

  async function quick(post: Post, kind: "pin" | "visibility") {
    if (busy) return
    setBusy(true)
    try {
      const updated =
        kind === "pin"
          ? await client.setPinned(post.id, !post.pinned)
          : await client.setVisibility(post.id, post.visibility === "private" ? "public" : "private")
      replacePost(updated)
    } catch (err) {
      await Dialog.alert({ title: "操作失败", message: errorMessage(err) })
    } finally {
      setBusy(false)
    }
  }

  async function batch(action: BatchAction, label: string) {
    if (selected.length === 0 || busy) return
    if (action === "delete") {
      const confirmed = await Dialog.confirm({
        title: `删除选中的 ${selected.length} 条动态？`,
        message: "删除后立即不可见且不可撤销，图片将异步清理。",
        cancelLabel: "取消",
        confirmLabel: "删除",
      })
      if (!confirmed) return
    }
    setBusy(true)
    try {
      const result = await client.batchPosts(action, selected)
      const failedIds = result.results.filter((r) => !r.ok).map((r) => r.id)
      if (action === "delete") {
        const done = new Set(result.results.filter((r) => r.ok).map((r) => r.id))
        setPosts((prev) => prev.filter((p) => !done.has(p.id)))
      } else if (searching) {
        await search()
      } else {
        await loadAll()
      }
      setSelected(failedIds)
      onChanged()
      await Dialog.alert({
        title: label,
        message:
          result.failed > 0
            ? `成功 ${result.succeeded} 条，失败 ${result.failed} 条（已保留勾选，可重试）。`
            : `已完成 ${result.succeeded} 条。`,
      })
    } catch (err) {
      await Dialog.alert({ title: "批量操作失败", message: errorMessage(err) })
    } finally {
      setBusy(false)
    }
  }

  const toggleSelected = (id: string, on: boolean) =>
    setSelected((prev) => (on ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)))

  return (
    <List navigationTitle="管理动态" refreshable={async () => { searching ? await search() : await loadAll() }}>
      <Section header={<Text>搜索</Text>} footer={<Text>搜索正文原文，含仅自己可见动态。清空关键词后点搜索回到全部。</Text>}>
        <TextField title="关键词" value={keyword} onChanged={setKeyword} prompt="输入关键词" />
        <Button title="搜索" systemImage="magnifyingglass" disabled={loading || busy} action={() => void search()} />
        {searching ? <Text>{`「${keyword.trim()}」共 ${posts.length} 条${nextCursor ? "（还有更多）" : ""}`}</Text> : null}
      </Section>

      <Section header={<Text>批量</Text>}>
        <Toggle
          title="多选模式"
          value={selectMode}
          onChanged={(on: boolean) => {
            setSelectMode(on)
            if (!on) setSelected([])
          }}
        />
        {selectMode ? (
          <VStack
            alignment="leading"
            spacing={14}
            listRowInsets={{ top: 14, bottom: 14, leading: 16, trailing: 16 }}
          >
            <HStack spacing={12}>
              <Text>{`已选 ${selected.length} 条`}</Text>
              <Text font="footnote" foregroundStyle="secondaryLabel">单次最多 100 条</Text>
              <Spacer />
              <Button
                title="全选本页"
                buttonStyle="borderless"
                disabled={busy}
                action={() => setSelected(posts.slice(0, 100).map((p) => p.id))}
              />
              <Button
                title="清空"
                buttonStyle="borderless"
                disabled={busy || selected.length === 0}
                action={() => setSelected([])}
              />
            </HStack>
            {selected.length > 0 ? (
              <LazyVGrid
                columns={[
                  { size: { type: "flexible", min: 120, max: "infinity" } },
                  { size: { type: "flexible", min: 120, max: "infinity" } },
                ]}
                alignment="leading"
                spacing={12}
              >
                <Button title="置顶" systemImage="pin" buttonStyle="bordered" controlSize="large" disabled={busy} action={() => void batch("pin", "批量置顶")} />
                <Button title="取消置顶" systemImage="pin.slash" buttonStyle="bordered" controlSize="large" disabled={busy} action={() => void batch("unpin", "批量取消置顶")} />
                <Button title="设为私密" systemImage="lock" buttonStyle="bordered" controlSize="large" disabled={busy} action={() => void batch("private", "批量设为仅自己可见")} />
                <Button title="恢复公开" systemImage="lock.open" buttonStyle="bordered" controlSize="large" disabled={busy} action={() => void batch("public", "批量恢复公开")} />
                <Button
                  title="批量删除"
                  systemImage="trash"
                  role="destructive"
                  foregroundStyle="red"
                  buttonStyle="bordered"
                  controlSize="large"
                  disabled={busy}
                  action={() => void batch("delete", "批量删除")}
                />
              </LazyVGrid>
            ) : (
              <Text font="footnote" foregroundStyle="secondaryLabel">勾选动态后显示批量操作</Text>
            )}
          </VStack>
        ) : null}
      </Section>

      {error ? (
        <Section header={<Text>出错了</Text>}>
          <Text>{error}</Text>
          <Button title="重试" systemImage="arrow.clockwise" action={() => void (searching ? search() : loadAll())} />
        </Section>
      ) : null}

      <Section header={<Text>{searching ? "搜索结果" : "全部动态"}</Text>}>
        {loading && posts.length === 0 ? <Text>加载中…</Text> : null}
        {!loading && posts.length === 0 ? <Text>{searching ? "没有找到匹配的动态。" : "还没有动态。"}</Text> : null}
        {posts.map((post) => (
          <VStack
            key={post.id}
            alignment="leading"
            spacing={10}
            listRowInsets={{ top: 12, bottom: 12, leading: 16, trailing: 16 }}
          >
            <HStack spacing={12}>
              {selectMode ? (
                <Button
                  buttonStyle="plain"
                  frame={{ width: 32, height: 44 }}
                  accessibilityLabel={selected.includes(post.id) ? "取消选择这条动态" : "选择这条动态"}
                  accessibilityValue={selected.includes(post.id) ? "已选" : "未选"}
                  action={() => toggleSelected(post.id, !selected.includes(post.id))}
                >
                  <Image
                    systemName={selected.includes(post.id) ? "checkmark.circle.fill" : "circle"}
                    imageScale="large"
                    foregroundStyle={selected.includes(post.id) ? "blue" : "secondaryLabel"}
                  />
                </Button>
              ) : null}
              {post.images.length > 0 ? <Thumb client={client} url={post.images[0]?.thumbUrl ?? null} size={64} /> : null}
              <VStack alignment="leading" spacing={5}>
                <Text lineLimit={1} truncationMode="tail">{firstLine(post)}</Text>
                <Text font="footnote" foregroundStyle="secondaryLabel" lineLimit={2}>
                  {[
                    formatShanghaiDateTime(post.createdAt),
                    post.images.length > 0 ? `${post.images.length}图` : null,
                    post.pinned ? "📌置顶" : null,
                    post.visibility === "private" ? "🔒私密" : null,
                    moodLabel(post.mood),
                    post.city,
                  ].filter(Boolean).join(" · ")}
                </Text>
              </VStack>
              <Spacer />
            </HStack>
            {!selectMode ? (
              <HStack spacing={16}>
                <NavigationLink
                  destination={
                    <EditorView
                      client={client}
                      post={post}
                      onSaved={(saved) => replacePost(saved)}
                      onDeleted={(id) => { setPosts((prev) => prev.filter((p) => p.id !== id)); onChanged() }}
                      onUnauthorized={onUnauthorized}
                    />
                  }
                >
                  <Label title="编辑" systemImage="pencil" />
                </NavigationLink>
                <Button
                  title={post.pinned ? "取消置顶" : "置顶"}
                  systemImage={post.pinned ? "pin.slash" : "pin"}
                  buttonStyle="borderless"
                  disabled={busy}
                  action={() => void quick(post, "pin")}
                />
                <Button
                  title={post.visibility === "private" ? "恢复公开" : "仅自己可见"}
                  systemImage={post.visibility === "private" ? "lock.open" : "lock"}
                  buttonStyle="borderless"
                  disabled={busy}
                  action={() => void quick(post, "visibility")}
                />
                <NavigationLink destination={<HistoryView client={client} post={post} onRestored={replacePost} />}>
                  <Label title="历史" systemImage="clock.arrow.circlepath" />
                </NavigationLink>
              </HStack>
            ) : null}
          </VStack>
        ))}
        {nextCursor ? (
          <Button title={busy ? "加载中…" : "加载更多"} disabled={busy} action={() => void loadMore()} />
        ) : null}
      </Section>
    </List>
  )
}
