import { Hono, type Context } from "hono";
import { AdminShell } from "../components/admin-shell";
import { CoverProfile } from "../components/cover-profile";
import { Layout, NotFoundPage } from "../components/layout";
import { PhotoWallGroups } from "../components/photo-wall";
import { PostCard } from "../components/post-card";
import { APPEARANCE_DEFAULTS, PRIMARY_PRESETS } from "../lib/appearance";
import {
  buildExportJson,
  buildExportMarkdown,
  exportFilename,
} from "../lib/export-data";
import { resolveVersions } from "../lib/images";
import { renderMarkdown } from "../lib/markdown";
import {
  crc32Update,
  zipCentralDirectory,
  zipDataDescriptor,
  zipLocalHeader,
  zipPatchCentralOffset,
  type ZipEntryMeta,
} from "../lib/batch3";
import {
  dayKey,
  decodeCursor,
  decodePhotoCursor,
  excerptFromMarkdown,
  firstLineExcerpt,
  formatDateTime,
  jsonForHtml,
  monthRange,
  parseMonthKey,
} from "../lib/util";
import { yearsAgoLabel, zonedDateParts } from "../lib/enhancements";
import { MOOD_OPTIONS, moodOption, normalizeSearchKeyword } from "../lib/post-meta";
import type { PostWithMedia } from "../services/store";
import { isAdmin } from "../middleware/auth";
import { authenticateToken } from "./api";
import {
  getPost,
  getRevision,
  getSettings,
  getYearReview,
  getSiteStats,
  getStorageStats,
  listAllPostsForExport,
  listArchiveMonths,
  listOptimizeCandidates,
  listRevisions,
  listOnThisDay,
  listPhotos,
  listPinnedPosts,
  listPosts,
  searchPosts,
  mediaUrls,
} from "../services/store";
import type { Env, MediaRow, SiteSettings } from "../types";

export const pages = new Hono<{ Bindings: Env }>();

const PAGE_SIZE = 10;

// HTML pages must never be long-cached; hashed /dist assets are (PRD 7.7).
pages.use("*", async (c, next) => {
  await next();
  if ((c.res.headers.get("content-type") ?? "").includes("text/html")) {
    c.res.headers.set("cache-control", "no-cache");
  }
});

pages.get("/", async (c) => {
  const settings = await getSettings(c.env);
  const admin = await isAdmin(c);
  const locateId = c.req.query("locate") ?? null;
  const month = parseMonthKey(c.req.query("month"));
  const range = month ? monthRange(month.key, settings.site_timezone) : null;
  const cursorParam = c.req.query("cursor") ?? null;
  const startCursor =
    cursorParam && decodeCursor(cursorParam) ? cursorParam : null;
  const showDiscovery = !month && !startCursor && !locateId;
  const [stats, archiveMonths, pinnedPosts, onThisDay] = await Promise.all([
    getSiteStats(c.env),
    listArchiveMonths(c.env, admin, settings.site_timezone),
    // Pinned section: homepage first page only. Archive views do not
    // repeat it (pinned posts appear in their month, marked); no-JS
    // cursor pages do not repeat it either.
    !month && !startCursor ? listPinnedPosts(c.env, admin) : Promise.resolve([]),
    showDiscovery
      ? listOnThisDay(c.env, admin, settings.site_timezone)
      : Promise.resolve([]),
  ]);
  const locateInPinned =
    locateId !== null && pinnedPosts.some((post) => post.id === locateId);
  // Publish-then-locate (PRD v1.5): when ?locate=<id> names a post the
  // viewer may see, keep paging until it is included (backdated posts
  // can sit pages deep), capped so the response stays bounded. Private
  // posts locate only for the admin; visitors get the normal feed. A
  // newly pinned post locates in the pinned section above, so the
  // normal feed (which excludes pinned) is not paged for it.
  let posts: PostWithMedia[] = [];
  let nextCursor: string | null = null;
  {
    let cursor: string | null = locateId ? null : startCursor;
    for (let page = 0; page < 20; page++) {
      const result = await listPosts(c.env, cursor, PAGE_SIZE, admin, {
        excludePinned: !month,
        range,
      });
      posts = posts.concat(result.posts);
      nextCursor = result.nextCursor;
      cursor = result.nextCursor;
      if (
        !locateId ||
        locateInPinned ||
        posts.some((post) => post.id === locateId) ||
        !cursor
      )
        break;
    }
  }
  const loadMoreHref = nextCursor
    ? `/?${month ? `month=${month.key}&` : ""}cursor=${encodeURIComponent(nextCursor)}`
    : null;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      showHeader={false}
      meta={{
        title: settings.site_name,
        description: settings.site_description || settings.site_name,
      }}
    >
      <CoverProfile
        settings={settings}
        isAdmin={admin}
        postCount={stats.postCount}
        imageCount={stats.imageCount}
        latestAt={stats.latestAt}
      />
      {onThisDay.length > 0 ? (
        <section class="tm-on-this-day" aria-label="那年今日">
          <h2 class="tm-on-this-day-title">那年今日</h2>
          <ul class="tm-on-this-day-list">
            {onThisDay.map((post) => {
              const years = yearsAgoLabel(
                zonedDateParts(post.created_at, settings.site_timezone).year,
                zonedDateParts(Date.now(), settings.site_timezone).year,
              );
              const excerpt =
                excerptFromMarkdown(post.content, 80) || "图片动态";
              const thumb = post.media[0] ? mediaUrls(post.media[0]).thumbUrl : null;
              return (
                <li>
                  <a class="tm-on-this-day-item" href={`/post/${post.id}`}>
                    {thumb ? (
                      <img
                        class="tm-on-this-day-thumb"
                        src={thumb}
                        alt=""
                        width={56}
                        height={56}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : null}
                    <span class="tm-on-this-day-body">
                      <span class="tm-on-this-day-meta">
                        {years}
                        {post.visibility === "private" ? " · 仅自己可见" : ""}
                        {post.pinned_at ? " · 置顶" : ""}
                      </span>
                      <span class="tm-on-this-day-excerpt">{excerpt}</span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {archiveMonths.length > 0 ? (
        <nav class="tm-archive" aria-label="年月归档">
          <a
            class={`tm-archive-chip${month ? "" : " is-active"}`}
            href="/"
            aria-current={month ? undefined : "page"}
          >
            全部
          </a>
          <a class="tm-archive-chip tm-archive-year" href="/year">
            年度回顾
          </a>
          {archiveMonths.map((entry) => (
            <a
              class={`tm-archive-chip${month?.key === entry.key ? " is-active" : ""}`}
              href={`/?month=${entry.key}`}
              aria-current={month?.key === entry.key ? "page" : undefined}
            >
              {entry.year}年{entry.month}月
              <span class="tm-archive-count">{entry.count}</span>
            </a>
          ))}
        </nav>
      ) : null}
      {month ? (
        <div class="tm-archive-head">
          <h2 class="tm-archive-title">
            {month.year}年{month.month}月
          </h2>
          <a class="tm-archive-back" href="/">
            ← 返回全部
          </a>
        </div>
      ) : null}
      {pinnedPosts.length > 0 ? (
        <section class="tm-pinned" aria-label="置顶动态">
          <div class="tm-pinned-posts">
            {pinnedPosts.map((post) => (
              <PostCard post={post} settings={settings} located={post.id === locateId} />
            ))}
          </div>
        </section>
      ) : null}
      {posts.length === 0 ? (
        pinnedPosts.length === 0 ? (
          <section class="tm-empty">
            <p class="tm-empty-title">
              {month ? "这个月还没有动态。" : "还没有动态。"}
            </p>
            <p>
              {month ? (
                <a class="tm-archive-back" href="/">
                  ← 返回全部
                </a>
              ) : (
                "第一篇小瞬间，马上就来。"
              )}
            </p>
          </section>
        ) : null
      ) : (
        <>
          {/* Continuous card feed (2026-12-29 卡片式): no date-group
              headings; auto-loaded cards append straight into #timeline. */}
          <div id="timeline" class="tm-feed">
            {posts.map((post) => (
              <PostCard post={post} settings={settings} located={post.id === locateId} />
            ))}
          </div>
          {nextCursor ? (
            <div class="tm-load-more-wrap">
              {/* Real link = no-JS fallback (server renders that page);
                  app.ts intercepts for auto-load / manual append. */}
              <a
                id="load-more"
                class="tm-btn tm-btn-secondary"
                href={loadMoreHref ?? undefined}
                data-cursor={nextCursor}
                data-month={month?.key}
              >
                加载更多
              </a>
              <div id="load-more-sentinel" aria-hidden="true"></div>
              <p
                class="tm-load-more-status"
                id="load-more-status"
                aria-live="polite"
              ></p>
            </div>
          ) : (
            <p class="tm-load-more-status" id="load-more-status" aria-live="polite">
              已经到底啦。
            </p>
          )}
        </>
      )}
      <button
        type="button"
        id="back-to-top"
        class="tm-back-to-top"
        aria-label="回到顶部"
        hidden
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 19V5" />
          <path d="m5 12 7-7 7 7" />
        </svg>
      </button>
    </Layout>,
  );
});

pages.get("/post/:id", async (c) => {
  const settings = await getSettings(c.env);
  const admin = await isAdmin(c);
  // Private posts 404 for visitors, indistinguishable from nonexistent.
  const post = await getPost(c.env, c.req.param("id"), admin);
  if (!post) return c.html(<NotFoundPage settings={settings} />, 404);
  const detailLabel = excerptFromMarkdown(post.content, 60) || "（图片动态）";
  const description =
    excerptFromMarkdown(post.content) || settings.site_description || "图片动态";
  const title = firstLineExcerpt(post.content)
    ? `${firstLineExcerpt(post.content)} · ${settings.site_name}`
    : `${settings.site_name} · ${formatDateTime(post.created_at)}`;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      meta={{ title, description, noindex: post.visibility === "private" }}
    >
      <nav class="tm-detail-nav" aria-label="返回">
        <a href="/" class="tm-back-link">
          ← 返回首页
        </a>
        <span class="tm-detail-actions">
          {admin ? (
            <>
              <a class="tm-detail-admin-link" href={`/admin/posts/${post.id}/edit`}>
                编辑
              </a>
              <button
                type="button"
                class="tm-detail-delete"
                data-delete-post={post.id}
                data-post-label={detailLabel}
                data-delete-redirect="/admin"
              >
                删除
              </button>
            </>
          ) : null}
        </span>
      </nav>
      <PostCard post={post} settings={settings} detail />
      {admin ? (
        <dialog id="delete-dialog" class="tm-delete-dialog" aria-labelledby="delete-dialog-title">
          <div class="tm-delete-dialog-box">
            <h3 id="delete-dialog-title">删除这篇动态？</h3>
            <p id="delete-dialog-text">
              动态会立即隐藏，删除后约 8 秒内可以撤销。
            </p>
            <p class="tm-alert tm-alert-error" id="delete-dialog-error" role="alert" hidden></p>
            <div class="tm-delete-dialog-actions">
              <button type="button" class="tm-btn tm-btn-ghost" id="delete-cancel">
                取消
              </button>
              <button type="button" class="tm-btn tm-btn-danger" id="delete-confirm">
                确认删除
              </button>
            </div>
          </div>
        </dialog>
      ) : null}
    </Layout>,
  );
});

const PHOTOS_PAGE_SIZE = 24;

/**
 * Photo album /photos (2026-12-29, Weibo 我的相册 style): every
 * visible post image grouped by month newest-first, left month label
 * + 3-column square grid, PhotoSwipe on click, corner link back to
 * the original post. Visitors see public images only; the admin also
 * sees private ones with a lock mark — the same口径 as feed/detail/
 * media proxy. Pagination reuses the cursor pattern: the load-more
 * link is a real link (no-JS renders that page server-side) and
 * app.ts auto-loads by fetching `?fragment=1`, an internal HTML
 * fragment endpoint with the identical per-request visibility check
 * (no new /api/v1 photo endpoint; Scripting is unchanged). The next
 * cursor travels in the X-Next-Cursor header.
 */
pages.get("/photos", async (c) => {
  const settings = await getSettings(c.env);
  const admin = await isAdmin(c);
  const cursorParam = c.req.query("cursor") ?? null;
  const cursor = cursorParam && decodePhotoCursor(cursorParam) ? cursorParam : null;
  const { photos, nextCursor, total } = await listPhotos(
    c.env,
    cursor,
    PHOTOS_PAGE_SIZE,
    admin,
  );
  if (c.req.query("fragment") === "1") {
    // Internal auto-load fragment: never cached, visibility decided
    // fresh on this request exactly like the full page.
    c.header("cache-control", "private, no-store");
    if (nextCursor) c.header("x-next-cursor", nextCursor);
    return c.html(
      <PhotoWallGroups photos={photos} timeZone={settings.site_timezone} />,
    );
  }
  const loadMoreHref = nextCursor
    ? `/photos?cursor=${encodeURIComponent(nextCursor)}`
    : null;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      meta={{
        title: `我的相册 · ${settings.site_name}`,
        description: `${settings.site_name} 的全部照片`,
        noindex: admin,
      }}
    >
      <nav aria-label="返回">
        <a href="/" class="tm-back-link">
          ← 返回首页
        </a>
      </nav>
      <div class="tm-photos-head">
        <h1 class="tm-photos-title">我的相册</h1>
        <span class="tm-photos-count">共 {total} 张</span>
      </div>
      {photos.length === 0 ? (
        <section class="tm-empty">
          <p class="tm-empty-title">还没有照片。</p>
          <p>
            <a class="tm-archive-back" href="/">
              ← 返回首页
            </a>
          </p>
        </section>
      ) : (
        <>
          <div id="photo-wall" class="tm-photo-wall" data-lightbox-group>
            <PhotoWallGroups photos={photos} timeZone={settings.site_timezone} />
          </div>
          {nextCursor ? (
            <div class="tm-load-more-wrap">
              <a
                id="photos-load-more"
                class="tm-btn tm-btn-secondary"
                href={loadMoreHref ?? undefined}
                data-cursor={nextCursor}
              >
                加载更多
              </a>
              <div id="photos-load-more-sentinel" aria-hidden="true"></div>
              <p
                class="tm-load-more-status"
                id="photos-load-more-status"
                aria-live="polite"
              ></p>
            </div>
          ) : (
            <p class="tm-load-more-status" id="photos-load-more-status" aria-live="polite">
              已经到底啦。
            </p>
          )}
        </>
      )}
      <button
        type="button"
        id="back-to-top"
        class="tm-back-to-top"
        aria-label="回到顶部"
        hidden
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M12 19V5" />
          <path d="m5 12 7-7 7 7" />
        </svg>
      </button>
    </Layout>,
  );
});

/** Cover/avatar objects, proxied from R2 site/ namespace. */
async function serveSiteAsset(
  c: Context<{ Bindings: Env }>,
  kind: "cover" | "avatar",
) {
  const settings = await getSettings(c.env);
  const asset = kind === "cover" ? settings.cover : settings.avatar;
  if (!asset) return c.text("Not found", 404);
  const object = await c.env.MEDIA.get(asset.key);
  if (!object) return c.text("Not found", 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("content-type", "image/webp");
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("etag", object.httpEtag);
  headers.set("x-content-type-options", "nosniff");
  if (object.size !== undefined) headers.set("content-length", String(object.size));
  if (c.req.header("if-none-match") === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
}

pages.get("/site/cover", (c) => serveSiteAsset(c, "cover"));
pages.get("/site/avatar", (c) => serveSiteAsset(c, "avatar"));

/**
 * Worker-proxied image access (PRD 10.6): /media/:id/thumb and
 * /media/:id/display serve the two stored versions; bare /media/:id keeps
 * working (display for dual-version rows, the single object for legacy).
 * Only ready media is public; deleting/deleted/failed rows 404.
 */
async function serveMedia(c: Context<{ Bindings: Env }>, variant: "thumb" | "display" | null) {
  const media = await c.env.DB.prepare("SELECT * FROM media WHERE id = ? AND status = 'ready'")
    .bind(c.req.param("id"))
    .first<MediaRow>();
  if (!media) return c.text("Not found", 404);
  // Private-post images (PRD v1.5 4.7): only the admin session or a
  // read-scoped Bearer token may fetch them; everyone else gets the
  // same 404 as a nonexistent image, and shared caches never store them.
  const owner = await c.env.DB.prepare(
    "SELECT visibility, deleted_at FROM posts WHERE id = ?",
  )
    .bind(media.post_id)
    .first<{ visibility: string; deleted_at: number | null }>();
  if (!owner || owner.deleted_at) return c.text("Not found", 404);
  // Detached media (21.16, kept only for edit history): admin-only,
  // same 404 as nonexistent for everyone else.
  if (media.detached_at && !(await isAdmin(c))) return c.text("Not found", 404);
  const isPrivate = owner.visibility === "private" || !!media.detached_at;
  if (isPrivate && !(await isAdmin(c))) {
    const auth = await authenticateToken(c, "read");
    if (!auth.ok) return c.text("Not found", 404);
  }
  const resolved = resolveVersions(media);
  const key = variant === "thumb" ? resolved.thumbKey : resolved.displayKey;
  const object = await c.env.MEDIA.get(key);
  if (!object) return c.text("Not found", 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set(
    "content-type",
    resolved.legacy
      ? media.mime_type
      : resolved.format === "jpeg"
        ? "image/jpeg"
        : "image/webp",
  );
  headers.set(
    "cache-control",
    isPrivate ? "private, no-store" : "public, max-age=31536000, immutable",
  );
  headers.set("etag", object.httpEtag);
  headers.set("x-content-type-options", "nosniff");
  if (object.size !== undefined) headers.set("content-length", String(object.size));
  if (c.req.header("if-none-match") === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
}

pages.get("/media/:id", (c) => serveMedia(c, null));
pages.get("/media/:id/:variant", (c) => {
  const variant = c.req.param("variant");
  if (variant !== "thumb" && variant !== "display") return c.text("Not found", 404);
  return serveMedia(c, variant);
});

pages.get("/login", async (c) => {
  if (await isAdmin(c)) return c.redirect("/admin");
  const settings = await getSettings(c.env);
  return c.html(
    <Layout
      settings={settings}
      kind="login"
      meta={{ title: `登录 · ${settings.site_name}`, description: "管理员登录" }}
    >
      <section class="mx-auto mt-8 w-full max-w-[420px]">
        <h1 class="text-xl font-bold">管理员登录</h1>
        <form id="login-form" class="mt-4 flex flex-col gap-4">
          <div>
            <label class="tm-label" for="login-password">
              密码
            </label>
            <input
              id="login-password"
              type="password"
              name="password"
              autocomplete="current-password"
              required
              autofocus
              class="tm-input"
            />
          </div>
          <p class="tm-alert tm-alert-error" id="login-error" role="alert" hidden></p>
          <button type="submit" class="tm-btn tm-btn-primary tm-btn-block" id="login-submit">
            登录
          </button>
        </form>
      </section>
    </Layout>,
  );
});

/**
 * Admin four sections (PRD v1.4 5.2): 动态 /admin, 写作台 /admin/new
 * (+ edit), 站点 /admin/settings, 数据 /admin/data. Every feature of
 * the old single admin page lives in exactly one section; unauthenticated
 * access to any of them redirects to /login.
 */
pages.get("/admin", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const locateId = c.req.query("locate") ?? null;
  // Admin search (21.2): backend only, private included. Visitors
  // have no search entry or route; unauthenticated already redirected.
  const keyword = normalizeSearchKeyword(c.req.query("q"));
  const searchCursor = c.req.query("cursor") ?? null;
  const { posts, nextCursor: searchNext } = keyword
    ? await searchPosts(c.env, keyword, searchCursor, 50)
    : { ...(await listPosts(c.env, null, 50, true)), nextCursor: null };
  return c.html(
    <Layout
      settings={settings}
      kind="admin"
      meta={{ title: `动态 · ${settings.site_name}`, description: "管理后台 · 动态" }}
    >
      <AdminShell
        heading="动态"
        section="posts"
        actions={(
          <a class="btn btn-primary" href="/admin/new">
            ＋ 写动态
          </a>
        )}
      >
        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">已发布动态</h2>
            <form method="get" action="/admin" class="tm-admin-search" role="search">
              <label class="sr-only" for="admin-search-q">搜索动态</label>
              <input
                id="admin-search-q"
                name="q"
                type="search"
                maxlength={100}
                value={keyword}
                placeholder="搜索自己的动态（含仅自己可见）"
                class="input input-bordered tm-admin-search-input"
              />
              <button type="submit" class="btn btn-outline min-h-11">搜索</button>
              {keyword ? (
                <a class="btn btn-ghost min-h-11" href="/admin">清除</a>
              ) : null}
            </form>
            <div class="tm-batch-bar" id="batch-bar">
              <button type="button" class="btn btn-ghost btn-sm min-h-11" id="batch-toggle" aria-pressed="false">
                批量管理
              </button>
              <span class="tm-batch-tools" id="batch-tools" hidden>
                <label class="tm-batch-check-all">
                  <input type="checkbox" class="checkbox" id="batch-select-all" />
                  全选本页
                </label>
                <span id="batch-count" aria-live="polite">已选 0 条</span>
                <button type="button" class="btn btn-ghost btn-sm min-h-11" data-batch-action="private">设为仅自己可见</button>
                <button type="button" class="btn btn-ghost btn-sm min-h-11" data-batch-action="public">恢复公开</button>
                <button type="button" class="btn btn-ghost btn-sm min-h-11" data-batch-action="pin">置顶</button>
                <button type="button" class="btn btn-ghost btn-sm min-h-11" data-batch-action="unpin">取消置顶</button>
                <button type="button" class="btn btn-ghost btn-sm min-h-11 text-error" data-batch-action="delete">删除</button>
              </span>
              <span class="text-sm" id="batch-status" role="status" aria-live="polite"></span>
            </div>
            {keyword ? (
              <p class="text-sm opacity-60" aria-live="polite">
                「{keyword}」共找到 {posts.length} 条{searchNext ? "（还有更多）" : ""}
              </p>
            ) : null}
            {posts.length === 0 ? (
              <p class="opacity-60">
                {keyword ? `没有找到包含「${keyword}」的动态。` : "还没有已发布的动态。"}
              </p>
            ) : (
              <ul class="divide-y divide-base-300">
                {posts.map((p) => {
                  const label =
                    excerptFromMarkdown(p.content, 60) || "（图片动态）";
                  return (
                    <li
                      id={`admin-post-${p.id}`}
                      class={`tm-admin-post-row flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2${p.id === locateId ? " is-located" : ""}`}
                    >
                      <label class="tm-batch-check" hidden>
                        <input
                          type="checkbox"
                          class="checkbox"
                          data-batch-select={p.id}
                          aria-label={`选择动态：${label}`}
                        />
                      </label>
                      <div class="flex min-w-0 flex-col">
                        <a href={`/post/${p.id}`} class="truncate font-medium">
                          {label}
                        </a>
                        <span class="text-sm opacity-60">
                          {formatDateTime(p.created_at)}
                          {p.media.length ? ` · ${p.media.length} 张图片` : ""}
                          {p.visibility === "private" ? " · 仅自己可见" : ""}
                          {p.pinned_at ? " · 置顶" : ""}
                          {moodOption(p.mood)
                            ? ` · ${moodOption(p.mood)!.icon} ${moodOption(p.mood)!.label}`
                            : ""}
                          {p.city ? ` · 📍 ${p.city}` : ""}
                        </span>
                      </div>
                      <div class="flex flex-wrap gap-1">
                        <a class="btn btn-ghost btn-sm min-h-11" href={`/post/${p.id}`}>
                          查看
                        </a>
                        <a class="btn btn-ghost btn-sm min-h-11" href={`/admin/posts/${p.id}/edit`}>
                          编辑
                        </a>
                        <a class="btn btn-ghost btn-sm min-h-11" href={`/admin/posts/${p.id}/history`}>
                          历史
                        </a>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm min-h-11"
                          data-pin-post={p.id}
                          data-pinned={p.pinned_at ? "1" : "0"}
                          aria-pressed={p.pinned_at ? "true" : "false"}
                        >
                          {p.pinned_at ? "取消置顶" : "置顶"}
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm min-h-11 text-error"
                          data-delete-post={p.id}
                          data-post-label={label}
                        >
                          删除
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {keyword && searchNext ? (
              <a
                class="btn btn-ghost min-h-11"
                href={`/admin?q=${encodeURIComponent(keyword)}&cursor=${encodeURIComponent(searchNext)}`}
              >
                下一页结果
              </a>
            ) : null}
          </div>
        </section>

        <dialog id="delete-dialog" class="modal" aria-labelledby="delete-dialog-title">
          <div class="modal-box">
            <h3 id="delete-dialog-title" class="text-lg font-bold">
              删除这篇动态？
            </h3>
            <p class="py-4" id="delete-dialog-text">
              动态会立即隐藏，删除后约 8 秒内可以撤销。
            </p>
            <p class="text-error" id="delete-dialog-error" role="alert" hidden></p>
            <div class="modal-action">
              <form method="dialog">
                <button class="btn btn-ghost" id="delete-cancel">
                  取消
                </button>
              </form>
              <button type="button" class="btn btn-error" id="delete-confirm">
                确认删除
              </button>
            </div>
          </div>
          <form method="dialog" class="modal-backdrop">
            <button aria-label="关闭">关闭</button>
          </form>
        </dialog>

      </AdminShell>
    </Layout>,
  );
});

pages.get("/admin/settings", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  return c.html(
    <Layout
      settings={settings}
      kind="admin"
      meta={{ title: `站点 · ${settings.site_name}`, description: "管理后台 · 站点" }}
    >
      <AdminShell heading="站点" section="settings">
        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">网站设置</h2>
            <form id="settings-form" class="flex flex-col gap-4">
              <div>
                <label class="label" for="settings-name">
                  <span class="label-text font-semibold">网站名称</span>
                </label>
                <input
                  id="settings-name"
                  name="site_name"
                  maxlength={60}
                  required
                  value={settings.site_name}
                  class="input input-bordered w-full"
                />
              </div>
              <div>
                <label class="label" for="settings-description">
                  <span class="label-text font-semibold">网站简介</span>
                </label>
                <textarea
                  id="settings-description"
                  name="site_description"
                  maxlength={200}
                  rows={2}
                  class="textarea textarea-bordered w-full"
                >
                  {settings.site_description}
                </textarea>
              </div>
              <div class="grid gap-4 sm:grid-cols-2">
                <div>
                  <span class="label"><span class="label-text font-semibold">封面图（压缩后 ≤300KB）</span></span>
                  {settings.cover ? (
                    <img id="cover-preview" src={settings.cover.url} alt="当前封面" width={settings.cover.width} height={settings.cover.height} class="mb-2 aspect-[3/1] w-full rounded-lg object-cover" />
                  ) : (
                    <img id="cover-preview" alt="当前封面" class="mb-2 aspect-[3/1] w-full rounded-lg object-cover" hidden />
                  )}
                  <div class="flex flex-wrap gap-2">
                    <label class="btn btn-outline min-h-11" for="cover-file">上传/替换封面</label>
                    <input id="cover-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" class="sr-only" />
                    <button type="button" class="btn btn-ghost min-h-11" id="cover-remove" hidden={!settings.cover}>移除封面</button>
                  </div>
                </div>
                <div>
                  <span class="label"><span class="label-text font-semibold">头像（方形，压缩后 ≤30KB）</span></span>
                  {settings.avatar ? (
                    <img id="avatar-preview" src={settings.avatar.url} alt="当前头像" width={settings.avatar.width} height={settings.avatar.height} class="mb-2 h-20 w-20 rounded-full object-cover" />
                  ) : (
                    <img id="avatar-preview" alt="当前头像" class="mb-2 h-20 w-20 rounded-full object-cover" hidden />
                  )}
                  <div class="flex flex-wrap gap-2">
                    <label class="btn btn-outline min-h-11" for="avatar-file">上传/替换头像</label>
                    <input id="avatar-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" class="sr-only" />
                    <button type="button" class="btn btn-ghost min-h-11" id="avatar-remove" hidden={!settings.avatar}>移除头像</button>
                  </div>
                </div>
              </div>
              <p class="min-h-6 text-success" id="site-asset-status" aria-live="polite"></p>
              <p class="min-h-6 text-success" id="settings-status" aria-live="polite"></p>
              <div>
                <button type="submit" class="btn btn-primary">
                  保存设置
                </button>
              </div>
            </form>
          </div>
        </section>

        <section class="card mt-4 border border-base-300 bg-base-100" aria-label="外观">
          <div class="card-body">
            <h2 class="card-title text-lg">外观</h2>
            <p class="text-sm opacity-60">
              选择主色即时预览（当前页与下方示例卡片同步变化），保存后全站生效（前台、后台、登录、照片墙）。页面为纯色底、卡片为实色表面；明暗跟随系统。
            </p>
            <form
              id="appearance-form"
              class="flex flex-col gap-4"
              data-default-primary={APPEARANCE_DEFAULTS.primary}
            >
              <div>
                <span class="label"><span class="label-text font-semibold">主色</span></span>
                <div class="flex flex-wrap items-center gap-2">
                  {PRIMARY_PRESETS.map((preset) => (
                    <button
                      type="button"
                      class={`tm-swatch${settings.appearance.primary === preset.value ? " is-active" : ""}`}
                      data-primary-preset={preset.value}
                      style={`background:${preset.value}`}
                      aria-label={`主色 ${preset.name} ${preset.value}`}
                      aria-pressed={settings.appearance.primary === preset.value ? "true" : "false"}
                      title={`${preset.name} ${preset.value}`}
                    ></button>
                  ))}
                  <input
                    id="appearance-primary-color"
                    type="color"
                    value={settings.appearance.primary}
                    class="tm-color-input"
                    aria-label="自定义主色"
                  />
                  <input
                    id="appearance-primary-text"
                    name="primary"
                    type="text"
                    value={settings.appearance.primary}
                    maxlength={7}
                    pattern="#[0-9a-fA-F]{6}"
                    class="input input-bordered w-28"
                    aria-label="主色色值（#rrggbb）"
                  />
                </div>
                <p class="mt-1 text-sm opacity-60">链接、按钮、标记与选中态使用主色；过浅的颜色会自动加深到可读对比度。</p>
              </div>
              <div class="tm-appearance-preview" aria-label="外观预览">
                <article class="tm-post">
                  <div class="tm-post-head">
                    {settings.avatar ? (
                      <img class="tm-post-avatar" src={settings.avatar.url} width={38} height={38} alt="" loading="lazy" decoding="async" />
                    ) : (
                      <span class="tm-post-avatar tm-post-avatar-fallback" aria-hidden="true">
                        {[...settings.site_name.trim()][0] ?? "T"}
                      </span>
                    )}
                    <span class="tm-post-author">{settings.site_name}</span>
                    <span class="tm-post-marks">
                      <span class="tm-pinned-badge">置顶</span>
                    </span>
                  </div>
                  <div class="tm-markdown tm-post-body">
                    <p>
                      这是外观预览卡片，换主色立刻能看到效果，
                      <a href="/photos">链接长这样</a>。
                    </p>
                  </div>
                  <div class="tm-post-foot">
                    <time class="tm-post-time">2026-12-29 00:15</time>
                  </div>
                </article>
              </div>
              <p class="min-h-6 text-success" id="appearance-status" aria-live="polite"></p>
              <div class="flex flex-wrap gap-2">
                <button type="submit" class="btn btn-primary">
                  保存外观
                </button>
                <button type="button" class="btn btn-ghost" id="appearance-reset">
                  恢复默认
                </button>
              </div>
            </form>
          </div>
        </section>

      </AdminShell>
    </Layout>,
  );
});

pages.get("/admin/data", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const stats = await getStorageStats(c.env);
  const optimizeCandidates = await listOptimizeCandidates(c.env);
  const optimizeCurrent = optimizeCandidates.reduce((sum, i) => sum + i.current_bytes, 0);
  const optimizeEstimated = optimizeCandidates.reduce((sum, i) => sum + i.estimated_bytes, 0);
  const tokenRows = await c.env.DB.prepare(
    "SELECT id, name, scopes, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY created_at DESC",
  ).all<{
    id: string;
    name: string;
    scopes: string;
    created_at: number;
    last_used_at: number | null;
    revoked_at: number | null;
  }>();
  const fmtBytes = (n: number) =>
    n >= 1024 * 1024 * 1024
      ? `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`
      : n >= 1024 * 1024
        ? `${(n / 1024 / 1024).toFixed(1)} MB`
        : `${(n / 1024).toFixed(0)} KB`;
  return c.html(
    <Layout
      settings={settings}
      kind="admin"
      meta={{ title: `数据 · ${settings.site_name}`, description: "管理后台 · 数据" }}
    >
      <AdminShell heading="数据" section="data">
        <section class="card mb-4 border border-base-300 bg-base-100" aria-label="存储统计">
          <div class="card-body">
            <h2 class="card-title text-lg">存储统计</h2>
            <dl class="grid grid-cols-3 gap-x-4 gap-y-2 text-sm">
              <div><dt class="opacity-60">动态总数</dt><dd class="text-base font-semibold" id="stat-posts">{stats.postCount}</dd></div>
              <div><dt class="opacity-60">图片总数</dt><dd class="text-base font-semibold" id="stat-images">{stats.imageCount}</dd></div>
              <div><dt class="opacity-60">总占用</dt><dd class="text-base font-semibold" id="stat-total">{fmtBytes(stats.totalBytes)}</dd></div>
            </dl>
            <details class="mt-3">
              <summary class="min-h-11 cursor-pointer py-2 font-semibold">详细信息</summary>
              <dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
                <div><dt class="opacity-60">缩略图 thumb</dt><dd id="stat-thumb">{fmtBytes(stats.thumbBytes)}</dd></div>
                <div><dt class="opacity-60">高清图 display</dt><dd id="stat-display">{fmtBytes(stats.displayBytes)}</dd></div>
                <div><dt class="opacity-60">存量单版本</dt><dd id="stat-legacy">{fmtBytes(stats.legacyBytes)}</dd></div>
                <div><dt class="opacity-60">封面</dt><dd id="stat-cover">{fmtBytes(stats.coverBytes)}</dd></div>
                <div><dt class="opacity-60">头像</dt><dd id="stat-avatar">{fmtBytes(stats.avatarBytes)}</dd></div>
                <div><dt class="opacity-60">待清理任务</dt><dd id="stat-cleanup">{stats.cleanupTasks}</dd></div>
                <div><dt class="opacity-60">暂存上传</dt><dd id="stat-pending">{stats.pendingUploads}</dd></div>
                <div><dt class="opacity-60">删除中图片</dt><dd id="stat-deleting">{stats.deletingMedia}</dd></div>
                <div><dt class="opacity-60">清理失败</dt><dd id="stat-failed">{stats.failedMedia}</dd></div>
              </dl>
              <p class="mt-2 text-sm opacity-60">按 D1 图片元数据汇总（含仅自己可见动态），与 R2 控制台实际用量可能略有偏差。首页信息区统计只算公开动态。删除动态后图片先隐藏、再由维护任务异步清理。</p>
            </details>
          </div>
        </section>

        <section class="card mt-4 border border-base-300 bg-base-100" aria-label="API Token">
          <div class="card-body">
            <h2 class="card-title text-lg">API Token</h2>
            <p class="text-sm opacity-60">
              供 Scripting 手机客户端等通过后台 API 发布、修改动态。Token 与管理员密码相互独立，生成后只显示一次，请立即复制保存；吊销后立即失效，不影响网页登录。
            </p>
            <form id="token-form" class="flex flex-wrap items-end gap-2">
              <div class="min-w-40 flex-1">
                <label class="label" for="token-name">
                  <span class="label-text font-semibold">名称</span>
                </label>
                <input id="token-name" name="name" maxlength={60} required placeholder="如：我的 iPhone" class="input input-bordered w-full" />
              </div>
              <label class="label cursor-pointer gap-2">
                <input type="checkbox" class="checkbox" id="token-scope-read" checked />
                <span class="label-text">读取</span>
              </label>
              <label class="label cursor-pointer gap-2">
                <input type="checkbox" class="checkbox" id="token-scope-write" checked />
                <span class="label-text">发布/修改</span>
              </label>
              <label class="label cursor-pointer gap-2">
                <input type="checkbox" class="checkbox" id="token-scope-delete" checked />
                <span class="label-text">删除</span>
              </label>
              <button type="submit" class="btn btn-primary min-h-11" id="token-create">
                生成 Token
              </button>
            </form>
            <p class="tm-alert tm-alert-info" id="token-created" role="status" hidden></p>
            <p class="min-h-6 text-error" id="token-error" role="alert"></p>
            {tokenRows.results.length === 0 ? (
              <p class="opacity-60">还没有 Token。</p>
            ) : (
              <ul class="divide-y divide-base-300" id="token-list">
                {tokenRows.results.map((t) => (
                  <li class="tm-token-row">
                    <div class="flex min-w-0 flex-col">
                      <span class="font-medium">
                        {t.name}
                        {t.revoked_at ? <span class="opacity-60">（已吊销）</span> : null}
                      </span>
                      <span class="text-sm opacity-60">
                        权限 {t.scopes} · 创建于 {formatDateTime(t.created_at)}
                        {t.last_used_at ? ` · 最近使用 ${formatDateTime(t.last_used_at)}` : " · 未使用"}
                      </span>
                    </div>
                    {!t.revoked_at ? (
                      <span class="ml-auto flex gap-1">
                        <button type="button" class="btn btn-ghost btn-sm min-h-11" data-rotate-token={t.id} data-token-name={t.name}>
                          轮换
                        </button>
                        <button type="button" class="btn btn-ghost btn-sm min-h-11 text-error" data-revoke-token={t.id} data-token-name={t.name}>
                          吊销
                        </button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section class="card mt-4 border border-base-300 bg-base-100" aria-label="图片优化">
          <div class="card-body">
            <h2 class="card-title text-lg">图片优化</h2>
            {optimizeCandidates.length === 0 ? (
              <p class="text-sm opacity-60">没有待优化的存量图片，已经是最优（全部为 WebP 双版本）。</p>
            ) : (
              <>
                <p class="text-sm opacity-60">
                  有 {optimizeCandidates.length} 张存量图片（早期单版本或 JPEG）可转为 WebP 双版本，
                  当前占用 {fmtBytes(optimizeCurrent)}，预计可省约 {fmtBytes(Math.max(0, optimizeCurrent - optimizeEstimated))}。
                  在本机浏览器逐张压缩转换，可随时中断，已完成的保留；转换失败或没变小的图片保持原样。
                </p>
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" class="btn btn-primary min-h-11" id="optimize-start">
                    开始优化
                  </button>
                  <button type="button" class="btn btn-ghost min-h-11" id="optimize-stop" hidden>
                    中断
                  </button>
                  <span class="text-sm" id="optimize-status" role="status" aria-live="polite"></span>
                </div>
              </>
            )}
          </div>
        </section>

        <section class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">数据导出</h2>
            <p class="text-sm opacity-60">
              导出全部未删除动态与站点设置，用于备份或迁移。JSON / Markdown 只含线上图片链接；
              完整备份包（zip）含数据文件与图片文件本身（高清图 display 版，含封面/头像与仅自己可见动态），可离线保存。
              均不包含密码、Session 与任何密钥。
            </p>
            <div class="flex flex-wrap gap-2">
              <a class="btn btn-outline min-h-11" href="/admin/export.json" download>
                导出 JSON
              </a>
              <a class="btn btn-outline min-h-11" href="/admin/export.md" download>
                导出 Markdown
              </a>
              <a class="btn btn-primary min-h-11" href="/admin/export.zip" download>
                导出完整备份包
              </a>
            </div>
          </div>
        </section>

      </AdminShell>
    </Layout>,
  );
});

/**
 * Admin data export (backup): JSON / Markdown downloads of every visible
 * post. Login required exactly like the other admin pages; responses are
 * attachments, never cached, and carry no secrets (see export-data.ts).
 */
async function serveExport(c: Context<{ Bindings: Env }>, ext: "json" | "md") {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const posts = await listAllPostsForExport(c.env);
  const origin = new URL(c.req.url).origin;
  const exportedAt = Date.now();
  const filename = exportFilename(dayKey(exportedAt, settings.site_timezone), ext);
  const headers = {
    "content-disposition": `attachment; filename="${filename}"`,
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
  };
  if (ext === "json") {
    return c.body(JSON.stringify(buildExportJson(settings, posts, origin, exportedAt), null, 2), 200, {
      ...headers,
      "content-type": "application/json; charset=utf-8",
    });
  }
  return c.body(buildExportMarkdown(settings, posts, origin, exportedAt), 200, {
    ...headers,
    "content-type": "text/markdown; charset=utf-8",
  });
}

pages.get("/admin/export.json", (c) => serveExport(c, "json"));
pages.get("/admin/export.md", (c) => serveExport(c, "md"));

/**
 * Year in review (21.15): read-only yearly summary. Visitors aggregate
 * public posts only; the admin's view includes private posts and the
 * page states that口径 explicitly. Featured photos jump to the
 * original post (same destination as the photo-wall caption).
 */
pages.get("/year", async (c) => {
  const settings = await getSettings(c.env);
  const admin = await isAdmin(c);
  const yearParam = Number(c.req.query("y"));
  const requested =
    Number.isInteger(yearParam) && yearParam >= 2000 && yearParam <= 2100
      ? yearParam
      : null;
  const { years, review, featured } = await getYearReview(
    c.env,
    admin,
    settings.site_timezone,
    requested,
  );
  const maxMonth = review ? Math.max(1, ...review.months) : 1;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      meta={{
        title: review
          ? `${review.year} 年度回顾 · ${settings.site_name}`
          : `年度回顾 · ${settings.site_name}`,
        description: `${settings.site_name} 的年度回顾`,
        noindex: admin,
      }}
    >
      <nav aria-label="返回">
        <a href="/" class="tm-back-link">← 返回首页</a>
      </nav>
      <div class="tm-photos-head">
        <h1 class="tm-photos-title">年度回顾</h1>
        {review ? <span class="tm-photos-count">{review.year} 年</span> : null}
      </div>
      {years.length > 0 ? (
        <nav class="tm-archive" aria-label="选择年份">
          {years.map((year) => (
            <a
              class={`tm-archive-chip${review?.year === year ? " is-active" : ""}`}
              href={`/year?y=${year}`}
              aria-current={review?.year === year ? "page" : undefined}
            >
              {year}年
            </a>
          ))}
        </nav>
      ) : null}
      {!review ? (
        <section class="tm-empty">
          <p class="tm-empty-title">还没有可回顾的动态。</p>
          <p><a class="tm-archive-back" href="/">← 返回首页</a></p>
        </section>
      ) : (
        <>
          <p class="tm-year-scope">
            {admin
              ? "管理员视图：统计含仅自己可见动态（首页信息区只统计公开，两处口径不同）。"
              : "统计只含公开动态。"}
          </p>
          <dl class="tm-year-stats">
            <div><dt>动态</dt><dd>{review.postCount} 条</dd></div>
            <div><dt>图片</dt><dd>{review.imageCount} 张</dd></div>
            <div>
              <dt>最勤月份</dt>
              <dd>
                {review.busiestMonth
                  ? `${review.busiestMonth} 月 · ${review.busiestCount} 条`
                  : "—"}
              </dd>
            </div>
          </dl>
          <section aria-label="月份分布" class="tm-year-months">
            {review.months.map((count, index) => (
              <div class="tm-year-month">
                <span class="tm-year-month-label">{index + 1}月</span>
                <span class="tm-year-month-bar" aria-hidden="true">
                  <span style={`width:${Math.round((count / maxMonth) * 100)}%`}></span>
                </span>
                <span class="tm-year-month-count">{count}</span>
              </div>
            ))}
          </section>
          {featured.length > 0 ? (
            <section aria-label="精选照片">
              <h2 class="tm-year-featured-title">精选照片</h2>
              <div class="tm-year-grid">
                {featured.map((item) => {
                  const urls = mediaUrls(item.media);
                  return (
                    <a
                      class="tm-year-photo"
                      href={`/post/${item.postId}`}
                      aria-label={`查看原动态（${formatDateTime(item.postCreatedAt)}）`}
                    >
                      <img
                        src={urls.thumbUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                      {item.visibility === "private" ? (
                        <span class="tm-year-lock" aria-label="仅自己可见">🔒</span>
                      ) : null}
                    </a>
                  );
                })}
              </div>
            </section>
          ) : null}
        </>
      )}
    </Layout>,
  );
});

/**
 * Edit history (21.16): admin-only list + read-only preview + restore.
 * Visitors have no route here; unauthenticated redirects to login.
 */
pages.get("/admin/posts/:id/history", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const postId = c.req.param("id");
  const post = await getPost(c.env, postId, true);
  if (!post) return c.html(<NotFoundPage settings={settings} />, 404);
  const revisions = await listRevisions(c.env, postId);
  const viewId = c.req.query("v") ?? null;
  const viewing = viewId ? await getRevision(c.env, postId, viewId) : null;
  const viewingMedia = viewing
    ? (
        await Promise.all(
          viewing.snapshot.media_ids.map((id) =>
            c.env.DB.prepare("SELECT * FROM media WHERE id = ? AND status = 'ready'")
              .bind(id)
              .first<MediaRow>(),
          ),
        )
      ).filter((row): row is MediaRow => !!row)
    : [];
  return c.html(
    <Layout
      settings={settings}
      kind="admin"
      meta={{ title: `编辑历史 · ${settings.site_name}`, description: "管理后台 · 编辑历史" }}
    >
      <AdminShell
        heading="编辑历史"
        section="posts"
        actions={(
          <a class="btn btn-ghost" href={`/admin/posts/${postId}/edit`}>
            返回编辑
          </a>
        )}
      >
        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">
              {excerptFromMarkdown(post.content, 40) || "（图片动态）"}
            </h2>
            <p class="text-sm opacity-60">
              每次编辑保存都会留存上一版（最多保留 20 版）。恢复某一版前，当前版也会进入历史，可再恢复回来。
            </p>
            {revisions.length === 0 ? (
              <p class="opacity-60">还没有历史版本，编辑保存后这里会出现上一版。</p>
            ) : (
              <ul class="divide-y divide-base-300">
                {revisions.map((revision) => (
                  <li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                    <div class="flex min-w-0 flex-col">
                      <span class="truncate font-medium">
                        {excerptFromMarkdown(revision.snapshot.content, 60) || "（图片动态）"}
                      </span>
                      <span class="text-sm opacity-60">
                        保存于 {formatDateTime(revision.created_at)}
                        {revision.snapshot.media_ids.length
                          ? ` · ${revision.snapshot.media_ids.length} 张图片`
                          : ""}
                        {revision.snapshot.visibility === "private" ? " · 仅自己可见" : ""}
                        {revision.snapshot.pinned_at ? " · 置顶" : ""}
                        {revision.snapshot.city ? ` · 📍 ${revision.snapshot.city}` : ""}
                      </span>
                    </div>
                    <div class="flex gap-1">
                      <a
                        class="btn btn-ghost btn-sm min-h-11"
                        href={`/admin/posts/${postId}/history?v=${revision.id}`}
                      >
                        查看
                      </a>
                      <button
                        type="button"
                        class="btn btn-ghost btn-sm min-h-11"
                        data-restore-revision={revision.id}
                        data-post-id={postId}
                      >
                        恢复此版
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p class="text-sm" id="history-status" role="status" aria-live="polite"></p>
            {viewing ? (
              <article class="tm-history-preview" aria-label="历史版本预览">
                <h3 class="font-semibold">
                  版本预览（{formatDateTime(viewing.created_at)} 保存的上一版）
                </h3>
                <p class="text-sm opacity-60">
                  动态日期 {formatDateTime(viewing.snapshot.created_at)}
                  {viewing.snapshot.visibility === "private" ? " · 仅自己可见" : " · 公开"}
                  {viewing.snapshot.pinned_at ? " · 置顶" : ""}
                </p>
                <div
                  class="tm-markdown"
                  dangerouslySetInnerHTML={{
                    __html: renderMarkdown(viewing.snapshot.content),
                  }}
                />
                {viewingMedia.length > 0 ? (
                  <div class="tm-year-grid">
                    {viewingMedia.map((media) => (
                      <span class="tm-year-photo">
                        <img src={mediaUrls(media).thumbUrl} alt="" loading="lazy" decoding="async" />
                      </span>
                    ))}
                  </div>
                ) : null}
              </article>
            ) : null}
          </div>
        </section>
      </AdminShell>
    </Layout>,
  );
});

/**
 * Full backup package (21.10): streaming store-only zip with data.json
 * (same口径 as the JSON export, plus package-relative image paths)
 * and the display image files themselves, cover/avatar included.
 * Admin session only; never contains passwords, sessions or tokens.
 * Bodies stream from R2 chunk by chunk — nothing is fully buffered.
 */
const BACKUP_MAX_BYTES = 500 * 1024 * 1024;

pages.get("/admin/export.zip", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const posts = await listAllPostsForExport(c.env);
  const origin = new URL(c.req.url).origin;
  const exportedAt = Date.now();

  interface BackupFile {
    name: string;
    key: string;
    size: number;
  }
  const files: BackupFile[] = [];
  const extOf = (format: string | null) => (format === "jpeg" ? "jpg" : format === "png" ? "png" : "webp");
  for (const post of posts) {
    post.media.forEach((media, index) => {
      const resolved = resolveVersions(media);
      files.push({
        name: `images/${post.id}/${String(index + 1).padStart(2, "0")}-${media.id}.${extOf(resolved.format)}`,
        key: resolved.displayKey,
        size: resolved.displaySize,
      });
    });
  }
  if (settings.cover) {
    files.push({ name: "site/cover.webp", key: settings.cover.key, size: settings.cover.size });
  }
  if (settings.avatar) {
    files.push({ name: "site/avatar.webp", key: settings.avatar.key, size: settings.avatar.size });
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > BACKUP_MAX_BYTES) {
    return c.text(
      `备份包图片总计约 ${Math.round(totalBytes / 1024 / 1024)} MB，超过单包上限 500 MB，请先导出 JSON 并单独备份 R2。`,
      413,
    );
  }

  const data = buildExportJson(settings, posts, origin, exportedAt) as {
    site: { cover: Record<string, unknown> | null; avatar: Record<string, unknown> | null };
    posts: { images: Record<string, unknown>[] }[];
  };
  let fileIndex = 0;
  for (const post of data.posts) {
    for (const image of post.images) {
      image.package_path = files[fileIndex++]?.name ?? null;
    }
  }
  if (data.site.cover) data.site.cover.package_path = "site/cover.webp";
  if (data.site.avatar) data.site.avatar.package_path = "site/avatar.webp";
  const dataJson = new TextEncoder().encode(JSON.stringify(data, null, 2));
  const readme = new TextEncoder().encode(
    [
      "Tiny Moments 完整备份包",
      "",
      "- data.json：站点设置与全部未删除动态（含仅自己可见，已标注 visibility），",
      "  每张图片的 package_path 指向包内文件（高清图 display 版）。",
      "- images/：动态图片文件；site/：封面与头像（如有）。",
      "- 本包不包含管理员密码、Session、API Token 或任何密钥。",
      "",
    ].join("\n"),
  );

  const env = c.env;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const entries: ZipEntryMeta[] = [];
      let offset = 0;
      const write = (chunk: Uint8Array) => {
        controller.enqueue(chunk);
        offset += chunk.length;
      };
      const writeEntry = async (
        name: string,
        body: AsyncIterable<Uint8Array> | Uint8Array,
      ) => {
        const entryOffset = offset;
        write(zipLocalHeader(name, exportedAt));
        let crc = 0;
        let size = 0;
        const chunks: AsyncIterable<Uint8Array> =
          body instanceof Uint8Array
            ? (async function* () { yield body; })()
            : body;
        for await (const chunk of chunks) {
          crc = crc32Update(crc, chunk);
          size += chunk.length;
          write(chunk);
        }
        write(zipDataDescriptor(crc, size));
        entries.push({ name, crc, size, offset: entryOffset });
      };
      try {
        await writeEntry("data.json", dataJson);
        await writeEntry("README.txt", readme);
        for (const file of files) {
          const object = await env.MEDIA.get(file.key);
          if (!object) continue; // missing object: data.json still lists it
          const reader = object.body.getReader();
          await writeEntry(
            file.name,
            (async function* () {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) yield value;
              }
            })(),
          );
        }
        write(zipPatchCentralOffset(zipCentralDirectory(entries, exportedAt), offset));
        controller.close();
      } catch (error) {
        console.error("Backup zip stream failed", { error: String(error) });
        controller.error(error);
      }
    },
  });
  const filename = `tiny-moments-backup-${dayKey(exportedAt, settings.site_timezone).replace(/-/g, "")}.zip`;
  return new Response(stream, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
});

interface EditorInitial {
  mode: "new" | "edit";
  post: {
    id: string;
    content: string;
    visibility: string;
    pinned: boolean;
    mood: string | null;
    city: string | null;
    /** Epoch ms; the editor prefills the 动态日期 input from this. */
    created_at: number;
    media: { id: string; url: string; display_size: number | null; thumb_size: number | null }[];
  } | null;
}

function EditorPage(props: { settings: SiteSettings; initial: EditorInitial }) {
  const { settings, initial } = props;
  const heading = initial.mode === "new" ? "新建动态" : "编辑动态";
  const submitLabel = initial.mode === "new" ? "发布" : "保存";
  return (
    <Layout
      settings={settings}
      kind="editor"
      meta={{ title: `${heading} · ${settings.site_name}`, description: heading }}
    >
      <AdminShell
        heading={heading}
        section="write"
        actions={
          <a class="btn btn-ghost" href="/admin">
            返回动态列表
          </a>
        }
      >
        <form id="editor-form" class="tm-editor flex flex-col gap-4" novalidate>
          <div id="draft-banner" class="tm-alert tm-alert-info" hidden>
            <span>发现未发布的本地暂存，要恢复吗？</span>
            <span class="flex gap-2">
              <button type="button" class="tm-btn tm-btn-secondary" id="draft-restore">恢复暂存</button>
              <button type="button" class="tm-btn tm-btn-ghost" id="draft-discard">放弃</button>
            </span>
          </div>
          <div class="tm-write">
            <div class="tm-write-tabs" role="tablist" aria-label="编辑与预览">
              <button type="button" class="tm-write-tab" id="tab-edit" role="tab" aria-selected="true" aria-controls="write-edit-pane">
                编辑
              </button>
              <button type="button" class="tm-write-tab" id="tab-preview" role="tab" aria-selected="false" aria-controls="write-preview-pane">
                预览
              </button>
            </div>
            <div class="tm-write-pane" id="write-edit-pane" role="tabpanel" aria-labelledby="tab-edit">
              <label class="tm-label" for="content">
                正文（Markdown）
              </label>
              <textarea
                id="content"
                name="content"
                rows={10}
                maxlength={20000}
                placeholder="写点什么…支持 Markdown，可粘贴图片"
                class="tm-textarea"
              >
                {initial.post?.content ?? ""}
              </textarea>
            </div>
            <div class="tm-write-pane" id="write-preview-pane" role="tabpanel" aria-labelledby="tab-preview" hidden>
              <span class="tm-label">预览（与公开页同款渲染）</span>
              <div id="write-preview" class="tm-markdown tm-write-preview" aria-live="polite"></div>
            </div>
          </div>
          <p class="tm-embed-hint text-sm opacity-70" id="embed-hint" aria-live="polite" hidden></p>

          <div>
            <span class="tm-label">图片（最多 12 张，可拖入或粘贴）</span>
            <div class="flex flex-wrap gap-2">
              <label class="tm-btn tm-btn-primary flex-1 sm:flex-none" for="photos" id="photos-label">
                从相册选择
              </label>
              <input
                id="photos"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,image/gif"
                multiple
                class="sr-only"
              />
              <label class="tm-btn tm-btn-secondary flex-1 sm:flex-none" for="camera" id="camera-label">
                拍照
              </label>
              <input
                id="camera"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                class="sr-only"
              />
            </div>
            <p class="mt-2 text-sm opacity-70" id="photo-count" aria-live="polite"></p>
            <ul id="photo-list" class="tm-queue mt-2"></ul>
          </div>

          <div>
            <label class="tm-label" for="editor-date">
              动态日期（可选）
            </label>
            <div class="flex flex-wrap items-center gap-2">
              <input
                id="editor-date"
                name="post_date"
                type="datetime-local"
                class="tm-input tm-date-input"
                aria-describedby="editor-date-hint"
              />
              <button
                type="button"
                class="tm-btn tm-btn-ghost"
                id="editor-date-clear"
                title="清除日期，保存后改为现在"
              >
                清除
              </button>
            </div>
            <p class="mt-1 text-sm opacity-70" id="editor-date-hint">
              {initial.mode === "edit"
                ? "已预填原动态日期；清除后保存将改为现在。动态会按这个日期进入时间线与日期分组。"
                : "补发旧照片时填写，留空为现在。动态会按这个日期进入时间线与日期分组。"}
            </p>
          </div>

          <div>
            <span class="tm-label" id="editor-mood-label">心情 / 天气（可选）</span>
            <div class="tm-mood-row" role="group" aria-labelledby="editor-mood-label">
              {MOOD_OPTIONS.map((option) => (
                <button
                  type="button"
                  class={`tm-mood-option${initial.post?.mood === option.value ? " is-active" : ""}`}
                  data-mood-option={option.value}
                  aria-pressed={initial.post?.mood === option.value ? "true" : "false"}
                >
                  <span aria-hidden="true">{option.icon}</span> {option.label}
                </button>
              ))}
            </div>
            <p class="mt-1 text-sm opacity-70">点选一个小标记显示在卡片时间旁，再点一次取消；不选不显示。</p>
          </div>

          <div>
            <label class="tm-label" for="editor-city">地点 · 城市（可选）</label>
            <div class="flex flex-wrap items-center gap-2">
              <input
                id="editor-city"
                name="city"
                type="text"
                maxlength={30}
                value={initial.post?.city ?? ""}
                placeholder="如：武汉"
                autocomplete="off"
                class="tm-input tm-city-input"
                aria-describedby="editor-city-hint"
              />
              <button type="button" class="tm-btn tm-btn-secondary" id="editor-locate">
                📍 定位到城市
              </button>
            </div>
            <p class="mt-1 text-sm opacity-70" id="editor-city-hint">
              只保存城市名，不保存坐标、区县或街道。点「定位到城市」后，浏览器坐标会直接发送给
              BigDataCloud 换取城市名，本站服务器不接收、不保存坐标；也可以直接手填或留空。
            </p>
            <p class="mt-1 text-sm" id="editor-city-status" aria-live="polite"></p>
          </div>

          <div>
            <label class="tm-private-row" for="editor-private">
              <input
                id="editor-private"
                name="visibility_private"
                type="checkbox"
                class="toggle"
                checked={initial.post?.visibility === "private"}
              />
              <span class="tm-private-label">仅自己可见</span>
              <span class="tm-private-hint">开启后访客看不到这篇动态，只有你登录后能看到。</span>
            </label>
          </div>

          <div>
            <label class="tm-private-row" for="editor-pinned">
              <input
                id="editor-pinned"
                name="pinned"
                type="checkbox"
                class="toggle"
                checked={initial.post?.pinned === true}
              />
              <span class="tm-private-label">置顶</span>
              <span class="tm-private-hint">开启后这篇动态会展示在首页信息区下方的置顶区。</span>
            </label>
          </div>

          <p class="tm-alert tm-alert-error" id="editor-error" role="alert" hidden></p>
          <div class="tm-publish-bar">
            <span class="tm-editor-count" id="editor-count" aria-live="polite"></span>
            <span class="tm-publish-status" id="publish-summary" aria-live="polite"></span>
            <button type="submit" class="tm-btn tm-btn-primary" id="publish">
              {submitLabel}
            </button>
          </div>
        </form>
        <script
          type="application/json"
          id="editor-initial"
          dangerouslySetInnerHTML={{ __html: jsonForHtml(initial) }}
        />
      </AdminShell>
    </Layout>
  );
}

pages.get("/admin/new", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  return c.html(<EditorPage settings={settings} initial={{ mode: "new", post: null }} />);
});

pages.get("/admin/posts/:id/edit", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const post = await getPost(c.env, c.req.param("id"), true);
  if (!post) return c.html(<NotFoundPage settings={settings} />, 404);
  return c.html(
    <EditorPage
      settings={settings}
      initial={{
        mode: "edit",
        post: {
          id: post.id,
          content: post.content,
          visibility: post.visibility,
          pinned: post.pinned_at !== null && post.pinned_at !== undefined,
          mood: post.mood ?? null,
          city: post.city ?? null,
          created_at: post.created_at,
          media: post.media.map((m) => {
            const resolved = resolveVersions(m);
            return {
              id: m.id,
              url: mediaUrls(m).thumbUrl,
              display_size: resolved.displaySize,
              thumb_size: resolved.thumbSize,
            };
          }),
        },
      }}
    />,
  );
});
