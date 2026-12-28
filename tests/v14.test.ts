import { encode as encodeQr } from "uqr";
import { describe, expect, it } from "vitest";
import {
  collageLayout,
  detailUrl,
  layoutBody,
  longImageFilename,
  longImageHeight,
  markdownToPlainBlocks,
  wrapText,
} from "../src/client/share-image-core";
import { AdminShell } from "../src/components/admin-shell";
import { CoverProfile } from "../src/components/cover-profile";
import { ImageGrid } from "../src/components/image-grid";
import { PostCard } from "../src/components/post-card";
import {
  estimateRenderedLines,
  gridColumnsForCount,
  isOverflowingLines,
  likelyLongPost,
  overflowImageCount,
  sizesForCount,
  visibleImageCount,
} from "../src/lib/feed-layout";
import type { PostWithMedia } from "../src/services/store";
import type { MediaRow, SiteSettings } from "../src/types";

const settings: SiteSettings = {
  site_name: "Tiny Moments",
  site_description: "祝你好运",
  site_timezone: "Asia/Shanghai",
  cover: null,
  avatar: null,
};

function mediaRow(index: number): MediaRow {
  return {
    id: `m${index}`,
    post_id: "p1",
    r2_key: `moments/2026/12/m${index}/display.webp`,
    mime_type: "image/webp",
    file_size: 1000,
    sort_order: index,
    created_at: 0,
    thumb_key: `moments/2026/12/m${index}/thumb.webp`,
    display_key: `moments/2026/12/m${index}/display.webp`,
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
  };
}

function postRow(partial: Partial<PostWithMedia>): PostWithMedia {
  return {
    id: "p1",
    title: "旧标题",
    content: "你好世界",
    created_at: Date.UTC(2026, 11, 28, 4, 30),
    updated_at: Date.UTC(2026, 11, 28, 4, 30),
    deleted_at: null,
    publish_idempotency_key: null,
    publish_request_hash: null,
    media: [],
    ...partial,
  };
}

describe("feed layout rules (PRD v1.4 4.4)", () => {
  it("shows at most 3 images and counts the +N overflow", () => {
    expect(visibleImageCount(0)).toBe(0);
    expect(visibleImageCount(1)).toBe(1);
    expect(visibleImageCount(3)).toBe(3);
    expect(visibleImageCount(12)).toBe(3);
    expect(overflowImageCount(3)).toBe(0);
    expect(overflowImageCount(4)).toBe(1);
    expect(overflowImageCount(12)).toBe(9);
  });

  it("derives columns and sizes from the visible cells", () => {
    expect(gridColumnsForCount(1)).toBe(1);
    expect(gridColumnsForCount(2)).toBe(2);
    expect(gridColumnsForCount(4)).toBe(3);
    expect(gridColumnsForCount(12)).toBe(3);
    expect(sizesForCount(12)).toContain("218px");
    expect(sizesForCount(2)).toContain("337px");
    expect(sizesForCount(1)).toContain("680px");
  });

  it("judges the 6-line collapse by rendered height", () => {
    const line = 16 * 1.7;
    expect(isOverflowingLines(line * 6, line)).toBe(false);
    expect(isOverflowingLines(line * 6 + 3, line)).toBe(true);
    expect(isOverflowingLines(0, line)).toBe(false);
    expect(likelyLongPost("短句")).toBe(false);
    expect(likelyLongPost("长".repeat(400))).toBe(true);
    expect(estimateRenderedLines("")).toBe(0);
  });
});

describe("post card (PRD v1.4 4.2 / 4.7)", () => {
  it("has no detail button, time far right, long-image entry left", async () => {
    const html = await PostCard({ post: postRow({}) }).toString();
    expect(html).not.toContain("详情");
    expect(html).not.toContain("旧标题");
    expect(html).toContain("data-share-long");
    expect(html).toContain("生成长图");
    expect(html).toContain('class="tm-post-time"');
    // Footer order: share entry before the time (time sits far right).
    expect(html.indexOf("data-share-long")).toBeLessThan(
      html.indexOf("tm-post-time"),
    );
  });

  it("pre-collapses likely-long feed bodies behind a 全文 toggle", async () => {
    const html = await PostCard({
      post: postRow({ content: "长".repeat(600) }),
    }).toString();
    expect(html).toContain("data-collapsible");
    expect(html).toContain("is-collapsed");
    expect(html).toContain("data-expand-toggle");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("全文");
  });

  it("detail page never collapses and shows the full date/time", async () => {
    const html = await PostCard({
      post: postRow({ content: "长".repeat(600) }),
      detail: true,
    }).toString();
    expect(html).not.toContain("data-collapsible");
    expect(html).not.toContain("全文");
    expect(html).toContain("2026/12/28");
  });
});

describe("image grid +N (PRD v1.4 4.4)", () => {
  it("12 images render 3 visible cells, +9 overlay, 9 hidden anchors", async () => {
    const post = postRow({ media: Array.from({ length: 12 }, (_, i) => mediaRow(i)) });
    const html = String(await ImageGrid({ post }));
    expect(html.match(/<img/g) ?? []).toHaveLength(3);
    expect(html).toContain("+9");
    expect(html.match(/tm-lightbox-hidden/g) ?? []).toHaveLength(9);
    expect(html.match(/data-lightbox-item/g) ?? []).toHaveLength(12);
    expect(html).toContain("查看全部 12 张图片，还有 9 张未显示");
    // Hidden images carry no <img> (no grid request) but keep display URL.
    expect(html).toContain("/media/m11/display");
  });

  it("4 images show +1; 3 images show no overlay", async () => {
    const four = String(await ImageGrid({
      post: postRow({ media: [0, 1, 2, 3].map(mediaRow) }),
    }));
    expect(four).toContain("+1");
    expect(four.match(/<img/g) ?? []).toHaveLength(3);
    const three = String(await ImageGrid({
      post: postRow({ media: [0, 1, 2].map(mediaRow) }),
    }));
    expect(three).not.toContain("tm-grid-more");
    expect(three.match(/<img/g) ?? []).toHaveLength(3);
  });
});

describe("cover identity right (PRD v1.4 4.2)", () => {
  it("renders name/description before the avatar (avatar far right)", async () => {
    const html = await CoverProfile({
      settings,
      postCount: 3,
      imageCount: 4,
      latestAt: null,
    }).toString();
    expect(html.indexOf("tm-cover-text")).toBeLessThan(
      html.indexOf("tm-avatar"),
    );
    expect(html).toContain("tm-profile-meta");
  });
});

describe("admin four sections (PRD v1.4 5.2)", () => {
  it("nav lists all four sections and highlights the current one", async () => {
    const html = await AdminShell({
      heading: "数据",
      section: "data",
      children: "内容",
    }).toString();
    for (const href of ["/admin", "/admin/new", "/admin/settings", "/admin/data"]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("查看公开页");
    expect(html).toContain('id="logout"');
    const active = html.match(/tm-admin-tab is-active/g) ?? [];
    expect(active).toHaveLength(1);
  });
});

describe("share long image core (PRD v1.4 4.7)", () => {
  it("strips markdown markers into plain blocks", () => {
    const blocks = markdownToPlainBlocks(
      [
        "# 标题",
        "",
        "正文 **粗体** 和 [链接](https://example.com) 与 `code`",
        "",
        "- 第一项",
        "1. 编号项",
        "",
        "> 引用文字",
        "",
        "```",
        "const a = 1;",
        "```",
        "",
        "| 甲 | 乙 |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "---",
        "![图](/media/m1)",
      ].join("\n"),
    );
    const texts = blocks.map((b) => `${b.type}:${b.text}`);
    expect(texts).toContain("heading:标题");
    expect(texts).toContain("p:正文 粗体 和 链接（https://example.com） 与 code");
    expect(texts).toContain("list:• 第一项");
    expect(texts).toContain("list:1. 编号项");
    expect(texts).toContain("quote:引用文字");
    expect(texts).toContain("code:const a = 1;");
    expect(texts).toContain("p:甲   乙");
    expect(texts).toContain("p:1   2");
    expect(blocks.some((b) => b.type === "hr")).toBe(true);
    expect(texts.join(" ")).not.toContain("**");
  });

  it("wraps text by measured width", () => {
    const measure = (text: string) => text.length * 10;
    expect(wrapText("一二三四五六", 30, "p", measure)).toEqual([
      "一二三",
      "四五六",
    ]);
    expect(wrapText("甲\n乙", 100, "p", measure)).toEqual(["甲", "乙"]);
  });

  it("caps body height and truncates on a line boundary", () => {
    const measure = (text: string) => text.length * 34;
    const blocks = markdownToPlainBlocks("长".repeat(20000));
    const layout = layoutBody(blocks, measure);
    expect(layout.truncated).toBe(true);
    expect(layout.height).toBeLessThanOrEqual(6000 + 58);
    const last = layout.blocks[layout.blocks.length - 1];
    expect(last.lines).toEqual(["……（全文见链接）"]);
  });

  it("lays out the collage: max 9 shown, +N beyond", () => {
    expect(collageLayout(0).cells).toHaveLength(0);
    expect(collageLayout(1, 16 / 9).cells).toHaveLength(1);
    expect(collageLayout(2).cells).toHaveLength(2);
    expect(collageLayout(4).cells).toHaveLength(4);
    const nine = collageLayout(9);
    expect(nine.cells).toHaveLength(9);
    expect(nine.overflow).toBe(0);
    const twelve = collageLayout(12);
    expect(twelve.cells).toHaveLength(9);
    expect(twelve.overflow).toBe(3);
    expect(twelve.height).toBeGreaterThan(0);
    expect(longImageHeight(6000, twelve.height)).toBeLessThanOrEqual(10000);
  });

  it("QR payload is the detail URL and encodes to a matrix", () => {
    const url = detailUrl("https://tiny-moments.ysl0u0.workers.dev/", "abc 123");
    expect(url).toBe("https://tiny-moments.ysl0u0.workers.dev/post/abc%20123");
    const qr = encodeQr(url, { ecc: "M", border: 2 });
    expect(qr.size).toBeGreaterThan(20);
    expect(qr.data).toHaveLength(qr.size);
    expect(qr.data.flat().some(Boolean)).toBe(true);
    expect(longImageFilename(Date.UTC(2026, 11, 28), "abcdefghij")).toMatch(
      /^tiny-moments-\d{8}-abcdefgh\.png$/,
    );
  });
});
