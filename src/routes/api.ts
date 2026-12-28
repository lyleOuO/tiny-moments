import { Hono } from "hono";
import { fail, ok, type AppContext } from "../lib/http";
import {
  dualVersionKey,
  siteAssetKey,
  validateDualImage,
  validateSiteAsset,
} from "../lib/images";
import { normalizeAppearance } from "../lib/appearance";
import { canUndoDelete, deleteUndoUntil, DELETE_UNDO_WINDOW_MS } from "../lib/enhancements";
import {
  classifyEmbedUrl,
  embedPlayerUrl,
  formatDuration,
  isAllowedCoverUrl,
  type EmbedMeta,
  type EmbedRef,
} from "../lib/embeds";
import { renderMarkdown } from "../lib/markdown";
import { parseCity, parseMood } from "../lib/post-meta";
import { normalizePlaceholder } from "../lib/placeholder";
import {
  isOptimizable,
  mediaStoredBytes,
  parseBatchRequest,
} from "../lib/batch3";
import {
  decodeCursor,
  monthRange,
  newId,
  parseMonthKey,
  newSessionToken,
  parsePostDate,
  resolveEditedCreatedAt,
  sha256Hex,
  timingSafeHexEqual,
  verifyAdminPassword,
} from "../lib/util";
import {
  clearedSessionCookie,
  csrfGuard,
  isAdmin,
  readCookie,
  requireAdminApi,
  sessionCookie,
} from "../middleware/auth";
import {
  deleteMediaObjects,
  finalizeExpiredDeletes,
  deleteR2OrQueue,
  getPost,
  getSettings,
  getSiteStats,
  getStorageStats,
  listPinnedPosts,
  listPosts,
  getRevision,
  listOptimizeCandidates,
  markMediaDeleting,
  pruneRevisions,
  revisionInsert,
  runCleanup,
  serializePost,
  setAppearance,
  setSetting,
  transitionMedia,
} from "../services/store";
import {
  MAX_CONTENT_LENGTH,
  MAX_IMAGES_PER_POST,
  MAX_TITLE_LENGTH,
  SESSION_COOKIE,
  maxDisplayBytes,
  maxThumbBytes,
  sessionTtlMs,
  type ApiTokenRow,
  type Env,
  type MediaRow,
  type PendingUploadRow,
  type PostRow,
  type SiteAsset,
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

interface PostInput {
  title: string | null;
  /** False when the client omitted title entirely (writing desk no
   * longer sends one): edits then preserve any legacy stored title. */
  titleProvided: boolean;
  content: string;
  mediaIds: string[];
  idempotencyKey: string | null;
  /** Explicit backdated 动态日期 (epoch ms), or null = now / keep existing. */
  postDate: number | null;
  /** True when post_date/created_at key was present (even null/empty):
   * on edit that means "set to now"; omitted keeps the original date. */
  postDateProvided: boolean;
  /** 'public' | 'private' (PRD v1.5 4.7); omitted = public on create,
   * keep existing on edit. */
  visibility: "public" | "private";
  visibilityProvided: boolean;
  /** Pinned state (2026-12-29); omitted = unpinned on create, keep on edit. */
  pinned: boolean;
  pinnedProvided: boolean;
  /** Mood/weather preset (21.13); omitted keeps on edit. */
  mood: string | null;
  moodProvided: boolean;
  /** City-level location (21.14); omitted keeps on edit. */
  city: string | null;
  cityProvided: boolean;
}

function parseMediaIds(body: Record<string, unknown>): string[] | null {
  // v1.3 contract: media_ids ordered list. Legacy {media:[{type,id}]} is
  // still accepted so a cached old editor page keeps working after deploy.
  let ids: unknown[] | null = null;
  if (Array.isArray(body.media_ids)) ids = body.media_ids;
  else if (Array.isArray(body.media)) {
    ids = body.media.map((item) =>
      item && typeof item === "object" ? (item as { id?: unknown }).id : null,
    );
  } else if (body.media_ids === undefined && body.media === undefined) ids = [];
  if (!ids || ids.length > MAX_IMAGES_PER_POST) return null;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !id || seen.has(id)) return null;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function validatePostInput(
  c: AppContext,
  body: Record<string, unknown> | null,
): PostInput | { error: string } {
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
  const mediaIds = parseMediaIds(body);
  if (!mediaIds) return { error: `图片列表不正确，或超过了每篇 ${MAX_IMAGES_PER_POST} 张的上限。` };
  if (!content && mediaIds.length === 0) return { error: "正文和图片不能同时为空。" };
  const keyRaw = c.req.header("idempotency-key") ?? body.idempotency_key;
  const idempotencyKey =
    typeof keyRaw === "string" && keyRaw.trim() && keyRaw.length <= 128 ? keyRaw.trim() : null;
  // API v1 accepts created_at as the backdate field name too (11.4).
  const parsedDate = parsePostDate(body.post_date ?? body.created_at);
  if (!parsedDate.ok) return { error: parsedDate.error };
  const visibilityRaw = body.visibility;
  if (
    visibilityRaw !== undefined &&
    visibilityRaw !== "public" &&
    visibilityRaw !== "private"
  ) {
    return { error: "可见性只能是 public 或 private。" };
  }
  const pinnedRaw = body.pinned;
  if (pinnedRaw !== undefined && typeof pinnedRaw !== "boolean") {
    return { error: "置顶状态只能是 true 或 false。" };
  }
  // Coordinates are never accepted (21.14): city name only.
  for (const key of ["lat", "lng", "latitude", "longitude", "coordinates", "coord"]) {
    if (key in body) return { error: "地点只接受城市名（city），不接受坐标。" };
  }
  const mood = parseMood(body.mood, "mood" in body);
  if (!mood.ok) return { error: mood.error };
  const city = parseCity(body.city, "city" in body);
  if (!city.ok) return { error: city.error };
  return {
    title,
    titleProvided: titleRaw !== undefined,
    content,
    mediaIds,
    idempotencyKey,
    postDate: parsedDate.ts,
    postDateProvided: "post_date" in body || "created_at" in body,
    visibility: visibilityRaw === "private" ? "private" : "public",
    visibilityProvided: visibilityRaw !== undefined,
    pinned: pinnedRaw === true,
    pinnedProvided: pinnedRaw !== undefined,
    mood: mood.mood,
    moodProvided: mood.provided,
    city: city.city,
    cityProvided: city.provided,
  };
}

async function requestHash(input: PostInput): Promise<string> {
  // The explicit post date is part of the payload identity: same
  // idempotency key with a different date is a 409, same date replays.
  // (Title stays in the hash for API compatibility; the writing desk no
  // longer sends one, so new posts hash with title: null.)
  return sha256Hex(
    JSON.stringify({
      title: input.title,
      content: input.content,
      media_ids: input.mediaIds,
      post_date: input.postDate,
      visibility: input.visibility,
      pinned: input.pinned,
      mood: input.mood,
      city: input.city,
    }),
  );
}

/** Pre-post_date hash shape, accepted on replay so a publish retried
 * across the deploy that introduced post_date still returns its post. */
async function legacyRequestHash(input: PostInput): Promise<string> {
  return sha256Hex(
    JSON.stringify({ title: input.title, content: input.content, media_ids: input.mediaIds }),
  );
}

async function hashMatches(input: PostInput, stored: string | null): Promise<boolean> {
  if (!stored) return true;
  if (stored === (await requestHash(input))) return true;
  // Pre-pinned hash shape (2026-12-29): an unpinned replay across this
  // deploy still matches, whatever its date/visibility.
  if (!input.pinned) {
    const noPinned = await sha256Hex(
      JSON.stringify({
        title: input.title,
        content: input.content,
        media_ids: input.mediaIds,
        post_date: input.postDate,
        visibility: input.visibility,
      }),
    );
    if (stored === noPinned) return true;
  }
  // Pre-mood/city hash shape: replays without either field still match.
  if (input.mood === null && input.city === null) {
    const noMeta = await sha256Hex(
      JSON.stringify({
        title: input.title,
        content: input.content,
        media_ids: input.mediaIds,
        post_date: input.postDate,
        visibility: input.visibility,
        pinned: input.pinned,
      }),
    );
    if (stored === noMeta) return true;
  }
  // Legacy hashes predate post_date/visibility; only honour them for
  // undated public posts (the only shape they could have described).
  if (input.postDate === null && input.visibility === "public" && !input.pinned) {
    if (stored === (await legacyRequestHash(input))) return true;
    const noVisibility = await sha256Hex(
      JSON.stringify({
        title: input.title,
        content: input.content,
        media_ids: input.mediaIds,
        post_date: null,
      }),
    );
    return stored === noVisibility;
  }
  return false;
}

/**
 * Resolve publish media references (media/publish separation, PRD 5.5):
 * each id must be a ready staging upload, or (when editing) ready media
 * already attached to this post. Anything else is rejected.
 */
async function resolvePublishMedia(
  env: Env,
  mediaIds: string[],
  editingPostId: string | null,
): Promise<
  | { pending: Map<string, PendingUploadRow>; existing: Map<string, MediaRow> }
  | { error: string }
> {
  const pending = new Map<string, PendingUploadRow>();
  const existing = new Map<string, MediaRow>();
  if (mediaIds.length === 0) return { pending, existing };
  const placeholders = mediaIds.map(() => "?").join(",");
  const [pendingRows, mediaRows] = await Promise.all([
    env.DB.prepare(`SELECT * FROM pending_uploads WHERE id IN (${placeholders})`)
      .bind(...mediaIds)
      .all<PendingUploadRow>(),
    env.DB.prepare(`SELECT * FROM media WHERE id IN (${placeholders})`)
      .bind(...mediaIds)
      .all<MediaRow>(),
  ]);
  for (const row of pendingRows.results) pending.set(row.id, row);
  for (const row of mediaRows.results) existing.set(row.id, row);
  const now = Date.now();
  for (const id of mediaIds) {
    const staged = pending.get(id);
    if (staged) {
      if (staged.status !== "ready" || staged.expires_at <= now) {
        return { error: "有图片尚未就绪或上传已失效，请重新上传后再发布。" };
      }
      continue;
    }
    const attached = existing.get(id);
    if (attached) {
      if (!editingPostId || attached.post_id !== editingPostId) {
        return { error: "引用的图片已被其它动态使用，不能重复引用。" };
      }
      if (attached.status !== "ready") return { error: "有图片状态异常，请移除后重试。" };
      continue;
    }
    return { error: "引用的图片不存在或已失效，请重新上传后再发布。" };
  }
  return { pending, existing };
}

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
                        thumb_width, thumb_height, display_size, thumb_size,
                        status, upload_idempotency_key, upload_fingerprint, updated_at, placeholder)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?)`,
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
    pending.upload_idempotency_key,
    pending.upload_fingerprint,
    now,
    pending.placeholder ?? null,
  );
}

// ---------------------------------------------------------------- auth

api.post("/auth/login", async (c) => {
  const body = await readJson(c);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!password) return fail(c, 400, "invalid_input", "请输入密码。");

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

  const check = await verifyAdminPassword(password, c.env);
  if (!check.ok && check.reason === "not_configured") {
    return fail(c, 503, "not_configured", "管理员密码尚未配置（ADMIN_PASSWORD_HASH Secret）。");
  }
  if (!check.ok && check.reason === "bad_hash_config") {
    return fail(c, 503, "not_configured", "管理员密码哈希配置格式不正确（应为 sha256:<hex>）。");
  }
  const matches = check.ok;
  if (check.ok && check.via === "plain") {
    console.warn("Admin login via legacy ADMIN_PASSWORD; migrate to ADMIN_PASSWORD_HASH.");
  }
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

async function handleListPosts(c: AppContext, includePrivate: boolean): Promise<Response> {
  const cursor = c.req.query("cursor") ?? null;
  if (cursor && !decodeCursor(cursor)) return fail(c, 400, "invalid_cursor", "分页游标无效。");
  const requested = Number(c.req.query("limit") ?? "10");
  const limit = Number.isFinite(requested) ? Math.min(50, Math.max(1, Math.floor(requested))) : 10;
  // Archive scope (?month=YYYY-MM, site timezone): pinned posts stay in
  // chronological position inside their month. Without a month, the
  // normal feed excludes pinned posts and the first page carries them
  // separately as pinned_posts — same口径 as the web homepage, no repeats
  // across pages (pinned_posts only on the cursor-less first page).
  const monthRaw = c.req.query("month") ?? null;
  const month = monthRaw ? parseMonthKey(monthRaw) : null;
  if (monthRaw && !month) return fail(c, 400, "invalid_month", "归档月份格式不正确。");
  const settings = month ? await getSettings(c.env) : null;
  const range = month ? monthRange(month.key, settings?.site_timezone) : null;
  if (month && !range) return fail(c, 400, "invalid_month", "归档月份格式不正确。");
  const { posts, nextCursor } = await listPosts(c.env, cursor, limit, includePrivate, {
    excludePinned: !month,
    range,
  });
  const pinnedPosts =
    !month && !cursor ? await listPinnedPosts(c.env, includePrivate) : [];
  return ok(c, {
    posts: posts.map(serializePost),
    pinned_posts: pinnedPosts.map(serializePost),
    next_cursor: nextCursor,
  });
}

api.get("/posts", async (c) => handleListPosts(c, await isAdmin(c)));

api.get("/posts/:id", async (c) => {
  const post = await getPost(c.env, c.req.param("id"), await isAdmin(c));
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  return ok(c, serializePost(post));
});

async function handleCreatePost(
  c: AppContext,
  opts: { requireIdempotencyKey?: boolean; wrapPost?: boolean } = {},
): Promise<Response> {
  const input = validatePostInput(c, await readJson(c));
  if ("error" in input) return fail(c, 422, "invalid_input", input.error);
  if (opts.requireIdempotencyKey && !input.idempotencyKey) {
    return fail(c, 400, "idempotency_key_required", "发布必须携带幂等键（idempotency_key）。");
  }
  const wrap = (post: ReturnType<typeof serializePost>) =>
    opts.wrapPost ? { post } : post;
  const hash = await requestHash(input);

  // Publish idempotency: same key + same body returns the same post.
  if (input.idempotencyKey) {
    const existing = await c.env.DB.prepare(
      "SELECT * FROM posts WHERE publish_idempotency_key = ?",
    )
      .bind(input.idempotencyKey)
      .first<PostRow>();
    if (existing) {
      if (!(await hashMatches(input, existing.publish_request_hash))) {
        return fail(c, 409, "idempotency_conflict", "幂等键已用于不同的发布内容。");
      }
      const post = await getPost(c.env, existing.id, true);
      if (post) return ok(c, wrap(serializePost(post)), 201);
      return ok(c, { id: existing.id, url: `/post/${existing.id}`, deleted: true }, 201);
    }
  }

  const resolved = await resolvePublishMedia(c.env, input.mediaIds, null);
  if ("error" in resolved) return fail(c, 400, "upload_expired", resolved.error);

  const postId = newId();
  const now = Date.now();
  const createdAt = input.postDate ?? now;
  const statements = [
    c.env.DB.prepare(
      `INSERT INTO posts (id, title, content, created_at, updated_at, visibility, pinned_at,
                          publish_idempotency_key, publish_request_hash, mood, city)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      postId,
      input.title,
      input.content,
      createdAt,
      now,
      input.visibility,
      input.pinned ? now : null,
      input.idempotencyKey,
      hash,
      input.mood,
      input.city,
    ),
    ...input.mediaIds.flatMap((id, index) => {
      const row = resolved.pending.get(id)!;
      return [
        pendingMediaInsert(c.env, postId, row, index, now),
        c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(row.id),
      ];
    }),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    // Unique idempotency key race: return the winner's post.
    if (input.idempotencyKey) {
      const winner = await c.env.DB.prepare(
        "SELECT * FROM posts WHERE publish_idempotency_key = ?",
      )
        .bind(input.idempotencyKey)
        .first<PostRow>();
      if (winner) {
        if (!(await hashMatches(input, winner.publish_request_hash))) {
          return fail(c, 409, "idempotency_conflict", "幂等键已用于不同的发布内容。");
        }
        const post = await getPost(c.env, winner.id, true);
        if (post) return ok(c, wrap(serializePost(post)), 201);
      }
    }
    console.error("Failed to create post", { error: String(error) });
    return fail(c, 500, "db_error", "发布失败，内容未保存，请重试。");
  }
  const post = await getPost(c.env, postId, true);
  return ok(c, wrap(serializePost(post!)), 201);
}

api.post("/posts", requireAdminApi, (c) => handleCreatePost(c));

async function handleUpdatePost(
  c: AppContext,
  opts: { wrapPost?: boolean } = {},
): Promise<Response> {
  const postId = c.req.param("id") ?? "";
  const existing = await getPost(c.env, postId, true);
  if (!existing) return fail(c, 404, "not_found", "动态不存在。");
  const input = validatePostInput(c, await readJson(c));
  if ("error" in input) return fail(c, 422, "invalid_input", input.error);

  const resolved = await resolvePublishMedia(c.env, input.mediaIds, postId);
  if ("error" in resolved) return fail(c, 400, "upload_expired", resolved.error);

  const keptIds = new Set(input.mediaIds);
  const removed = existing.media.filter((m) => !keptIds.has(m.id));
  const now = Date.now();
  const statements = [
    // Edit history (21.16): snapshot the previous version in the same
    // batch as the edit, so history can never diverge from content.
    revisionInsert(c.env, newId(), existing, now),
    c.env.DB.prepare(
      "UPDATE posts SET title = ?, content = ?, created_at = ?, updated_at = ?, visibility = ?, pinned_at = ?, mood = ?, city = ? WHERE id = ?",
    ).bind(
      input.titleProvided ? input.title : existing.title,
      input.content,
      // Cleared date (provided empty) -> now, same as 留空为现在 on
      // publish; omitted date field -> keep original (2026-12-29).
      resolveEditedCreatedAt(
        existing.created_at,
        input.postDate,
        input.postDateProvided,
        now,
      ),
      now,
      input.visibilityProvided ? input.visibility : existing.visibility,
      // Pin state: omitted keeps existing; pinning stamps now (re-pinning
      // an already pinned post keeps its original pinned_at/order);
      // unpinning clears it.
      !input.pinnedProvided
        ? existing.pinned_at
        : input.pinned
          ? (existing.pinned_at ?? now)
          : null,
      input.moodProvided ? input.mood : (existing.mood ?? null),
      input.cityProvided ? input.city : (existing.city ?? null),
      postId,
    ),
    // Flipping visibility bumps media version stamps so image URLs
    // change and stale public copies are no longer canonical.
    ...(input.visibilityProvided && input.visibility !== existing.visibility
      ? [
          c.env.DB.prepare("UPDATE media SET updated_at = ? WHERE post_id = ?").bind(
            now,
            postId,
          ),
        ]
      : []),
    // Removed media hide immediately. They are detached (21.16), not
    // deleted: the snapshot above references them, and they only enter
    // cleanup once no retained revision references them any more.
    ...removed.map((m) =>
      c.env.DB.prepare(
        "UPDATE media SET detached_at = ?, updated_at = ? WHERE id = ? AND status = 'ready'",
      ).bind(now, now, m.id),
    ),
    ...input.mediaIds.flatMap((id, index) => {
      if (resolved.existing.has(id)) {
        return [
          c.env.DB.prepare("UPDATE media SET sort_order = ?, detached_at = NULL, updated_at = ? WHERE id = ?").bind(
            index,
            now,
            id,
          ),
        ];
      }
      const row = resolved.pending.get(id)!;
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
  await pruneRevisions(c.env, postId).catch((error) =>
    console.error("Prune revisions failed", { error: String(error) }),
  );
  const post = await getPost(c.env, postId, true);
  const serialized = serializePost(post!);
  return ok(c, opts.wrapPost ? { post: serialized } : serialized);
}

api.put("/posts/:id", requireAdminApi, (c) => handleUpdatePost(c));

/** Admin list pin/unpin toggle (2026-12-29); content/updated_at untouched. */
api.post("/posts/:id/pin", requireAdminApi, async (c) => {
  const postId = c.req.param("id") ?? "";
  const body = await readJson(c);
  if (!body || typeof body.pinned !== "boolean") {
    return fail(c, 422, "invalid_input", "置顶状态只能是 true 或 false。");
  }
  const existing = await getPost(c.env, postId, true);
  if (!existing) return fail(c, 404, "not_found", "动态不存在。");
  const pinnedAt = body.pinned ? (existing.pinned_at ?? Date.now()) : null;
  await c.env.DB.prepare("UPDATE posts SET pinned_at = ? WHERE id = ?")
    .bind(pinnedAt, postId)
    .run();
  const post = await getPost(c.env, postId, true);
  return ok(c, serializePost(post!));
});

async function finalizePostDelete(c: AppContext, postId: string): Promise<void> {
  const now = Date.now();
  const media = await c.env.DB.prepare(
    "SELECT id FROM media WHERE post_id = ? AND status IN ('pending', 'ready', 'failed')",
  )
    .bind(postId)
    .all<{ id: string }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE posts SET delete_undo_until = NULL, delete_prev_updated_at = NULL WHERE id = ?",
    ).bind(postId),
    // Physical delete ends edit history too (21.16); detached media
    // is in the media list above and enters cleanup with the rest.
    c.env.DB.prepare("DELETE FROM post_revisions WHERE post_id = ?").bind(postId),
    ...media.results.map((m) =>
      c.env.DB.prepare(
        "UPDATE media SET status = 'deleting', updated_at = ? WHERE id = ?",
      ).bind(now, m.id),
    ),
  ]);
}

/**
 * Delete a post. Web admin deletes (21.4) soft-hide immediately and
 * keep media untouched for the ~8s undo window; API v1 deletes keep
 * the pre-21.4 semantics (media marked deleting at once), per PRD.
 */
async function handleDeletePost(
  c: AppContext,
  opts: { undoable?: boolean } = {},
): Promise<Response> {
  const postId = c.req.param("id") ?? "";
  const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?")
    .bind(postId)
    .first<PostRow>();
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  const now = Date.now();
  if (post.deleted_at) {
    if (
      opts.undoable &&
      canUndoDelete(post.deleted_at, post.delete_undo_until ?? null, now)
    ) {
      return ok(c, {
        deleted: true,
        id: post.id,
        undo_until: post.delete_undo_until,
        undo_window_ms: DELETE_UNDO_WINDOW_MS,
      });
    }
    if (post.delete_undo_until && post.delete_undo_until <= now) {
      await finalizePostDelete(c, postId);
    }
    return ok(c, { deleted: true, id: post.id }); // idempotent
  }
  if (opts.undoable) {
    const undoUntil = deleteUndoUntil(now);
    await c.env.DB.prepare(
      `UPDATE posts SET deleted_at = ?, updated_at = ?,
         delete_undo_until = ?, delete_prev_updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
      .bind(now, now, undoUntil, post.updated_at, postId)
      .run();
    return ok(c, {
      deleted: true,
      id: post.id,
      undo_until: undoUntil,
      undo_window_ms: DELETE_UNDO_WINDOW_MS,
    });
  }
  await c.env.DB.prepare("UPDATE posts SET deleted_at = ?, updated_at = ? WHERE id = ?")
    .bind(now, now, postId)
    .run();
  await finalizePostDelete(c, postId);
  return ok(c, { deleted: true, id: post.id });
}

api.delete("/posts/:id", requireAdminApi, (c) =>
  handleDeletePost(c, { undoable: true }),
);

/** Undo a web delete inside its window (21.4); admin session + CSRF. */
api.post("/posts/:id/restore", requireAdminApi, async (c) => {
  const postId = c.req.param("id") ?? "";
  const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?")
    .bind(postId)
    .first<PostRow>();
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  if (!post.deleted_at) return ok(c, { restored: true, id: post.id });
  const now = Date.now();
  if (!canUndoDelete(post.deleted_at, post.delete_undo_until ?? null, now)) {
    await finalizeExpiredDeletes(c.env, now);
    return fail(c, 409, "undo_expired", "撤销时间已过，这篇动态已删除。");
  }
  const damaged = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM media WHERE post_id = ? AND status IN ('deleting', 'deleted')",
  )
    .bind(postId)
    .first<{ n: number }>();
  if ((damaged?.n ?? 0) > 0) {
    return fail(c, 409, "undo_conflict", "图片已进入清理，无法撤销删除。");
  }
  await c.env.DB.prepare(
    `UPDATE posts SET deleted_at = NULL, delete_undo_until = NULL,
       updated_at = ?, delete_prev_updated_at = NULL
     WHERE id = ? AND deleted_at IS NOT NULL AND delete_undo_until >= ?`,
  )
    .bind(post.delete_prev_updated_at ?? post.updated_at, postId, now)
    .run();
  const restored = await getPost(c.env, postId, true);
  if (!restored) return fail(c, 409, "undo_conflict", "撤销失败，请刷新后重试。");
  return ok(c, { restored: true, id: post.id, post: serializePost(restored) });
});

/** Dismiss/expire the undo toast: deletion becomes final now (21.4). */
api.post("/posts/:id/delete-finalize", requireAdminApi, async (c) => {
  const postId = c.req.param("id") ?? "";
  const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?")
    .bind(postId)
    .first<PostRow>();
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  if (post.deleted_at) await finalizePostDelete(c, postId);
  return ok(c, { deleted: true, finalized: true, id: post.id });
});

/**
 * Restore a previous version (21.16). Admin session only — history is
 * never exposed through /api/v1. The current version is snapshotted
 * first (restore is itself undoable), media from the snapshot is
 * re-attached, media only in the current version is detached.
 */
api.post("/posts/:id/history/:revisionId/restore", requireAdminApi, async (c) => {
  const postId = c.req.param("id") ?? "";
  const revisionId = c.req.param("revisionId") ?? "";
  const existing = await getPost(c.env, postId, true);
  if (!existing) return fail(c, 404, "not_found", "动态不存在。");
  const revision = await getRevision(c.env, postId, revisionId);
  if (!revision) return fail(c, 404, "not_found", "历史版本不存在。");
  const snap = revision.snapshot;
  // Every snapshot image must still exist as ready media of this post.
  const wanted = snap.media_ids;
  const mediaRows = wanted.length
    ? await c.env.DB.prepare(
        `SELECT * FROM media WHERE id IN (${wanted.map(() => "?").join(",")})`,
      )
        .bind(...wanted)
        .all<MediaRow>()
    : { results: [] as MediaRow[] };
  const byId = new Map(mediaRows.results.map((row) => [row.id, row]));
  for (const id of wanted) {
    const row = byId.get(id);
    if (!row || row.post_id !== postId || row.status !== "ready") {
      return fail(c, 409, "history_media_gone", "该版本的图片已清理，无法恢复。");
    }
  }
  const now = Date.now();
  const keptIds = new Set(wanted);
  const removed = existing.media.filter((m) => !keptIds.has(m.id));
  const statements = [
    revisionInsert(c.env, newId(), existing, now),
    c.env.DB.prepare(
      "UPDATE posts SET title = ?, content = ?, created_at = ?, updated_at = ?, visibility = ?, pinned_at = ?, mood = ?, city = ? WHERE id = ?",
    ).bind(
      snap.title,
      snap.content,
      snap.created_at,
      now,
      snap.visibility,
      snap.pinned_at,
      snap.mood,
      snap.city,
      postId,
    ),
    ...(snap.visibility !== existing.visibility
      ? [c.env.DB.prepare("UPDATE media SET updated_at = ? WHERE post_id = ?").bind(now, postId)]
      : []),
    ...removed.map((m) =>
      c.env.DB.prepare(
        "UPDATE media SET detached_at = ?, updated_at = ? WHERE id = ? AND status = 'ready'",
      ).bind(now, now, m.id),
    ),
    ...wanted.map((id, index) =>
      c.env.DB.prepare(
        "UPDATE media SET sort_order = ?, detached_at = NULL, updated_at = ? WHERE id = ?",
      ).bind(index, now, id),
    ),
  ];
  try {
    await c.env.DB.batch(statements);
  } catch (error) {
    console.error("Failed to restore revision", { error: String(error) });
    return fail(c, 500, "db_error", "恢复失败，当前内容未改变，请重试。");
  }
  await pruneRevisions(c.env, postId).catch((error) =>
    console.error("Prune revisions failed", { error: String(error) }),
  );
  const post = await getPost(c.env, postId, true);
  return ok(c, { restored: true, post: serializePost(post!) });
});

/**
 * Batch management (21.17): admin session only, no /api/v1 batch API.
 * Per-item results; partial failures are reported, never swallowed.
 * Batch delete uses the same soft-hide + undo window as single delete.
 */
api.post("/batch/posts", requireAdminApi, async (c) => {
  const parsed = parseBatchRequest(await readJson(c));
  if ("error" in parsed) return fail(c, 422, "invalid_input", parsed.error);
  const { action, ids } = parsed;
  const now = Date.now();
  const results: { id: string; ok: boolean; error?: string }[] = [];
  let undoUntil: number | null = null;
  for (const id of ids) {
    try {
      const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?")
        .bind(id)
        .first<PostRow>();
      if (!post || post.deleted_at) {
        results.push({ id, ok: false, error: "动态不存在或已删除" });
        continue;
      }
      if (action === "private" || action === "public") {
        const visibility = action === "private" ? "private" : "public";
        const statements = [
          c.env.DB.prepare("UPDATE posts SET visibility = ? WHERE id = ?").bind(visibility, id),
        ];
        if (visibility !== post.visibility) {
          statements.push(
            c.env.DB.prepare("UPDATE media SET updated_at = ? WHERE post_id = ?").bind(now, id),
          );
        }
        await c.env.DB.batch(statements);
      } else if (action === "pin") {
        // Re-pinning keeps the original pinned_at, same as single pin.
        await c.env.DB.prepare("UPDATE posts SET pinned_at = ? WHERE id = ?")
          .bind(post.pinned_at ?? now, id)
          .run();
      } else if (action === "unpin") {
        await c.env.DB.prepare("UPDATE posts SET pinned_at = NULL WHERE id = ?").bind(id).run();
      } else {
        undoUntil = deleteUndoUntil(now);
        await c.env.DB.prepare(
          `UPDATE posts SET deleted_at = ?, updated_at = ?,
             delete_undo_until = ?, delete_prev_updated_at = ?
           WHERE id = ? AND deleted_at IS NULL`,
        )
          .bind(now, now, undoUntil, post.updated_at, id)
          .run();
      }
      results.push({ id, ok: true });
    } catch (error) {
      console.error("Batch item failed", { id, action, error: String(error) });
      results.push({ id, ok: false, error: "操作失败" });
    }
  }
  const succeeded = results.filter((r) => r.ok).length;
  return ok(c, {
    action,
    results,
    succeeded,
    failed: results.length - succeeded,
    ...(action === "delete" && succeeded > 0
      ? { undo_until: undoUntil, undo_window_ms: DELETE_UNDO_WINDOW_MS }
      : {}),
  });
});

/** Undo a batch delete inside its window: restores every listed post. */
api.post("/batch/restore", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const ids = Array.isArray(body?.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && !!id))]
    : [];
  if (ids.length === 0 || ids.length > 100) {
    return fail(c, 422, "invalid_input", "请选择要恢复的动态（最多 100 条）。");
  }
  const now = Date.now();
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of ids) {
    const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?")
      .bind(id)
      .first<PostRow>();
    if (!post) {
      results.push({ id, ok: false, error: "动态不存在" });
      continue;
    }
    if (!post.deleted_at) {
      results.push({ id, ok: true });
      continue;
    }
    if (!canUndoDelete(post.deleted_at, post.delete_undo_until ?? null, now)) {
      results.push({ id, ok: false, error: "撤销时间已过" });
      continue;
    }
    await c.env.DB.prepare(
      `UPDATE posts SET deleted_at = NULL, delete_undo_until = NULL,
         updated_at = ?, delete_prev_updated_at = NULL
       WHERE id = ? AND deleted_at IS NOT NULL AND delete_undo_until >= ?`,
    )
      .bind(post.delete_prev_updated_at ?? post.updated_at, id, now)
      .run();
    results.push({ id, ok: true });
  }
  const succeeded = results.filter((r) => r.ok).length;
  return ok(c, { results, succeeded, failed: results.length - succeeded });
});

/** Finalize a batch delete now (dismiss/expire of the undo toast). */
api.post("/batch/delete-finalize", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const ids = Array.isArray(body?.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === "string" && !!id))]
    : [];
  for (const id of ids.slice(0, 100)) {
    const post = await c.env.DB.prepare("SELECT id, deleted_at FROM posts WHERE id = ?")
      .bind(id)
      .first<{ id: string; deleted_at: number | null }>();
    if (post?.deleted_at) await finalizePostDelete(c, id);
  }
  return ok(c, { finalized: true });
});

/**
 * Legacy-image optimisation (21.3): candidate list for the data
 * section. Admin only; conversion itself is client-driven per image
 * (browser compression pipeline incl. WASM fallback), the server
 * validates and switches references atomically per image.
 */
api.get("/admin/optimize-media", requireAdminApi, async (c) => {
  const candidates = await listOptimizeCandidates(c.env);
  return ok(c, {
    candidates,
    total: candidates.length,
    current_bytes: candidates.reduce((sum, item) => sum + item.current_bytes, 0),
    estimated_bytes: candidates.reduce((sum, item) => sum + item.estimated_bytes, 0),
  });
});

api.post("/media/:id/optimize", requireAdminApi, async (c) => {
  const id = c.req.param("id") ?? "";
  const media = await c.env.DB.prepare("SELECT * FROM media WHERE id = ?")
    .bind(id)
    .first<MediaRow>();
  if (!media || media.status !== "ready" || media.detached_at) {
    return fail(c, 404, "not_found", "图片不存在。");
  }
  if (!isOptimizable(media)) {
    return ok(c, { id, optimized: false, reason: "already_webp" });
  }
  const owner = await c.env.DB.prepare("SELECT deleted_at FROM posts WHERE id = ?")
    .bind(media.post_id)
    .first<{ deleted_at: number | null }>();
  if (!owner || owner.deleted_at) return fail(c, 404, "not_found", "图片不存在。");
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
  const [displayBytes, thumbBytes] = await Promise.all([
    displayFile.arrayBuffer().then((b) => new Uint8Array(b)),
    thumbFile.arrayBuffer().then((b) => new Uint8Array(b)),
  ]);
  const validation = validateDualImage(
    { bytes: displayBytes, declaredMime: displayFile.type, fileName: displayFile.name },
    { bytes: thumbBytes, declaredMime: thumbFile.type, fileName: thumbFile.name },
    { displayMaxBytes: maxDisplayBytes(c.env), thumbMaxBytes: maxThumbBytes(c.env) },
    {},
    "webp",
  );
  if (!validation.ok) {
    return fail(c, validation.status, validation.code, validation.message);
  }
  const { display, thumb } = validation.image;
  const oldBytes = mediaStoredBytes(media);
  const newBytes = display.size + thumb.size;
  if (newBytes >= oldBytes) {
    // No gain: keep the original untouched (safe rollback by design).
    return ok(c, { id, optimized: false, reason: "no_gain", old_bytes: oldBytes, new_bytes: newBytes });
  }
  const now = Date.now();
  const stamp = `${id}-${newId().slice(0, 8)}`;
  const displayKey = dualVersionKey(new Date(now), stamp, "display", "webp");
  const thumbKey = dualVersionKey(new Date(now), stamp, "thumb", "webp");
  const placeholder = normalizePlaceholder(form.get("placeholder"));
  const written: string[] = [];
  try {
    await c.env.MEDIA.put(displayKey, displayBytes, {
      httpMetadata: { contentType: "image/webp" },
    });
    written.push(displayKey);
    await c.env.MEDIA.put(thumbKey, thumbBytes, {
      httpMetadata: { contentType: "image/webp" },
    });
    written.push(thumbKey);
    // Compare-and-swap on the old keys: if the row changed under us,
    // nothing is switched and the new objects are rolled back below.
    const updated = await c.env.DB.prepare(
      `UPDATE media SET r2_key = ?, thumb_key = ?, display_key = ?, format = 'webp',
         mime_type = 'image/webp', file_size = ?, width = ?, height = ?,
         thumb_width = ?, thumb_height = ?, display_size = ?, thumb_size = ?,
         placeholder = COALESCE(?, placeholder), updated_at = ?
       WHERE id = ? AND status = 'ready' AND detached_at IS NULL
         AND r2_key = ? AND thumb_key IS ? AND display_key IS ?`,
    )
      .bind(
        displayKey,
        thumbKey,
        displayKey,
        display.size,
        display.width,
        display.height,
        thumb.width,
        thumb.height,
        display.size,
        thumb.size,
        placeholder,
        now,
        id,
        media.r2_key,
        media.thumb_key,
        media.display_key,
      )
      .run();
    if (!updated.meta.changes) {
      for (const key of written) await deleteR2OrQueue(c.env, key, "optimize rollback");
      return fail(c, 409, "optimize_conflict", "图片刚被修改，请刷新后重试。");
    }
  } catch (error) {
    for (const key of written) {
      await deleteR2OrQueue(c.env, key, "optimize rollback").catch(() => undefined);
    }
    console.error("Optimize media failed", { id, error: String(error) });
    return fail(c, 502, "storage_error", "优化失败，原图未改变，请重试。");
  }
  // Reference switched and validated: only now clean the old objects,
  // each still reference-checked (shared keys survive).
  const oldKeys = [...new Set([media.r2_key, media.thumb_key, media.display_key].filter(
    (key): key is string => !!key && key !== displayKey && key !== thumbKey,
  ))];
  for (const key of oldKeys) {
    await deleteR2OrQueue(c.env, key, "legacy image optimized", id);
  }
  return ok(c, {
    id,
    optimized: true,
    old_bytes: oldBytes,
    new_bytes: newBytes,
    saved_bytes: oldBytes - newBytes,
  });
});

// ---------------------------------------------------------------- media

function uploadResult(row: {
  id: string;
  format: string | null;
  width: number | null;
  height: number | null;
  thumb_width: number | null;
  thumb_height: number | null;
  display_size: number | null;
  thumb_size: number | null;
  status: string;
}) {
  return {
    id: row.id,
    status: row.status,
    format: row.format,
    width: row.width,
    height: row.height,
    thumb_width: row.thumb_width,
    thumb_height: row.thumb_height,
    display_size: row.display_size,
    thumb_size: row.thumb_size,
    placeholder: (row as { placeholder?: string | null }).placeholder ?? null,
  };
}

/**
 * Per-image upload (PRD v1.3 10.2/10.9/11): display + thumb WebP pair plus
 * metadata and an upload idempotency key. Server re-validates WebP magic
 * bytes, header dimensions, hard size caps and ratio; any failure rejects
 * the whole image and cleans up whichever object was written. The media
 * lands in staging (pending -> ready) until publish references its id.
 */
async function handleUploadMedia(
  c: AppContext,
  format: "webp" | "jpeg",
  opts: { requireIdempotencyKey?: boolean; wrapMedia?: boolean } = {},
): Promise<Response> {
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
  const keyRaw = c.req.header("idempotency-key") ?? form.get("idempotency_key");
  if (
    opts.requireIdempotencyKey &&
    !(typeof keyRaw === "string" && keyRaw.trim() && keyRaw.length <= 128)
  ) {
    return fail(c, 400, "idempotency_key_required", "上传必须携带幂等键（idempotency_key）。");
  }
  const idempotencyKey =
    typeof keyRaw === "string" && keyRaw.trim() && keyRaw.length <= 128
      ? keyRaw.trim()
      : newId();
  const placeholder = normalizePlaceholder(form.get("placeholder"));
  const fingerprintRaw = form.get("fingerprint");
  const declaredFingerprint =
    typeof fingerprintRaw === "string" && /^[0-9a-fA-F]{64}$/.test(fingerprintRaw)
      ? fingerprintRaw.toLowerCase()
      : null;

  const [displayBytes, thumbBytes] = await Promise.all([
    displayFile.arrayBuffer().then((b) => new Uint8Array(b)),
    thumbFile.arrayBuffer().then((b) => new Uint8Array(b)),
  ]);
  // Fingerprint over the display bytes: same key + different content = 409.
  const fingerprint = await sha256Hex(
    Array.from(displayBytes.slice(0, 65536), (b) => String.fromCharCode(b)).join("") +
      `:${displayBytes.byteLength}:${thumbBytes.byteLength}`,
  );
  if (declaredFingerprint) {
    // Client fingerprint is over the full display file; verify when present
    // by recomputing over the whole buffer (bounded by the 2 MB hard cap).
    const full = await crypto.subtle.digest("SHA-256", displayBytes);
    const fullHex = [...new Uint8Array(full)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    if (fullHex !== declaredFingerprint) {
      return fail(c, 400, "fingerprint_mismatch", "图片指纹校验失败，请重试。");
    }
  }

  // Idempotent replay: same key already staged or attached.
  const [stagedExisting, attachedExisting] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM pending_uploads WHERE upload_idempotency_key = ?")
      .bind(idempotencyKey)
      .first<PendingUploadRow>(),
    c.env.DB.prepare("SELECT * FROM media WHERE upload_idempotency_key = ?")
      .bind(idempotencyKey)
      .first<MediaRow>(),
  ]);
  const prior = stagedExisting ?? attachedExisting;
  if (prior) {
    if (prior.upload_fingerprint && prior.upload_fingerprint !== fingerprint) {
      return fail(c, 409, "idempotency_conflict", "幂等键已用于不同的图片内容。");
    }
    if (prior.status === "deleting" || prior.status === "deleted" || prior.status === "failed") {
      return fail(c, 409, "media_gone", "该图片已被删除，请重新选择上传。");
    }
    return ok(c, opts.wrapMedia ? { media: uploadResult(prior) } : uploadResult(prior), 201);
  }

  const validation = validateDualImage(
    { bytes: displayBytes, declaredMime: displayFile.type, fileName: displayFile.name },
    { bytes: thumbBytes, declaredMime: thumbFile.type, fileName: thumbFile.name },
    { displayMaxBytes: displayLimit, thumbMaxBytes: thumbLimit },
    declared,
    format,
  );
  if (!validation.ok) {
    return fail(c, validation.status, validation.code, validation.message);
  }
  const { display, thumb } = validation.image;
  const imageId = newId();
  const nowDate = new Date();
  const ext = format === "jpeg" ? "jpg" : "webp";
  const mime = format === "jpeg" ? "image/jpeg" : "image/webp";
  const displayKey = dualVersionKey(nowDate, imageId, "display", ext);
  const thumbKey = dualVersionKey(nowDate, imageId, "thumb", ext);
  const now = Date.now();
  const written: string[] = [];
  try {
    await c.env.MEDIA.put(displayKey, displayBytes, {
      httpMetadata: { contentType: mime },
    });
    written.push(displayKey);
    await c.env.MEDIA.put(thumbKey, thumbBytes, {
      httpMetadata: { contentType: mime },
    });
    written.push(thumbKey);
    await c.env.DB.prepare(
      `INSERT INTO pending_uploads (id, r2_key, mime_type, file_size, created_at, expires_at,
                                    thumb_key, display_key, format, width, height,
                                    thumb_width, thumb_height, display_size, thumb_size,
                                    status, upload_idempotency_key, upload_fingerprint, updated_at, placeholder)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?)`,
    )
      .bind(
        imageId,
        displayKey,
        mime,
        display.size,
        now,
        // 7 days: covers local-draft restore window (PRD 5.3/10.7).
        now + 7 * 24 * 60 * 60 * 1000,
        thumbKey,
        displayKey,
        format,
        display.width,
        display.height,
        thumb.width,
        thumb.height,
        display.size,
        thumb.size,
        idempotencyKey,
        fingerprint,
        now,
        placeholder,
      )
      .run();
  } catch (error) {
    for (const key of written) await deleteR2OrQueue(c.env, key, "upload rollback");
    // Unique-key race: another request with the same key won.
    const winner = await c.env.DB.prepare(
      "SELECT * FROM pending_uploads WHERE upload_idempotency_key = ?",
    )
      .bind(idempotencyKey)
      .first<PendingUploadRow>();
    if (winner) {
      if (winner.upload_fingerprint && winner.upload_fingerprint !== fingerprint) {
        return fail(c, 409, "idempotency_conflict", "幂等键已用于不同的图片内容。");
      }
      return ok(c, opts.wrapMedia ? { media: uploadResult(winner) } : uploadResult(winner), 201);
    }
    console.error("Upload failed", { error: String(error) });
    return fail(c, 502, "storage_error", "图片上传失败，请重试。");
  }
  const result = {
    id: imageId,
    status: "ready",
    format,
    width: display.width,
    height: display.height,
    thumb_width: thumb.width,
    thumb_height: thumb.height,
    display_size: display.size,
    thumb_size: thumb.size,
    thumb_url: `/media/${imageId}/thumb`,
    display_url: `/media/${imageId}/display`,
    placeholder,
  };
  return ok(c, opts.wrapMedia ? { media: result } : result, 201);
}

api.post("/upload", requireAdminApi, (c) => handleUploadMedia(c, "webp"));

api.delete("/media/:id", requireAdminApi, async (c) => {
  const id = c.req.param("id");
  const media = await c.env.DB.prepare("SELECT * FROM media WHERE id = ?")
    .bind(id)
    .first<MediaRow>();
  if (media) {
    if (media.status !== "deleted") {
      await markMediaDeleting(c.env, [id]);
      // Best-effort immediate cleanup; maintenance retries on failure.
      const fresh = await c.env.DB.prepare("SELECT * FROM media WHERE id = ?")
        .bind(id)
        .first<MediaRow>();
      if (fresh && (await deleteMediaObjects(c.env, fresh, "media deleted"))) {
        await transitionMedia(c.env, "media", id, "deleted");
      } else if (fresh) {
        await transitionMedia(c.env, "media", id, "failed");
      }
    }
    return ok(c, { deleted: true, id });
  }
  const staged = await c.env.DB.prepare("SELECT * FROM pending_uploads WHERE id = ?")
    .bind(id)
    .first<PendingUploadRow>();
  if (!staged) return fail(c, 404, "not_found", "图片不存在。");
  await transitionMedia(c.env, "pending_uploads", id, "deleting");
  const fresh = await c.env.DB.prepare("SELECT * FROM pending_uploads WHERE id = ?")
    .bind(id)
    .first<PendingUploadRow>();
  if (fresh && (await deleteMediaObjects(c.env, fresh, "staged media removed"))) {
    await c.env.DB.prepare("DELETE FROM pending_uploads WHERE id = ?").bind(id).run();
  } else if (fresh) {
    await transitionMedia(c.env, "pending_uploads", id, "failed");
  }
  return ok(c, { deleted: true, id });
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
    cover_bytes: stats.coverBytes,
    avatar_bytes: stats.avatarBytes,
    total_bytes: stats.totalBytes,
    pending_uploads: stats.pendingUploads,
    pending_media: stats.pendingMedia,
    deleting_media: stats.deletingMedia,
    failed_media: stats.failedMedia,
    cleanup_tasks: stats.cleanupTasks,
  });
});

/** Markdown preview for the writing desk, exact public renderer. */
api.post("/preview", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const content = typeof body?.content === "string" ? body.content : "";
  if (content.length > MAX_CONTENT_LENGTH) {
    return fail(c, 400, "invalid_input", `正文不能超过 ${MAX_CONTENT_LENGTH} 字。`);
  }
  return ok(c, { html: renderMarkdown(content) });
});

/** Run maintenance: expired staging, deleting/failed cleanup, orphans. */
api.post("/cleanup", requireAdminApi, async (c) => ok(c, await runCleanup(c.env)));


// ------------------------------------------------- embed cards (21.19/20)
// Metadata proxy for NetEase song / Bilibili video cards. Fixed
// whitelist hosts only (no arbitrary URL fetch = no SSRF), short
// links are resolved with the landing host re-validated, results
// are cached in-isolate, and every failure degrades to a placeholder
// card client-side. This endpoint only ever returns public external
// metadata for an id the caller already has; it never touches posts,
// so private-post links cannot leak through it.

const embedMetaCache = new Map<string, { at: number; meta: EmbedMeta | null }>();
const EMBED_META_TTL_MS = 60 * 60 * 1000;

async function fetchJsonWithTimeout(
  url: string,
  extraHeaders: Record<string, string> = {},
): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        ...extraHeaders,
      },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
}

function coverOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const https = raw.replace(/^http:\/\//, "https://");
  return isAllowedCoverUrl(https) ? https : null;
}

async function fetchEmbedMeta(ref: EmbedRef): Promise<EmbedMeta | null> {
  if (!ref.id) return null;
  const cacheKey = `${ref.type}:${ref.id}:${ref.page ?? 1}`;
  const cached = embedMetaCache.get(cacheKey);
  if (cached && Date.now() - cached.at < EMBED_META_TTL_MS) return cached.meta;
  let meta: EmbedMeta | null = null;
  if (ref.type === "netease-song") {
    const data = (await fetchJsonWithTimeout(
      `https://music.163.com/api/song/detail/?id=${encodeURIComponent(ref.id)}&ids=%5B${encodeURIComponent(ref.id)}%5D`,
    )) as { songs?: Record<string, unknown>[] } | null;
    const song = data?.songs?.[0];
    if (song && typeof song.name === "string" && song.name) {
      const artists = Array.isArray(song.artists)
        ? song.artists
            .map((a) =>
              a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string"
                ? (a as { name: string }).name
                : "",
            )
            .filter(Boolean)
            .join(" / ")
        : "";
      const album =
        song.album && typeof song.album === "object"
          ? (song.album as Record<string, unknown>)
          : null;
      meta = {
        title: song.name,
        subtitle: artists ? `${artists} · 网易云音乐` : "网易云音乐",
        cover: coverOrNull(album?.picUrl ?? album?.blurPicUrl),
        duration:
          typeof song.duration === "number"
            ? formatDuration(song.duration / 1000)
            : null,
      };
    }
  } else {
    const query = ref.id.startsWith("BV")
      ? `bvid=${encodeURIComponent(ref.id)}`
      : `aid=${encodeURIComponent(ref.id.slice(2))}`;
    const data = (await fetchJsonWithTimeout(
      `https://api.bilibili.com/x/web-interface/view?${query}`,
      { referer: "https://www.bilibili.com/" },
    )) as { code?: number; data?: Record<string, unknown> } | null;
    const video = data?.code === 0 ? data.data : null;
    if (video && typeof video.title === "string" && video.title) {
      const owner =
        video.owner && typeof video.owner === "object"
          ? (video.owner as Record<string, unknown>)
          : null;
      const pages = Array.isArray(video.pages) ? video.pages : [];
      const part = pages[(ref.page ?? 1) - 1] as Record<string, unknown> | undefined;
      const partTitle =
        part && typeof part.part === "string" && part.part && pages.length > 1
          ? ` · ${part.part}`
          : "";
      meta = {
        title: `${video.title}${partTitle}`,
        subtitle:
          typeof owner?.name === "string" && owner.name
            ? `${owner.name} · 哔哩哔哩`
            : "哔哩哔哩",
        cover: coverOrNull(video.pic),
        duration:
          typeof (part?.duration ?? video.duration) === "number"
            ? formatDuration((part?.duration ?? video.duration) as number)
            : null,
      };
    }
  }
  embedMetaCache.set(cacheKey, { at: Date.now(), meta });
  return meta;
}

/** Resolve an official short link; landing must re-classify as embed. */
async function resolveShortEmbed(ref: EmbedRef): Promise<EmbedRef | null> {
  try {
    const res = await fetch(ref.url, {
      method: "GET",
      redirect: "manual",
      headers: { "user-agent": "TinyMoments/1.5" },
      signal: AbortSignal.timeout(2500),
    });
    const location = res.headers.get("location");
    if (!location) return null;
    const landed = new URL(location, ref.url).toString();
    const resolved = classifyEmbedUrl(landed);
    if (!resolved || resolved.short || resolved.type !== ref.type) return null;
    return { ...resolved, url: ref.url };
  } catch {
    return null;
  }
}

api.get("/embeds/meta", async (c) => {
  const urlRaw = c.req.query("url") ?? "";
  let ref = classifyEmbedUrl(urlRaw);
  if (!ref) return fail(c, 400, "invalid_input", "不是支持的歌曲/视频链接。");
  if (ref.short) {
    const resolved = await resolveShortEmbed(ref);
    if (!resolved) {
      return ok(c, {
        type: ref.type,
        id: null,
        url: ref.url,
        title: null,
        subtitle: null,
        cover: null,
        duration: null,
        player_url: null,
      });
    }
    ref = resolved;
  }
  const meta = await fetchEmbedMeta(ref);
  c.header("cache-control", "public, max-age=3600");
  return ok(c, {
    type: ref.type,
    id: ref.id,
    page: ref.page ?? 1,
    url: ref.url,
    title: meta?.title ?? null,
    subtitle: meta?.subtitle ?? null,
    cover: meta?.cover ?? null,
    duration: meta?.duration ?? null,
    player_url: embedPlayerUrl(ref),
  });
});

// ---------------------------------------------------------------- settings

function publicSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  return {
    site_name: settings.site_name,
    site_description: settings.site_description,
    site_timezone: settings.site_timezone,
    cover_url: settings.cover?.url ?? null,
    avatar_url: settings.avatar?.url ?? null,
    appearance: settings.appearance,
  };
}

api.get("/settings", async (c) => ok(c, publicSettings(await getSettings(c.env))));

api.put("/settings", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const name = typeof body?.site_name === "string" ? body.site_name.trim() : "";
  const description =
    typeof body?.site_description === "string" ? body.site_description.trim() : "";
  if (!name || name.length > 60) return fail(c, 400, "invalid_input", "网站名称需为 1–60 字。");
  if (description.length > 200) return fail(c, 400, "invalid_input", "网站简介不能超过 200 字。");
  await setSetting(c.env, "site_name", name);
  await setSetting(c.env, "site_description", description);
  if (typeof body?.site_timezone === "string" && body.site_timezone.trim()) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: body.site_timezone.trim() });
      await setSetting(c.env, "site_timezone", body.site_timezone.trim());
    } catch {
      return fail(c, 400, "invalid_input", "站点时区不正确。");
    }
  }
  return ok(c, publicSettings(await getSettings(c.env)));
});

/**
 * Appearance save: primary colour only (background sliders removed
 * 2026-12-29; legacy veil/panel/blur fields are ignored). Same
 * admin-session + CSRF pattern as the other settings writes; an
 * illegal hex falls back to the default colour server-side, so a
 * hand-crafted request can never inject CSS.
 */
api.put("/settings/appearance", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const appearance = normalizeAppearance({
    primary: body?.primary,
  });
  await setAppearance(c.env, appearance);
  return ok(c, publicSettings(await getSettings(c.env)));
});

/** Cover/avatar upload: single WebP via the same validation pipeline. */
async function handleSiteAsset(c: AppContext, kind: "cover" | "avatar"): Promise<Response> {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return fail(c, 400, "invalid_input", "上传内容不是有效的表单数据。");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return fail(c, 400, "invalid_input", "请选择图片文件。");
  const num = (name: string) => {
    const v = form.get(name);
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isInteger(n) && n > 0 ? n : undefined;
  };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateSiteAsset(
    { bytes, declaredMime: file.type, fileName: file.name },
    kind,
    { width: num("width"), height: num("height") },
  );
  if (!validation.ok) return fail(c, validation.status, validation.code, validation.message);

  const settings = await getSettings(c.env);
  const previous =
    kind === "cover" ? settings.cover : settings.avatar;
  const assetId = newId();
  const key = siteAssetKey(kind, assetId);
  try {
    await c.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/webp" } });
    const asset: SiteAsset = {
      key,
      asset_id: assetId,
      width: validation.width,
      height: validation.height,
      size: validation.size,
    };
    // Write the new reference first, then clean the old object (10.7).
    await setSetting(c.env, `${kind}_media`, JSON.stringify(asset));
  } catch (error) {
    console.error("Site asset upload failed", { kind, error: String(error) });
    await deleteR2OrQueue(c.env, key, "site asset rollback");
    return fail(c, 502, "storage_error", "图片保存失败，请重试。");
  }
  if (previous && previous.key !== key) {
    await deleteR2OrQueue(c.env, previous.key, `${kind} replaced`);
  }
  return ok(c, publicSettings(await getSettings(c.env)));
}

async function handleSiteAssetDelete(c: AppContext, kind: "cover" | "avatar"): Promise<Response> {
  const settings = await getSettings(c.env);
  const previous =
    kind === "cover" ? settings.cover : settings.avatar;
  await setSetting(c.env, `${kind}_media`, null);
  if (previous) await deleteR2OrQueue(c.env, previous.key, `${kind} removed`);
  return ok(c, publicSettings(await getSettings(c.env)));
}

api.post("/settings/cover", requireAdminApi, (c) => handleSiteAsset(c, "cover"));
api.delete("/settings/cover", requireAdminApi, (c) => handleSiteAssetDelete(c, "cover"));
api.post("/settings/avatar", requireAdminApi, (c) => handleSiteAsset(c, "avatar"));
api.delete("/settings/avatar", requireAdminApi, (c) => handleSiteAssetDelete(c, "avatar"));

// ------------------------------------------------------- API tokens (v1.5)
// Bearer tokens for the backend API, managed from the admin 数据 section.
// Plaintext is shown exactly once at creation/rotation; only the SHA-256
// hash is stored. Tokens are independent of the admin password: revoking
// one never affects web login, and the password never works as a token.

const TOKEN_SCOPES = ["read", "write", "delete"] as const;
type TokenScope = (typeof TOKEN_SCOPES)[number];

function parseScopes(raw: unknown): TokenScope[] | null {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",").map((x) => x.trim())
      : null;
  if (!list || list.length === 0) return null;
  const scopes = [...new Set(list)];
  if (!scopes.every((x) => (TOKEN_SCOPES as readonly string[]).includes(x as string))) {
    return null;
  }
  return scopes as TokenScope[];
}

function newApiToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `tm_${b64}`;
}

function tokenMeta(row: ApiTokenRow) {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes.split(",").filter(Boolean),
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
  };
}

api.get("/admin/tokens", requireAdminApi, async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT * FROM api_tokens ORDER BY created_at DESC",
  ).all<ApiTokenRow>();
  return ok(c, { tokens: rows.results.map(tokenMeta) });
});

api.post("/admin/tokens", requireAdminApi, async (c) => {
  const body = await readJson(c);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const scopes = parseScopes(body?.scopes ?? ["read", "write", "delete"]);
  if (!name || name.length > 60) return fail(c, 422, "invalid_input", "Token 名称需为 1–60 字。");
  if (!scopes) return fail(c, 422, "invalid_input", "权限范围只能包含 read、write、delete。");
  const token = newApiToken();
  const id = newId();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO api_tokens (id, name, token_hash, scopes, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, name, await sha256Hex(token), scopes.join(","), now)
    .run();
  // Plaintext returned once, never stored or logged.
  return ok(
    c,
    {
      token,
      id,
      name,
      scopes,
      created_at: now,
      last_used_at: null,
      revoked_at: null,
    },
    201,
  );
});

api.delete("/admin/tokens/:id", requireAdminApi, async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM api_tokens WHERE id = ?")
    .bind(id)
    .first<ApiTokenRow>();
  if (!row) return fail(c, 404, "not_found", "Token 不存在。");
  if (!row.revoked_at) {
    await c.env.DB.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ?")
      .bind(Date.now(), id)
      .run();
  }
  return ok(c, { revoked: true, id });
});

/** Rotate: issue a fresh token with the same name/scopes, revoke the old. */
api.post("/admin/tokens/:id/rotate", requireAdminApi, async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM api_tokens WHERE id = ?")
    .bind(id)
    .first<ApiTokenRow>();
  if (!row) return fail(c, 404, "not_found", "Token 不存在。");
  const token = newApiToken();
  const newTokenId = newId();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ?").bind(now, id),
    c.env.DB.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, scopes, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(newTokenId, row.name, await sha256Hex(token), row.scopes, now),
  ]);
  return ok(
    c,
    {
      token,
      id: newTokenId,
      name: row.name,
      scopes: row.scopes.split(",").filter(Boolean),
      created_at: now,
      last_used_at: null,
      revoked_at: null,
    },
    201,
  );
});

// ------------------------------------------------------------- API v1
// Backend API for native clients (Scripting). Bearer-token auth only:
// no cookies, no admin password, no CORS (native clients don't need it).
// Private posts are visible to read-scoped tokens; without read scope
// they 404 exactly like nonexistent posts.

export const apiV1 = new Hono<{ Bindings: Env }>();

const API_FAIL_LIMIT = 10; // failed auth attempts per minute per IP
const API_RATE_LIMIT = 300; // authenticated requests per minute per token

type TokenAuth =
  | { ok: true; token: ApiTokenRow; scopes: TokenScope[] }
  | { ok: false; response: Response };

export async function authenticateToken(
  c: AppContext,
  required: TokenScope,
): Promise<TokenAuth> {
  const ipHash = await sha256Hex(c.req.header("cf-connecting-ip") ?? "unknown");
  const failWindow = Date.now() - 60_000;
  const failures = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM api_auth_attempts WHERE ip_hash = ? AND attempted_at > ?",
  )
    .bind(ipHash, failWindow)
    .first<{ n: number }>();
  if ((failures?.n ?? 0) >= API_FAIL_LIMIT) {
    return {
      ok: false,
      response: fail(c, 429, "rate_limited", "认证失败次数过多，请稍后再试。"),
    };
  }
  const recordFailure = async () => {
    await c.env.DB.prepare(
      "INSERT INTO api_auth_attempts (ip_hash, attempted_at) VALUES (?, ?)",
    )
      .bind(ipHash, Date.now())
      .run();
  };

  const header = c.req.header("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    await recordFailure();
    return {
      ok: false,
      response: fail(c, 401, "unauthorized", "缺少有效的 API Token。"),
    };
  }
  const presentedHash = await sha256Hex(match[1].trim());
  const row = await c.env.DB.prepare("SELECT * FROM api_tokens WHERE token_hash = ?")
    .bind(presentedHash)
    .first<ApiTokenRow>();
  if (!row || !timingSafeHexEqual(row.token_hash, presentedHash) || row.revoked_at) {
    await recordFailure();
    return {
      ok: false,
      response: fail(c, 401, "unauthorized", "API Token 无效或已被吊销。"),
    };
  }
  const scopes = row.scopes.split(",").filter(Boolean) as TokenScope[];
  if (!scopes.includes(required)) {
    return {
      ok: false,
      response: fail(c, 403, "forbidden", `该 Token 没有 ${required} 权限。`),
    };
  }
  // Per-token fixed-window rate limit + last-used stamp.
  const now = Date.now();
  const windowStart = Math.floor(now / 60_000) * 60_000;
  const count = row.window_start === windowStart ? row.window_count + 1 : 1;
  if (count > API_RATE_LIMIT) {
    return {
      ok: false,
      response: fail(c, 429, "rate_limited", "请求过于频繁，请稍后再试。"),
    };
  }
  await c.env.DB.prepare(
    "UPDATE api_tokens SET last_used_at = ?, window_start = ?, window_count = ? WHERE id = ?",
  )
    .bind(now, windowStart, count, row.id)
    .run();
  return { ok: true, token: row, scopes };
}

apiV1.get("/health", (c) => ok(c, { status: "ok", version: "1.5.0" }));

apiV1.get("/site", async (c) => {
  const auth = await authenticateToken(c, "read");
  if (!auth.ok) return auth.response;
  const [settings, stats] = await Promise.all([
    getSettings(c.env),
    getSiteStats(c.env),
  ]);
  return ok(c, {
    ...publicSettings(settings),
    post_count: stats.postCount,
    image_count: stats.imageCount,
    latest_at: stats.latestAt,
  });
});

apiV1.get("/posts", async (c) => {
  const auth = await authenticateToken(c, "read");
  if (!auth.ok) return auth.response;
  return handleListPosts(c, true);
});

apiV1.get("/posts/:id", async (c) => {
  const auth = await authenticateToken(c, "read");
  if (!auth.ok) return auth.response;
  const post = await getPost(c.env, c.req.param("id"), true);
  if (!post) return fail(c, 404, "not_found", "动态不存在。");
  return ok(c, { post: serializePost(post) });
});

apiV1.post("/posts", async (c) => {
  const auth = await authenticateToken(c, "write");
  if (!auth.ok) return auth.response;
  return handleCreatePost(c, { requireIdempotencyKey: true, wrapPost: true });
});

apiV1.put("/posts/:id", async (c) => {
  const auth = await authenticateToken(c, "write");
  if (!auth.ok) return auth.response;
  return handleUpdatePost(c, { wrapPost: true });
});

apiV1.delete("/posts/:id", async (c) => {
  const auth = await authenticateToken(c, "delete");
  if (!auth.ok) return auth.response;
  return handleDeletePost(c);
});

/** API image upload: JPEG dual version (Scripting cannot encode WebP). */
apiV1.post("/media", async (c) => {
  const auth = await authenticateToken(c, "write");
  if (!auth.ok) return auth.response;
  return handleUploadMedia(c, "jpeg", {
    requireIdempotencyKey: true,
    wrapMedia: true,
  });
});
