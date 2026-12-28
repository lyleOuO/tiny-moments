import { Hono } from "hono";
import { fail, ok, type AppContext } from "../lib/http";
import { detectImageType, finalKey, stagingKey } from "../lib/images";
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
  deleteR2OrQueue,
  getPost,
  getSettings,
  listPosts,
  runCleanup,
  serializePost,
} from "../services/store";
import {
  MAX_CONTENT_LENGTH,
  MAX_IMAGES_PER_POST,
  MAX_TITLE_LENGTH,
  SESSION_COOKIE,
  maxImageBytes,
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

interface CopiedImage {
  ref: MediaRef;
  pending: PendingUploadRow;
  mediaId: string;
  r2Key: string;
}

/**
 * Copy staged uploads to their final PRD path moments/YYYY/MM/{post_id}/…
 * On any failure, already-copied objects are removed (or queued) and the
 * caller must not publish — so a post never references a missing image.
 */
async function copyPendingToFinal(
  env: Env,
  postId: string,
  refs: MediaRef[],
  pending: Map<string, PendingUploadRow>,
): Promise<CopiedImage[] | null> {
  const copied: CopiedImage[] = [];
  const now = new Date();
  for (const ref of refs) {
    if (ref.type !== "pending") continue;
    const row = pending.get(ref.id)!;
    const mediaId = newId();
    const extension = row.r2_key.split(".").pop() ?? "jpg";
    const r2Key = finalKey(now, postId, mediaId, extension);
    try {
      const object = await env.MEDIA.get(row.r2_key);
      if (!object) throw new Error("staged object missing");
      await env.MEDIA.put(r2Key, object.body, {
        httpMetadata: { contentType: row.mime_type },
      });
      copied.push({ ref, pending: row, mediaId, r2Key });
    } catch (error) {
      console.error("Failed to finalize uploaded image", { error: String(error) });
      for (const done of copied) await deleteR2OrQueue(env, done.r2Key, "publish rollback");
      return null;
    }
  }
  return copied;
}

async function discardStaging(env: Env, copied: CopiedImage[]): Promise<void> {
  for (const item of copied) {
    await deleteR2OrQueue(env, item.pending.r2_key, "staging cleanup after publish");
  }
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
  const copied = await copyPendingToFinal(c.env, postId, input.media, pending);
  if (!copied) return fail(c, 502, "storage_error", "图片保存失败，动态未发布，请重试。");

  const now = Date.now();
  const statements = [
    c.env.DB.prepare(
      "INSERT INTO posts (id, title, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(postId, input.title, input.content, now, now),
    ...copied.map((item, index) =>
      c.env.DB.prepare(
        `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(item.mediaId, postId, item.r2Key, item.pending.mime_type, item.pending.file_size, index, now),
    ),
    ...copied.map((item) =>
      c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(item.pending.id),
    ),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    console.error("Failed to create post", { error: String(error) });
    for (const item of copied) await deleteR2OrQueue(c.env, item.r2Key, "create post rollback");
    return fail(c, 500, "db_error", "发布失败，内容未保存，请重试。");
  }
  await discardStaging(c.env, copied);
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

  const copied = await copyPendingToFinal(c.env, postId, input.media, pending);
  if (!copied) return fail(c, 502, "storage_error", "图片保存失败，修改未保存，请重试。");
  const copiedByRef = new Map(copied.map((item) => [item.ref.id, item]));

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
      const item = copiedByRef.get(ref.id)!;
      return [
        c.env.DB.prepare(
          `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(item.mediaId, postId, item.r2Key, item.pending.mime_type, item.pending.file_size, index, now),
        c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(item.pending.id),
      ];
    }),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    console.error("Failed to update post", { error: String(error) });
    for (const item of copied) await deleteR2OrQueue(c.env, item.r2Key, "update post rollback");
    return fail(c, 500, "db_error", "保存失败，修改未生效，请重试。");
  }
  for (const m of removed) await deleteR2OrQueue(c.env, m.r2_key, "image removed from post");
  await discardStaging(c.env, copied);
  const post = await getPost(c.env, postId);
  return ok(c, serializePost(post!));
});

api.delete("/posts/:id", requireAdminApi, async (c) => {
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  await c.env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(post.id).run();
  for (const m of post.media) await deleteR2OrQueue(c.env, m.r2_key, "post deleted");
  return ok(c, { deleted: true, id: post.id });
});

// ---------------------------------------------------------------- media

api.post("/upload", requireAdminApi, async (c) => {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return fail(c, 400, "invalid_input", "上传内容不是有效的表单数据。");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return fail(c, 400, "invalid_input", "请选择要上传的图片。");
  const limit = maxImageBytes(c.env);
  if (file.size === 0) return fail(c, 400, "invalid_input", "图片文件为空。");
  if (file.size > limit) {
    return fail(c, 413, "too_large", `单张图片不能超过 ${Math.round(limit / 1024 / 1024)} MB。`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = detectImageType(bytes);
  if (!detected) {
    return fail(c, 415, "unsupported_type", "只支持 JPG、PNG、WebP 图片。");
  }
  if (file.type && file.type !== detected.mimeType) {
    return fail(c, 415, "type_mismatch", "图片实际类型与声明类型不一致。");
  }

  const uploadId = newId();
  const r2Key = stagingKey(new Date(), uploadId, detected.extension);
  const now = Date.now();
  try {
    await c.env.MEDIA.put(r2Key, bytes, { httpMetadata: { contentType: detected.mimeType } });
    await c.env.DB.prepare(
      `INSERT INTO pending_uploads (id, r2_key, mime_type, file_size, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(uploadId, r2Key, detected.mimeType, bytes.byteLength, now, now + 24 * 60 * 60 * 1000)
      .run();
  } catch (error) {
    console.error("Upload failed", { error: String(error) });
    await deleteR2OrQueue(c.env, r2Key, "upload rollback");
    return fail(c, 502, "storage_error", "图片上传失败，请重试。");
  }
  return ok(
    c,
    { id: uploadId, mime_type: detected.mimeType, file_size: bytes.byteLength },
    201,
  );
});

api.delete("/media/:id", requireAdminApi, async (c) => {
  const media = await c.env.DB.prepare("SELECT * FROM media WHERE id = ?")
    .bind(c.req.param("id"))
    .first<MediaRow>();
  if (!media) return fail(c, 404, "not_found", "图片不存在。");
  await c.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(media.id).run();
  await deleteR2OrQueue(c.env, media.r2_key, "media deleted");
  return ok(c, { deleted: true, id: media.id });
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
