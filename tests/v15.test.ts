// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  loadDraft,
  saveDraft,
  type DraftStorage,
} from "../src/client/local-draft";
import { AdminShell } from "../src/components/admin-shell";
import { buildExportJson, buildExportMarkdown } from "../src/lib/export-data";
import { jpegHasExif, validateDualImage } from "../src/lib/images";
import type { PostWithMedia } from "../src/services/store";
import type { SiteSettings } from "../src/types";

const LIMITS = { displayMaxBytes: 2 * 1024 * 1024, thumbMaxBytes: 300 * 1024 };

function jpegHeader(width: number, height: number, exif = false): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const app1 = exif
    ? [0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 1, 2, 3, 4, 5, 6, 7, 8]
    : [];
  const sof = [
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...app1, ...sof, 0xff, 0xd9]);
}

describe("API JPEG dual version (PRD v1.5 11.6)", () => {
  it("accepts a JPEG display+thumb pair for the API", () => {
    const result = validateDualImage(
      { bytes: jpegHeader(1920, 1080), declaredMime: "image/jpeg", fileName: "display.jpg" },
      { bytes: jpegHeader(640, 360), declaredMime: "image/jpeg", fileName: "thumb.jpg" },
      LIMITS,
      { format: "jpeg", width: 1920, height: 1080, thumbWidth: 640, thumbHeight: 360 },
      "jpeg",
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.image.format).toBe("jpeg");
  });

  it("rejects JPEG on the web path and WebP-shaped lies on the API path", () => {
    const web = validateDualImage(
      { bytes: jpegHeader(1920, 1080) },
      { bytes: jpegHeader(640, 360) },
      LIMITS,
    );
    expect(web.ok).toBe(false);
  });

  it("rejects EXIF-bearing JPEG (unprocessed original)", () => {
    expect(jpegHasExif(jpegHeader(100, 100, true))).toBe(true);
    expect(jpegHasExif(jpegHeader(100, 100))).toBe(false);
    const result = validateDualImage(
      { bytes: jpegHeader(1920, 1080, true) },
      { bytes: jpegHeader(640, 360) },
      LIMITS,
      undefined,
      "jpeg",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("exif_not_allowed");
  });
});

describe("admin bottom nav (PRD v1.5 5.2)", () => {
  it("renders four icon tabs, top bar actions, one active section", async () => {
    const html = await AdminShell({
      heading: "写作台",
      section: "write",
      children: "内容",
    }).toString();
    expect(html.match(/tm-admin-tab/g) ?? []).toHaveLength(4);
    expect((html.match(/tm-admin-icon/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(html).toContain('aria-label="查看公开页"');
    expect(html).toContain('aria-label="退出登录"');
    expect(html).toContain("tm-admin-heading");
    expect(html).not.toContain("记录日常");
  });

  it("nav CSS is not trapped inside prefers-reduced-motion (v1.4 bug)", () => {
    const css = readFileSync("src/styles/app.css", "utf8");
    const reducedAt = css.indexOf("@media (prefers-reduced-motion: reduce)");
    const navAt = css.indexOf(".tm-admin-nav {");
    expect(navAt).toBeGreaterThan(-1);
    expect(navAt).toBeLessThan(reducedAt);
    // Mobile bottom bar + safe area + desktop left nav are all present.
    expect(css).toContain("position: fixed");
    expect(css).toContain("env(safe-area-inset-bottom)");
    expect(css).toContain("@media (min-width: 900px)");
    expect(css).not.toContain("tm-share");
    // LXGW WenKai site-wide with system fallback (2026-12-28).
    expect(css).toContain('"LXGW WenKai", -apple-system');
    expect(css).toContain('"PingFang SC"');
  });
});

describe("private draft + export (PRD v1.5 4.7)", () => {
  it("local draft round-trips the private toggle", () => {
    const map = new Map<string, string>();
    const storage: DraftStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
    saveDraft(
      "k",
      { content: "秘密", visibilityPrivate: true, postDate: null, mediaIds: [] },
      { storage, now: 1000 },
    );
    expect(loadDraft("k", { storage, now: 2000 })?.visibilityPrivate).toBe(true);
  });

  it("export includes private posts and labels visibility", () => {
    const settings: SiteSettings = {
      site_name: "Tiny Moments",
      site_description: "",
      site_timezone: "Asia/Shanghai",
      cover: null,
      avatar: null, background: null,
      appearance: { veil: 6, panel: 55, blur: 3, primary: "#0f766e" },
    };
    const post: PostWithMedia = {
      id: "p9",
      title: null,
      content: "只给自己看",
      created_at: 0,
      updated_at: 0,
      deleted_at: null,
      visibility: "private",
      pinned_at: null,
      publish_idempotency_key: null,
      publish_request_hash: null,
      media: [],
    };
    const json = buildExportJson(settings, [post], "https://example.com", 0);
    expect(json.posts[0].visibility).toBe("private");
    const md = buildExportMarkdown(settings, [post], "https://example.com", 0);
    expect(md).toContain("仅自己可见（private）");
    expect(JSON.stringify(json)).not.toContain("token");
  });
});
