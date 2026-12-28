// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
// @ts-expect-error node:sqlite types not installed
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  canUndoDelete,
  countContentChars,
  deleteUndoUntil,
  editorCountLabel,
  onThisDayMonthDays,
  randomOffset,
  yearsAgoLabel,
} from "../src/lib/enhancements";
import { zonedDayRange } from "../src/lib/util";
import {
  countVisiblePosts,
  finalizeExpiredDeletes,
  getRandomPostId,
  listOnThisDay,
} from "../src/services/store";
import type { Env } from "../src/types";

function makeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (
      id TEXT PRIMARY KEY, title TEXT, content TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      deleted_at INTEGER, visibility TEXT NOT NULL DEFAULT 'public',
      pinned_at INTEGER, publish_idempotency_key TEXT,
      publish_request_hash TEXT, delete_undo_until INTEGER,
      delete_prev_updated_at INTEGER
    );
    CREATE TABLE media (
      id TEXT PRIMARY KEY, post_id TEXT, r2_key TEXT, mime_type TEXT,
      file_size INTEGER, sort_order INTEGER, created_at INTEGER,
      thumb_key TEXT, display_key TEXT, format TEXT, width INTEGER,
      height INTEGER, thumb_width INTEGER, thumb_height INTEGER,
      display_size INTEGER, thumb_size INTEGER, status TEXT,
      upload_idempotency_key TEXT, upload_fingerprint TEXT, updated_at INTEGER
    );
  `);
  const post = db.prepare(
    `INSERT INTO posts (id, content, created_at, updated_at, deleted_at, visibility, pinned_at, delete_undo_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const media = db.prepare(
    `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at, status, updated_at)
     VALUES (?, ?, ?, 'image/webp', 100, 0, ?, ?, ?)`,
  );
  // Asia/Shanghai = UTC+8: 2025-12-29 10:00 Shanghai = 02:00 UTC.
  const sh = (y: number, m: number, d: number, h = 10) =>
    Date.UTC(y, m - 1, d, h - 8);
  post.run("last-year", "去年今天", sh(2025, 12, 29), sh(2025, 12, 29), null, "public", null, null);
  post.run("two-years", "前年今天", sh(2024, 12, 29), sh(2024, 12, 29), null, "public", sh(2026, 1, 1), null);
  post.run("secret-day", "私密那年", sh(2025, 12, 29, 11), sh(2025, 12, 29, 11), null, "private", null, null);
  post.run("today", "今年今天不算", sh(2026, 12, 29), sh(2026, 12, 29), null, "public", null, null);
  post.run("other-day", "别的日子", sh(2025, 12, 28), sh(2025, 12, 28), null, "public", null, null);
  post.run("gone-day", "已删那年", sh(2023, 12, 29), sh(2023, 12, 29), sh(2026, 12, 1), "public", null, null);
  post.run("leap", "闰日", sh(2024, 2, 29), sh(2024, 2, 29), null, "public", null, null);
  const now = sh(2026, 12, 29, 12);
  post.run("undo-expired", "过期删除", sh(2026, 12, 20), now - 9000, now - 9000, "public", null, now - 1000);
  media.run("m-expired", "undo-expired", "k-exp", now, "ready", now);
  post.run("undo-live", "窗口内删除", sh(2026, 12, 21), now - 1000, now - 1000, "private", null, now + 7000);
  media.run("m-live", "undo-live", "k-live", now, "ready", now);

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
          const r = db.prepare(sql).run(...(stmt.binds as never[]));
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
      return stmt;
    },
    async batch(stmts: { run: () => Promise<unknown> }[]) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  return { env: { DB, MEDIA: {} } as unknown as Env, db, now, sh };
}

describe("21.5 lightbox counter", () => {
  it("counter on, single image hides counter+arrows, pill CSS clear of caption", () => {
    const lightbox = readFileSync("src/client/lightbox.ts", "utf8");
    expect(lightbox).toContain("counter: true");
    expect(lightbox).toContain('data.name === "counter"');
    expect(lightbox).toContain("lastGroupCount <= 1");
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain(".pswp__counter");
    expect(css).toContain("env(safe-area-inset-top)");
    // Caption stays at the bottom; counter pill is top-left.
    expect(css).toMatch(/\.tm-pswp-caption \{[^}]*bottom: 0/s);
  });
});

describe("21.9 writing-desk counts", () => {
  it("字数口径: code points, whitespace excluded, markdown counted", () => {
    expect(countContentChars("你好 世界")).toBe(4);
    expect(countContentChars("**加粗**\n\n正文")).toBe(8);
    expect(countContentChars("a😀b")).toBe(3);
    expect(countContentChars("   ")).toBe(0);
    expect(editorCountLabel("你好", 3)).toBe("2 字（含 Markdown 符号） · 3/12 图");
    expect(editorCountLabel("", 12)).toContain("12/12 图（已满）");
  });

  it("editor wires count through updatePublishState + full hint", () => {
    const editor = readFileSync("src/client/editor.ts", "utf8");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain('id="editor-count"');
    expect(editor).toContain("editorCountLabel(");
    expect(editor).toContain("getContent()");
    expect(editor).toContain("已满");
    // No new字数上限: publish validation untouched.
    expect(editor).not.toContain("字数不能超过");
  });
});

describe("21.7 on this day", () => {
  it("visitor: prior-year public only; admin also private; today/deleted excluded", async () => {
    const { env, now } = makeEnv();
    const visitor = await listOnThisDay(env, false, "Asia/Shanghai", now);
    expect(visitor.map((p) => p.id)).toEqual(["last-year", "two-years"]);
    const admin = await listOnThisDay(env, true, "Asia/Shanghai", now);
    expect(admin.map((p) => p.id)).toEqual(["secret-day", "last-year", "two-years"]);
    expect(yearsAgoLabel(2025, 2026)).toBe("1 年前");
  });

  it("no same-day posts -> empty (no placeholder block)", async () => {
    const { env, sh } = makeEnv();
    const none = await listOnThisDay(env, true, "Asia/Shanghai", sh(2026, 6, 15, 12));
    expect(none).toEqual([]);
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain("onThisDay.length > 0");
    expect(pages).toContain("那年今日");
  });

  it("leap口径: Feb 28 non-leap also matches prior Feb 29", async () => {
    expect(onThisDayMonthDays({ year: 2025, month: 2, day: 28 }, 2024)).toEqual([
      { month: 2, day: 28 },
      { month: 2, day: 29 },
    ]);
    expect(onThisDayMonthDays({ year: 2024, month: 2, day: 29 }, 2023)).toEqual([]);
    const { env, sh } = makeEnv();
    const hits = await listOnThisDay(env, false, "Asia/Shanghai", sh(2025, 2, 28, 12));
    expect(hits.map((p) => p.id)).toEqual(["leap"]);
    // Day range is site-tz exact.
    const range = zonedDayRange(2025, 12, 29, "Asia/Shanghai")!;
    expect(range.start).toBe(Date.UTC(2025, 11, 28, 16));
    expect(range.end - range.start).toBe(24 * 3600 * 1000);
  });
});

describe("21.8 random post", () => {
  it("visitor pool excludes private/deleted; exclude avoids repeat", async () => {
    const { env } = makeEnv();
    expect(await countVisiblePosts(env, false)).toBe(5);
    expect(await countVisiblePosts(env, true)).toBe(6);
    for (let i = 0; i < 30; i++) {
      const id = await getRandomPostId(env, false, "last-year");
      expect(id).not.toBe("secret-day");
      expect(id).not.toBe("gone-day");
      expect(id).not.toBe("last-year");
      expect(id).not.toBeNull();
    }
    expect(randomOffset(5, 0)).toBe(0);
    expect(randomOffset(5, 0.999)).toBe(4);
    expect(randomOffset(0, 0.5)).toBe(0);
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain('pages.get("/random"');
    expect(pages).toContain("随机一条");
    expect(pages).toContain("exclude=");
  });
});

describe("21.4 delete undo", () => {
  it("window math: 8s, boundary inclusive", () => {
    expect(deleteUndoUntil(1000)).toBe(9000);
    expect(canUndoDelete(1000, 9000, 9000)).toBe(true);
    expect(canUndoDelete(1000, 9000, 9001)).toBe(false);
    expect(canUndoDelete(null, 9000, 1000)).toBe(false);
  });

  it("finalizeExpiredDeletes only touches expired windows + their media", async () => {
    const { env, db, now } = makeEnv();
    const n = await finalizeExpiredDeletes(env, now);
    expect(n).toBe(1);
    const expired = db
      .prepare("SELECT delete_undo_until FROM posts WHERE id='undo-expired'")
      .get() as { delete_undo_until: number | null };
    expect(expired.delete_undo_until).toBeNull();
    const mExpired = db
      .prepare("SELECT status FROM media WHERE id='m-expired'")
      .get() as { status: string };
    expect(mExpired.status).toBe("deleting");
    // Live window untouched: media still ready for a restore.
    const live = db
      .prepare("SELECT delete_undo_until FROM posts WHERE id='undo-live'")
      .get() as { delete_undo_until: number | null };
    expect(live.delete_undo_until).toBe(now + 7000);
    const mLive = db
      .prepare("SELECT status FROM media WHERE id='m-live'")
      .get() as { status: string };
    expect(mLive.status).toBe("ready");
    // Idempotent second pass.
    expect(await finalizeExpiredDeletes(env, now)).toBe(0);
  });

  it("web delete is undoable, API v1 keeps old semantics, restore/finalize admin-only", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).toContain("handleDeletePost(c, { undoable: true })");
    expect(api).toContain('"/posts/:id/restore", requireAdminApi');
    expect(api).toContain('"/posts/:id/delete-finalize", requireAdminApi');
    // API v1 delete passes no undoable flag.
    const v1 = api.slice(api.indexOf('apiV1.delete("/posts/:id"'));
    expect(v1.slice(0, 300)).toContain("handleDeletePost(c)");
    expect(v1.slice(0, 300)).not.toContain("undoable");
    const migration = readFileSync("migrations/0007_delete_undo.sql", "utf8");
    expect(migration).toContain("ADD COLUMN delete_undo_until");
    expect(migration).not.toMatch(/DROP|DELETE FROM/i);
  });

  it("shared toast UI on admin list + detail, above bottom nav", () => {
    const admin = readFileSync("src/client/admin.ts", "utf8");
    const app = readFileSync("src/client/app.ts", "utf8");
    const undo = readFileSync("src/client/delete-undo.ts", "utf8");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(admin).toContain("installDeleteUndo()");
    expect(app).toContain("installDeleteUndo()");
    expect(undo).toContain("撤销");
    expect(undo).toContain("/restore");
    expect(undo).toContain("/delete-finalize");
    expect(pages).toContain("data-delete-redirect");
    expect(css).toContain(".tm-delete-toasts");
    expect(css).toContain("env(safe-area-inset-bottom)");
  });
});
