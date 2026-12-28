import {
  mediaObjectKeys,
  resolveVersions,
  summarizeStorage,
  type StorageSummary,
} from "../lib/images";
import { renderMarkdown } from "../lib/markdown";
import { decodeCursor, encodeCursor } from "../lib/util";
import type { Env, MediaRow, PostRow, SiteSettings } from "../types";

export async function getSettings(env: Env): Promise<SiteSettings> {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM site_settings WHERE key IN ('site_name', 'site_description')",
  ).all<{ key: string; value: string }>();
  const map = new Map(rows.results.map((r) => [r.key, r.value]));
  return {
    site_name: map.get("site_name") || "Tiny Moments",
    site_description: map.get("site_description") || "",
  };
}

export interface PostWithMedia extends PostRow {
  media: MediaRow[];
}

export async function attachMedia(env: Env, posts: PostRow[]): Promise<PostWithMedia[]> {
  if (posts.length === 0) return [];
  const placeholders = posts.map(() => "?").join(",");
  const rows = await env.DB.prepare(
    `SELECT * FROM media WHERE post_id IN (${placeholders}) ORDER BY sort_order ASC, created_at ASC`,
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

export async function listPosts(
  env: Env,
  cursorValue: string | null | undefined,
  limit: number,
): Promise<{ posts: PostWithMedia[]; nextCursor: string | null }> {
  const cursor = decodeCursor(cursorValue);
  const query = cursor
    ? env.DB.prepare(
        `SELECT * FROM posts
         WHERE created_at < ? OR (created_at = ? AND id < ?)
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      ).bind(cursor.c, cursor.c, cursor.i, limit + 1)
    : env.DB.prepare("SELECT * FROM posts ORDER BY created_at DESC, id DESC LIMIT ?").bind(limit + 1);
  const rows = await query.all<PostRow>();
  const page = rows.results.slice(0, limit);
  const hasMore = rows.results.length > limit;
  const last = page[page.length - 1];
  return {
    posts: await attachMedia(env, page),
    nextCursor: hasMore && last ? encodeCursor({ c: last.created_at, i: last.id }) : null,
  };
}

export async function getPost(env: Env, id: string): Promise<PostWithMedia | null> {
  const post = await env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  if (!post) return null;
  const [withMedia] = await attachMedia(env, [post]);
  return withMedia;
}

/** Public URLs for an image's two versions (legacy rows share one URL). */
export function mediaUrls(m: MediaRow): { thumbUrl: string; displayUrl: string; legacy: boolean } {
  const resolved = resolveVersions(m);
  if (resolved.legacy) {
    return { thumbUrl: `/media/${m.id}`, displayUrl: `/media/${m.id}`, legacy: true };
  }
  return {
    thumbUrl: `/media/${m.id}/thumb`,
    displayUrl: `/media/${m.id}/display`,
    legacy: false,
  };
}

export function serializePost(post: PostWithMedia) {
  return {
    id: post.id,
    title: post.title,
    content: post.content,
    content_html: renderMarkdown(post.content),
    created_at: post.created_at,
    updated_at: post.updated_at,
    url: `/post/${post.id}`,
    media: post.media.map((m) => {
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
        sort_order: m.sort_order,
      };
    }),
  };
}

// ------------------------------------------------------------ R2 cleanup

/** Is an R2 key still referenced by any media row or live pending upload? */
export async function isKeyReferenced(env: Env, r2Key: string): Promise<boolean> {
  const media = await env.DB.prepare(
    "SELECT id FROM media WHERE r2_key = ? OR thumb_key = ? OR display_key = ? LIMIT 1",
  )
    .bind(r2Key, r2Key, r2Key)
    .first<{ id: string }>();
  if (media) return true;
  const pending = await env.DB.prepare(
    `SELECT id FROM pending_uploads
     WHERE (r2_key = ? OR thumb_key = ? OR display_key = ?) AND expires_at > ? LIMIT 1`,
  )
    .bind(r2Key, r2Key, r2Key, Date.now())
    .first<{ id: string }>();
  return pending !== null;
}

/**
 * Delete an R2 object unless another record still references it (PRD 10.7
 * reference check); on delete failure record a retryable cleanup task.
 */
export async function deleteR2OrQueue(env: Env, r2Key: string, reason: string): Promise<boolean> {
  if (await isKeyReferenced(env, r2Key)) return true;
  try {
    await env.MEDIA.delete(r2Key);
    return true;
  } catch (error) {
    console.error("R2 delete failed, queued for cleanup", { r2Key, reason, error: String(error) });
    await env.DB.prepare(
      "INSERT INTO cleanup_tasks (r2_key, reason, attempts, created_at) VALUES (?, ?, 0, ?)",
    )
      .bind(r2Key, reason, Date.now())
      .run();
    return false;
  }
}

/** Delete every object an image owns (thumb + display, or the legacy key). */
export async function deleteMediaObjects(
  env: Env,
  row: MediaRow,
  reason: string,
): Promise<void> {
  for (const key of mediaObjectKeys(row)) {
    await deleteR2OrQueue(env, key, reason);
  }
}

// ------------------------------------------------------------ statistics

export interface StorageStats extends StorageSummary {
  postCount: number;
  pendingUploads: number;
  cleanupTasks: number;
}

/** Admin storage statistics from D1 metadata (PRD 10.8). */
export async function getStorageStats(env: Env): Promise<StorageStats> {
  const [mediaRows, posts, pending, cleanup] = await Promise.all([
    env.DB.prepare(
      `SELECT r2_key, mime_type, file_size, thumb_key, display_key, format,
              width, height, thumb_width, thumb_height, display_size, thumb_size
       FROM media`,
    ).all<MediaRow>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM posts").first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM pending_uploads").first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM cleanup_tasks").first<{ n: number }>(),
  ]);
  return {
    ...summarizeStorage(mediaRows.results),
    postCount: posts?.n ?? 0,
    pendingUploads: pending?.n ?? 0,
    cleanupTasks: cleanup?.n ?? 0,
  };
}

// ------------------------------------------------------------ maintenance

const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const CLEANUP_MAX_ATTEMPTS = 20;

/**
 * Orphan patrol (PRD 10.7): list the moments/ namespace and delete objects
 * that no media row or live pending upload references and that are older
 * than the grace period (so in-flight uploads are never touched).
 */
async function patrolOrphans(env: Env, now: number): Promise<number> {
  const referenced = new Set<string>();
  const mediaRows = await env.DB.prepare(
    "SELECT r2_key, thumb_key, display_key FROM media",
  ).all<{ r2_key: string; thumb_key: string | null; display_key: string | null }>();
  for (const row of mediaRows.results) {
    referenced.add(row.r2_key);
    if (row.thumb_key) referenced.add(row.thumb_key);
    if (row.display_key) referenced.add(row.display_key);
  }
  const pendingRows = await env.DB.prepare(
    "SELECT r2_key, thumb_key, display_key FROM pending_uploads WHERE expires_at > ?",
  )
    .bind(now)
    .all<{ r2_key: string; thumb_key: string | null; display_key: string | null }>();
  for (const row of pendingRows.results) {
    referenced.add(row.r2_key);
    if (row.thumb_key) referenced.add(row.thumb_key);
    if (row.display_key) referenced.add(row.display_key);
  }

  let removed = 0;
  let cursor: string | undefined;
  let scanned = 0;
  do {
    const page = await env.MEDIA.list({ prefix: "moments/", cursor, limit: 1000 });
    for (const object of page.objects) {
      scanned++;
      if (referenced.has(object.key)) continue;
      if (object.uploaded.getTime() > now - ORPHAN_GRACE_MS) continue;
      if (removed >= 100) break;
      if (await deleteR2OrQueue(env, object.key, "orphan patrol")) removed++;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && scanned < 5000 && removed < 100);
  return removed;
}

/**
 * Maintenance pass (PRD 10.7/15): expired sessions, stale pending uploads
 * (never attached to a post — both objects), queued R2 deletions with
 * attempt cap, and the orphan patrol. Runs from the daily cron trigger and
 * can be invoked by the admin API. Never touches published images.
 */
export async function runCleanup(env: Env): Promise<{
  sessions: number;
  pendingUploads: number;
  cleanupTasks: number;
  cleanupRemaining: number;
  orphansRemoved: number;
}> {
  const now = Date.now();
  const sessions = await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?")
    .bind(now)
    .run();
  await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?")
    .bind(now - 24 * 60 * 60 * 1000)
    .run();

  const stale = await env.DB.prepare(
    "SELECT * FROM pending_uploads WHERE expires_at <= ? LIMIT 100",
  )
    .bind(now)
    .all<MediaRow & { expires_at: number }>();
  let pendingRemoved = 0;
  for (const row of stale.results) {
    // Delete the registration first so the reference check does not treat
    // the expired pending row itself as a live reference.
    await env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id).run();
    for (const key of mediaObjectKeys(row)) {
      await deleteR2OrQueue(env, key, "expired pending upload");
    }
    pendingRemoved++;
  }

  const tasks = await env.DB.prepare(
    `SELECT id, r2_key, attempts, last_attempt_at FROM cleanup_tasks
     WHERE attempts < ? ORDER BY created_at ASC LIMIT 100`,
  )
    .bind(CLEANUP_MAX_ATTEMPTS)
    .all<{ id: number; r2_key: string; attempts: number; last_attempt_at: number | null }>();
  let tasksDone = 0;
  for (const task of tasks.results) {
    // Exponential-ish backoff between retries (1h, 2h, 4h … capped at 24h).
    if (task.last_attempt_at) {
      const backoff = Math.min(24, 2 ** Math.min(task.attempts, 5)) * 60 * 60 * 1000;
      if (now - task.last_attempt_at < backoff) continue;
    }
    if (await isKeyReferenced(env, task.r2_key)) {
      // Referenced again — the queued deletion must not happen.
      await env.DB.prepare("DELETE FROM cleanup_tasks WHERE id = ?").bind(task.id).run();
      tasksDone++;
      continue;
    }
    try {
      await env.MEDIA.delete(task.r2_key);
      await env.DB.prepare("DELETE FROM cleanup_tasks WHERE id = ?").bind(task.id).run();
      tasksDone++;
    } catch {
      await env.DB.prepare(
        "UPDATE cleanup_tasks SET attempts = attempts + 1, last_attempt_at = ? WHERE id = ?",
      )
        .bind(now, task.id)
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
    cleanupTasks: tasksDone,
    cleanupRemaining: remaining?.n ?? 0,
    orphansRemoved,
  };
}
