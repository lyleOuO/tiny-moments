/**
 * Chapter 21 batch 3 pure logic (2026-12-29): streaming store-only ZIP
 * for the full backup (21.10), year-in-review aggregation (21.15),
 * edit-history snapshots (21.16), batch-action validation (21.17) and
 * legacy-image optimisation candidacy (21.3). Kept dependency-free so
 * unit tests can pin every rule without a Worker runtime.
 */

// ---------------------------------------------------------------- ZIP

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < chunk.length; i++) {
    c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function crc32(data: Uint8Array): number {
  return crc32Update(0, data);
}

export interface ZipEntryMeta {
  name: string;
  crc: number;
  size: number;
  offset: number;
}

const encoder = new TextEncoder();

function dosDateTime(ts: number): { time: number; date: number } {
  const d = new Date(ts);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time:
      (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Local file header with the data-descriptor flag (bit 3): crc/sizes
 * are zero here and written after the file data, which is what makes
 * true streaming possible (no need to know sizes or buffer bodies).
 * Method 0 (store): images are already compressed WebP/JPEG.
 */
export function zipLocalHeader(name: string, ts: number): Uint8Array {
  const nameBytes = encoder.encode(name);
  const { time, date } = dosDateTime(ts);
  const buf = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true); // version needed
  view.setUint16(6, 0x0808, true); // UTF-8 names + data descriptor
  view.setUint16(8, 0, true); // store
  view.setUint16(10, time, true);
  view.setUint16(12, date, true);
  view.setUint32(14, 0, true);
  view.setUint32(18, 0, true);
  view.setUint32(22, 0, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  buf.set(nameBytes, 30);
  return buf;
}

export function zipDataDescriptor(crc: number, size: number): Uint8Array {
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0x08074b50, true);
  view.setUint32(4, crc, true);
  view.setUint32(8, size, true);
  view.setUint32(12, size, true);
  return buf;
}

export function zipCentralDirectory(
  entries: ZipEntryMeta[],
  ts: number,
): Uint8Array {
  const { time, date } = dosDateTime(ts);
  const parts: Uint8Array[] = [];
  let centralSize = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const buf = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0808, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, time, true);
    view.setUint16(14, date, true);
    view.setUint32(16, entry.crc, true);
    view.setUint32(20, entry.size, true);
    view.setUint32(24, entry.size, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint32(42, entry.offset, true);
    buf.set(nameBytes, 46);
    parts.push(buf);
    centralSize += buf.length;
  }
  const centralOffset = entries.reduce(
    (max, e) => Math.max(max, e.offset),
    0,
  );
  void centralOffset;
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true);
  // Offset filled by caller via zipEndRecord when streaming; here the
  // caller passes entries whose data ends where the directory starts.
  parts.push(end);
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Patch the central-directory offset into a directory built above. */
export function zipPatchCentralOffset(
  directory: Uint8Array,
  offset: number,
): Uint8Array {
  const view = new DataView(
    directory.buffer,
    directory.byteOffset,
    directory.byteLength,
  );
  view.setUint32(directory.length - 22 + 16, offset, true);
  return directory;
}

/** Whole-buffer zip (tests / small payloads); streaming uses the parts. */
export function buildZip(
  files: { name: string; data: Uint8Array }[],
  ts: number,
): Uint8Array {
  const parts: Uint8Array[] = [];
  const entries: ZipEntryMeta[] = [];
  let offset = 0;
  for (const file of files) {
    const header = zipLocalHeader(file.name, ts);
    const crc = crc32(file.data);
    entries.push({ name: file.name, crc, size: file.data.length, offset });
    const descriptor = zipDataDescriptor(crc, file.data.length);
    parts.push(header, file.data, descriptor);
    offset += header.length + file.data.length + descriptor.length;
  }
  parts.push(zipPatchCentralOffset(zipCentralDirectory(entries, ts), offset));
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// ------------------------------------------------------- year in review

export interface YearPostFact {
  createdAt: number;
  imageCount: number;
  pinned: boolean;
}

export interface YearReview {
  year: number;
  postCount: number;
  imageCount: number;
  /** 12 entries, posts per month (site timezone, caller buckets). */
  months: number[];
  busiestMonth: number | null; // 1-12
  busiestCount: number;
}

export function summarizeYear(
  year: number,
  facts: { month: number; imageCount: number }[],
): YearReview {
  const months = new Array<number>(12).fill(0);
  let imageCount = 0;
  for (const fact of facts) {
    if (fact.month >= 1 && fact.month <= 12) months[fact.month - 1]++;
    imageCount += fact.imageCount;
  }
  let busiestMonth: number | null = null;
  let busiestCount = 0;
  months.forEach((count, index) => {
    if (count > busiestCount) {
      busiestCount = count;
      busiestMonth = index + 1;
    }
  });
  return {
    year,
    postCount: facts.length,
    imageCount,
    months,
    busiestMonth,
    busiestCount,
  };
}

/**
 * Featured photos (21.15): pinned posts' images first (newest pinned
 * first, caller orders), then an even time-spread sample of the rest.
 * Deterministic for the same input — no randomness, no recommendation.
 */
export function pickFeatured<T extends { pinned: boolean }>(
  items: T[],
  limit = 12,
): T[] {
  if (items.length <= limit) return [...items];
  const pinned = items.filter((i) => i.pinned);
  const rest = items.filter((i) => !i.pinned);
  const picked: T[] = pinned.slice(0, limit);
  const slots = limit - picked.length;
  if (slots > 0 && rest.length > 0) {
    const step = rest.length / slots;
    for (let i = 0; i < slots; i++) {
      picked.push(rest[Math.min(rest.length - 1, Math.floor(i * step))]);
    }
  }
  return picked.slice(0, limit);
}

// -------------------------------------------------------- edit history

export interface PostSnapshot {
  title: string | null;
  content: string;
  created_at: number;
  visibility: string;
  pinned_at: number | null;
  mood: string | null;
  city: string | null;
  media_ids: string[];
}

export const MAX_REVISIONS_PER_POST = 20;

export function parseSnapshot(raw: string): PostSnapshot | null {
  try {
    const value = JSON.parse(raw) as Partial<PostSnapshot>;
    if (typeof value.content !== "string") return null;
    if (!Array.isArray(value.media_ids)) return null;
    return {
      title: typeof value.title === "string" ? value.title : null,
      content: value.content,
      created_at:
        typeof value.created_at === "number" ? value.created_at : Date.now(),
      visibility: value.visibility === "private" ? "private" : "public",
      pinned_at: typeof value.pinned_at === "number" ? value.pinned_at : null,
      mood: typeof value.mood === "string" ? value.mood : null,
      city: typeof value.city === "string" ? value.city : null,
      media_ids: value.media_ids.filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ batch ops

export const BATCH_ACTIONS = [
  "private",
  "public",
  "pin",
  "unpin",
  "delete",
] as const;
export type BatchAction = (typeof BATCH_ACTIONS)[number];
export const MAX_BATCH_POSTS = 100;

export function parseBatchRequest(
  body: Record<string, unknown> | null,
): { action: BatchAction; ids: string[] } | { error: string } {
  if (!body) return { error: "请求内容不是有效的 JSON。" };
  const action = body.action;
  if (
    typeof action !== "string" ||
    !(BATCH_ACTIONS as readonly string[]).includes(action)
  ) {
    return { error: "批量操作类型不正确。" };
  }
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    return { error: "请先选择动态。" };
  }
  const ids = [...new Set(body.ids)];
  if (ids.some((id) => typeof id !== "string" || !id)) {
    return { error: "动态编号不正确。" };
  }
  if (ids.length > MAX_BATCH_POSTS) {
    return {
      error: `一次最多批量处理 ${MAX_BATCH_POSTS} 条，请分批进行。`,
    };
  }
  return { action: action as BatchAction, ids: ids as string[] };
}

// ------------------------------------------------- legacy optimisation

export interface OptimizableMedia {
  format: string | null;
  thumb_key: string | null;
  display_key: string | null;
  file_size: number;
  display_size: number | null;
  thumb_size: number | null;
}

/** Legacy single-version rows and API-uploaded JPEG pairs (21.3). */
export function isOptimizable(m: OptimizableMedia): boolean {
  if (!m.thumb_key || !m.display_key) return true;
  return m.format === "jpeg";
}

export function mediaStoredBytes(m: OptimizableMedia): number {
  if (!m.thumb_key || !m.display_key) return m.file_size;
  return (m.display_size ?? m.file_size) + (m.thumb_size ?? 0);
}

/**
 * Rough pre-flight estimate only (labelled 预计 in the UI): legacy
 * originals typically shrink to ~45% as WebP dual versions, JPEG
 * pairs to ~70%. The real saving is reported after conversion.
 */
export function estimateOptimizedBytes(m: OptimizableMedia): number {
  const current = mediaStoredBytes(m);
  const ratio = !m.thumb_key || !m.display_key ? 0.45 : 0.7;
  return Math.round(current * ratio);
}
