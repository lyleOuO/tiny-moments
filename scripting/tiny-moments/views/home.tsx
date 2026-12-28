// 首页动态列表（PRD v1.5 §11.9.3）
// - NavigationStack 内 List：首图缩略图、正文首行、日期、私密锁标记。
// - 下拉刷新（refreshable）重拉第一页；滚动到底自动加载下一页（游标分页，
//   加载中指示、防重复请求），另有「加载更多」按钮兜底。
// - 空状态 / 错误状态（断网 / Token 失效）有明确文案与重试入口。
// - 右上角新建与设置；点行进编辑页；左滑删除（二次确认）。

import {
  Button,
  HStack,
  Label,
  List,
  NavigationLink,
  Section,
  Spacer,
  Text,
  VStack,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { ApiError, errorMessage, moodLabel, type ApiClient, type Post, type SiteInfo } from "../api"
import type { AppConfig } from "../store"
import { ConfigView } from "./config"
import { EditorView } from "./editor"
import { ManageView } from "./manage"
import { SiteAdminView } from "./site-admin"
import { Thumb } from "./thumb"

const PAGE_LIMIT = 20

function firstLine(post: Post): string {
  const line = post.content
    .split("\n")
    .map((part) => part.replace(/[#>*`\-]/g, "").trim())
    .find((part) => part.length > 0)
  if (!line) return post.images.length > 0 ? "图片动态" : "（无正文）"
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

function formatDate(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function HomeView({
  client,
  config,
  onConfigSaved,
  onConfigCleared,
  onUnauthorized,
}: {
  client: ApiClient
  config: AppConfig
  onConfigSaved: (config: AppConfig) => void
  onConfigCleared: () => void
  onUnauthorized: () => void
}) {
  const [site, setSite] = useState<SiteInfo | null>(null)
  const [posts, setPosts] = useState<Post[]>([])
  const [pinnedPosts, setPinnedPosts] = useState<Post[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unauthorized, setUnauthorized] = useState(false)

  const loadingRef = useRef(false)
  const cursorRef = useRef<string | null>(null)
  cursorRef.current = nextCursor

  async function loadFirstPage() {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    try {
      const [siteInfo, page] = await Promise.all([
        client.site().catch(() => null),
        client.listPosts(null, PAGE_LIMIT),
      ])
      setSite(siteInfo)
      setPosts(page.posts)
      setPinnedPosts(page.pinnedPosts)
      setNextCursor(page.nextCursor)
      setError(null)
      setUnauthorized(false)
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) {
        setUnauthorized(true)
        setError("Token 无效或已吊销，请重新配置")
      } else if (err instanceof ApiError && err.isForbidden) {
        setError("当前 Token 缺少 read 权限，请重新生成并配置")
      } else {
        setError(errorMessage(err))
      }
    } finally {
      loadingRef.current = false
      setLoading(false)
    }
  }

  async function loadMore() {
    const cursor = cursorRef.current
    if (!cursor || loadingRef.current) return
    loadingRef.current = true
    setLoadingMore(true)
    try {
      const page = await client.listPosts(cursor, PAGE_LIMIT)
      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id))
        return [...prev, ...page.posts.filter((p) => !seen.has(p.id))]
      })
      setNextCursor(page.nextCursor)
      setError(null)
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) {
        setUnauthorized(true)
        setError("Token 无效或已吊销，请重新配置")
      } else {
        setError(errorMessage(err))
      }
    } finally {
      loadingRef.current = false
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    void loadFirstPage()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client])

  function handleSaved(saved: Post, isNew: boolean) {
    // 置顶区与普通流互斥（与网页口径一致）：保存后按 pinned 归位。
    setPinnedPosts((prev) => {
      const without = prev.filter((p) => p.id !== saved.id)
      return saved.pinned ? [saved, ...without] : without
    })
    if (saved.pinned) {
      setPosts((prev) => prev.filter((p) => p.id !== saved.id))
      setError(null)
      return
    }
    setPosts((prev) => {
      const without = prev.filter((p) => p.id !== saved.id)
      if (isNew) {
        // 新动态按日期插入：补发旧日期时不强行置顶，简单按 created_at 倒序重排已加载部分
        return [...without, saved].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      }
      const index = prev.findIndex((p) => p.id === saved.id)
      if (index < 0) return [saved, ...without]
      const next = [...prev]
      next[index] = saved
      return next
    })
    setError(null)
  }

  function handleDeleted(postId: string) {
    setPosts((prev) => prev.filter((p) => p.id !== postId))
    setPinnedPosts((prev) => prev.filter((p) => p.id !== postId))
  }

  async function deletePost(post: Post) {
    const confirmed = await Dialog.confirm({
      title: "删除这条动态？",
      message: "删除后网页与客户端立即不可见，图片将异步清理。此操作不可撤销。",
      cancelLabel: "取消",
      confirmLabel: "删除",
    })
    if (!confirmed) return
    try {
      await client.deletePost(post.id)
      handleDeleted(post.id)
    } catch (err) {
      if (err instanceof ApiError && err.isUnauthorized) {
        setUnauthorized(true)
        setError("Token 无效或已吊销，请重新配置")
      } else {
        const message =
          err instanceof ApiError && err.isForbidden
            ? "当前 Token 无删除权限，请生成勾选了 delete 的 Token 后重新配置"
            : errorMessage(err)
        await Dialog.alert({ title: "删除失败", message })
      }
    }
  }

  const editorDestination = (post: Post | null) => (
    <EditorView
      client={client}
      post={post}
      onSaved={handleSaved}
      onDeleted={handleDeleted}
      onUnauthorized={onUnauthorized}
    />
  )

  const siteSummary = site
    ? [
        site.postCountPublic !== null ? `公开 ${site.postCountPublic} 条` : null,
        site.postCountPrivate !== null ? `私密 ${site.postCountPrivate} 条` : null,
        site.imageCount !== null ? `图片 ${site.imageCount} 张` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : ""

  const renderPost = (post: Post) => (
    <NavigationLink
      key={post.id}
      destination={editorDestination(post)}
      trailingSwipeActions={{
        allowsFullSwipe: false,
        actions: [
          <Button
            key="delete"
            role="destructive"
            action={() => void deletePost(post)}
          >
            <Label title="删除" systemImage="trash" />
          </Button>,
        ],
      }}
    >
      <HStack spacing={10}>
        {post.images.length > 0 ? (
          <Thumb client={client} url={post.images[0]?.thumbUrl ?? null} size={56} />
        ) : null}
        <VStack alignment="leading" spacing={3}>
          <Text lineLimit={1} truncationMode="tail">{firstLine(post)}</Text>
          <Text font="footnote" lineLimit={1} truncationMode="tail">
            {[
              formatDate(post.createdAt),
              post.images.length > 0 ? `${post.images.length}图` : null,
              post.pinned ? "📌置顶" : null,
              moodLabel(post.mood),
              post.city,
              post.visibility === "private" ? "🔒私密" : null,
            ].filter(Boolean).join(" · ")}
          </Text>
        </VStack>
        <Spacer />
      </HStack>
    </NavigationLink>
  )

  return (
    <List
      navigationTitle={site?.name ?? "Tiny Moments"}
      refreshable={async () => {
        await loadFirstPage()
      }}
      toolbar={{
        primaryAction: [
          <NavigationLink
            key="settings"
            destination={
              <ConfigView existing={config} onSaved={onConfigSaved} onCleared={onConfigCleared} />
            }
          >
            <Label title="设置" systemImage="gearshape" />
          </NavigationLink>,
          <NavigationLink key="new" destination={editorDestination(null)}>
            <Label title="新建" systemImage="plus" />
          </NavigationLink>,
        ],
      }}
    >
      {siteSummary ? (
        <Section>
          <Text>{siteSummary}</Text>
        </Section>
      ) : null}

      <Section header={<Text>管理</Text>}>
        <NavigationLink
          destination={
            <ManageView client={client} onChanged={() => void loadFirstPage()} onUnauthorized={onUnauthorized} />
          }
        >
          <Label title="管理动态（搜索 / 批量 / 历史）" systemImage="list.bullet.rectangle" />
        </NavigationLink>
        <NavigationLink destination={<SiteAdminView client={client} onChanged={() => void loadFirstPage()} />}>
          <Label title="站点与数据" systemImage="chart.bar" />
        </NavigationLink>
      </Section>

      {error ? (
        <Section header={<Text>出错了</Text>}>
          <Text>{error}</Text>
          <Button title="重试" systemImage="arrow.clockwise" action={() => void loadFirstPage()} />
          {unauthorized ? (
            <Button title="重新配置 Token" systemImage="key" action={onUnauthorized} />
          ) : null}
        </Section>
      ) : null}

      {pinnedPosts.length > 0 ? (
        <Section header={<Text>置顶</Text>}>{pinnedPosts.map(renderPost)}</Section>
      ) : null}

      <Section header={<Text>动态</Text>}>
        {loading && posts.length === 0 ? <Text>加载中…</Text> : null}
        {!loading && !error && posts.length === 0 && pinnedPosts.length === 0 ? (
          <VStack alignment="leading" spacing={8}>
            <Text>还没有动态</Text>
            <NavigationLink destination={editorDestination(null)}>
              <Label title="发布第一条动态" systemImage="plus.circle" />
            </NavigationLink>
          </VStack>
        ) : null}
        {posts.map(renderPost)}
        {nextCursor ? (
          <Button
            title={loadingMore ? "加载中…" : "加载更多"}
            disabled={loadingMore}
            action={() => void loadMore()}
            onAppear={() => void loadMore()}
          />
        ) : posts.length > 0 || pinnedPosts.length > 0 ? (
          <Text>没有更多了</Text>
        ) : null}
      </Section>
    </List>
  )
}
