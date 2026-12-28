// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
// @ts-expect-error node:sqlite types not installed
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { loadDraft, saveDraft, type DraftStorage } from "../src/client/local-draft";
import { PostCard } from "../src/components/post-card";
import { buildExportJson, buildExportMarkdown } from "../src/lib/export-data";
import { resolveEditedCreatedAt } from "../src/lib/util";
import {
  listPinnedPosts,
  listPosts,
  serializePost,
  type PostWithMedia,
} from "../src/services/store";
import type { Env, SiteSettings } from "../src/types";

/** Minimal D1 adapter over node:sqlite so store SQL runs for real. */
function makeEnv() {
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
  const insert = db.prepare(
    `INSERT INTO posts (id, title, content, created_at, updated_at, deleted_at, visibility, pinned_at)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
  );
  // Shanghai times: Dec 2026 posts + one Nov 2026 post.
  const dec = (day: number, hour = 12) => Date.UTC(2026, 11, day, hour - 8);
  insert.run("pin-old", "旧置顶", dec(20), dec(20), null, "public", dec(21));
  insert.run("pin-new", "新置顶", dec(22), dec(22), null, "public", dec(28));
  insert.run("pin-private", "私密置顶", dec(23), dec(23), null, "private", dec(29));
  insert.run("normal-1", "普通一", dec(27), dec(27), null, "public", null);
  insert.run("normal-2", "普通二", dec(26), dec(26), null, "public", null);
  insert.run("private-1", "私密普通", dec(25), dec(25), null, "private", null);
  insert.run("nov-1", "十一月", Date.UTC(2026, 10, 15, 4), Date.UTC(2026, 10, 15, 4), null, "public", null);
  insert.run("deleted-pin", "已删置顶", dec(24), dec(24), dec(24), "public", dec(24));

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

describe("pinned posts (2026-12-29)", () => {
  it("normal feed excludes pinned; pinned section is pinned_at desc, no repeats", async () => {
    const env = makeEnv();
    const pinned = await listPinnedPosts(env, false);
    expect(pinned.map((p) => p.id)).toEqual(["pin-new", "pin-old"]);
    const feed = await listPosts(env, null, 10, false, { excludePinned: true });
    expect(feed.posts.map((p) => p.id)).toEqual(["normal-1", "normal-2", "nov-1"]);
    const all = [...pinned, ...feed.posts].map((p) => p.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it("private pinned only for admin; cursor paging over the excluded set is exact", async () => {
    const env = makeEnv();
    expect((await listPinnedPosts(env, true)).map((p) => p.id)).toEqual([
      "pin-private",
      "pin-new",
      "pin-old",
    ]);
    const page1 = await listPosts(env, null, 2, false, { excludePinned: true });
    expect(page1.posts.map((p) => p.id)).toEqual(["normal-1", "normal-2"]);
    const page2 = await listPosts(env, page1.nextCursor, 2, false, {
      excludePinned: true,
    });
    expect(page2.posts.map((p) => p.id)).toEqual(["nov-1"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("serialize + export carry pinned/pinned_at; card shows the marker", async () => {
    const env = makeEnv();
    const [pinned] = await listPinnedPosts(env, false);
    const serialized = serializePost(pinned);
    expect(serialized.pinned).toBe(true);
    expect(typeof serialized.pinned_at).toBe("number");
    const settings: SiteSettings = {
      site_name: "Tiny Moments",
      site_description: "",
      site_timezone: "Asia/Shanghai",
      cover: null,
      avatar: null,
    };
    const json = buildExportJson(settings, [pinned], "https://example.com", 0);
    expect(json.posts[0].pinned).toBe(true);
    expect(json.posts[0].pinned_at).toBe(new Date(pinned.pinned_at!).toISOString());
    expect(buildExportMarkdown(settings, [pinned], "https://example.com", 0)).toContain(
      "置顶：是（pinned_at ",
    );
    const html = await PostCard({ post: pinned, detail: true }).toString();
    expect(html).toContain("tm-pinned-badge");
    expect(html).toContain("置顶");
  });

  it("local draft round-trips the pin toggle; legacy drafts default false", () => {
    const map = new Map<string, string>();
    const storage: DraftStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
    saveDraft(
      "k",
      { content: "x", visibilityPrivate: false, pinned: true, postDate: null, mediaIds: [] },
      { storage, now: 1000 },
    );
    expect(loadDraft("k", { storage, now: 2000 })?.pinned).toBe(true);
    map.set("old", JSON.stringify({ content: "y", postDate: null, mediaIds: [], savedAt: 1000 }));
    expect(loadDraft("old", { storage, now: 2000 })?.pinned).toBe(false);
  });
});

describe("year/month archive (removed 2026-12-29 by user request)", () => {
  it("no archive row, no ?month= filter, no archive code remains", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).not.toContain("tm-archive");
    expect(pages).not.toContain("listArchiveMonths");
    expect(pages).not.toContain('c.req.query("month")');
    expect(pages).not.toContain("data-month");
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).not.toContain("invalid_month");
    expect(api).not.toContain('c.req.query("month")');
    const app = readFileSync("src/client/app.ts", "utf8");
    expect(app).not.toContain("data-month");
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).not.toContain(".tm-archive");
    const store = readFileSync("src/services/store.ts", "utf8");
    expect(store).not.toContain("listArchiveMonths");
    const util = readFileSync("src/lib/util.ts", "utf8");
    expect(util).not.toContain("archiveMonthsFromTimestamps");
    expect(util).not.toContain("parseMonthKey");
  });
});

describe("plain background + auto-load wiring (2026-12-29)", () => {
  const css = readFileSync("src/styles/app.css", "utf8");
  const app = readFileSync("src/client/app.ts", "utf8");
  const pages = readFileSync("src/routes/pages.tsx", "utf8");
  const api = readFileSync("src/routes/api.ts", "utf8");

  it("no background layer/veil/panel; solid card on plain page bg", () => {
    // Background image feature removed 2026-12-29 at owner request.
    expect(css).not.toContain(".tm-bg-layer");
    expect(css).not.toContain("tm-has-bg");
    expect(css).not.toContain("--tm-veil");
    expect(css).not.toContain("--tm-panel");
    expect(css).not.toContain("--tm-bg-blur");
    expect(css).toMatch(/\.tm-post \{[^}]*background: var\(--tm-surface\)/s);
  });

  it("pinned has no box or title", () => {
    expect(css).not.toContain(".tm-pinned-title");
    expect(pages).not.toContain("tm-pinned-title");
  });

  it("auto-load: observer, in-flight guard, failure stops auto retry", () => {
    expect(app).toContain("new IntersectionObserver");
    expect(app).toContain('rootMargin: "600px 0px"');
    expect(app).toContain("if (loading || !loadMore!.isConnected) return");
    expect(app).toContain("entries.some((entry) => entry.isIntersecting) && !failed");
    expect(app).toContain("重试加载");
    expect(app).not.toContain("data-month");
    expect(app).toContain("installBackToTop");
    expect(app).toContain("window.scrollY <= window.innerHeight");
    // No-JS fallback: load-more is a real link with a cursor href.
    expect(pages).toContain("loadMoreHref");
    expect(pages).toContain('id="load-more-sentinel"');
    expect(pages).toContain('id="back-to-top"');
    expect(pages).toContain("tm-pinned");
    expect(pages).not.toContain("tm-archive");
  });

  it("API: pinned in payload/hash, pin toggle, pinned_posts first page only", () => {
    expect(api).toContain("pinned: input.pinned");
    expect(api).toContain('api.post("/posts/:id/pin"');
    expect(api).toContain("pinned_posts: pinnedPosts.map(serializePost)");
    expect(api).toContain("!cursor ? await listPinnedPosts");
    expect(api).toContain("excludePinned: true");
  });

  it("Scripting v1.1.0: pin toggle, draft field, pinned section", () => {
    const scriptJson = JSON.parse(
      readFileSync("scripting/tiny-moments/script.json", "utf8"),
    ) as { version: string };
    expect(scriptJson.version).toBe("1.1.0");
    const editor = readFileSync("scripting/tiny-moments/views/editor.tsx", "utf8");
    expect(editor).toContain('title="置顶"');
    expect(editor).toContain("isPinned");
    const home = readFileSync("scripting/tiny-moments/views/home.tsx", "utf8");
    expect(home).toContain("pinnedPosts");
    expect(home).toContain('systemImage="pin.fill"');
    const client = readFileSync("scripting/tiny-moments/api.ts", "utf8");
    expect(client).toContain("pinned_posts");
    expect(client).toContain("pinned: payload.pinned");
  });
});

describe("edit clears date -> now (2026-12-29 bug)", () => {
  const original = Date.UTC(2026, 11, 20, 4, 0);
  const saveMoment = Date.UTC(2026, 11, 28, 16, 11);
  it("cleared date (provided empty) becomes the save moment", () => {
    expect(resolveEditedCreatedAt(original, null, true, saveMoment)).toBe(saveMoment);
  });
  it("omitted date field keeps the original created_at", () => {
    expect(resolveEditedCreatedAt(original, null, false, saveMoment)).toBe(original);
  });
  it("explicit date wins either way", () => {
    const explicit = Date.UTC(2026, 11, 25, 4, 0);
    expect(resolveEditedCreatedAt(original, explicit, true, saveMoment)).toBe(explicit);
  });
  it("API distinguishes provided-empty from omitted; editor copy says so", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).toContain('postDateProvided: "post_date" in body || "created_at" in body');
    expect(api).toContain("resolveEditedCreatedAt(");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain("清除后保存将改为现在");
  });
});
