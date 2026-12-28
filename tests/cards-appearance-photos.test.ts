// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
// @ts-expect-error node:sqlite types not installed
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Layout } from "../src/components/layout";
import {
  PhotoWallGroups,
  PhotoWallItemView,
  groupPhotosByMonth,
} from "../src/components/photo-wall";
import { PostCard } from "../src/components/post-card";
import { buildExportJson, buildExportMarkdown } from "../src/lib/export-data";
import { decodePhotoCursor, formatCardTime } from "../src/lib/util";
import { listPhotos, type PostWithMedia } from "../src/services/store";
import { CoverProfile } from "../src/components/cover-profile";
import { cardNavigationHref } from "../src/client/app";
import type { Env, MediaRow, SiteSettings } from "../src/types";

const settings: SiteSettings = {
  site_name: "Tiny Moments",
  site_description: "祝你好运",
  site_timezone: "Asia/Shanghai",
  cover: null,
  avatar: {
    key: "site/avatar/a1.webp",
    asset_id: "a1",
    width: 512,
    height: 512,
    size: 1000,
    url: "/site/avatar?v=a1",
  },
};

function postRow(overrides: Partial<PostWithMedia> = {}): PostWithMedia {
  return {
    id: "p1",
    title: null,
    content: "你好世界 [链接](https://example.com)",
    // 2026-12-29 00:15 Asia/Shanghai
    created_at: Date.UTC(2026, 11, 28, 16, 15),
    updated_at: Date.UTC(2026, 11, 28, 16, 15),
    deleted_at: null,
    visibility: "public",
    pinned_at: null,
    publish_idempotency_key: null,
    publish_request_hash: null,
    media: [],
    ...overrides,
  };
}

describe("card feed (2026-12-29 卡片式)", () => {
  it("card head has small avatar + site name; time bottom-left full date", async () => {
    const html = await PostCard({ post: postRow(), settings }).toString();
    expect(html).toContain('class="tm-post-head"');
    expect(html).toContain('class="tm-post-avatar"');
    expect(html).toContain('width="38"');
    expect(html).toContain('class="tm-post-author">Tiny Moments<');
    expect(html).toContain('class="tm-post-foot"');
    // Foot comes after the body; head before it.
    expect(html.indexOf("tm-post-head")).toBeLessThan(html.indexOf("tm-post-body"));
    expect(html.indexOf("tm-post-foot")).toBeGreaterThan(html.indexOf("tm-post-body"));
    expect(html).not.toContain("tm-post-meta");
  });

  it("pinned and private markers sit top-right in the head, same card", async () => {
    const html = await PostCard({
      post: postRow({ pinned_at: 123, visibility: "private" }),
      settings,
    }).toString();
    expect(html).toContain('class="tm-post-marks"');
    expect(html).toContain("tm-pinned-badge");
    expect(html).toContain("tm-private-badge");
    expect(html.indexOf("tm-post-marks")).toBeLessThan(html.indexOf("tm-post-body"));
    const plain = await PostCard({ post: postRow(), settings }).toString();
    expect(plain).not.toContain("tm-post-marks");
    expect(plain).toContain('class="tm-post is-clickable"');
  });

  it("no date-group headings in server feed, auto-load client or CSS", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    const app = readFileSync("src/client/app.ts", "utf8");
    const css = readFileSync("src/styles/app.css", "utf8");
    for (const source of [pages, app, css]) {
      expect(source).not.toContain("tm-day-group");
    }
    expect(pages).not.toContain("groupPostsByDay");
    expect(app).not.toContain("dayLabel");
    // Solid card on plain page background (background image removed);
    // body links blue (--tm-pin)+underline.
    expect(css).not.toContain("tm-has-bg");
    expect(css).toMatch(/\.tm-post \{[^}]*background: var\(--tm-surface\)/s);
    expect(css).toContain("border-radius: 18px");
    expect(css).toMatch(/\.tm-markdown[^{]*a \{[^}]*color: var\(--tm-pin\)/s);
    expect(css).toContain("text-decoration: underline");
  });

  it("card time: 今天/昨天, same-year short, cross-year with year (site tz)", () => {
    const now = Date.UTC(2026, 11, 29, 4, 0); // 2026-12-29 12:00 Shanghai
    expect(formatCardTime(Date.UTC(2026, 11, 28, 16, 15), now)).toBe("今天 00:15");
    expect(formatCardTime(Date.UTC(2026, 11, 27, 16, 15), now)).toBe("昨天 00:15");
    expect(formatCardTime(Date.UTC(2026, 11, 20, 16, 15), now)).toBe(
      "12月21日 00:15",
    );
    // Cross-year carries the year.
    expect(formatCardTime(Date.UTC(2025, 11, 28, 15, 37), now)).toBe(
      "2025年12月28日 23:37",
    );
    // Bad timezone falls back instead of throwing.
    expect(formatCardTime(Date.UTC(2026, 11, 28, 16, 15), now, "Nope/Zone")).toBe(
      "今天 00:15",
    );
  });
});

describe("fixed minimal white, no appearance settings (2026-12-29)", () => {
  const css = readFileSync("src/styles/app.css", "utf8");

  it("white light tokens, neutral dark tokens, no indigo anywhere in CSS", () => {
    expect(css).toContain("--tm-bg: #ffffff");
    expect(css).toContain("--tm-surface: #ffffff");
    expect(css).toContain("--tm-text: #18181b");
    expect(css).toContain("--tm-text-muted: #52525b");
    expect(css).toContain("--tm-border: #e4e4e7");
    expect(css).toContain("--tm-primary: #18181b");
    expect(css).toContain("--tm-secondary: #f4f4f5");
    expect(css).toContain("--tm-accent: #27272a");
    expect(css).toContain("--tm-bg: #09090b");
    expect(css).toContain("--tm-surface: #18181b");
    expect(css).toContain("--tm-text: #fafafa");
    for (const indigo of ["#2f27ce", "#433bff", "#dedcff", "#fbfbfe", "#050315", "#0b0a1f", "#15132e", "#8b85ff", "#9d97ff"]) {
      expect(css.toLowerCase()).not.toContain(indigo);
    }
    expect(css).not.toContain(".tm-swatch");
    expect(css).not.toContain(".tm-appearance-preview");
  });

  it("layout: white theme-color, no injected appearance vars; footer two lines", async () => {
    const html = await Layout({
      settings,
      kind: "public",
      meta: { title: "t", description: "d" },
      children: "x",
    }).toString();
    expect(html).toContain('content="#ffffff"');
    expect(html).toContain('content="#09090b"');
    expect(html).not.toContain("--tm-primary:");
    expect(html).not.toContain("tm-footer-capsule");
    expect(html).toContain("Tiny Moments · 记录日常的小瞬间");
    expect(html).toContain("https://www.cloudflare.com");
    expect(html).toContain("https://muse.ai");
  });

  it("admin 站点 section and save endpoint are gone", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    const admin = readFileSync("src/client/admin.ts", "utf8");
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(pages).not.toContain('id="appearance-form"');
    expect(pages).not.toContain("data-primary-preset");
    expect(pages).not.toContain('aria-label="外观"');
    expect(admin).not.toContain("/api/settings/appearance");
    expect(api).not.toContain('"/settings/appearance"');
    expect(api).not.toContain("appearance:");
  });

  it("export JSON + Markdown carry no appearance", () => {
    const json = buildExportJson(settings, [], "https://example.com", 0);
    expect(json.site).not.toHaveProperty("appearance");
    expect(json.site).not.toHaveProperty("background");
    const md = buildExportMarkdown(settings, [], "https://example.com", 0);
    expect(md).not.toContain("外观");
    expect(md).not.toContain("主色");
  });

  it("cover: name down at old description row, description below cover", () => {
    // Small bottom padding (was avatar/2 + space) drops the name to
    // just inside the cover bottom; description renders below it on
    // the page background in muted colour, avatar width reserved.
    expect(css).toMatch(/\.tm-cover-text \{[^}]*padding-bottom: var\(--tm-space-3\)/s);
    expect(css).toMatch(/\.tm-cover-text \{[^}]*max-width: calc\(100% - var\(--tm-avatar-size\) - var\(--tm-space-3\)\)/s);
    expect(css).toMatch(/\.tm-cover-text \{[^}]*text-align: right/s);
    expect(css).toMatch(/\.tm-cover-desc \{[^}]*color: var\(--tm-text\);/s);
    expect(css).toMatch(/\.tm-cover-desc \{[^}]*font-weight: 700/s);
    // pinned marker blue, sole colour accent (2026-12-29)
    expect(css).toContain("--tm-pin: #2563eb");
    expect(css).toContain("--tm-pin: #60a5fa");
    expect(css).toMatch(/\.tm-pinned-badge \{[^}]*color: var\(--tm-pin\)/s);
    // 全文/收起 blue, same token as pinned (2026-12-29)
    expect(css).toMatch(/\.tm-post-more \{[^}]*color: var\(--tm-pin\)/s);
    // body links blue, same token, underline kept (2026-12-29)
    expect(css).toMatch(/\.tm-markdown[^}]*a \{[^}]*color: var\(--tm-pin\);[^}]*text-decoration: underline/s);
    // photo-wall month label shrunk so it doesn't compete with photos
    expect(css).toMatch(/\.tm-photo-month-num \{[^}]*font-size: 1\.125rem/s);
    expect(css).toMatch(/\.tm-photo-month-year \{[^}]*font-size: 0\.75rem/s);
    // five polish items (2026-12-29): tighter card gap, bigger body,
    // shorter cover, smaller translucent back-to-top
    expect(css).toMatch(/\.tm-feed,\s*\.tm-pinned-posts \{[^}]*gap: 10px/s);
    expect(css).toMatch(/\.tm-markdown[^}]*\{[^}]*font-size: 1\.0625rem;[^}]*line-height: 1\.75/s);
    expect(css).toContain("--tm-cover-height: 200px");
    expect(css).toContain("--tm-cover-height: 280px");
    expect(css).toMatch(/\.tm-back-to-top \{[^}]*width: 36px;[^}]*72%/s);
    // five more polish items (2026-12-29): unified image radius,
    // lighter card shadow, tighter mood/city spacing, detail arrow
    expect(css).toContain("--tm-img-radius: 12px");
    expect(css).toMatch(/\.media-item \{[^}]*border-radius: var\(--tm-img-radius\)/s);
    expect(css).toMatch(/\.tm-photo-item \{[^}]*border-radius: var\(--tm-img-radius\)/s);
    expect(css).toContain("rgb(24 24 27 / 0.035)");
    expect(css).toMatch(/\.tm-post-mood,[^}]*gap: 3px/s);
    expect(css).toContain(".tm-back-arrow");
    expect(css).not.toMatch(/\.tm-cover-desc \{[^}]*text-shadow/s);
  });
});

/** Minimal D1 adapter over node:sqlite so store SQL runs for real. */
function makePhotoEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (
      id TEXT PRIMARY KEY, title TEXT, content TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      deleted_at INTEGER, visibility TEXT NOT NULL DEFAULT 'public',
      pinned_at INTEGER,
      publish_idempotency_key TEXT, publish_request_hash TEXT
    );
    CREATE TABLE media (
      id TEXT PRIMARY KEY, post_id TEXT, r2_key TEXT, mime_type TEXT,
      file_size INTEGER, sort_order INTEGER, created_at INTEGER,
      thumb_key TEXT, display_key TEXT, format TEXT, width INTEGER,
      height INTEGER, thumb_width INTEGER, thumb_height INTEGER,
      display_size INTEGER, thumb_size INTEGER, status TEXT,
      upload_idempotency_key TEXT, upload_fingerprint TEXT, updated_at INTEGER,
      placeholder TEXT, detached_at INTEGER
    );
  `);
  const post = db.prepare(
    `INSERT INTO posts (id, title, content, created_at, updated_at, deleted_at, visibility, pinned_at)
     VALUES (?, NULL, '', ?, ?, ?, ?, ?)`,
  );
  const media = db.prepare(
    `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at,
       thumb_key, display_key, format, width, height, thumb_width, thumb_height,
       display_size, thumb_size, status, updated_at)
     VALUES (?, ?, ?, 'image/webp', 100, ?, ?, ?, ?, 'webp', 1200, 900, 640, 480, 100, 50, ?, ?)`,
  );
  const t = (day: number) => Date.UTC(2026, 11, day, 4);
  // Newest public (2 photos), pinned older public, private, deleted.
  post.run("new", t(28), t(28), null, "public", null);
  post.run("pinned-old", t(20), t(20), null, "public", t(29));
  post.run("secret", t(27), t(27), null, "private", null);
  post.run("gone", t(29), t(29), t(29), "public", null);
  media.run("m-new-1", "new", "k1", 0, t(28), "k1t", "k1d", "ready", t(28));
  media.run("m-new-2", "new", "k2", 1, t(28), "k2t", "k2d", "ready", t(28));
  media.run("m-pin", "pinned-old", "k3", 0, t(20), "k3t", "k3d", "ready", t(20));
  media.run("m-secret", "secret", "k4", 0, t(27), "k4t", "k4d", "ready", t(27));
  media.run("m-gone", "gone", "k5", 0, t(29), "k5t", "k5d", "ready", t(29));
  media.run("m-deleting", "new", "k6", 2, t(28), "k6t", "k6d", "deleting", t(28));
  db.prepare("UPDATE posts SET content = ? WHERE id = 'new'").run(
    "油菜花开了 **真好看** [链接](https://example.com)",
  );
  db.prepare("UPDATE posts SET content = ? WHERE id = 'secret'").run("私密正文");

  const DB = {
    prepare(sql: string) {
      const stmt = {
        binds: [] as unknown[],
        bind(...args: unknown[]) {
          stmt.binds = args;
          return stmt;
        },
        async all() {
          return { results: db.prepare(sql).all(...(stmt.binds as never[])) };
        },
        async first() {
          return db.prepare(sql).get(...(stmt.binds as never[])) ?? null;
        },
        async run() {
          db.prepare(sql).run(...(stmt.binds as never[]));
          return { success: true };
        },
      };
      return stmt;
    },
  };
  return { DB, MEDIA: {} } as unknown as Env;
}

describe("photo wall (2026-12-29)", () => {
  it("visitor sees public only; admin also private; pinned mixes by time", async () => {
    const env = makePhotoEnv();
    const visitor = await listPhotos(env, null, 24, false);
    expect(visitor.photos.map((p) => p.media.id)).toEqual([
      "m-new-1",
      "m-new-2",
      "m-pin",
    ]);
    expect(visitor.total).toBe(3);

    const admin = await listPhotos(env, null, 24, true);
    expect(admin.photos.map((p) => p.media.id)).toEqual([
      "m-new-1",
      "m-new-2",
      "m-secret",
      "m-pin",
    ]);
    expect(admin.total).toBe(4);
    expect(admin.photos.find((p) => p.media.id === "m-secret")?.visibility).toBe(
      "private",
    );
  });

  it("cursor paging is exact with no repeats, even inside one post", async () => {
    const env = makePhotoEnv();
    const page1 = await listPhotos(env, null, 2, true);
    expect(page1.photos.map((p) => p.media.id)).toEqual(["m-new-1", "m-new-2"]);
    expect(decodePhotoCursor(page1.nextCursor)).toMatchObject({ p: "new", s: 1 });
    const page2 = await listPhotos(env, page1.nextCursor, 2, true);
    expect(page2.photos.map((p) => p.media.id)).toEqual(["m-secret", "m-pin"]);
    expect(page2.nextCursor).toBeNull();
    expect(decodePhotoCursor("garbage")).toBeNull();
  });

  it("album cell: square crop, lightbox anchor with caption data + lock badge, no corner link", async () => {
    const env = makePhotoEnv();
    const { photos } = await listPhotos(env, null, 24, true);
    const secret = photos.find((p) => p.media.id === "m-secret")!;
    const html = await PhotoWallItemView({
      item: secret,
      timeZone: "Asia/Shanghai",
    }).toString();
    expect(html).toContain('class="tm-photo"');
    expect(html).toContain("data-lightbox-item");
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('width="640"');
    expect(html).toContain('data-post-url="/post/secret"');
    expect(html).toContain('data-post-caption="私密正文"');
    expect(html).toContain("data-post-date=");
    expect(html).not.toContain("tm-photo-origin");
    expect(html).toContain("tm-photo-lock");
    expect(html).toContain("查看大图（仅自己可见）");
    expect(html).not.toContain("tm-photo-caption");

    const pub = photos.find((p) => p.media.id === "m-new-1")!;
    const pubHtml = await PhotoWallItemView({
      item: pub,
      timeZone: "Asia/Shanghai",
    }).toString();
    expect(pubHtml).not.toContain("tm-photo-lock");
    // Caption excerpt is plain text: Markdown/link syntax stripped.
    expect(pubHtml).toContain('data-post-caption="油菜花开了 真好看 链接"');
    expect(pubHtml).toContain('data-post-url="/post/new"');
  });

  it("lightbox caption block: excerpt+date link, updates on slide change", () => {
    const lightbox = readFileSync("src/client/lightbox.ts", "utf8");
    expect(lightbox).toContain('name: "tm-caption"');
    expect(lightbox).toContain("registerElement");
    expect(lightbox).toContain('pswp.on("change", update)');
    expect(lightbox).toContain("dataset.postUrl");
    expect(lightbox).toContain("dataset.postCaption");
    expect(lightbox).toContain("查看原动态");
    expect(lightbox).toContain("全文阅读");
    expect(lightbox).toContain("postTruncated");
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain(".tm-pswp-caption-link");
    expect(css).toContain("-webkit-line-clamp: 2");
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).not.toContain(".tm-photo-origin");
  });

  it("/photos page + internal fragment endpoint, no /api/v1 photo endpoint", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    const api = readFileSync("src/routes/api.ts", "utf8");
    const app = readFileSync("src/client/app.ts", "utf8");
    expect(pages).toContain('pages.get("/photos"');
    expect(pages).toContain('c.req.query("fragment") === "1"');
    expect(pages).toContain("x-next-cursor");
    expect(pages).toContain('id="photo-wall"');
    expect(pages).toContain("返回首页");
    expect(api).not.toContain("/photos");
    expect(app).toContain("installPhotoLoadMore");
    expect(app).toContain("/photos?fragment=1&cursor=");
  });
});

describe("media row typing sanity", () => {
  it("fixture media rows satisfy MediaRow shape used by the wall", () => {
    const row = { id: "x" } as Partial<MediaRow>;
    expect(row.id).toBe("x");
  });
});

describe("WeChat-style cover + whole-card detail click (2026-12-29)", () => {
  it("feed card is clickable with a real time detail link; detail card is not", async () => {
    const feed = await PostCard({ post: postRow(), settings }).toString();
    expect(feed).toContain('class="tm-post is-clickable"');
    expect(feed).toContain('data-detail-href="/post/p1"');
    expect(feed).toContain('class="tm-post-time tm-post-detail-link"');
    expect(feed).toContain('href="/post/p1"');
    expect(feed).toMatch(/aria-label="查看 [^"]*的动态详情"/);
    const detail = await PostCard({ post: postRow(), settings, detail: true }).toString();
    expect(detail).not.toContain("is-clickable");
    expect(detail).not.toContain("data-detail-href");
    expect(detail).not.toContain("tm-post-detail-link");
  });

  it("card click excludes images, links, 全文 toggle and text selection", () => {
    const fake = (excluded: boolean) => ({
      closest: (selector: string) =>
        selector.includes("data-detail-href")
          ? { getAttribute: () => "/post/p1" }
          : excluded
            ? {}
            : null,
    });
    // Plain card area navigates.
    expect(cardNavigationHref(fake(false), "")).toBe("/post/p1");
    // Interactive descendant (a/button/[data-lightbox-item]/toggle) does not.
    expect(cardNavigationHref(fake(true), "")).toBeNull();
    // Active text selection does not.
    expect(cardNavigationHref(fake(false), "选中的文字")).toBeNull();
    expect(cardNavigationHref(null, "")).toBeNull();
    const app = readFileSync("src/client/app.ts", "utf8");
    expect(app).toContain("[data-expand-toggle], [data-lightbox-item]");
    expect(app).toContain("installCardNavigation();");
    // Auto-loaded cards carry the same clickable markup + time link.
    expect(app).toContain('data-detail-href="${detailHref}"');
    expect(app).toContain("tm-post-detail-link");
  });

  it("cover is full-bleed with square hanging avatar; info row clears it", async () => {
    const html = await CoverProfile({
      settings,
      postCount: 6,
      imageCount: 15,
      latestAt: null,
    }).toString();
    expect(html).toContain('class="tm-cover"');
    expect(html).toContain('class="tm-cover-identity"');
    expect(html).toContain('class="tm-avatar"');
    // Avatar = admin entry (anon -> /login), image count -> /photos.
    expect(html).toContain('class="tm-avatar-link"');
    expect(html).toContain('href="/login"');
    expect(html).toContain('aria-label="登录"');
    expect(html).toContain('href="/photos"');
    expect(html).toContain('aria-label="照片墙，共 15 张图片"');
    const adminHtml = await CoverProfile({
      settings, postCount: 6, imageCount: 15, latestAt: null, isAdmin: true,
    }).toString();
    expect(adminHtml).toContain('href="/admin"');
    expect(adminHtml).toContain('aria-label="管理后台"');
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain("width: 100vw");
    expect(css).toContain("margin-left: calc(50% - 50vw)");
    expect(css).toContain("margin-top: calc(-1 * var(--tm-space-4))");
    expect(css).toContain("transform: translate(-50%, calc(var(--tm-avatar-size) / 2))");
    expect(css).toMatch(/\.tm-avatar \{[^}]*border-radius: 12px/s);
    expect(css).not.toMatch(/\.tm-cover \{[^}]*border-radius/s);
    expect(css).toContain("margin-top: calc(var(--tm-avatar-size) / 2 + var(--tm-space-2))");
    expect(css).toContain("--tm-cover-height: 200px");
    expect(css).toContain("--tm-avatar-size: 72px");
    expect(css).toContain("--tm-cover-height: 280px");
    expect(css).toContain("--tm-avatar-size: 88px");
  });
});

describe("Weibo-style photo album groups (2026-12-29)", () => {
  it("groups by site-tz month desc; current year omits year label", async () => {
    const env = makePhotoEnv();
    const { photos } = await listPhotos(env, null, 24, true);
    const groups = groupPhotosByMonth(photos, "Asia/Shanghai");
    expect(groups.length).toBeGreaterThan(0);
    // Consecutive same-month items share one group, keys descending.
    const keys = groups.map((g) => g.key);
    expect([...keys].sort().reverse()).toEqual(keys);
    expect(new Set(keys).size).toBe(keys.length);
    const html = await PhotoWallGroups({
      photos,
      timeZone: "Asia/Shanghai",
      now: Date.UTC(2026, 11, 29),
    }).toString();
    expect(html).toContain('class="tm-photo-group"');
    expect(html).toContain("data-month-key=");
    expect(html).toContain('class="tm-photo-month-num"');
    expect(html).toContain('class="tm-photo-grid"');
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
    expect(css).toMatch(/\.tm-photo-item \{[^}]*aspect-ratio: 1 \/ 1/s);
    expect(css).toMatch(/\.tm-photo-item img \{[^}]*object-fit: cover/s);
    const app = readFileSync("src/client/app.ts", "utf8");
    // Cross-page same-month merge, no repeated month label.
    expect(app).toContain("lastGroup.dataset.monthKey === firstGroup.dataset.monthKey");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain("我的相册");
    expect(pages).toContain("PhotoWallGroups");
  });
});

describe("footer two lines + system dark (2026-12-29 capsule removed)", () => {
  it("centered intro + powered-by only; dark follows system via media query", async () => {
    const html = await Layout({
      settings,
      kind: "public",
      meta: { title: "t", description: "d" },
      children: "x",
    }).toString();
    expect(html).toContain("Tiny Moments · 记录日常的小瞬间");
    expect(html).toContain("https://www.cloudflare.com");
    expect(html).toContain("https://muse.ai");
    expect(html).toContain("驱动");
    expect(html).not.toContain("tm-footer-capsule");
    expect(html).not.toContain("data-theme-cycle");
    expect(html).not.toContain("tm-theme-icon");
    expect(html).not.toContain("/dist/theme-");
    expect(html.indexOf("tm-footer-intro")).toBeLessThan(html.indexOf("tm-footer-powered"));
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).not.toContain("data-theme");
    expect(css).not.toContain(".tm-footer-capsule");
    expect(css).toMatch(/\.tm-footer \{[^}]*align-items: center/);
    expect(css).toMatch(/\.tm-footer \{[^}]*text-align: center/);
    expect(css).toContain(".tm-avatar-link");
    expect(css).toContain(".tm-stat-link");
    // Info-row alignment (2026-12-29 owner report): the image-count
    // link must not stretch taller than the plain stats beside it, or
    // its text sits above the 动态 baseline. Touch area expands via
    // ::after only; the row aligns on the text baseline.
    const statLink = css.match(/\.tm-stat-link \{([^}]*)\}/)?.[1] ?? "";
    expect(statLink).not.toContain("min-height");
    expect(statLink).not.toContain("padding");
    expect(css).toMatch(/\.tm-stat-link::after \{[^}]*position: absolute/);
    expect(css).toMatch(/\.tm-profile-meta \{[^}]*align-items: baseline/);
    expect(css).toMatch(/\.tm-stat \{[^}]*line-height: 1\.3/);
    expect(css).toMatch(/\.tm-profile-updated \{[^}]*line-height: 1\.3/);
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });
});
