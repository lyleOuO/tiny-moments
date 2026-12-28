// Tiny Moments Scripting 客户端 —— 本地存储（PRD v1.5 §11.9.2 / §11.9.4）
//
// - API Token 只存 Keychain（键 tm_api_token），永不写入源码、草稿与日志。
// - 站点地址与本地草稿存 Storage（按脚本隔离的持久键值存储）。
// - 草稿只含正文 / 可见性 / 日期 / 已上传 media_ids 等元数据，
//   不含图片二进制与 Token；未上传的本地选图不保证恢复。

export type AppConfig = {
  /** 规范化后的站点地址，如 https://tiny-moments.example.workers.dev（无尾斜杠） */
  siteUrl: string
  /** API Token 明文（仅内存与 Keychain 中存在） */
  token: string
}

export type DraftImageRef = {
  mediaId: string
  thumbUrl: string | null
}

export type LocalDraft = {
  version: 1
  /** 编辑目标动态 ID；新建动态为 null */
  postId: string | null
  /** 编辑时的乐观锁基准（原动态 updated_at），新建为 null */
  baseUpdatedAt: string | null
  content: string
  isPrivate: boolean
  /** 置顶开关；旧草稿可能缺失，按 false 处理 */
  isPinned?: boolean
  /** 心情/天气预设；旧草稿缺失按 null */
  mood?: string | null
  /** 城市名（只存城市，永不存坐标）；旧草稿缺失按 null */
  city?: string | null
  /** 动态日期（毫秒时间戳） */
  dateMs: number
  /** 用户是否手动改过日期（新建时决定是否提交补发日期） */
  dateTouched: boolean
  /** 已上传图片（有序），恢复时按此顺序回填 */
  images: DraftImageRef[]
  /**
   * 发布幂等键与其对应的请求指纹：同一发布意图超时重试时复用同一键，
   * 内容改动后指纹变化则生成新键，避免同键异内容 409。
   */
  publishKey: string | null
  publishFingerprint: string | null
  savedAt: number
}

const SITE_URL_KEY = "tm_site_url"
const TOKEN_KEY = "tm_api_token"
const DRAFT_KEY = "tm_local_draft_v1"

/** 生成 UUID（幂等键用）；优先系统 crypto，退化为随机数拼装。 */
export function newUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID()
  }
  const hex = (n: number) =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, "0")
      .slice(0, n)
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${hex(4)}-${hex(8)}${hex(4)}`
}

/**
 * 规范化用户输入的站点地址：去空白、自动补 https://、去尾斜杠，
 * 并容忍误粘贴的 /api/v1 后缀。非法输入返回 null。
 */
export function normalizeSiteUrl(raw: string): string | null {
  let value = raw.trim()
  if (!value) return null
  if (!/^https?:\/\//i.test(value)) {
    value = `https://${value}`
  }
  value = value.replace(/\/+$/, "")
  value = value.replace(/\/api\/v1$/i, "")
  // 只接受形如 scheme://host[:port][/path] 的地址，host 须含点或为 localhost
  const match = value.match(/^(https?):\/\/([^/\s]+)(\/\S*)?$/i)
  if (!match) return null
  const host = match[2]
  if (!host.includes(".") && !/^localhost(:\d+)?$/i.test(host)) return null
  return value
}

/** 读取已保存配置；站点地址或 Token 任一缺失都视为未配置。 */
export function loadConfig(): AppConfig | null {
  const siteUrl = Storage.get<string>(SITE_URL_KEY)
  const token = Keychain.get(TOKEN_KEY)
  if (!siteUrl || !token) return null
  return { siteUrl, token }
}

/** 保存配置（仅在连接测试成功后调用，见 PRD §11.9.2「不保存无效配置」）。 */
export function saveConfig(config: AppConfig): void {
  Storage.set(SITE_URL_KEY, config.siteUrl)
  Keychain.set(TOKEN_KEY, config.token)
}

/** 清除配置：删 Keychain 中的 Token 与 Storage 中的站点地址；草稿保留。 */
export function clearConfig(): void {
  Keychain.remove(TOKEN_KEY)
  Storage.remove(SITE_URL_KEY)
}

export function loadDraft(): LocalDraft | null {
  const draft = Storage.get<LocalDraft>(DRAFT_KEY)
  if (!draft || draft.version !== 1) return null
  return draft
}

export function saveDraft(draft: LocalDraft): void {
  Storage.set(DRAFT_KEY, draft)
}

export function clearDraft(): void {
  Storage.remove(DRAFT_KEY)
}
