import { describe, expect, it } from "vitest";
import { loadDraft, type DraftStorage } from "../src/client/local-draft";
import { Layout } from "../src/components/layout";
import { PostCard } from "../src/components/post-card";
import {
  buildExportJson,
  buildExportMarkdown,
  exportFilename,
} from "../src/lib/export-data";
import { excerptFromMarkdown, firstLineExcerpt, parsePostDate } from "../src/lib/util";
import type { PostWithMedia } from "../src/services/store";
import type { MediaRow, SiteSettings } from "../src/types";

const settings: SiteSettings = {
  site_name: "Tiny Moments",
  site_description: "祝你好运",
  site_timezone: "Asia/Shanghai",
  cover: null,
  avatar: null,
  appearance: { primary: "#0f766e" },
};

function mediaRow(partial: Partial<MediaRow>): MediaRow {
  return {
    id: "m1",
    post_id: "p1",
    r2_key: "moments/2026/12/m1/display.webp",
    mime_type: "image/webp",
    file_size: 1000,
    sort_order: 0,
    created_at: 0,
    thumb_key: "moments/2026/12/m1/thumb.webp",
    display_key: "moments/2026/12/m1/display.webp",
    format: "webp",
    width: 1920,
    height: 1080,
    thumb_width: 640,
    thumb_height: 360,
    display_size: 1000,
    thumb_size: 200,
    status: "ready",
    upload_idempotency_key: null,
    upload_fingerprint: null,
    updated_at: null,
    ...partial,
  };
}

function postRow(partial: Partial<PostWithMedia>): PostWithMedia {
  return {
    id: "p1",
    title: "旧标题",
    content: "第一行正文\n\n第二段",
    created_at: Date.UTC(2026, 11, 28, 4, 0),
    updated_at: Date.UTC(2026, 11, 28, 5, 0),
    deleted_at: null,
    visibility: "public",
    pinned_at: null,
    publish_idempotency_key: "secret-ish-key",
    publish_request_hash: "abc123",
    media: [mediaRow({})],
    ...partial,
  };
}

describe("parsePostDate (backdated 动态日期)", () => {
  const now = Date.UTC(2026, 11, 28, 13, 0);
  it("absent / null / empty means no explicit date", () => {
    expect(parsePostDate(undefined, now)).toEqual({ ok: true, ts: null });
    expect(parsePostDate(null, now)).toEqual({ ok: true, ts: null });
    expect(parsePostDate("", now)).toEqual({ ok: true, ts: null });
    expect(parsePostDate("  ", now)).toEqual({ ok: true, ts: null });
  });
  it("accepts a past ISO date with offset", () => {
    const parsed = parsePostDate("2020-01-02T03:04:00+08:00", now);
    expect(parsed).toEqual({ ok: true, ts: Date.UTC(2020, 0, 1, 19, 4) });
    expect(parsePostDate("2026-12-28T13:04:00.000Z", now).ok).toBe(true); // within skew
  });
  it("rejects future dates beyond the 5-minute skew", () => {
    expect(parsePostDate("2026-12-28T13:06:00.000Z", now)).toEqual({
      ok: false,
      error: "动态日期不能晚于现在",
    });
    expect(parsePostDate("2030-01-01T00:00:00+08:00", now).ok).toBe(false);
  });
  it("rejects invalid, offset-less and pre-2000 dates", () => {
    for (const bad of ["hello", "2026/01/01", "2026-01-01T10:00", "2026-13-01T10:00:00Z", 123]) {
      expect(parsePostDate(bad, now).ok).toBe(false);
    }
    expect(parsePostDate("1999-12-31T23:59:00+08:00", now).ok).toBe(false);
  });
});

describe("excerpt text helpers", () => {
  it("title source is the first body line, markdown stripped", () => {
    expect(firstLineExcerpt("\n\n# 标题行 **加粗**\n正文")).toBe("标题行 加粗");
    expect(firstLineExcerpt("")).toBe("");
    expect(firstLineExcerpt("![图](/media/x)")).toBe("");
  });
  it("description excerpt truncates around 120 chars", () => {
    const text = excerptFromMarkdown("字".repeat(300), 120);
    expect(text.length).toBeLessThanOrEqual(120);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("page meta + footer (PRD v1.5: no sharing metadata)", () => {
  it("emits only title/description/theme-color, no OG/Twitter/canonical", async () => {
    const html = await Layout({
      settings,
      kind: "public",
      meta: { title: "Tiny Moments", description: "祝你好运" },
      children: "x",
    }).toString();
    expect(html).toContain("<title>Tiny Moments</title>");
    expect(html).toContain('name="description" content="祝你好运"');
    expect(html).toContain('name="theme-color" media="(prefers-color-scheme: dark)"');
    expect(html).not.toContain("og:");
    expect(html).not.toContain("twitter:");
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain("生成长图");
  });
  it("footer shows intro + driven-by lines with external links and 登录, 管理后台 when signed in", async () => {
    const anon = await Layout({
      settings, kind: "public",
      meta: { title: "T", description: "D" }, children: "x",
    }).toString();
    expect(anon).toContain("记录日常的小瞬间");
    expect(anon).toContain("驱动");
    expect(anon).toContain('href="https://www.cloudflare.com"');
    expect(anon).toContain('href="https://muse.ai"');
    expect(anon).toContain('target="_blank"');
    expect(anon).toContain('rel="noopener noreferrer"');
    expect(anon).toContain('href="/login"');
    const admin = await Layout({
      settings, kind: "public", isAdmin: true,
      meta: { title: "T", description: "D" }, children: "x",
    }).toString();
    expect(admin).toContain('href="/admin"');
    expect(admin).toContain("管理后台");
    const login = await Layout({
      settings, kind: "login",
      meta: { title: "登录", description: "登录" }, children: "x",
    }).toString();
    expect(login).toContain("记录日常的小瞬间");
    expect(login).toContain('href="https://muse.ai"');
    // Login page: capsule login button highlighted as current page.
    expect(login).toContain('href="/login"');
    expect(login).toContain("is-current");
    expect(login).toContain('aria-label="登录（当前页）"');
    expect(login).toContain('href="/photos"');
    expect(login).toContain("tm-footer-capsule");
    expect(login).toContain("data-theme-cycle");
    expect(login).toContain('name="robots" content="noindex, nofollow"');
  });
});

describe("no-title rendering", () => {
  it("legacy post title is never rendered in feed or detail", async () => {
    for (const detail of [false, true]) {
      const html = await PostCard({ post: postRow({}), detail }).toString();
      expect(html).not.toContain("旧标题");
      expect(html).not.toContain("tm-post-title");
      expect(html).toContain("第一行正文");
    }
  });
});

describe("data export builders", () => {
  const origin = "https://example.com";
  const exportedAt = Date.UTC(2026, 11, 28, 13, 0);
  it("JSON is complete, absolute-URL based and secret-free", () => {
    const json = buildExportJson(settings, [postRow({})], origin, exportedAt);
    expect(json.version).toBe(1);
    expect(json.exported_at).toBe("2026-12-28T13:00:00.000Z");
    expect(json.site).toMatchObject({ name: "Tiny Moments", timezone: "Asia/Shanghai", cover: null });
    const [post] = json.posts;
    expect(post.title).toBe("旧标题"); // legacy title preserved in export
    expect(post.url).toBe("https://example.com/post/p1");
    expect(post.created_at).toBe("2026-12-28T04:00:00.000Z");
    expect(post.images[0]).toMatchObject({
      thumb_url: expect.stringContaining("https://example.com/media/m1/thumb"),
      display_url: expect.stringContaining("https://example.com/media/m1/display"),
      thumb_key: "moments/2026/12/m1/thumb.webp",
      display_key: "moments/2026/12/m1/display.webp",
      width: 1920,
      display_size: 1000,
      legacy: false,
    });
    const serialized = JSON.stringify(json);
    for (const forbidden of ["secret-ish-key", "abc123", "password", "session", "ADMIN_"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
  it("Markdown notes images are live links; title or date as heading", () => {
    const md = buildExportMarkdown(
      settings,
      [postRow({}), postRow({ id: "p2", title: null, content: "", media: [] })],
      origin,
      exportedAt,
    );
    expect(md).toContain("图片本体未打包");
    expect(md).toContain("## 旧标题");
    expect(md).toContain("![图片 1](https://example.com/media/m1/display)");
    expect(md).toMatch(/## 2026\/12\/28/);
    expect(exportFilename("2026-12-28", "json")).toBe("tiny-moments-export-20261228.json");
    expect(exportFilename("2026-12-28", "md")).toBe("tiny-moments-export-20261228.md");
  });
});

describe("legacy local draft compatibility", () => {
  it("drafts with a title field load fine, title ignored, postDate kept", () => {
    const map = new Map<string, string>([
      [
        "k",
        JSON.stringify({
          title: "旧暂存标题",
          content: "正文",
          postDate: "2019-05-01T10:00",
          mediaIds: ["m1"],
          savedAt: 1000,
        }),
      ],
    ]);
    const storage: DraftStorage = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
    const draft = loadDraft("k", { storage, now: 2000 });
    expect(draft).toEqual({
      content: "正文",
      visibilityPrivate: false,
      pinned: false,
      postDate: "2019-05-01T10:00",
      mediaIds: ["m1"],
      savedAt: 1000,
    });
    expect(draft && "title" in draft).toBe(false);
  });
});
