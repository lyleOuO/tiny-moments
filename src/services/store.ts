import {
  mediaObjectKeys,
  resolveVersions,
  summarizeStorage,
  type MediaVersionFields,
  type StorageSummary,
} from "../lib/images";
import { extractEmbeds } from "../lib/embeds";
import { renderMarkdown } from "../lib/markdown";
import { escapeLikeKeyword } from "../lib/post-meta";
import { canTransition, type MediaStatus } from "../lib/media-state";
import {
  normalizeAppearance,
  type AppearanceSettings,
} from "../lib/appearance";
import { onThisDayMonthDays, zonedDateParts } from "../lib/enhancements";
import {
  isOptimizable,
  MAX_REVISIONS_PER_POST,
  parseSnapshot,
  pickFeatured,
  summarizeYear,
  type PostSnapshot,
  type YearReview,
} from "../lib/batch3";
import {
  archiveMonthsFromTimestamps,
  decodeCursor,
  decodePhotoCursor,
  encodeCursor,
  encodePhotoCursor,
  zonedDayRange,
  type ArchiveMonth,
} from "../lib/util";
import type { Env, MediaRow, PendingUploadRow, PostRow, SiteAsset, SiteSettings } from "../types";

// ---------------------------------------------------------------- settings

function parseSiteAsset(raw: string | undefined, kind: "cover" | "avatar"): SiteSettings["cover"] {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SiteAsset>;
    if (
      typeof parsed.key !== "string" ||
      typeof parsed.asset_id !== "string" ||
      typeof parsed.width !== "number" ||
      typeof parsed.height !== "number" ||
      typeof parsed.size !== "number"
    ) {
      return null;
    }
    return {
      key: parsed.key,
      asset_id: parsed.asset_id,
      width: parsed.width,
      height: parsed.height,
      size: parsed.size,
      url: `/site/${kind}?v=${encodeURIComponent(parsed.asset_id)}`,
    };
  } catch {
    return null;
  }
}

export async function getSettings(env: Env): Promise<SiteSettings> {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM site_settings WHERE key IN ('site_name', 'site_description', 'site_timezone', 'cover_media', 'avatar_media', 'appearance_primary')",
  ).all<{ key: string; value: string }>();
  const map = new Map(rows.results.map((r) => [r.key, r.value]));
  return {
    site_name: map.get("site_name") || "Tiny Moments",
    site_description: map.get("site_description") || "",
    site_timezone: map.get("site_timezone") || "Asia/Shanghai",
    cover: parseSiteAsset(map.get("cover_media"), "cover"),
    avatar: parseSiteAsset(map.get("avatar_media"), "avatar"),
    // Appearance = primary colour only (background image and its
    // sliders removed 2026-12-29; legacy background_media /
    // appearance_veil|panel|blur keys are ignored here and swept by
    // runCleanup).
    appearance: normalizeAppearance({
      primary: map.get("appearance_primary"),
    }),
  };
}

export async function setSetting(env: Env, key: string, value: string | null): Promise<void> {
  if (value === null) {
    await env.DB.prepare("DELETE FROM site_settings WHERE key = ?").bind(key).run();
    return;
  }
  await env.DB.prepare(
    `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, value, Date.now())
    .run();
}

/** Persist appearance (primary colour, already normalised). */
export async function setAppearance(
  env: Env,
  appearance: AppearanceSettings,
): Promise<void> {
  await setSetting(env, "appearance_primary", appearance.primary);
}

// ------------------------------------------------------------------- posts

export interface PostWithMedia extends PostRow {
  media: MediaRow[];
}

/** Attach only ready media (state machine: deleting/deleted/failed hidden). */
export async function attachMedia(env: Env, posts: PostRow[]): Promise<PostWithMedia[]> {
  if (posts.length === 0) return [];
  const placeholders = posts.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT * FROM media WHERE post_id IN (${placeholders}) AND status = 'ready' AND detached_at IS NULL
     ORDER BY sort_order ASC, created_at ASC`,
  )
    .bind(...posts.map((p) => p.id))
    .all<MediaRow>();
  const byPost = new Map<string, MediaRow[]>();
  for (const row of rows.results) {
    const list = byPost.get(row.post_id) ?? [];
    list.push(row);
    byPost.set(row.post_id, list);
  }
  return posts.map((post) => ({ ...post, media: byPost.get(post.id) ?? [] }));
}

export interface ListPostsOptions {
  /** Homepage/API normal feed: pinned posts live in their own section. */
  excludePinned?: boolean;
  /** Half-open created_at range for a year/month archive view. */
  range?: { start: number; end: number } | null;
}

/**
 * Visible posts only: soft-deleted posts never appear; private posts
 * (PRD v1.5 4.7) appear only when includePrivate (admin session or a
 * read-scoped API token). Visitors never see them in any list.
 *
 * Pinned posts (2026-12-29) are excluded from the normal feed when
 * excludePinned is set (they render in the separate pinned section, so
 * they never repeat); archive views pass a month range without
 * excludePinned, so a pinned post still appears in its own month in
 * chronological position, marked as pinned. The cursor stays a plain
 * (created_at, id) tuple over whichever filtered set is being paged.
 */
export async function listPosts(
  env: Env,
  cursorValue: string | null | undefined,
  limit: number,
  includePrivate = false,
  options: ListPostsOptions = {},
): Promise<{ posts: PostWithMedia[]; nextCursor: string | null }> {
  const cursor = decodeCursor(cursorValue);
  const clauses = ["deleted_at IS NULL"];
  const binds: unknown[] = [];
  if (!includePrivate) clauses.push("visibility = 'public'");
  if (options.excludePinned) clauses.push("pinned_at IS NULL");
  if (options.range) {
    clauses.push("created_at >= ? AND created_at < ?");
    binds.push(options.range.start, options.range.end);
  }
  if (cursor) {
    clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
    binds.push(cursor.c, cursor.c, cursor.i);
  }
  const rows = await env.DB.prepare(
    `SELECT * FROM posts WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(...binds, limit + 1)
    .all<PostRow>();
  const page = rows.results.slice(0, limit);
  const hasMore = rows.results.length > limit;
  const last = page[page.length - 1];
  return {
    posts: await attachMedia(env, page),
    nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
  };
}

/**
 * All pinned posts for the homepage pinned section / API pinned_posts,
 * most recently pinned first. Private pinned posts are admin/token only,
 * exactly like private posts everywhere else.
 */
export async function listPinnedPosts(
  env: Env,
  includePrivate = false,
): Promise<PostWithMedia[]> {
  const rows = await env.DB.prepare(
    `SELECT * FROM posts
     WHERE deleted_at IS NULL AND pinned_at IS NOT NULL${
       includePrivate ? "" : " AND visibility = 'public'"
     }
     ORDER BY pinned_at DESC, created_at DESC, id DESC`,
  ).all<PostRow>();
  return attachMedia(env, rows.results);
}

/**
 * Admin search (21.2): keyword over Markdown source, private posts
 * included. Admin-session only at the route layer — visitors have
 * no search route at all, so nothing about private posts (existence
 * or hit counts) can leak. LIKE wildcards in the keyword are escaped.
 */
export async function searchPosts(
  env: Env,
  keyword: string,
  cursorValue: string | null | undefined,
  limit: number,
): Promise<{ posts: PostWithMedia[]; nextCursor: string | null }> {
  const cursor = decodeCursor(cursorValue);
  const clauses = ["deleted_at IS NULL", "content LIKE ? ESCAPE '\\'"];
  const binds: unknown[] = [`%${escapeLikeKeyword(keyword)}%`];
  if (cursor) {
    clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
    binds.push(cursor.c, cursor.c, cursor.i);
  }
  const rows = await env.DB.prepare(
    `SELECT * FROM posts WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(...binds, limit + 1)
    .all<PostRow>();
  const page = rows.results.slice(0, limit);
  const hasMore = rows.results.length > limit;
  const last = page[page.length - 1];
  return {
    posts: await attachMedia(env, page),
    nextCursor:
      hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
  };
}

/**
 * Year/month archive entries with counts, bucketed in the site timezone.
 * Visitors count public posts only; the admin counts private ones too.
 * Personal-site scale: timestamps are grouped in memory (no SQL tz math).
 */
export async function listArchiveMonths(
  env: Env,
  includePrivate = false,
  timeZone = "Asia/Shanghai",
): Promise<ArchiveMonth[]> {
  const rows = await env.DB.prepare(
    `SELECT created_at FROM posts WHERE deleted_at IS NULL${
      includePrivate ? "" : " AND visibility = 'public'"
    }`,
  ).all<{ created_at: number }>();
  return archiveMonthsFromTimestamps(
    rows.results.map((row) => row.created_at),
    timeZone,
  );
}

export interface PhotoWallItem {
  media: MediaRow;
  postId: string;
  postCreatedAt: number;
  /** Post body (Markdown) for the lightbox caption excerpt. */
  postContent: string;
  /** 'public' | 'private' — private items only reach the admin. */
  visibility: string;
}

/**
 * Photo wall (2026-12-29): every ready image of every visible post,
 * newest post first (pinned posts mix in by post time, never repeated),
 * each post's images in their own order. Visitors get public posts
 * only; the admin also gets private ones (marked with a lock in the
 * UI). Same visibility口径 as the feed/detail/media proxy — the wall
 * never widens access, it only lists what the viewer may already open.
 */
export async function listPhotos(
  env: Env,
  cursorValue: string | null | undefined,
  limit: number,
  includePrivate = false,
): Promise<{ photos: PhotoWallItem[]; nextCursor: string | null; total: number }> {
  const cursor = decodePhotoCursor(cursorValue);
  const clauses = ["m.status = 'ready'", "m.detached_at IS NULL", "p.deleted_at IS NULL"];
  const binds: unknown[] = [];
  if (!includePrivate) clauses.push("p.visibility = 'public'");
  if (cursor) {
    clauses.push(
      `(p.created_at < ? OR (p.created_at = ? AND p.id < ?)
        OR (p.created_at = ? AND p.id = ? AND (m.sort_order > ? OR (m.sort_order = ? AND m.id > ?))))`,
    );
    binds.push(cursor.c, cursor.c, cursor.p, cursor.c, cursor.p, cursor.s, cursor.s, cursor.i);
  }
  const where = clauses.join(" AND ");
  const [rows, countRow] = await Promise.all([
    env.DB.prepare(
      `SELECT m.*, p.created_at AS post_created_at, p.visibility AS post_visibility, p.content AS post_content
       FROM media m JOIN posts p ON p.id = m.post_id
       WHERE ${where}
       ORDER BY p.created_at DESC, p.id DESC, m.sort_order ASC, m.id ASC
       LIMIT ?`,
    )
      .bind(...binds, limit + 1)
      .all<MediaRow & { post_created_at: number; post_visibility: string; post_content: string }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM media m JOIN posts p ON p.id = m.post_id
       WHERE m.status = 'ready' AND m.detached_at IS NULL AND p.deleted_at IS NULL${
         includePrivate ? "" : " AND p.visibility = 'public'"
       }`,
    ).first<{ n: number }>(),
  ]);
  const page = rows.results.slice(0, limit);
  const hasMore = rows.results.length > limit;
  const last = page[page.length - 1];
  return {
    photos: page.map((row) => ({
      media: row,
      postId: row.post_id,
      postCreatedAt: row.post_created_at,
      postContent: row.post_content ?? "",
      visibility: row.post_visibility,
    })),
    nextCursor:
      hasMore && last
        ? encodePhotoCursor({
            c: last.post_created_at,
            p: last.post_id,
            s: last.sort_order,
            i: last.id,
          })
        : null,
    total: countRow?.n ?? 0,
  };
}

export async function getPost(
  env: Env,
  id: string,
  includePrivate = false,
): Promise<PostWithMedia | null> {
  const post = await env.DB.prepare(
    `SELECT * FROM posts WHERE id = ? AND deleted_at IS NULL${
      includePrivate ? "" : " AND visibility = 'public'"
    }`,
  )
    .bind(id)
    .first<PostRow>();
  if (!post) return null;
  const [withMedia] = await attachMedia(env, [post]);
  return withMedia;
}

/** Admin edit view: private posts included, soft-deleted still gone. */
export function getPostForAdmin(env: Env, id: string): Promise<PostWithMedia | null> {
  return getPost(env, id, true);
}

/**
 * Every visible post with its ready media, newest first, for the admin
 * data export. Two queries total (posts + one joined media scan grouped
 * in memory) — no pagination, no N+1; personal-site scale by design.
 */
export async function listAllPostsForExport(env: Env): Promise<PostWithMedia[]> {
  const [postRows, mediaRows] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM posts WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC",
    ).all<PostRow>(),
    env.DB.prepare(
      `SELECT m.* FROM media m JOIN posts p ON p.id = m.post_id
       WHERE m.status = 'ready' AND m.detached_at IS NULL AND p.deleted_at IS NULL
       ORDER BY m.sort_order ASC, m.created_at ASC`,
    ).all<MediaRow>(),
  ]);
  const byPost = new Map<string, MediaRow[]>();
  for (const row of mediaRows.results) {
    const list = byPost.get(row.post_id) ?? [];
    list.push(row);
    byPost.set(row.post_id, list);
  }
  return postRows.results.map((post) => ({ ...post, media: byPost.get(post.id) ?? [] }));
}

/**
 * On this day (21.7): posts from prior years on today's month/day in
 * the site timezone (backdated created_at counts). Each prior year is
 * one indexed created_at range, never a full scan; visitors get
 * public only, private same-day posts are admin-only and never leak
 * through presence or counts. Feb 29口径 lives in enhancements.ts.
 */
export async function listOnThisDay(
  env: Env,
  includePrivate = false,
  timeZone = "Asia/Shanghai",
  now = Date.now(),
  limit = 5,
): Promise<PostWithMedia[]> {
  let today;
  try {
    today = zonedDateParts(now, timeZone);
  } catch {
    today = zonedDateParts(now, "Asia/Shanghai");
    timeZone = "Asia/Shanghai";
  }
  const earliest = await env.DB.prepare(
    `SELECT MIN(created_at) AS min_at FROM posts WHERE deleted_at IS NULL${
      includePrivate ? "" : " AND visibility = 'public'"
    }`,
  ).first<{ min_at: number | null }>();
  if (!earliest?.min_at) return [];
  const firstYear = zonedDateParts(earliest.min_at, timeZone).year;
  const ranges: { start: number; end: number }[] = [];
  for (let year = today.year - 1; year >= Math.max(firstYear, 2000); year--) {
    for (const pair of onThisDayMonthDays(today, year)) {
      const range = zonedDayRange(year, pair.month, pair.day, timeZone);
      if (range) ranges.push(range);
    }
  }
  if (ranges.length === 0) return [];
  const clauses = ranges.map(() => "(created_at >= ? AND created_at < ?)").join(" OR ");
  const rows = await env.DB.prepare(
    `SELECT * FROM posts
     WHERE deleted_at IS NULL${includePrivate ? "" : " AND visibility = 'public'"}
       AND (${clauses})
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(...ranges.flatMap((r) => [r.start, r.end]), limit)
    .all<PostRow>();
  return attachMedia(env, rows.results);
}

/**
 * Finalize soft-deleted posts whose undo window has expired (21.4):
 * only now are their media marked deleting for the existing cleanup
 * compensation. Safe to call repeatedly / from maintenance.
 */
export async function finalizeExpiredDeletes(
  env: Env,
  now = Date.now(),
): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT id FROM posts
     WHERE deleted_at IS NOT NULL AND delete_undo_until IS NOT NULL
       AND delete_undo_until <= ? LIMIT 100`,
  )
    .bind(now)
    .all<{ id: string }>();
  for (const row of rows.results) {
    const media = await env.DB.prepare(
      "SELECT id FROM media WHERE post_id = ? AND status IN ('pending', 'ready', 'failed')",
    )
      .bind(row.id)
      .all<{ id: string }>();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE posts SET delete_undo_until = NULL, delete_prev_updated_at = NULL WHERE id = ?",
      ).bind(row.id),
      env.DB.prepare("DELETE FROM post_revisions WHERE post_id = ?").bind(row.id),
      ...media.results.map((m) =>
        env.DB.prepare(
          "UPDATE media SET status = 'deleting', updated_at = ? WHERE id = ?",
        ).bind(now, m.id),
      ),
    ]);
  }
  return rows.results.length;
}

export async function getSiteStats(env: Env): Promise<{
  postCount: number;
  imageCount: number;
  latestAt: number | null;
}> {
  const row = await env.DB.prepare(
    // Info-area statistics count public posts only, for visitors and
    // the admin alike (PRD v1.5 4.7), so private posts never leak
    // through counts or the latest-update time.
    `SELECT (SELECT COUNT(*) FROM posts WHERE deleted_at IS NULL AND visibility = 'public') AS posts,
            (SELECT COUNT(*) FROM media m JOIN posts p ON p.id = m.post_id
              WHERE m.status = 'ready' AND m.detached_at IS NULL AND p.deleted_at IS NULL AND p.visibility = 'public') AS images,
            (SELECT MAX(created_at) FROM posts WHERE deleted_at IS NULL AND visibility = 'public') AS latest`,
  ).first<{ posts: number; images: number; latest: number | null }>();
  return {
    postCount: row?.posts ?? 0,
    imageCount: row?.images ?? 0,
    latestAt: row?.latest ?? null,
  };
}

/** Public URLs for an image's two versions (legacy rows share one URL). */
export function mediaUrls(m: MediaRow): { thumbUrl: string; displayUrl: string; legacy: boolean } {
  const resolved = resolveVersions(m);
  // Version query: bumped (media.updated_at) when a post flips to
  // private, so previously shared/cached public URLs stop being the
  // canonical ones and the proxy check is what governs access.
  const v = m.updated_at ?? m.created_at;
  if (resolved.legacy) {
    return { thumbUrl: `/media/${m.id}?v=${v}`, displayUrl: `/media/${m.id}?v=${v}`, legacy: true };
  }
  return {
    thumbUrl: `/media/${m.id}/thumb?v=${v}`,
    displayUrl: `/media/${m.id}/display?v=${v}`,
    legacy: false,
  };
}

export function serializePost(post: PostWithMedia) {
  const media = post.media.map((m) => {
      const resolved = resolveVersions(m);
      const urls = mediaUrls(m);
      return {
        id: m.id,
        url: urls.displayUrl,
        thumb_url: urls.thumbUrl,
        display_url: urls.displayUrl,
        format: resolved.format,
        width: resolved.width,
        height: resolved.height,
        thumb_width: resolved.thumbWidth,
        thumb_height: resolved.thumbHeight,
        mime_type: m.mime_type,
        file_size: resolved.displaySize,
        display_size: resolved.displaySize,
        thumb_size: resolved.thumbSize,
        status: m.status,
        placeholder: m.placeholder ?? null,
        sort_order: m.sort_order,
    };
  });
  return {
    id: post.id,
    title: post.title,
    content: post.content,
    content_html: renderMarkdown(post.content),
    visibility: post.visibility ?? "public",
    pinned: post.pinned_at !== null && post.pinned_at !== undefined,
    pinned_at: post.pinned_at ?? null,
    mood: post.mood ?? null,
    city: post.city ?? null,
    embeds: extractEmbeds(post.content).map((e) => ({
      type: e.type,
      id: e.id,
      ...(e.page ? { page: e.page } : {}),
      url: e.url,
    })),
    created_at: post.created_at,
    updated_at: post.updated_at,
    url: `/post/${post.id}`,
    media,
    // API v1 alias (PRD v1.5 11.4); same objects as `media`.
    images: media,
  };
}

// ------------------------------------------------------- state transitions

/** Transition a media row's status with state-machine validation. */
export async function transitionMedia(
  env: Env,
  table: "media" | "pending_uploads",
  id: string,
  to: MediaStatus,
): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT status FROM ${table} WHERE id = ?`)
    .bind(id)
    .first<{ status: string }>();
  if (!row) return false;
  const from = (row.status || "ready") as MediaStatus;
  if (!canTransition(from, to)) return false;
  await env.DB.prepare(`UPDATE ${table} SET status = ?, updated_at = ? WHERE id = ?`)
    .bind(to, Date.now(), id)
    .run();
  return true;
}

// ------------------------------------------------------------ R2 cleanup

/**
 * Is an R2 key still referenced by live media, an unexpired staging upload,
 * or the current cover/avatar setting? Rows already deleting/deleted/failed
 * do not count as live references for their own cleanup.
 */
export async function isKeyReferenced(env: Env, r2Key: string): Promise<boolean> {
  const media = await env.DB.prepare(
    `SELECT id FROM media
     WHERE (r2_key = ? OR thumb_key = ? OR display_key = ?) AND status IN ('pending', 'ready')
     LIMIT 1`,
  )
    .bind(r2Key, r2Key, r2Key)
    .first<{ id: string }>();
  if (media) return true;
  const pending = await env.DB.prepare(
    `SELECT id FROM pending_uploads
     WHERE (r2_key = ? OR thumb_key = ? OR display_key = ?)
       AND status IN ('pending', 'ready') AND expires_at > ? LIMIT 1`,
  )
    .bind(r2Key, r2Key, r2Key, Date.now())
    .first<{ id: string }>();
  if (pending) return true;
  const settings = await getSettings(env);
  return settings.cover?.key === r2Key || settings.avatar?.key === r2Key;
}

/**
 * Delete an R2 object unless another record still references it (PRD 10.7
 * reference check); on delete failure record a retryable cleanup task.
 */
export async function deleteR2OrQueue(
  env: Env,
  r2Key: string,
  reason: string,
  mediaId?: string,
): Promise<boolean> {
  if (await isKeyReferenced(env, r2Key)) return true;
  try {
    await env.MEDIA.delete(r2Key);
    return true;
  } catch (error) {
    console.error("R2 delete failed, queued for cleanup", { r2Key, reason, error: String(error) });
    await env.DB.prepare(
      "INSERT INTO cleanup_tasks (r2_key, reason, attempts, created_at, media_id, last_error) VALUES (?, ?, 0, ?, ?, ?)",
    )
      .bind(r2Key, reason, Date.now(), mediaId ?? null, String(error))
      .run();
    return false;
  }
}

/**
 * Clean up every object an image owns (thumb + display, or legacy key).
 * Returns true when all objects are gone (or still referenced elsewhere).
 */
export async function deleteMediaObjects(
  env: Env,
  row: MediaVersionFields & { id?: string },
  reason: string,
): Promise<boolean> {
  let allOk = true;
  for (const key of mediaObjectKeys(row)) {
    if (!(await deleteR2OrQueue(env, key, reason, row.id))) allOk = false;
  }
  return allOk;
}

/**
 * Move attached media to deleting (hidden immediately via status filter);
 * actual R2 removal happens in runCleanup. Idempotent.
 */
export async function markMediaDeleting(env: Env, mediaIds: string[]): Promise<void> {
  const now = Date.now();
  for (const id of mediaIds) {
    await env.DB.prepare(
      "UPDATE media SET status = 'deleting', updated_at = ? WHERE id = ? AND status IN ('pending', 'ready', 'failed')",
    )
      .bind(now, id)
      .run();
  }
}

// ------------------------------------------------------------ statistics

export interface StorageStats extends StorageSummary {
  postCount: number;
  pendingUploads: number;
  pendingMedia: number;
  deletingMedia: number;
  failedMedia: number;
  cleanupTasks: number;
  coverBytes: number;
  avatarBytes: number;
}

/** Admin storage statistics from D1 metadata (PRD 10.8). */
export async function getStorageStats(env: Env): Promise<StorageStats> {
  const [mediaRows, posts, pending, cleanup, settings] = await Promise.all([
    env.DB.prepare(
      `SELECT r2_key, mime_type, file_size, thumb_key, display_key, format,
              width, height, thumb_width, thumb_height, display_size, thumb_size, status
       FROM media`,
    ).all<MediaRow>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM posts WHERE deleted_at IS NULL").first<{
      n: number;
    }>(),
    env.DB.prepare(
      "SELECT status, COUNT(*) AS n FROM pending_uploads GROUP BY status",
    ).all<{ status: string; n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM cleanup_tasks").first<{ n: number }>(),
    getSettings(env),
  ]);
  const readyRows = mediaRows.results.filter((r) => r.status === "ready");
  const summary = summarizeStorage(readyRows);
  const countBy = (status: string) =>
    mediaRows.results.filter((r) => r.status === status).length;
  const pendingCount = pending.results
    .filter((r) => r.status === "pending" || r.status === "ready")
    .reduce((sum, r) => sum + r.n, 0);
  const coverBytes = settings.cover?.size ?? 0;
  const avatarBytes = settings.avatar?.size ?? 0;
  return {
    ...summary,
    totalBytes: summary.totalBytes + coverBytes + avatarBytes,
    postCount: posts?.n ?? 0,
    pendingUploads: pendingCount,
    pendingMedia: pendingCount + countBy("pending"),
    deletingMedia: countBy("deleting"),
    failedMedia: countBy("failed"),
    cleanupTasks: cleanup?.n ?? 0,
    coverBytes,
    avatarBytes,
  };
}

// ------------------------------------------------------------ maintenance

const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const CLEANUP_MAX_ATTEMPTS = 20;

/** Referenced keys across live media, staging uploads and site settings. */
async function referencedKeys(env: Env, now: number): Promise<Set<string>> {
  const referenced = new Set<string>();
  const mediaRows = await env.DB.prepare(
    "SELECT r2_key, thumb_key, display_key FROM media WHERE status IN ('pending', 'ready')",
  ).all<{ r2_key: string; thumb_key: string | null; display_key: string | null }>();
  for (const row of mediaRows.results) {
    referenced.add(row.r2_key);
    if (row.thumb_key) referenced.add(row.thumb_key);
    if (row.display_key) referenced.add(row.display_key);
  }
  const pendingRows = await env.DB.prepare(
    "SELECT r2_key, thumb_key, display_key FROM pending_uploads WHERE status IN ('pending', 'ready') AND expires_at > ?",
  )
    .bind(now)
    .all<{ r2_key: string; thumb_key: string | null; display_key: string | null }>();
  for (const row of pendingRows.results) {
    referenced.add(row.r2_key);
    if (row.thumb_key) referenced.add(row.thumb_key);
    if (row.display_key) referenced.add(row.display_key);
  }
  const settings = await getSettings(env);
  if (settings.cover) referenced.add(settings.cover.key);
  if (settings.avatar) referenced.add(settings.avatar.key);
  return referenced;
}

/**
 * Orphan patrol (PRD 10.7): scan moments/ and site/ namespaces and delete
 * objects nothing references and older than the grace period (in-flight
 * uploads are never touched).
 */
async function patrolOrphans(env: Env, now: number): Promise<number> {
  const referenced = await referencedKeys(env, now);
  let removed = 0;
  for (const prefix of ["moments/", "site/"]) {
    let cursor: string | undefined;
    let scanned = 0;
    do {
      const page = await env.MEDIA.list({ prefix, cursor, limit: 1000 });
      for (const object of page.objects) {
        scanned++;
        if (referenced.has(object.key)) continue;
        if (object.uploaded.getTime() > now - ORPHAN_GRACE_MS) continue;
        if (removed >= 100) break;
        if (await deleteR2OrQueue(env, object.key, "orphan patrol")) removed++;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor && scanned < 5000 && removed < 100);
  }
  return removed;
}

/**
 * One-time sweep of the removed background-image feature (2026-12-29):
 * delete the legacy background_media / appearance_veil|panel|blur
 * setting keys and, when the stored background object is under
 * site/background/ and nothing else references it (cover/avatar keys
 * and live media are checked via deleteR2OrQueue's reference check),
 * remove that R2 object (queued for retry on failure). Idempotent:
 * once the keys are gone this is a no-op. The orphan patrol would
 * also catch the object, this just does it promptly and by name.
 */
async function sweepLegacyBackground(env: Env): Promise<number> {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM site_settings WHERE key IN ('background_media', 'appearance_veil', 'appearance_panel', 'appearance_blur')",
  ).all<{ key: string; value: string }>();
  if (rows.results.length === 0) return 0;
  let backgroundKey: string | null = null;
  const raw = rows.results.find((r) => r.key === "background_media")?.value;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<SiteAsset>;
      if (typeof parsed.key === "string" && parsed.key.startsWith("site/background/")) {
        backgroundKey = parsed.key;
      }
    } catch {
      // Unparseable legacy value: just drop the keys below.
    }
  }
  for (const row of rows.results) {
    await setSetting(env, row.key, null);
  }
  if (backgroundKey) {
    const settings = await getSettings(env);
    if (settings.cover?.key !== backgroundKey && settings.avatar?.key !== backgroundKey) {
      await deleteR2OrQueue(env, backgroundKey, "background image feature removed");
    }
  }
  return rows.results.length;
}

/**
 * Maintenance pass (PRD 10.7/15): expired sessions, expired staging media,
 * deleting/failed media cleanup with retry, queued R2 deletions with
 * attempt cap, and the orphan patrol. Never touches published ready images.
 */
export async function runCleanup(env: Env): Promise<{
  sessions: number;
  pendingUploads: number;
  mediaCleaned: number;
  mediaFailed: number;
  cleanupTasks: number;
  cleanupRemaining: number;
  orphansRemoved: number;
  legacyBackgroundKeysRemoved: number;
  deletesFinalized: number;
}> {
  const now = Date.now();
  const deletesFinalized = await finalizeExpiredDeletes(env, now).catch((error) => {
    console.error("Finalize expired deletes failed", { error: String(error) });
    return 0;
  });
  const legacyBackgroundKeysRemoved = await sweepLegacyBackground(env).catch(
    (error) => {
      console.error("Legacy background sweep failed", { error: String(error) });
      return 0;
    },
  );
  const sessions = await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?")
    .bind(now)
    .run();
  await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?")
    .bind(now - 24 * 60 * 60 * 1000)
    .run();

  // Expired staging uploads: pending/ready past retention -> deleting -> gone.
  const stale = await env.DB.prepare(
    "SELECT * FROM pending_uploads WHERE expires_at <= ? AND status IN ('pending', 'ready') LIMIT 100",
  )
    .bind(now)
    .all<PendingUploadRow>();
  let pendingRemoved = 0;
  for (const row of stale.results) {
    await transitionMedia(env, "pending_uploads", row.id, "deleting");
    const ok = await deleteMediaObjects(env, row, "expired pending upload");
    if (ok) {
      await env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id).run();
      pendingRemoved++;
    } else {
      await transitionMedia(env, "pending_uploads", row.id, "failed");
    }
  }
  // Retry failed staging cleanups.
  const failedPending = await env.DB.prepare(
    "SELECT * FROM pending_uploads WHERE status IN ('deleting', 'failed') LIMIT 100",
  ).all<PendingUploadRow>();
  for (const row of failedPending.results) {
    await transitionMedia(env, "pending_uploads", row.id, "deleting");
    if (await deleteMediaObjects(env, row, "pending cleanup retry")) {
      await env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id).run();
      pendingRemoved++;
    } else {
      await transitionMedia(env, "pending_uploads", row.id, "failed");
    }
  }

  // Attached media in deleting/failed: remove objects, then tombstone.
  const deleting = await env.DB.prepare(
    "SELECT * FROM media WHERE status IN ('deleting', 'failed') LIMIT 100",
  ).all<MediaRow>();
  let mediaCleaned = 0;
  let mediaFailed = 0;
  for (const row of deleting.results) {
    await transitionMedia(env, "media", row.id, "deleting");
    if (await deleteMediaObjects(env, row, "media cleanup")) {
      await transitionMedia(env, "media", row.id, "deleted");
      mediaCleaned++;
    } else {
      await transitionMedia(env, "media", row.id, "failed");
      mediaFailed++;
    }
  }

  const tasks = await env.DB.prepare(
    `SELECT id, r2_key, attempts, last_attempt_at FROM cleanup_tasks
     WHERE attempts < ? ORDER BY created_at ASC LIMIT 100`,
  )
    .bind(CLEANUP_MAX_ATTEMPTS)
    .all<{ id: number; r2_key: string; attempts: number; last_attempt_at: number | null }>();
  let tasksDone = 0;
  for (const task of tasks.results) {
    if (task.last_attempt_at) {
      const backoff = Math.min(24, 2 ** Math.min(task.attempts, 5)) * 60 * 60 * 1000;
      if (now - task.last_attempt_at < backoff) continue;
    }
    if (await isKeyReferenced(env, task.r2_key)) {
      await env.DB.prepare("DELETE FROM cleanup_tasks WHERE id = ?").bind(task.id).run();
      tasksDone++;
      continue;
    }
    try {
      await env.MEDIA.delete(task.r2_key);
      await env.DB.prepare("DELETE FROM cleanup_tasks WHERE id = ?").bind(task.id).run();
      tasksDone++;
    } catch (error) {
      await env.DB.prepare(
        "UPDATE cleanup_tasks SET attempts = attempts + 1, last_attempt_at = ?, last_error = ? WHERE id = ?",
      )
        .bind(now, String(error), task.id)
        .run();
    }
  }

  let orphansRemoved = 0;
  try {
    orphansRemoved = await patrolOrphans(env, now);
  } catch (error) {
    console.error("Orphan patrol failed", { error: String(error) });
  }

  const remaining = await env.DB.prepare("SELECT COUNT(*) AS n FROM cleanup_tasks").first<{
    n: number;
  }>();

  return {
    sessions: sessions.meta.changes ?? 0,
    pendingUploads: pendingRemoved,
    mediaCleaned,
    mediaFailed,
    cleanupTasks: tasksDone,
    cleanupRemaining: remaining?.n ?? 0,
    orphansRemoved,
    legacyBackgroundKeysRemoved,
    deletesFinalized,
  };
}

// ------------------------------------------------- edit history (21.16)

export interface PostRevision {
  id: string;
  post_id: string;
  snapshot: PostSnapshot;
  created_at: number;
}

export function snapshotOf(post: PostWithMedia): PostSnapshot {
  return {
    title: post.title,
    content: post.content,
    created_at: post.created_at,
    visibility: post.visibility ?? "public",
    pinned_at: post.pinned_at ?? null,
    mood: post.mood ?? null,
    city: post.city ?? null,
    media_ids: post.media.map((m) => m.id),
  };
}

/** INSERT statement for a revision; caller batches it with the edit. */
export function revisionInsert(env: Env, id: string, post: PostWithMedia, now: number) {
  return env.DB.prepare(
    "INSERT INTO post_revisions (id, post_id, snapshot, created_at) VALUES (?, ?, ?, ?)",
  ).bind(id, post.id, JSON.stringify(snapshotOf(post)), now);
}

export async function listRevisions(env: Env, postId: string): Promise<PostRevision[]> {
  const rows = await env.DB.prepare(
    "SELECT id, post_id, snapshot, created_at FROM post_revisions WHERE post_id = ? ORDER BY created_at DESC, id DESC",
  )
    .bind(postId)
    .all<{ id: string; post_id: string; snapshot: string; created_at: number }>();
  return rows.results.flatMap((row) => {
    const snapshot = parseSnapshot(row.snapshot);
    return snapshot ? [{ ...row, snapshot }] : [];
  });
}

export async function getRevision(
  env: Env,
  postId: string,
  revisionId: string,
): Promise<PostRevision | null> {
  const row = await env.DB.prepare(
    "SELECT id, post_id, snapshot, created_at FROM post_revisions WHERE id = ? AND post_id = ?",
  )
    .bind(revisionId, postId)
    .first<{ id: string; post_id: string; snapshot: string; created_at: number }>();
  if (!row) return null;
  const snapshot = parseSnapshot(row.snapshot);
  return snapshot ? { ...row, snapshot } : null;
}

/** Media ids referenced by any retained revision of a post. */
export async function revisionMediaIds(env: Env, postId: string): Promise<Set<string>> {
  const revisions = await listRevisions(env, postId);
  const ids = new Set<string>();
  for (const revision of revisions) {
    for (const id of revision.snapshot.media_ids) ids.add(id);
  }
  return ids;
}

/**
 * After revisions change (prune / physical delete): detached media no
 * longer referenced by any retained revision enters the normal
 * deleting cleanup; still-referenced media is untouched.
 */
export async function reconcileDetachedMedia(env: Env, postId: string): Promise<void> {
  const referenced = await revisionMediaIds(env, postId);
  const detached = await env.DB.prepare(
    "SELECT id FROM media WHERE post_id = ? AND detached_at IS NOT NULL AND status = 'ready'",
  )
    .bind(postId)
    .all<{ id: string }>();
  const now = Date.now();
  const orphaned = detached.results.filter((row) => !referenced.has(row.id));
  if (orphaned.length === 0) return;
  await env.DB.batch(
    orphaned.map((row) =>
      env.DB.prepare(
        "UPDATE media SET status = 'deleting', updated_at = ? WHERE id = ? AND status = 'ready'",
      ).bind(now, row.id),
    ),
  );
}

/** Keep only the newest MAX_REVISIONS_PER_POST revisions of a post. */
export async function pruneRevisions(env: Env, postId: string): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM post_revisions WHERE post_id = ? AND id NOT IN (
       SELECT id FROM post_revisions WHERE post_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?
     )`,
  )
    .bind(postId, postId, MAX_REVISIONS_PER_POST)
    .run();
  await reconcileDetachedMedia(env, postId);
}

// ------------------------------------------------- year review (21.15)

export interface YearFeaturedPhoto {
  media: MediaRow;
  postId: string;
  postCreatedAt: number;
  visibility: string;
  pinned: boolean;
}

export interface YearReviewData {
  years: number[];
  review: YearReview | null;
  featured: YearFeaturedPhoto[];
}

/**
 * Year-in-review data. Visibility is decided by the caller exactly
 * like the feed: visitors aggregate public posts only (private posts
 * contribute neither counts nor photos nor even the year list),
 * the admin includes private and the page says so.
 */
export async function getYearReview(
  env: Env,
  includePrivate: boolean,
  timeZone: string,
  requestedYear: number | null,
): Promise<YearReviewData> {
  const visibilityClause = includePrivate ? "" : " AND visibility = 'public'";
  const postRows = await env.DB.prepare(
    `SELECT id, created_at, pinned_at, visibility FROM posts
     WHERE deleted_at IS NULL${visibilityClause}
     ORDER BY created_at DESC, id DESC`,
  ).all<{ id: string; created_at: number; pinned_at: number | null; visibility: string }>();
  const byYear = new Map<number, typeof postRows.results>();
  for (const post of postRows.results) {
    let year: number;
    try {
      year = zonedDateParts(post.created_at, timeZone).year;
    } catch {
      year = zonedDateParts(post.created_at, "Asia/Shanghai").year;
    }
    const list = byYear.get(year) ?? [];
    list.push(post);
    byYear.set(year, list);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);
  const year = requestedYear !== null && byYear.has(requestedYear)
    ? requestedYear
    : (years[0] ?? null);
  if (year === null) return { years, review: null, featured: [] };
  const posts = byYear.get(year) ?? [];
  const postIds = new Set(posts.map((p) => p.id));
  const mediaRows = posts.length
    ? await env.DB.prepare(
        `SELECT m.*, p.created_at AS post_created_at, p.visibility AS post_visibility,
                p.pinned_at AS post_pinned_at
         FROM media m JOIN posts p ON p.id = m.post_id
         WHERE m.status = 'ready' AND m.detached_at IS NULL AND p.deleted_at IS NULL
           AND p.id IN (${posts.map(() => "?").join(",")})
         ORDER BY p.created_at DESC, p.id DESC, m.sort_order ASC, m.id ASC`,
      )
        .bind(...posts.map((p) => p.id))
        .all<MediaRow & { post_created_at: number; post_visibility: string; post_pinned_at: number | null }>()
    : { results: [] as (MediaRow & { post_created_at: number; post_visibility: string; post_pinned_at: number | null })[] };
  const imageCountByPost = new Map<string, number>();
  const photos: YearFeaturedPhoto[] = [];
  for (const row of mediaRows.results) {
    if (!postIds.has(row.post_id)) continue;
    imageCountByPost.set(row.post_id, (imageCountByPost.get(row.post_id) ?? 0) + 1);
    photos.push({
      media: row,
      postId: row.post_id,
      postCreatedAt: row.post_created_at,
      visibility: row.post_visibility,
      pinned: row.post_pinned_at !== null,
    });
  }
  const facts = posts.map((post) => {
    let month: number;
    try {
      month = zonedDateParts(post.created_at, timeZone).month;
    } catch {
      month = zonedDateParts(post.created_at, "Asia/Shanghai").month;
    }
    return { month, imageCount: imageCountByPost.get(post.id) ?? 0 };
  });
  // Pinned first (newest post first within), then even time spread.
  const ordered = [
    ...photos.filter((p) => p.pinned),
    ...photos.filter((p) => !p.pinned),
  ];
  return { years, review: summarizeYear(year, facts), featured: pickFeatured(ordered, 12) };
}

// ------------------------------------------- legacy optimisation (21.3)

export interface OptimizeCandidate {
  id: string;
  post_id: string;
  visibility: string;
  format: string | null;
  legacy: boolean;
  current_bytes: number;
  estimated_bytes: number;
}

/** Ready attached media of live posts that is legacy or JPEG (21.3). */
export async function listOptimizeCandidates(env: Env): Promise<OptimizeCandidate[]> {
  const rows = await env.DB.prepare(
    `SELECT m.*, p.visibility AS post_visibility FROM media m
     JOIN posts p ON p.id = m.post_id
     WHERE m.status = 'ready' AND m.detached_at IS NULL AND p.deleted_at IS NULL
     ORDER BY m.created_at ASC, m.id ASC`,
  ).all<MediaRow & { post_visibility: string }>();
  return rows.results.filter(isOptimizable).map((row) => ({
    id: row.id,
    post_id: row.post_id,
    visibility: row.post_visibility,
    format: row.format,
    legacy: !row.thumb_key || !row.display_key,
    current_bytes:
      !row.thumb_key || !row.display_key
        ? row.file_size
        : (row.display_size ?? row.file_size) + (row.thumb_size ?? 0),
    estimated_bytes: Math.round(
      (!row.thumb_key || !row.display_key
        ? row.file_size
        : (row.display_size ?? row.file_size) + (row.thumb_size ?? 0)) *
        (!row.thumb_key || !row.display_key ? 0.45 : 0.7),
    ),
  }));
}
