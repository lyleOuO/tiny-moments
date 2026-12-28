// Tiny Moments Scripting 客户端 —— /api/v1 API 客户端（PRD v1.5 §11.2–§11.7）
//
// 契约要点：
// - 统一响应 { ok:true, data:{...}, request_id } /
//   { ok:false, error:{ code, message }, request_id }，message 为中文可直接展示。
// - 认证 Authorization: Bearer <token>；health 公开，其余接口需 Token。
// - 发布 / 上传幂等键同时经 Idempotency-Key 头与请求体字段传递（二选一口径
//   固定前服务端两种都带，服务端取其一即可，见 PRD §11.5 / §11.6）。
// - 补发日期同时以 created_at 与 post_date 两个字段名提交同一 ISO 值，
//   兼容两种字段口径；服务端按其固定口径取一。
// - 响应解析对字段别名做容错（images/media、media.id/media_id、post 包裹等），
//   未知字段一律忽略（PRD §11.7 字段只增不删）。

import { fetch } from "scripting"

export type Visibility = "public" | "private"

/** 心情/天气预设（PRD 21.13），与网页端枚举一致；null 表示不选。 */
export const MOOD_OPTIONS = [
  { value: "sunny", icon: "☀️", label: "晴" },
  { value: "cloudy", icon: "⛅", label: "多云" },
  { value: "overcast", icon: "☁️", label: "阴" },
  { value: "rain", icon: "🌧️", label: "雨" },
  { value: "snow", icon: "❄️", label: "雪" },
  { value: "happy", icon: "😊", label: "开心" },
  { value: "calm", icon: "🍃", label: "平静" },
  { value: "tired", icon: "😮‍💨", label: "疲惫" },
  { value: "miss", icon: "🌙", label: "想念" },
  { value: "love", icon: "💗", label: "心动" },
] as const

export function moodLabel(value: string | null): string | null {
  const found = MOOD_OPTIONS.find((o) => o.value === value)
  return found ? `${found.icon} ${found.label}` : null
}

/**
 * 按站点时区 Asia/Shanghai（固定 UTC+8）格式化动态时间。
 * API 返回 UTC ISO；不能直接截取字符串，否则会比北京时间晚 8 小时。
 * 首页、管理页与历史页共用，避免各页口径不一致。
 */
export function formatShanghaiDateTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  const d = new Date(ms + 8 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

export type PostImage = {
  id: string
  thumbUrl: string | null
  displayUrl: string | null
  width: number | null
  height: number | null
  thumbWidth: number | null
  thumbHeight: number | null
  format: string | null
  sortOrder: number | null
}

export type Post = {
  id: string
  content: string
  visibility: Visibility
  pinned: boolean
  pinnedAt: string | null
  mood: string | null
  /** 城市名（只到市，PRD 21.14）；永不含坐标 */
  city: string | null
  createdAt: string
  updatedAt: string | null
  images: PostImage[]
}

export type SiteInfo = {
  name: string | null
  description: string | null
  postCountPublic: number | null
  postCountPrivate: number | null
  imageCount: number | null
  lastUpdatedAt: string | null
  coverUrl: string | null
  avatarUrl: string | null
}

export type PostListPage = {
  /** 普通信息流（不含置顶，与网页口径一致） */
  posts: Post[]
  /** 置顶动态（仅第一页返回，单独展示，不与 posts 重复） */
  pinnedPosts: Post[]
  nextCursor: string | null
}

export type BatchAction = "private" | "public" | "pin" | "unpin" | "delete"
export type BatchResult = { succeeded: number; failed: number; results: { id: string; ok: boolean; error?: string }[] }
export type Revision = {
  id: string; createdAt: string; content: string; postCreatedAt: string
  visibility: Visibility; pinned: boolean; mood: string | null; city: string | null; imageCount: number
}
export type AdminStats = {
  postCount: number; publicPostCount: number; privatePostCount: number; imageCount: number
  totalBytes: number; thumbBytes: number; displayBytes: number; legacyBytes: number
  coverBytes: number; avatarBytes: number; pendingUploads: number; cleanupTasks: number; failedMedia: number
}
export type SiteSettings = { name: string; description: string; coverUrl: string | null; avatarUrl: string | null }

export type UploadedMedia = {
  id: string
  thumbUrl: string | null
  displayUrl: string | null
  width: number | null
  height: number | null
}

export type PostPayload = {
  content: string
  mediaIds: string[]
  visibility: Visibility
  pinned: boolean
  mood: string | null
  city: string | null
  /** 补发日期 ISO 8601；undefined 表示用服务端当前时间（新建）或不改（编辑时仍会传原值） */
  dateIso?: string
  /** 编辑乐观锁基准（原动态 updated_at） */
  baseUpdatedAt?: string | null
}

/**
 * API 错误。status=0 表示断网 / 超时等网络层失败（fetch reject）；
 * 其余为 HTTP 状态码（400/401/403/404/409/422/429/500）。
 * message 优先取服务端中文文案，缺失时按状态码给本地文案。
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  /** 429 时的 Retry-After 秒数（服务端提供时） */
  readonly retryAfterSeconds: number | null
  readonly requestId: string | null

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds: number | null = null,
    requestId: string | null = null,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
    this.requestId = requestId
  }

  get isNetwork(): boolean {
    return this.status === 0
  }
  get isUnauthorized(): boolean {
    return this.status === 401
  }
  get isForbidden(): boolean {
    return this.status === 403
  }
  get isRateLimited(): boolean {
    return this.status === 429
  }
}

/** fetch 超时（秒），PRD §11.9.5 定版 30 秒。 */
const TIMEOUT_SECONDS = 30

function fallbackMessage(status: number): string {
  switch (status) {
    case 0:
      return "网络连接失败，请检查网络后重试"
    case 400:
      return "请求格式有误，请重试"
    case 401:
      return "Token 无效或已吊销，请重新配置"
    case 403:
      return "当前 Token 权限不足"
    case 404:
      return "内容不存在或已删除"
    case 409:
      return "内容已在其它设备修改或与已提交内容冲突，请刷新后重试"
    case 422:
      return "提交内容未通过校验，请检查后重试"
    case 429:
      return "请求过于频繁，请稍后再试"
    default:
      return status >= 500 ? "服务器暂时不可用，请稍后再试" : `请求失败（${status}）`
  }
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? (value as JsonRecord) : {}
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** 后端时间字段为 epoch 毫秒数字；也兼容 ISO 字符串。 */
function asIsoDate(value: unknown): string | null {
  const n = asNumber(value)
  if (n !== null) return new Date(n).toISOString()
  return asString(value)
}

function normalizeImage(raw: unknown): PostImage | null {
  const r = asRecord(raw)
  const id = asString(r.id) ?? asString(r.media_id)
  if (!id) return null
  return {
    id,
    thumbUrl: asString(r.thumb_url),
    displayUrl: asString(r.display_url),
    width: asNumber(r.width),
    height: asNumber(r.height),
    thumbWidth: asNumber(r.thumb_width),
    thumbHeight: asNumber(r.thumb_height),
    format: asString(r.format),
    sortOrder: asNumber(r.sort_order),
  }
}

function normalizePost(raw: unknown): Post | null {
  const r = asRecord(raw)
  const id = asString(r.id)
  if (!id) return null
  // 图片数组字段名兼容 images（任务契约）与 media（PRD §11.4）
  const rawImages = Array.isArray(r.images) ? r.images : Array.isArray(r.media) ? r.media : []
  const images = rawImages
    .map(normalizeImage)
    .filter((img): img is PostImage => img !== null)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  return {
    id,
    content: typeof r.content === "string" ? r.content : "",
    visibility: r.visibility === "private" ? "private" : "public",
    pinned: r.pinned === true || r.pinned_at !== null && r.pinned_at !== undefined,
    pinnedAt: asIsoDate(r.pinned_at),
    mood: asString(r.mood),
    city: asString(r.city),
    createdAt: asIsoDate(r.created_at) ?? "",
    updatedAt: asIsoDate(r.updated_at),
    images,
  }
}

function normalizeSite(raw: unknown): SiteInfo {
  const r = asRecord(raw)
  const site = asRecord(r.site)
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (r[key] !== undefined) return r[key]
      if (site[key] !== undefined) return site[key]
    }
    return undefined
  }
  return {
    name: asString(pick("name", "site_name", "title")),
    description: asString(pick("description", "bio", "subtitle")),
    postCountPublic: asNumber(pick("post_count_public", "public_post_count", "post_count")),
    postCountPrivate: asNumber(pick("post_count_private", "private_post_count")),
    imageCount: asNumber(pick("image_count", "media_count")),
    lastUpdatedAt: asIsoDate(pick("last_updated_at", "latest_post_at", "latest_at", "updated_at")),
    coverUrl: asString(pick("cover_url")),
    avatarUrl: asString(pick("avatar_url")),
  }
}

export class ApiClient {
  readonly siteUrl: string
  private readonly token: string

  constructor(siteUrl: string, token: string) {
    this.siteUrl = siteUrl.replace(/\/+$/, "")
    this.token = token
  }

  /** 把相对图片 URL 解析为绝对 URL；已是绝对 URL 则原样返回。 */
  resolveUrl(url: string): string {
    if (/^https?:\/\//i.test(url)) return url
    return `${this.siteUrl}${url.startsWith("/") ? "" : "/"}${url}`
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...(extra ?? {}) }
  }

  /**
   * 发起 JSON API 请求并解包统一响应结构。
   * 网络层失败抛 ApiError(status=0)；ok=false 或 HTTP 非 2xx 抛对应 ApiError。
   */
  private async requestJson(
    path: string,
    init: { method?: string; body?: string; headers?: Record<string, string>; auth?: boolean } = {},
  ): Promise<JsonRecord> {
    let response
    try {
      response = await fetch(`${this.siteUrl}${path}`, {
        method: init.method ?? "GET",
        headers: init.auth === false ? init.headers : this.authHeaders(init.headers),
        body: init.body,
        timeout: TIMEOUT_SECONDS,
      })
    } catch {
      // 断网 / DNS 失败 / 超时：fetch reject，不区分细节，草稿与队列状态由调用方保留
      throw new ApiError(0, "network_error", fallbackMessage(0))
    }
    return this.unwrap(response)
  }

  private async unwrap(response: {
    status: number
    headers: { get(name: string): string | null }
    text(): Promise<string>
  }): Promise<JsonRecord> {
    const text = await response.text().catch(() => "")
    let parsed: JsonRecord = {}
    if (text) {
      try {
        parsed = asRecord(JSON.parse(text))
      } catch {
        parsed = {}
      }
    }
    const requestId = asString(parsed.request_id)
    if (parsed.ok === true) {
      return asRecord(parsed.data)
    }
    const error = asRecord(parsed.error)
    const status = response.status
    const message = asString(error.message) ?? fallbackMessage(status)
    const code = asString(error.code) ?? `http_${status}`
    let retryAfter: number | null = null
    if (status === 429) {
      const header = response.headers.get("retry-after")
      if (header) {
        const seconds = Number(header)
        if (Number.isFinite(seconds) && seconds > 0) {
          retryAfter = Math.ceil(seconds)
        } else {
          const at = Date.parse(header)
          if (Number.isFinite(at)) retryAfter = Math.max(1, Math.ceil((at - Date.now()) / 1000))
        }
      }
    }
    throw new ApiError(status, code, message, retryAfter, requestId)
  }

  /** 健康检查（公开，无认证）：连接测试第一步，验证站点地址可达。 */
  async health(): Promise<void> {
    await this.requestJson("/api/v1/health", { auth: false })
  }

  /** 站点信息（需 read 权限）：连接测试第二步，验证 Token 有效。 */
  async site(): Promise<SiteInfo> {
    const data = await this.requestJson("/api/v1/site")
    return normalizeSite(data)
  }

  /** 动态列表（游标分页，含私密）；cursor 为不透明字符串，不解析构造。 */
  async listPosts(cursor: string | null, limit = 20): Promise<PostListPage> {
    const query = cursor
      ? `?limit=${limit}&cursor=${encodeURIComponent(cursor)}`
      : `?limit=${limit}`
    const data = await this.requestJson(`/api/v1/posts${query}`)
    const rawPosts = Array.isArray(data.posts) ? data.posts : []
    const rawPinned = Array.isArray(data.pinned_posts) ? data.pinned_posts : []
    return {
      posts: rawPosts.map(normalizePost).filter((p): p is Post => p !== null),
      pinnedPosts: rawPinned.map(normalizePost).filter((p): p is Post => p !== null),
      nextCursor: asString(data.next_cursor),
    }
  }

  async getPost(id: string): Promise<Post> {
    const data = await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}`)
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "服务器返回了无法识别的动态数据")
    return post
  }

  private postBody(payload: PostPayload, idempotencyKey?: string): string {
    const body: JsonRecord = {
      content: payload.content,
      media_ids: payload.mediaIds,
      visibility: payload.visibility,
      pinned: payload.pinned,
      mood: payload.mood,
      city: payload.city,
    }
    if (payload.dateIso) {
      // 两种字段口径同值提交（见文件头说明）
      body.created_at = payload.dateIso
      body.post_date = payload.dateIso
    }
    if (payload.baseUpdatedAt) body.base_updated_at = payload.baseUpdatedAt
    if (idempotencyKey) body.idempotency_key = idempotencyKey
    return JSON.stringify(body)
  }

  /** 发布动态（需 write 权限）；幂等键必填，同键同内容重放返回同一动态。 */
  async createPost(payload: PostPayload, idempotencyKey: string): Promise<Post> {
    const data = await this.requestJson("/api/v1/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: this.postBody(payload, idempotencyKey),
    })
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "发布成功但服务器返回数据无法识别，请刷新列表确认")
    return post
  }

  /** 编辑动态（需 write 权限）；media_ids 为编辑后的完整有序列表。 */
  async updatePost(id: string, payload: PostPayload): Promise<Post> {
    const data = await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: this.postBody(payload),
    })
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "保存成功但服务器返回数据无法识别，请刷新列表确认")
    return post
  }

  /** 删除动态（需 delete 权限）；重复删除服务端幂等返回成功。 */
  async deletePost(id: string): Promise<void> {
    await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}`, { method: "DELETE" })
  }

  /**
   * 逐张上传媒体双版本 JPEG（需 write 权限，PRD §11.6）。
   * multipart 字段：display / thumb 文件 + format / 宽高 / idempotency_key；
   * 不手写 Content-Type，fetch 自动生成 multipart 边界。
   */
  async uploadMedia(input: {
    displayData: Data
    thumbData: Data
    width: number
    height: number
    thumbWidth: number
    thumbHeight: number
    idempotencyKey: string
  }): Promise<UploadedMedia> {
    const form = new FormData()
    form.append("display", input.displayData, "image/jpeg", "display.jpg")
    form.append("thumb", input.thumbData, "image/jpeg", "thumb.jpg")
    form.append("format", "jpeg")
    form.append("width", String(input.width))
    form.append("height", String(input.height))
    form.append("thumb_width", String(input.thumbWidth))
    form.append("thumb_height", String(input.thumbHeight))
    form.append("idempotency_key", input.idempotencyKey)

    let response
    try {
      response = await fetch(`${this.siteUrl}/api/v1/media`, {
        method: "POST",
        headers: this.authHeaders({ "Idempotency-Key": input.idempotencyKey }),
        body: form,
        timeout: TIMEOUT_SECONDS,
      })
    } catch {
      throw new ApiError(0, "network_error", fallbackMessage(0))
    }
    const data = await this.unwrap(response)
    // 返回形态兼容 { media: { id, ... } } 与 { media_id, ... }
    const media = asRecord(data.media ?? data)
    const id = asString(media.id) ?? asString(media.media_id) ?? asString(data.media_id)
    if (!id) throw new ApiError(500, "internal_error", "上传成功但服务器未返回图片 ID，请重试")
    return {
      id,
      thumbUrl: asString(media.thumb_url),
      displayUrl: asString(media.display_url),
      width: asNumber(media.width),
      height: asNumber(media.height),
    }
  }

  /** 管理搜索（含私密，需 read）；游标分页。 */
  async searchPosts(keyword: string, cursor: string | null, limit = 20): Promise<{ posts: Post[]; nextCursor: string | null }> {
    const q = `?q=${encodeURIComponent(keyword)}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
    const data = await this.requestJson(`/api/v1/posts/search${q}`)
    const raw = Array.isArray(data.posts) ? data.posts : []
    return { posts: raw.map(normalizePost).filter((x): x is Post => x !== null), nextCursor: asString(data.next_cursor) }
  }

  async setPinned(id: string, pinned: boolean): Promise<Post> {
    const data = await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}/pin`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned }),
    })
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "操作成功但返回数据无法识别，请刷新确认")
    return post
  }

  async setVisibility(id: string, visibility: Visibility): Promise<Post> {
    const data = await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}/visibility`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ visibility }),
    })
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "操作成功但返回数据无法识别，请刷新确认")
    return post
  }

  /** 批量管理（≤100 条）；删除需 delete 权限且不可撤销，调用方先确认。 */
  async batchPosts(action: BatchAction, ids: string[]): Promise<BatchResult> {
    const data = await this.requestJson("/api/v1/batch/posts", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids }),
    })
    const raw = Array.isArray(data.results) ? data.results : []
    return {
      succeeded: asNumber(data.succeeded) ?? 0,
      failed: asNumber(data.failed) ?? 0,
      results: raw.map((r) => { const x = asRecord(r); return { id: asString(x.id) ?? "", ok: x.ok === true, error: asString(x.error) ?? undefined } }),
    }
  }

  async listHistory(id: string): Promise<Revision[]> {
    const data = await this.requestJson(`/api/v1/posts/${encodeURIComponent(id)}/history`)
    const raw = Array.isArray(data.revisions) ? data.revisions : []
    return raw.map((r) => {
      const x = asRecord(r)
      return {
        id: asString(x.id) ?? "", createdAt: asIsoDate(x.created_at) ?? "",
        content: typeof x.content === "string" ? x.content : "",
        postCreatedAt: asIsoDate(x.post_created_at) ?? "",
        visibility: x.visibility === "private" ? "private" as const : "public" as const,
        pinned: x.pinned === true, mood: asString(x.mood), city: asString(x.city),
        imageCount: asNumber(x.image_count) ?? 0,
      }
    }).filter((r) => r.id)
  }

  async restoreRevision(id: string, revisionId: string): Promise<Post> {
    const data = await this.requestJson(
      `/api/v1/posts/${encodeURIComponent(id)}/history/${encodeURIComponent(revisionId)}/restore`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    )
    const post = normalizePost(data.post ?? data)
    if (!post) throw new ApiError(500, "internal_error", "恢复成功但返回数据无法识别，请刷新确认")
    return post
  }

  async updateSite(name: string, description: string): Promise<SiteSettings> {
    const data = await this.requestJson("/api/v1/site", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ site_name: name, site_description: description }),
    })
    return { name: asString(data.site_name) ?? name, description: asString(data.site_description) ?? description,
      coverUrl: asString(data.cover_url), avatarUrl: asString(data.avatar_url) }
  }

  /** 换封面/头像：单张 JPEG（服务端校验尺寸/体积/EXIF）。 */
  async uploadSiteAsset(kind: "cover" | "avatar", data: Data, width: number, height: number): Promise<SiteSettings> {
    const form = new FormData()
    form.append("file", data, "image/jpeg", `${kind}.jpg`)
    form.append("width", String(width)); form.append("height", String(height))
    let response
    try {
      response = await fetch(`${this.siteUrl}/api/v1/site/${kind}`, {
        method: "POST", headers: this.authHeaders(), body: form, timeout: TIMEOUT_SECONDS,
      })
    } catch { throw new ApiError(0, "network_error", fallbackMessage(0)) }
    const out = await this.unwrap(response)
    return { name: asString(out.site_name) ?? "", description: asString(out.site_description) ?? "",
      coverUrl: asString(out.cover_url), avatarUrl: asString(out.avatar_url) }
  }

  async removeSiteAsset(kind: "cover" | "avatar"): Promise<void> {
    await this.requestJson(`/api/v1/site/${kind}`, { method: "DELETE" })
  }

  async adminStats(): Promise<AdminStats> {
    const d = await this.requestJson("/api/v1/admin/stats")
    const n = (k: string) => asNumber(d[k]) ?? 0
    return { postCount: n("post_count"), publicPostCount: n("public_post_count"),
      privatePostCount: n("private_post_count"), imageCount: n("image_count"),
      totalBytes: n("total_bytes"), thumbBytes: n("thumb_bytes"), displayBytes: n("display_bytes"),
      legacyBytes: n("legacy_bytes"), coverBytes: n("cover_bytes"), avatarBytes: n("avatar_bytes"),
      pendingUploads: n("pending_uploads"), cleanupTasks: n("cleanup_tasks"), failedMedia: n("failed_media") }
  }

  /**
   * 带 Bearer 头下载图片并解码为 UIImage（私密图片必须如此，见 PRD §11.5）。
   * Scripting 的 Image 组件 imageUrl 不支持自定义请求头，故统一走
   * fetch 带头下载 → UIImage.fromData 后以 image 属性显示。
   * Token 只发往站点同源地址，避免泄露到第三方 CDN。
   * 失败返回 null（调用方显示占位，不崩溃）。
   */
  async fetchImage(url: string): Promise<UIImage | null> {
    const absolute = this.resolveUrl(url)
    const sameOrigin = absolute.startsWith(`${this.siteUrl}/`) || absolute === this.siteUrl
    try {
      const response = await fetch(absolute, {
        headers: sameOrigin ? this.authHeaders() : undefined,
        timeout: TIMEOUT_SECONDS,
      })
      if (response.status < 200 || response.status >= 300) return null
      const data = await response.data()
      return UIImage.fromData(data)
    } catch {
      return null
    }
  }
}

/** 把未知异常收敛为可展示的中文文案（ApiError 用其 message）。 */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error && error.message) return error.message
  return "操作失败，请重试"
}
