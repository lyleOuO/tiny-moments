export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function newId(): string {
  return crypto.randomUUID();
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 256-bit unpredictable session token for the cookie. */
export function newSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two equal-purpose strings (via their hashes). */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  return diff === 0;
}

export interface PageCursor {
  c: number; // created_at
  i: string; // id
}

export function encodeCursor(cursor: PageCursor): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(cursor)));
}

export function decodeCursor(value: string | null | undefined): PageCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(value))) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as PageCursor).c === "number" &&
      typeof (parsed as PageCursor).i === "string"
    ) {
      return parsed as PageCursor;
    }
    return null;
  } catch {
    return null;
  }
}

export function formatDateTime(ts: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

export function excerptFromMarkdown(content: string, maxLength = 160): string {
  const text = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/** JSON safe to embed inside an inline <script type="application/json"> block. */
export function jsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

// ---------------------------------------------------------- v1.3 additions

/** Constant-time equality for equal-length hex digests (no early return). */
export function timingSafeHexEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i % Math.max(a.length, 1)) || 0) ^ (b.charCodeAt(i % Math.max(b.length, 1)) || 0);
  }
  return diff === 0 && a.length === b.length;
}

export type PasswordCheck =
  | { ok: true; via: "hash" | "plain" }
  | { ok: false; reason: "mismatch" | "not_configured" | "bad_hash_config" };

/**
 * Verify the admin password (PRD v1.3 5.1): ADMIN_PASSWORD_HASH
 * ("sha256:<hex>") is preferred; the legacy plaintext ADMIN_PASSWORD is a
 * transitional fallback only when no hash is configured. Comparisons are
 * constant-time over SHA-256 digests.
 */
export async function verifyAdminPassword(
  password: string,
  env: { ADMIN_PASSWORD?: string; ADMIN_PASSWORD_HASH?: string },
): Promise<PasswordCheck> {
  const configuredHash = env.ADMIN_PASSWORD_HASH?.trim();
  if (configuredHash) {
    const match = /^sha256:([0-9a-fA-F]{64})$/.exec(configuredHash);
    if (!match) return { ok: false, reason: "bad_hash_config" };
    const digest = await sha256Hex(password);
    return timingSafeHexEqual(digest, match[1].toLowerCase())
      ? { ok: true, via: "hash" }
      : { ok: false, reason: "mismatch" };
  }
  if (env.ADMIN_PASSWORD) {
    const matches = await timingSafeEqual(password, env.ADMIN_PASSWORD);
    return matches ? { ok: true, via: "plain" } : { ok: false, reason: "mismatch" };
  }
  return { ok: false, reason: "not_configured" };
}

// ---------------------------------------------------------- date grouping

function zonedParts(ts: number, timeZone: string): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { y: get("year"), m: get("month"), d: get("day") };
}

/** Day key (YYYY-MM-DD) in the site timezone, for feed date grouping. */
export function dayKey(ts: number, timeZone = "Asia/Shanghai"): string {
  const { y, m, d } = zonedParts(ts, timeZone);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Group heading: 今天 / 昨天 / YYYY年M月D日 (site timezone). */
export function dayLabel(ts: number, now = Date.now(), timeZone = "Asia/Shanghai"): string {
  const key = dayKey(ts, timeZone);
  if (key === dayKey(now, timeZone)) return "今天";
  if (key === dayKey(now - 24 * 60 * 60 * 1000, timeZone)) return "昨天";
  const { y, m, d } = zonedParts(ts, timeZone);
  return `${y}年${m}月${d}日`;
}

export interface DayGroup<T> {
  key: string;
  label: string;
  posts: T[];
}

/** Group posts (already newest-first) by site-timezone calendar day. */
export function groupPostsByDay<T extends { created_at: number }>(
  posts: T[],
  now = Date.now(),
  timeZone = "Asia/Shanghai",
): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const post of posts) {
    const key = dayKey(post.created_at, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.posts.push(post);
    else groups.push({ key, label: dayLabel(post.created_at, now, timeZone), posts: [post] });
  }
  return groups;
}

/** First non-empty Markdown line as plain text (share-card title fallback). */
export function firstLineExcerpt(content: string, maxLength = 60): string {
  for (const line of content.split(/\r?\n/)) {
    const text = excerptFromMarkdown(line, maxLength);
    if (text) return text;
  }
  return "";
}


// ------------------------------------------------- backdated post date

export type PostDateParse =
  | { ok: true; ts: number | null }
  | { ok: false; error: string };

const POST_DATE_MIN = Date.UTC(2000, 0, 1);
const POST_DATE_FUTURE_SKEW_MS = 5 * 60 * 1000;
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * Validate the optional backdated "动态日期" (补发旧照片). Absent / null /
 * empty means "no explicit date" (publish: now; edit: keep existing).
 * When present it must be an ISO string carrying a timezone offset, not
 * in the future (5-minute clock-skew allowance) and not before 2000.
 */
export function parsePostDate(value: unknown, now = Date.now()): PostDateParse {
  if (value === undefined || value === null) return { ok: true, ts: null };
  if (typeof value !== "string") return { ok: false, error: "动态日期格式不正确。" };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, ts: null };
  if (!ISO_WITH_OFFSET.test(trimmed)) return { ok: false, error: "动态日期格式不正确。" };
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return { ok: false, error: "动态日期格式不正确。" };
  if (ts > now + POST_DATE_FUTURE_SKEW_MS) {
    return { ok: false, error: "动态日期不能晚于现在" };
  }
  if (ts < POST_DATE_MIN) return { ok: false, error: "动态日期不能早于 2000 年。" };
  return { ok: true, ts };
}

/**
 * Resolve an edit's created_at from the date field (2026-12-29 bug fix):
 * an explicit date wins; a provided-but-empty date (web editor cleared
 * the picker, API sent post_date/created_at: null) means "now", matching
 * the writing desk's 留空为现在; an omitted date field keeps the
 * original created_at untouched.
 */
export function resolveEditedCreatedAt(
  existingCreatedAt: number,
  postDate: number | null,
  postDateProvided: boolean,
  now: number,
): number {
  if (postDate !== null) return postDate;
  return postDateProvided ? now : existingCreatedAt;
}

/** HH:mm in the site timezone (timeline entries sit under a day heading). */
export function formatTimeOfDay(ts: number, timeZone = "Asia/Shanghai"): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

// ------------------------------------------------- card time + photo wall

/**
 * Card footer time: short format in the site timezone — 今天/昨天
 * keep the clock time, same-year older posts show 12月16日 07:21,
 * cross-year posts carry the year (2025年12月28日 23:37). A
 * misconfigured timezone falls back to Asia/Shanghai.
 */
export function formatCardTime(
  ts: number,
  now = Date.now(),
  timeZone = "Asia/Shanghai",
): string {
  const render = (tz: string): string => {
    const key = dayKey(ts, tz);
    const time = formatTimeOfDay(ts, tz);
    if (key === dayKey(now, tz)) return `今天 ${time}`;
    if (key === dayKey(now - 24 * 60 * 60 * 1000, tz)) return `昨天 ${time}`;
    const [y, m, d] = key.split("-").map(Number);
    const thisYear = Number(dayKey(now, tz).slice(0, 4));
    return y === thisYear
      ? `${m}月${d}日 ${time}`
      : `${y}年${m}月${d}日 ${time}`;
  };
  try {
    return render(timeZone);
  } catch {
    return render("Asia/Shanghai");
  }
}

/**
 * Photo-wall cursor: one image's position in the wall order (post
 * created_at DESC, post id DESC, then the post's own image order).
 * Pinned posts mix in by post time — no separate pinned section.
 */
export interface PhotoCursor {
  c: number; // post created_at
  p: string; // post id
  s: number; // media sort_order
  i: string; // media id
}

export function encodePhotoCursor(cursor: PhotoCursor): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(cursor)));
}

export function decodePhotoCursor(
  value: string | null | undefined,
): PhotoCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(value)),
    ) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as PhotoCursor).c === "number" &&
      typeof (parsed as PhotoCursor).p === "string" &&
      typeof (parsed as PhotoCursor).s === "number" &&
      typeof (parsed as PhotoCursor).i === "string"
    ) {
      return parsed as PhotoCursor;
    }
    return null;
  } catch {
    return null;
  }
}
