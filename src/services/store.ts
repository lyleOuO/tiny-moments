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

export function serializePost(post: PostWithMedia) {
  return {
    id: post.id,
    title: post.title,
    content: post.content,
    content_html: renderMarkdown(post.content),
    created_at: post.created_at,
    updated_at: post.updated_at,
    url: `/post/${post.id}`,
    media: post.media.map((m) => ({
      id: m.id,
      url: `/media/${m.id}`,
      mime_type: m.mime_type,
      file_size: m.file_size,
      sort_order: m.sort_order,
    })),
  };
}

/** Delete an R2 object; on failure record a retryable cleanup task. */
export async function deleteR2OrQueue(env: Env, r2Key: string, reason: string): Promise<boolean> {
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

/**
 * Maintenance pass (PRD sections 5.4/5.5/14): expired sessions, stale
 * pending uploads (never attached to a post), and queued R2 deletions.
 * Runs from the daily cron trigger and can be invoked by the admin API.
 */
export async function runCleanup(env: Env): Promise<{
  sessions: number;
  pendingUploads: number;
  cleanupTasks: number;
  cleanupRemaining: number;
}> {
  const now = Date.now();
  const sessions = await env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ?")
    .bind(now)
    .run();
  await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at <= ?")
    .bind(now - 24 * 60 * 60 * 1000)
    .run();

  const stale = await env.DB.prepare(
    "SELECT id, r2_key FROM pending_uploads WHERE expires_at <= ? LIMIT 100",
  )
    .bind(now)
    .all<{ id: string; r2_key: string }>();
  let pendingRemoved = 0;
  for (const row of stale.results) {
    if (await deleteR2OrQueue(env, row.r2_key, "expired pending upload")) {
      await env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id).run();
      pendingRemoved++;
    } else {
      // Keep the row but push expiry out so the queued task owns the retry.
      await env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id).run();
    }
  }

  const tasks = await env.DB.prepare(
    "SELECT id, r2_key FROM cleanup_tasks ORDER BY created_at ASC LIMIT 100",
  ).all<{ id: number; r2_key: string }>();
  let tasksDone = 0;
  for (const task of tasks.results) {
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
  const remaining = await env.DB.prepare("SELECT COUNT(*) AS n FROM cleanup_tasks").first<{
    n: number;
  }>();

  return {
    sessions: sessions.meta.changes ?? 0,
    pendingUploads: pendingRemoved,
    cleanupTasks: tasksDone,
    cleanupRemaining: remaining?.n ?? 0,
  };
}
