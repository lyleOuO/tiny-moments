/**
 * External link cards (PRD 21.19 NetEase song, 21.20 Bilibili video).
 *
 * Pure parsing shared by server rendering, the writing-desk hint and
 * API serialization. Whitelist only: NetEase single-song links and
 * Bilibili ordinary-video links (plus their official short links,
 * resolved server-side with the landing host re-validated). Anything
 * else stays a normal link. Cards never autoplay and never load a
 * third-party player before the reader clicks (client/embeds.ts).
 */

export type EmbedType = "netease-song" | "bilibili-video";

export interface EmbedRef {
  type: EmbedType;
  /** Song id / BV or av id; null for unresolved short links. */
  id: string | null;
  /** Bilibili part number (分P), 1-based. */
  page?: number;
  /** Original link as written in the post. */
  url: string;
  /** True when the link is an official short link needing resolve. */
  short?: boolean;
}

export const MAX_NETEASE_CARDS = 3;
export const MAX_BILIBILI_CARDS = 2;

const NETEASE_HOSTS = new Set(["music.163.com", "y.music.163.com"]);
const NETEASE_SHORT_HOSTS = new Set(["163cn.tv"]);
const BILIBILI_HOSTS = new Set(["www.bilibili.com", "m.bilibili.com", "bilibili.com"]);
const BILIBILI_SHORT_HOSTS = new Set(["b23.tv"]);

const BV_PATTERN = /^BV[1-9A-HJ-NP-Za-km-z]{10}$/;

function parseUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Classify one URL. Returns an EmbedRef for whitelisted song/video
 * links (including short links, id unresolved), null otherwise —
 * playlists, albums, bangumi, live, columns etc. all return null
 * and render as ordinary links.
 */
export function classifyEmbedUrl(raw: string): EmbedRef | null {
  const url = parseUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  if (NETEASE_SHORT_HOSTS.has(host)) {
    if (!/^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null;
    return { type: "netease-song", id: null, url: raw.trim(), short: true };
  }
  if (BILIBILI_SHORT_HOSTS.has(host)) {
    if (!/^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return null;
    return { type: "bilibili-video", id: null, url: raw.trim(), short: true };
  }

  if (NETEASE_HOSTS.has(host)) {
    // Forms: /song?id=123, /#/song?id=123, /song/123
    const hashQuery = url.hash.startsWith("#/") ? url.hash.slice(1) : "";
    const [hashPath, hashParams] = hashQuery.split("?");
    const isSongPath =
      url.pathname === "/song" || url.pathname === "/m/song" || hashPath === "/song";
    const pathId = /^\/(?:m\/)?song\/(\d+)\/?$/.exec(url.pathname)?.[1];
    if (pathId) return { type: "netease-song", id: pathId, url: raw.trim() };
    if (!isSongPath) return null;
    const params = new URLSearchParams(
      url.searchParams.toString() || hashParams || "",
    );
    const id = params.get("id") ?? "";
    if (!/^\d{1,20}$/.test(id)) return null;
    return { type: "netease-song", id, url: raw.trim() };
  }

  if (BILIBILI_HOSTS.has(host)) {
    const match = /^\/video\/(BV[1-9A-HJ-NP-Za-km-z]{10}|av\d{1,20})\/?$/.exec(
      url.pathname,
    );
    if (!match) return null;
    const id = match[1];
    if (id.startsWith("BV") && !BV_PATTERN.test(id)) return null;
    const pageRaw = Number(url.searchParams.get("p") ?? "1");
    const page =
      Number.isInteger(pageRaw) && pageRaw >= 1 && pageRaw <= 999 ? pageRaw : 1;
    return { type: "bilibili-video", id, page, url: raw.trim() };
  }

  return null;
}

const MARKDOWN_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/g;
const BARE_URL = /(?<![(\w])https?:\/\/[^\s<>"'）】]+/g;

function trimBareUrl(url: string): string {
  return url.replace(/[，。；：、,.!?;:]+$/u, "").replace(/\)+$/, "");
}

/**
 * All embed refs in a post body, in appearance order, deduplicated
 * (same type+id, or same short URL) and capped per type. Over-cap
 * or duplicate links render as ordinary links. Code fences/spans
 * are ignored so quoted links never become cards.
 */
export function extractEmbeds(content: string): EmbedRef[] {
  const withoutCode = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ");
  const found: { index: number; ref: EmbedRef }[] = [];
  const markdownSpans: [number, number][] = [];
  for (const match of withoutCode.matchAll(MARKDOWN_LINK)) {
    markdownSpans.push([match.index, match.index + match[0].length]);
    const ref = classifyEmbedUrl(match[2]);
    if (ref) found.push({ index: match.index, ref });
  }
  for (const match of withoutCode.matchAll(BARE_URL)) {
    if (markdownSpans.some(([a, b]) => match.index >= a && match.index < b)) {
      continue;
    }
    const ref = classifyEmbedUrl(trimBareUrl(match[0]));
    if (ref) found.push({ index: match.index, ref });
  }
  found.sort((a, b) => a.index - b.index);

  const seen = new Set<string>();
  const counts: Record<EmbedType, number> = {
    "netease-song": 0,
    "bilibili-video": 0,
  };
  const result: EmbedRef[] = [];
  for (const { ref } of found) {
    const key = ref.id ? `${ref.type}:${ref.id}:${ref.page ?? 1}` : `${ref.type}:${ref.url}`;
    if (seen.has(key)) continue;
    const cap = ref.type === "netease-song" ? MAX_NETEASE_CARDS : MAX_BILIBILI_CARDS;
    if (counts[ref.type] >= cap) continue;
    seen.add(key);
    counts[ref.type]++;
    result.push(ref);
  }
  return result;
}

/** Key used to match a rendered link against the capped embed set. */
export function embedKey(ref: EmbedRef): string {
  return ref.id ? `${ref.type}:${ref.id}:${ref.page ?? 1}` : `${ref.type}:${ref.url}`;
}

/** Official player iframe URL; only loaded after a reader click. */
export function embedPlayerUrl(ref: EmbedRef): string | null {
  if (!ref.id) return null;
  if (ref.type === "netease-song") {
    return `https://music.163.com/outchain/player?type=2&id=${encodeURIComponent(ref.id)}&auto=1&height=66`;
  }
  const params = new URLSearchParams({
    page: String(ref.page ?? 1),
    autoplay: "1",
    danmaku: "0",
    as_wide: "1",
    high_quality: "1",
  });
  if (ref.id.startsWith("BV")) params.set("bvid", ref.id);
  else params.set("aid", ref.id.slice(2));
  return `https://player.bilibili.com/player.html?${params.toString()}`;
}

export interface EmbedMeta {
  title: string;
  subtitle: string;
  cover: string | null;
  duration: string | null;
}

export function formatDuration(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Cover hosts allowed in CSP img-src / metadata responses. */
export function isAllowedCoverUrl(raw: string): boolean {
  const url = parseUrl(raw);
  if (!url || url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return (
    host.endsWith(".music.126.net") ||
    host === "music.126.net" ||
    /^i\d\.hdslb\.com$/.test(host) ||
    host.endsWith(".hdslb.com")
  );
}
