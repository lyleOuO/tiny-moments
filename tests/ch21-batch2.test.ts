// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
// @ts-expect-error node:sqlite types not installed
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/lib/markdown";
import {
  cityFromReverseGeocode,
  escapeLikeKeyword,
  looksLikeCoordinates,
  normalizeSearchKeyword,
  parseCity,
  parseMood,
} from "../src/lib/post-meta";
import {
  isValidPlaceholder,
  placeholderBackground,
  placeholderFromPixels,
} from "../src/lib/placeholder";
import { searchPosts, serializePost } from "../src/services/store";
import type { Env } from "../src/types";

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
      placeholder TEXT, detached_at INTEGER
    );
  `);
  const insert = db.prepare(
    "INSERT INTO posts (id, content, created_at, updated_at, deleted_at, visibility, pinned_at, mood, city) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run("pub", "武汉的雨天 100% 好", 3000, 3000, null, "public", null, "rain", "武汉");
  insert.run("priv", "武汉秘密日记", 2000, 2000, null, "private", null, null, null);
  insert.run("gone", "武汉已删除", 4000, 4000, 5000, "public", null, null, null);
  insert.run("pct", "百分之1000", 1000, 1000, null, "public", null, null, null);
  const env = {
    DB: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async all() {
                return { results: db.prepare(sql).all(...(args as never[])) };
              },
              async first() {
                return db.prepare(sql).get(...(args as never[])) ?? null;
              },
            };
          },
        };
      },
    },
  } as unknown as Env;
  return { env, db };
}

describe("21.1 LQIP placeholder", () => {
  it("4x3 grid encodes to 72 hex chars and renders a blurred SVG bg", () => {
    const width = 8;
    const height = 6;
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 47;
      pixels[i + 1] = 39;
      pixels[i + 2] = 206;
      pixels[i + 3] = 255;
    }
    const hex = placeholderFromPixels(pixels, width, height);
    expect(hex).toBe("2f27ce".repeat(12));
    expect(isValidPlaceholder(hex)).toBe(true);
    expect(placeholderBackground(hex)).toContain("data:image/svg+xml");
    expect(placeholderBackground(null)).toBeNull();
    expect(placeholderBackground("not-hex")).toBeNull();
    expect(isValidPlaceholder("ab".repeat(10))).toBe(false);
  });

  it("upload/editor/lightbox wiring + reduced motion", () => {
    const compress = readFileSync("src/client/image-compress.ts", "utf8");
    expect(compress).toContain("placeholderFromPixels");
    const editor = readFileSync("src/client/editor.ts", "utf8");
    expect(editor).toContain('data.append("placeholder"');
    const lightbox = readFileSync("src/client/lightbox.ts", "utf8");
    expect(lightbox).toContain("prefers-reduced-motion");
    expect(lightbox).toContain('showHideAnimationType: prefersReducedMotion ? "none" : "zoom"');
    expect(lightbox).toContain("250");
    const css = readFileSync("src/styles/app.css", "utf8");
    expect(css).toContain("html.tm-js .tm-lqip-img");
  });
});

describe("21.2 admin search", () => {
  it("finds public + private, excludes deleted, escapes LIKE wildcards", async () => {
    const { env } = makeEnv();
    const hits = await searchPosts(env, "武汉", null, 50);
    expect(hits.posts.map((p) => p.id)).toEqual(["pub", "priv"]);
    // % is literal: "100%" matches pub only, not pct's 1000.
    const pct = await searchPosts(env, "100%", null, 50);
    expect(pct.posts.map((p) => p.id)).toEqual(["pub"]);
    expect(escapeLikeKeyword("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
    expect(normalizeSearchKeyword("  x ".repeat(60)).length).toBeLessThanOrEqual(100);
  });

  it("search lives only in admin; visitors have no entry/route", () => {
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain('id="admin-search-q"');
    expect(pages).not.toContain('pages.get("/search"');
    const adminRoute = pages.slice(pages.indexOf('pages.get("/admin"'));
    expect(adminRoute.indexOf("isAdmin")).toBeLessThan(
      adminRoute.indexOf("searchPosts"),
    );
  });
});

describe("21.13 mood / 21.14 city", () => {
  it("mood is preset-enum only; omitted keeps, null clears", () => {
    expect(parseMood("rain", true)).toEqual({ ok: true, mood: "rain", provided: true });
    expect(parseMood("随便写", true).ok).toBe(false);
    expect(parseMood(undefined, false)).toEqual({ ok: true, mood: null, provided: false });
    expect(parseMood(null, true)).toEqual({ ok: true, mood: null, provided: true });
  });

  it("city accepts names, rejects coordinates and digits", () => {
    expect(parseCity(" 武汉 ", true)).toEqual({ ok: true, city: "武汉", provided: true });
    expect(parseCity("New York", true).ok).toBe(true);
    expect(parseCity("30.59,114.30", true).ok).toBe(false);
    expect(parseCity("30.59 114.30", true).ok).toBe(false);
    expect(parseCity("武汉123", true).ok).toBe(false);
    expect(looksLikeCoordinates("114.3055")).toBe(true);
    expect(parseCity("x".repeat(31), true).ok).toBe(false);
  });

  it("reverse geocode truncates to city level", () => {
    expect(cityFromReverseGeocode({ city: "武汉市", locality: "江汉区" })).toBe("武汉市");
    expect(cityFromReverseGeocode({ city: "武汉市江汉区" })).toBe("武汉市");
    expect(cityFromReverseGeocode({})).toBeNull();
    expect(cityFromReverseGeocode(null)).toBeNull();
  });

  it("API rejects coordinate fields; editor discloses BigDataCloud", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).toContain("不接受坐标");
    const editor = readFileSync("src/client/editor.ts", "utf8");
    expect(editor).toContain("api.bigdatacloud.net");
    expect(editor).toContain("getCurrentPosition");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).toContain("BigDataCloud");
    expect(pages).toContain("本站服务器不接收、不保存坐标");
    const index = readFileSync("src/index.ts", "utf8");
    expect(index).toContain("geolocation=(self)");
    expect(index).toContain("connect-src 'self' https://api.bigdatacloud.net");
  });

  it("serialize exposes mood/city/placeholder", () => {
    const { db } = makeEnv();
    const post = db.prepare("SELECT * FROM posts WHERE id='pub'").get() as never;
    const out = serializePost({
      ...(post as object),
      media: [
        {
          id: "m1", post_id: "pub", r2_key: "k", mime_type: "image/webp",
          file_size: 1, sort_order: 0, created_at: 1, status: "ready",
          placeholder: "aabbcc".repeat(12),
        },
      ],
    } as never);
    expect(out.mood).toBe("rain");
    expect(out.city).toBe("武汉");
    expect(out.media[0].placeholder).toBe("aabbcc".repeat(12));
  });
});

describe("21.19/21.20 embed cards removed (2026-12-29)", () => {
  it("netease/bilibili links degrade to ordinary links / plain text", () => {
    const song = renderMarkdown("[歌](https://music.163.com/song?id=123)");
    expect(song).toContain('<a href="https://music.163.com/song?id=123"');
    expect(song).not.toContain("tm-embed");
    const video = renderMarkdown("[视频](https://www.bilibili.com/video/BV1GJ411x7h7)");
    expect(video).toContain('<a href="https://www.bilibili.com/video/BV1GJ411x7h7"');
    expect(video).not.toContain("tm-embed");
    const bare = renderMarkdown("听歌 https://music.163.com/song?id=123 好");
    expect(bare).not.toContain("tm-embed");
    expect(bare).not.toContain("<iframe");
  });

  it("no meta proxy, no embed client, CSP allowances withdrawn", () => {
    const api = readFileSync("src/routes/api.ts", "utf8");
    expect(api).not.toContain("/embeds/meta");
    const index = readFileSync("src/index.ts", "utf8");
    expect(index).not.toContain("music.163.com");
    expect(index).not.toContain("bilibili");
    expect(index).not.toContain("hdslb");
    expect(index).not.toContain("music.126.net");
    expect(index).toContain("frame-src 'none'");
    // City geocode allowance stays.
    expect(index).toContain("connect-src 'self' https://api.bigdatacloud.net");
    const editor = readFileSync("src/client/editor.ts", "utf8");
    expect(editor).not.toContain("embed-hint");
    const pages = readFileSync("src/routes/pages.tsx", "utf8");
    expect(pages).not.toContain("embed-hint");
  });

  it('"+N" overlay paints above the LQIP fade-in image', () => {
    const css = readFileSync("src/styles/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const imgRule = css.match(/\.media-item \.tm-lqip-img,[^{]*\{([^}]*)\}/);
    const moreRule = css.match(/\.tm-grid-more \{([^}]*)\}/);
    expect(imgRule?.[1]).toContain("z-index: 1");
    const z = moreRule?.[1].match(/z-index:\s*(\d+)/);
    expect(z).not.toBeNull();
    expect(Number(z?.[1])).toBeGreaterThan(1);
  });

  it("single image is always full card width, uncropped, height-capped", () => {
    const css = readFileSync("src/styles/app.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const cell = css.match(/\.tm-grid-single \.media-item \{([^}]*)\}/);
    const img = css.match(/\.tm-grid-single \.media-item img \{([^}]*)\}/);
    expect(cell?.[1]).toContain("width: 100%");
    expect(cell?.[1]).not.toContain("fit-content");
    expect(img?.[1]).toContain("width: 100%");
    expect(img?.[1]).toContain("height: auto");
    expect(img?.[1]).toContain("max-height: 70dvh");
    expect(img?.[1]).toContain("object-fit: contain");
    expect(img?.[1]).not.toContain("width: auto");
  });
});

describe("21.8 random removed + migration additive", () => {
  it("migration 0008 only adds columns", () => {
    const sql = readFileSync("migrations/0008_ch21_batch2.sql", "utf8");
    expect(sql).toContain("ADD COLUMN mood");
    expect(sql).toContain("ADD COLUMN city");
    expect(sql).toContain("ADD COLUMN placeholder");
    expect(sql).not.toMatch(/DROP|DELETE|UPDATE/i);
  });

  it("scripting synced mood/city, version bumped", () => {
    const api = readFileSync("scripting/tiny-moments/api.ts", "utf8");
    expect(api).toContain("MOOD_OPTIONS");
    expect(api).toContain("city: payload.city");
    const editor = readFileSync("scripting/tiny-moments/views/editor.tsx", "utf8");
    expect(editor).toContain("心情 / 天气与地点");
    const script = JSON.parse(readFileSync("scripting/tiny-moments/script.json", "utf8"));
    expect(script.version).toBe("1.1.1");
  });
});
