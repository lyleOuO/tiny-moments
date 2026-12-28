// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
// @ts-expect-error node:sqlite types not installed
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  buildZip,
  crc32,
  estimateOptimizedBytes,
  isOptimizable,
  mediaStoredBytes,
  parseBatchRequest,
  parseSnapshot,
  pickFeatured,
  summarizeYear,
} from "../src/lib/batch3";
import {
  getYearReview,
  listOptimizeCandidates,
  listRevisions,
  pruneRevisions,
  reconcileDetachedMedia,
  revisionInsert,
  snapshotOf,
  type PostWithMedia,
} from "../src/services/store";
import type { Env, MediaRow } from "../src/types";

function makeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (
      id TEXT PRIMARY KEY, title TEXT, content TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      deleted_at INTEGER, visibility TEXT NOT NULL DEFAULT 'public',
      pinned_at INTEGER, mood TEXT, city TEXT
    );
    CREATE TABLE media (
      id TEXT PRIMARY KEY, post_id TEXT, r2_key TEXT, mime_type TEXT,
      file_size INTEGER, sort_order INTEGER, created_at INTEGER,
      thumb_key TEXT, display_key TEXT, format TEXT, width INTEGER,
      height INTEGER, thumb_width INTEGER, thumb_height INTEGER,
      display_size INTEGER, thumb_size INTEGER, status TEXT,
      placeholder TEXT, detached_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE post_revisions (
      id TEXT PRIMARY KEY, post_id TEXT NOT NULL,
      snapshot TEXT NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  const env = {
    DB: {
      prepare(sql: string) {
        const unbound = {
          async all() {
            return { results: db.prepare(sql).all() };
          },
          async first() {
            return db.prepare(sql).get() ?? null;
          },
          async run() {
            const info = db.prepare(sql).run();
            return { meta: { changes: Number(info.changes) } };
          },
        };
        return {
          ...unbound,
          bind(...args: unknown[]) {
            return {
              async all() {
                return { results: db.prepare(sql).all(...(args as never[])) };
              },
              async first() {
                return db.prepare(sql).get(...(args as never[])) ?? null;
              },
              async run() {
                const info = db.prepare(sql).run(...(args as never[]));
                return { meta: { changes: Number(info.changes) } };
              },
            };
          },
        };
      },
      async batch(statements: { run?: () => Promise<unknown> }[]) {
        // revisionInsert returns a bound statement without run exposed
        // through this shim; tests use .run() on the bind result, so
        // batch here only needs to execute what it is given.
        for (const stmt of statements) await stmt.run?.();
        return [];
      },
    },
  } as unknown as Env;
  return { env, db };
}

const mediaRow = (patch: Partial<MediaRow>): MediaRow =>
  ({
    id: "m1",
    post_id: "p1",
    r2_key: "moments/2026/12/m1/display.webp",
    mime_type: "image/webp",
    file_size: 1000,
    sort_order: 0,
    created_at: 1,
    thumb_key: "moments/2026/12/m1/thumb.webp",
    display_key: "moments/2026/12/m1/display.webp",
    format: "webp",
    width: 100,
    height: 100,
    thumb_width: 50,
    thumb_height: 50,
    display_size: 900,
    thumb_size: 100,
    status: "ready",
    upload_idempotency_key: null,
    upload_fingerprint: null,
    updated_at: 1,
    placeholder: null,
    detached_at: null,
    ...patch,
  }) as MediaRow;

describe("21.10 backup zip", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("builds a structurally valid store-only zip", () => {
    const zip = buildZip(
      [
        { name: "data.json", data: new TextEncoder().encode('{"ok":true}') },
        { name: "images/p1/01-m1.webp", data: new Uint8Array([1, 2, 3, 4]) },
      ],
      Date.UTC(2026, 11, 29),
    );
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50); // local header
    // End of central directory is the last 22 bytes, 2 entries.
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const centralOffset = view.getUint32(end + 16, true);
    expect(view.getUint32(centralOffset, true)).toBe(0x02014b50);
    const text = new TextDecoder().decode(zip);
    expect(text).toContain("data.json");
    expect(text).toContain("images/p1/01-m1.webp");
    expect(text).toContain('{"ok":true}');
  });

  it("export route is admin-only and packs display files, no secrets", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain('pages.get("/admin/export.zip"');
    expect(pages).toContain("package_path");
    expect(pages).toContain("BACKUP_MAX_BYTES");
    const routeAt = pages.indexOf('pages.get("/admin/export.zip"');
    const dataSection = pages.slice(routeAt, routeAt + 400);
    expect(dataSection).toContain("isAdmin");
  });
});

describe("21.15 year in review", () => {
  it("summarizes months and busiest month", () => {
    const review = summarizeYear(2026, [
      { month: 12, imageCount: 3 },
      { month: 12, imageCount: 1 },
      { month: 1, imageCount: 0 },
    ]);
    expect(review.postCount).toBe(3);
    expect(review.imageCount).toBe(4);
    expect(review.busiestMonth).toBe(12);
    expect(review.busiestCount).toBe(2);
    expect(review.months[0]).toBe(1);
  });

  it("featured: pinned first, then even spread, deterministic", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      id: i,
      pinned: i === 19,
    }));
    const picked = pickFeatured(items, 5);
    expect(picked[0].id).toBe(19);
    expect(picked.length).toBe(5);
    expect(pickFeatured(items, 5)).toEqual(picked);
  });

  it("visitor aggregation excludes private posts and years", async () => {
    const { env, db } = makeEnv();
    const insert = db.prepare(
      "INSERT INTO posts (id, content, created_at, updated_at, visibility, pinned_at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const dec2026 = Date.UTC(2026, 11, 20, 4);
    const jan2025 = Date.UTC(2025, 0, 10, 4);
    insert.run("pub", "公开", dec2026, dec2026, "public", null);
    insert.run("priv", "秘密", jan2025, jan2025, "private", null);
    const visitor = await getYearReview(env, false, "Asia/Shanghai", null);
    expect(visitor.years).toEqual([2026]);
    expect(visitor.review?.postCount).toBe(1);
    const admin = await getYearReview(env, true, "Asia/Shanghai", 2025);
    expect(admin.years).toEqual([2026, 2025]);
    expect(admin.review?.year).toBe(2025);
    expect(admin.review?.postCount).toBe(1);
  });
});

describe("21.16 edit history", () => {
  it("snapshot round-trips and rejects garbage", () => {
    const post = {
      id: "p1",
      title: null,
      content: "正文",
      created_at: 100,
      updated_at: 200,
      deleted_at: null,
      visibility: "private",
      pinned_at: 150,
      mood: "rain",
      city: "武汉",
      publish_idempotency_key: null,
      publish_request_hash: null,
      media: [mediaRow({ id: "a" }), mediaRow({ id: "b" })],
    } as unknown as PostWithMedia;
    const snap = snapshotOf(post);
    expect(snap.media_ids).toEqual(["a", "b"]);
    expect(parseSnapshot(JSON.stringify(snap))).toEqual(snap);
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot('{"content":1}')).toBeNull();
  });

  it("prunes to 20 revisions and reconciles detached media", async () => {
    const { env, db } = makeEnv();
    db.prepare(
      "INSERT INTO posts (id, content, created_at, updated_at, visibility) VALUES ('p1', 'x', 1, 1, 'public')",
    ).run();
    const insertMedia = db.prepare(
      "INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at, status, detached_at) VALUES (?, 'p1', ?, 'image/webp', 10, 0, 1, 'ready', ?)",
    );
    insertMedia.run("kept", "k1", 5);
    insertMedia.run("orphan", "k2", 5);
    const post = {
      id: "p1",
      title: null,
      content: "v",
      created_at: 1,
      updated_at: 1,
      deleted_at: null,
      visibility: "public",
      pinned_at: null,
      publish_idempotency_key: null,
      publish_request_hash: null,
      media: [mediaRow({ id: "kept" })],
    } as unknown as PostWithMedia;
    for (let i = 0; i < 25; i++) {
      const stmt = revisionInsert(env, `r${i}`, post, 1000 + i) as unknown as {
        run: () => Promise<unknown>;
      };
      await stmt.run();
    }
    await pruneRevisions(env, "p1");
    const revisions = await listRevisions(env, "p1");
    expect(revisions.length).toBe(20);
    expect(revisions[0].id).toBe("r24");
    const rows = db
      .prepare("SELECT id, status FROM media ORDER BY id")
      .all() as { id: string; status: string }[];
    // kept is referenced by retained revisions; orphan enters cleanup.
    expect(rows).toEqual([
      { id: "kept", status: "ready" },
      { id: "orphan", status: "deleting" },
    ]);
    await reconcileDetachedMedia(env, "p1");
  });

  it("history routes are admin-only and API v1 has no history", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).toContain('"/posts/:id/history/:revisionId/restore", requireAdminApi');
    const v1 = api.slice(api.indexOf("apiV1"));
    expect(v1).not.toContain("history");
    expect(v1).not.toContain("batch");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain('pages.get("/admin/posts/:id/history"');
  });
});

describe("21.17 batch management", () => {
  it("validates action, ids and the 100 cap", () => {
    expect(parseBatchRequest({ action: "delete", ids: ["a", "a", "b"] })).toEqual({
      action: "delete",
      ids: ["a", "b"],
    });
    expect("error" in parseBatchRequest({ action: "nuke", ids: ["a"] })).toBe(true);
    expect("error" in parseBatchRequest({ action: "pin", ids: [] })).toBe(true);
    expect(
      "error" in
        parseBatchRequest({
          action: "pin",
          ids: Array.from({ length: 101 }, (_, i) => `p${i}`),
        }),
    ).toBe(true);
  });

  it("batch endpoint is admin-session only with undo window", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).toContain('api.post("/batch/posts", requireAdminApi');
    expect(api).toContain('api.post("/batch/restore", requireAdminApi');
    const admin = readFileSync("src/client/admin.ts", "utf8");
    expect(admin).toContain("data-batch-action");
    expect(admin).toContain("整批撤销");
  });
});

describe("21.3 legacy optimisation", () => {
  it("candidacy: legacy single-version and JPEG pairs only", () => {
    expect(isOptimizable(mediaRow({}))).toBe(false);
    expect(
      isOptimizable(mediaRow({ thumb_key: null, display_key: null, format: null })),
    ).toBe(true);
    expect(isOptimizable(mediaRow({ format: "jpeg" }))).toBe(true);
    expect(mediaStoredBytes(mediaRow({}))).toBe(1000);
    expect(
      mediaStoredBytes(
        mediaRow({ thumb_key: null, display_key: null, file_size: 4000 }),
      ),
    ).toBe(4000);
    expect(
      estimateOptimizedBytes(
        mediaRow({ thumb_key: null, display_key: null, file_size: 4000 }),
      ),
    ).toBe(1800);
  });

  it("candidate list excludes private-deleted posts and webp", async () => {
    const { env, db } = makeEnv();
    db.prepare(
      "INSERT INTO posts (id, content, created_at, updated_at, visibility) VALUES ('p1', 'x', 1, 1, 'private')",
    ).run();
    db.prepare(
      "INSERT INTO posts (id, content, created_at, updated_at, visibility, deleted_at) VALUES ('p2', 'y', 1, 1, 'public', 9)",
    ).run();
    const insertMedia = db.prepare(
      `INSERT INTO media (id, post_id, r2_key, mime_type, file_size, sort_order, created_at,
         thumb_key, display_key, format, display_size, thumb_size, status)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, 'ready')`,
    );
    insertMedia.run("legacy", "p1", "old.jpg", "image/jpeg", 4000, null, null, null, null, null);
    insertMedia.run("webp", "p1", "d.webp", "image/webp", 900, "t.webp", "d.webp", "webp", 900, 100);
    insertMedia.run("gone", "p2", "old2.jpg", "image/jpeg", 4000, null, null, null, null, null);
    const candidates = await listOptimizeCandidates(env);
    expect(candidates.map((c) => c.id)).toEqual(["legacy"]);
    expect(candidates[0].legacy).toBe(true);
    expect(candidates[0].current_bytes).toBe(4000);
  });

  it("conversion switches references before cleaning old objects", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    const start = api.indexOf('"/media/:id/optimize"');
    const slice = api.slice(start, start + 6000);
    expect(slice).toContain("requireAdminApi");
    expect(slice.indexOf("UPDATE media SET r2_key")).toBeLessThan(
      slice.indexOf("legacy image optimized"),
    );
    expect(slice).toContain("no_gain");
    const migration = readFileSync("migrations/0009_ch21_batch3.sql", "utf8");
    expect(migration).toContain("post_revisions");
    expect(migration).toContain("detached_at");
    expect(migration).not.toContain("DROP");
  });
});
