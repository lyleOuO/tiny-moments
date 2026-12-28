import { Hono } from "hono";
import { fail, ok, type AppContext } from "../lib/http";
import { dualVersionKey, validateDualImage } from "../lib/images";
import { renderMarkdown } from "../lib/markdown";
import { decodeCursor, newId, newSessionToken, sha256Hex, timingSafeEqual } from "../lib/util";
import {
  clearedSessionCookie,
  csrfGuard,
  readCookie,
  requireAdminApi,
  sessionCookie,
} from "../middleware/auth";
import {
  deleteMediaObjects,
  deleteR2OrQueue,
  getPost,
  getSettings,
  getStorageStats,
  listPosts,
  runCleanup,
  serializePost,
} from "../services/store";
import {
  MAX_CONTENT_LENGTH,
  MAX_IMAGES_PER_POST,
  MAX_TITLE_LENGTH,
  SESSION_COOKIE,
  maxDisplayBytes,
  maxThumbBytes,
  sessionTtlMs,
  type Env,
  type MediaRow,
  type PendingUploadRow,
} from "../types";

export const api = new Hono<{ Bindings: Env }>();
api.use("*", csrfGuard);

async function readJson(c: AppContext): Promise<Record<string, unknown> | null> {
  try {
    const body = (await c.req.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface MediaRef {
  type: "existing" | "pending";
  id: string;
}

function parseMediaRefs(value: unknown): MediaRef[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_IMAGES_PER_POST) return null;
  const refs: MediaRef[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { type, id } = item as { type?: unknown; id?: unknown };
    if ((type !== "existing" && type !== "pending") || typeof id !== "string" || !id) return null;
    const key = `${type}:${id}`;
    if (seen.has(key)) return null;
    seen.add(key);
    refs.push({ type, id });
  }
  return refs;
}

function validatePostInput(body: Record<string, unknown> | null): {
  title: string | null;
  content: string;
  media: MediaRef[];
} | { error: string } {
  if (!body) return { error: "请求内容不是有效的 JSON。" };
  const titleRaw = body.title;
  const contentRaw = body.content;
  if (titleRaw !== undefined && titleRaw !== null && typeof titleRaw !== "string") {
    return { error: "标题格式不正确。" };
  }
  if (typeof contentRaw !== "string") return { error: "正文格式不正确。" };
  const title = typeof titleRaw === "string" && titleRaw.trim() ? titleRaw.trim() : null;
  const content = contentRaw.trim();
  if (title && title.length > MAX_TITLE_LENGTH) return { error: `标题不能超过 ${MAX_TITLE_LENGTH} 字。` };
  if (content.length > MAX_CONTENT_LENGTH) return { error: `正文不能超过 ${MAX_CONTENT_LENGTH} 字。` };
  const media = parseMediaRefs(body.media);
  if (!media) return { error: `图片列表不正确，或超过了每篇 ${MAX_IMAGES_PER_POST} 张的上限。` };
  if (!content && media.length === 0) return { error: "正文和图片不能同时为空。" };
  return { title, content, media };
}

async function loadPending(
  env: Env,
  refs: MediaRef[],
): Promise<Map<string, PendingUploadRow> | null> {
  const ids = refs.filter((r) => r.type === "pending").map((r) => r.id);
  const map = new Map<string, PendingUploadRow>();
  if (ids.length === 0) return map;
  const rows = await env.DB.prepare(
    `SELECT * FROM pending_uploads WHERE id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .all<PendingUploadRow>();
  for (const row of rows.results) map.set(row.id, row);
  const now = Date.now();
  for (const id of ids) {
    const row = map.get(id);
    if (!row || row.expires_at <= now) return null;
  }
  return map;
}

/**
 * Build the media INSERT for a staged dual-version upload (PRD 10.2/11).
 * Objects already live at their final moments/YYYY/MM/{image_id}/ paths, so
 * publishing only writes D1 rows — no object move, no extra failure surface.
 * The display version is mirrored into r2_key/mime_type/file_size to keep
 * the original NOT NULL columns satisfied.
 */
function pendingMediaInsert(
  env: Env,
  postId: string,
  pending: PendingUploadRow,
  sortOrder: number,
  now: number,
) {
  return env.DB.prepare(
    `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at,
                        thumb_key, display_key, format, width, height,
                        thumb_width, thumb_height, display_size, thumb_size)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    pending.id,
    postId,
    pending.display_key ?? pending.r2_key,
    pending.mime_type,
    pending.display_size ?? pending.file_size,
    sortOrder,
    now,
    pending.thumb_key,
    pending.display_key,
    pending.format,
    pending.width,
    pending.height,
    pending.thumb_width,
    pending.thumb_height,
    pending.display_size,
    pending.thumb_size,
  );
}

// ---------------------------------------------------------------- auth

api.post("/auth/login", async (c) => {
  const body = await readJson(c);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!password) return fail(c, 400, "invalid_input", "请输入密码。");
  if (!c.env.ADMIN_PASSWORD) {
    return fail(c, 503, "not_configured", "管理员密码尚未配置（ADMIN_PASSWORD Secret）。");
  }

  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const ipHash = await sha256Hex(ip);
  const windowStart = Date.now() - 15 * 60 * 1000;
  const failures = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM login_attempts WHERE ip_hash = ? AND success = 0 AND attempted_at > ?",
  )
    .bind(ipHash, windowStart)
    .first<{ n: number }>();
  if ((failures?.n ?? 0) >= 5) {
    return fail(c, 429, "rate_limited", "登录失败次数过多，请 15 分钟后再试。");
  }

  const matches = await timingSafeEqual(password, c.env.ADMIN_PASSWORD);
  await c.env.DB.prepare(
    "INSERT INTO login_attempts (ip_hash, attempted_at, success) VALUES (?, ?, ?)",
  )
    .bind(ipHash, Date.now(), matches ? 1 : 0)
    .run();
  if (!matches) return fail(c, 401, "invalid_password", "密码不正确。");

  await c.env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash = ? AND success = 0")
    .bind(ipHash)
    .run();
  const token = newSessionToken();
  const now = Date.now();
  const ttl = sessionTtlMs(c.env);
  await c.env.DB.prepare(
    "INSERT INTO admin_sessions (id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(newId(), await sha256Hex(token), now + ttl, now)
    .run();
  c.header("Set-Cookie", sessionCookie(token, Math.floor(ttl / 1000)));
  return ok(c, { admin: true });
});

api.post("/auth/logout", requireAdminApi, async (c) => {
  const token = readCookie(c, SESSION_COOKIE);
  if (token) {
    await c.env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .run();
  }
  c.header("Set-Cookie", clearedSessionCookie());
  return ok(c, { admin: false });
});

api.get("/auth/me", requireAdminApi, (c) => ok(c, { admin: true }));

// ---------------------------------------------------------------- posts

api.get("/posts", async (c) => {
  const cursor = c.req.query("cursor") ?? null;
  if (cursor && !decodeCursor(cursor)) return fail(c, 400, "invalid_cursor", "分页游标无效。");
  const requested = Number(c.req.query("limit") ?? "10");
  const limit = Number.isFinite(requested) ? Math.min(50, Math.max(1, Math.floor(requested))) : 10;
  const { posts, nextCursor } = await listPosts(c.env, cursor, limit);
  return ok(c, { posts: posts.map(serializePost), next_cursor: nextCursor });
});

api.get("/posts/:id", async (c) => {
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  return ok(c, serializePost(post));
});

api.post("/posts", requireAdminApi, async (c) => {
  const input = validatePostInput(await readJson(c));
  if ("error" in input) return fail(c, 400, "invalid_input", input.error);
  if (input.media.some((r) => r.type === "existing")) {
    return fail(c, 400, "invalid_input", "新建动态不能引用已有图片。");
  }
  const pending = await loadPending(c.env, input.media);
  if (!pending) return fail(c, 400, "upload_expired", "有图片上传已失效，请重新上传后再发布。");

  const postId = newId();
  const now = Date.now();
  const statements = [
    c.env.DB.prepare(
      "INSERT INTO posts (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(postId, input.title, input.content, now, now),
    ...input.media.flatMap((ref, index) => {
      const row = pending.get(ref.id)!;
      return [
        pendingMediaInsert(c.env, postId, row, index, now),
        c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id),
      ];
    }),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    // Batch is atomic: pending registrations survive, so the admin can
    // simply retry publishing without re-uploading (PRD 5.5).
    console.error("Failed to create post", { error: String(error) });
    return fail(c, 500, "db_error", "发布失败，内容未保存，请重试。");
  }
  const post = await getPost(c.env, postId);
  return ok(c, serializePost(post!), 201);
});

api.put("/posts/:id", requireAdminApi, async (c) => {
  const postId = c.req.param("id");
  const existing = await getPost(c.env, postId);
  if (!existing) return fail(c, 404, "not_found", "动态不存在。");
  const input = validatePostInput(await readJson(c));
  if ("error" in input) return fail(c, 400, "invalid_input", input.error);

  const existingById = new Map(existing.media.map((m) => [m.id, m]));
  for (const ref of input.media) {
    if (ref.type === "existing" && !existingById.has(ref.id)) {
      return fail(c, 400, "invalid_input", "引用的图片不属于这篇动态。");
    }
  }
  const pending = await loadPending(c.env, input.media);
  if (!pending) return fail(c, 400, "upload_expired", "有图片上传已失效，请重新上传后再保存。");

  const keptIds = new Set(input.media.filter((r) => r.type === "existing").map((r) => r.id));
  const removed = existing.media.filter((m) => !keptIds.has(m.id));
  const now = Date.now();
  const statements = [
    c.env.DB.prepare("UPDATE posts SET title = ?, content = ?, updated_at = ? WHERE id = ?").bind(
      input.title,
      input.content,
      now,
      postId,
    ),
    ...removed.map((m) => c.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(m.id)),
    ...input.media.flatMap((ref, index) => {
      if (ref.type === "existing") {
        return [
          c.env.DB.prepare("UPDATE media SET sort_order = ? WHERE id = ?").bind(index, ref.id),
        ];
      }
      const row = pending.get(ref.id)!;
      return [
        pendingMediaInsert(c.env, postId, row, index, now),
        c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id),
      ];
    }),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    console.error("Failed to update post", { error: String(error) });
    return fail(c, 500, "db_error", "保存失败，修改未生效，请重试。");
  }
  // References are gone; now clean both objects of removed images (10.7).
  for (const m of removed) await deleteMediaObjects(c.env, m, "image removed from post");
  const post = await getPost(c.env, postId);
  return ok(c, serializePost(post!));
});

api.delete("/posts/:id", requireAdminApi, async (c) => {
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  await c.env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(post.id).run();
  for (const m of post.media) await deleteMediaObjects(c.env, m, "post deleted");
  return ok(c, { deleted: true, id: post.id });
});

// ---------------------------------------------------------------- media

/**
 * Dual-version upload (PRD 10.2/10.9/11): one image per request, submitted
 * as display + thumb files plus reported metadata. The server re-validates
 * magic bytes, header dimensions, sizes and ratio consistency; any failure
 * rejects the whole image and cleans up whichever object was written.
 * Objects land directly at moments/YYYY/MM/{image_id}/thumb|display.ext and
 * are registered as pending until publish references them.
 */
api.post("/upload", requireAdminApi, async (c) => {
  const displayLimit = maxDisplayBytes(c.env);
  const thumbLimit = maxThumbBytes(c.env);
  const contentLength = Number(c.req.header("content-length") ?? "0");
  if (contentLength > displayLimit + thumbLimit + 1024 * 1024) {
    return fail(c, 413, "too_large", "上传内容超过大小上限，请经浏览器压缩后上传。");
  }
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return fail(c, 400, "invalid_input", "上传内容不是有效的表单数据。");
  }
  const displayFile = form.get("display");
  const thumbFile = form.get("thumb");
  if (!(displayFile instanceof File) || !(thumbFile instanceof File)) {
    return fail(c, 400, "invalid_input", "请同时提交高清图（display）与缩略图（thumb）。");
  }
  const numField = (name: string): number | undefined => {
    const value = form.get(name);
    if (typeof value !== "string" || value.trim() === "") return undefined;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : -1;
  };
  const declared = {
    format: typeof form.get("format") === "string" ? (form.get("format") as string) : undefined,
    width: numField("width"),
    height: numField("height"),
    thumbWidth: numField("thumb_width"),
    thumbHeight: numField("thumb_height"),
  };
  if (Object.values(declared).some((v) => v === -1)) {
    return fail(c, 400, "invalid_input", "图片元数据格式不正确。");
  }

  const [displayBytes, thumbBytes] = await Promise.all([
    displayFile.arrayBuffer().then((b) => new Uint8Array(b)),
    thumbFile.arrayBuffer().then((b) => new Uint8Array(b)),
  ]);
  const validation = validateDualImage(
    { bytes: displayBytes, declaredMime: displayFile.type, fileName: displayFile.name },
    { bytes: thumbBytes, declaredMime: thumbFile.type, fileName: thumbFile.name },
    { displayMaxBytes: displayLimit, thumbMaxBytes: thumbLimit },
    declared,
  );
  if (!validation.ok) {
    return fail(c, validation.status, validation.code, validation.message);
  }
  const { format, display, thumb } = validation.image;
  const extension = display.detected.extension;
  const imageId = newId();
  const nowDate = new Date();
  const displayKey = dualVersionKey(nowDate, imageId, "display", extension);
  const thumbKey = dualVersionKey(nowDate, imageId, "thumb", extension);
  const now = Date.now();
  const written: string[] = [];
  try {
    await c.env.MEDIA.put(displayKey, displayBytes, {
      httpMetadata: { contentType: display.detected.mimeType },
    });
    written.push(displayKey);
    await c.env.MEDIA.put(thumbKey, thumbBytes, {
      httpMetadata: { contentType: thumb.detected.mimeType },
    });
    written.push(thumbKey);
    await c.env.DB.prepare(
      `INSERT INTO pending_uploads (id, r2_key, mime_type, file_size, created_at, expires_at,
                                    thumb_key, display_key, format, width, height,
                                    thumb_width, thumb_height, display_size, thumb_size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        imageId,
        displayKey,
        display.detected.mimeType,
        display.size,
        now,
        now + 24 * 60 * 60 * 1000,
        thumbKey,
        displayKey,
        format,
        display.width,
        display.height,
        thumb.width,
        thumb.height,
        display.size,
        thumb.size,
      )
      .run();
  } catch (error) {
    console.error("Upload failed", { error: String(error) });
    for (const key of written) await deleteR2OrQueue(c.env, key, "upload rollback");
    return fail(c, 502, "storage_error", "图片上传失败，请重试。");
  }
  return ok(
    c,
    {
      id: imageId,
      format,
      width: display.width,
      height: display.height,
      thumb_width: thumb.width,
      thumb_height: thumb.height,
      display_size: display.size,
      thumb_size: thumb.size,
    },
    201,
  );
});

api.delete("/media/:id", requireAdminApi, async (c) => {
  const media = await c.env.DB.prepare("SELECT * FROM media WHERE id = ?")
    .bind(c.req.param("id"))
    .first<MediaRow>();
  if (!media) return fail(c, 404, "not_found", "图片不存在。");
  await c.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(media.id).run();
  await deleteMediaObjects(c.env, media, "media deleted");
  return ok(c, { deleted: true, id: media.id });
});

/** Basic storage statistics, admin only (PRD 10.8). */
api.get("/admin/storage-stats", requireAdminApi, async (c) => {
  const stats = await getStorageStats(c.env);
  return ok(c, {
    post_count: stats.postCount,
    image_count: stats.imageCount,
    thumb_bytes: stats.thumbBytes,
    display_bytes: stats.displayBytes,
    legacy_bytes: stats.legacyBytes,
    total_bytes: stats.totalBytes,
    pending_uploads: stats.pendingUploads,
    cleanup_tasks: stats.cleanupTasks,
  });
});

/** Markdown preview for the editor, using the exact public renderer. */
api.post("/preview", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const content = typeof body?.content === "string" ? body.content : "";
  if (content.length > MAX_CONTENT_LENGTH) {
    return fail(c, 400, "invalid_input", `正文不能超过 ${MAX_CONTENT_LENGTH} 字。`);
  }
  return ok(c, { html: renderMarkdown(content) });
});

/** Retry queued R2 deletions / clear stale staging uploads (PRD 5.5/14). */
api.post("/cleanup", requireAdminApi, async (c) => ok(c, await runCleanup(c.env)));

// ---------------------------------------------------------------- settings

api.get("/settings", async (c) => ok(c, await getSettings(c.env)));

api.put("/settings", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const name = typeof body?.site_name === "string" ? body.site_name.trim() : "";
  const description =
    typeof body?.site_description === "string" ? body.site_description.trim() : "";
  if (!name || name.length > 60) return fail(c, 400, "invalid_input", "网站名称需为 1–60 字。");
  if (description.length > 200) return fail(c, 400, "invalid_input", "网站简介不能超过 200 字。");
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('site_name', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(name, now),
    c.env.DB.prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('site_description', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(description, now),
  ]);
  return ok(c, await getSettings(c.env));
});
