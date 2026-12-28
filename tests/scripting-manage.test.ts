// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { siteAssetKey, validateSiteAsset } from "../src/lib/images";

function jpegHeader(width: number, height: number): Uint8Array {
  // SOI + SOF0 segment carrying dimensions (same shape as images.test.ts).
  const b = new Uint8Array(2 + 2 + 2 + 1 + 2 + 2 + 1 + 3);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08], 0);
  b[7] = (height >> 8) & 0xff; b[8] = height & 0xff;
  b[9] = (width >> 8) & 0xff; b[10] = width & 0xff;
  b[11] = 1; b.set([1, 0x11, 0], 12);
  return b;
}

describe("Scripting management API v1 (client v1.1.1)", () => {
  const api = readFileSync("src/routes/api.ts", "utf8");
  const v1 = api.slice(api.indexOf("apiV1.get(\"/posts/search\""));

  it("search/pin/visibility/batch/history/site/stats routes exist with scopes", () => {
    expect(v1).toContain('apiV1.get("/posts/search"');
    expect(v1).toContain('authenticateToken(c, "read")');
    expect(v1).toContain('apiV1.post("/posts/:id/pin"');
    expect(v1).toContain('apiV1.post("/posts/:id/visibility"');
    expect(v1).toContain('parsed.action === "delete" ? "delete" : "write"');
    expect(v1).toContain("finalDelete: true");
    expect(v1).toContain('apiV1.get("/posts/:id/history"');
    expect(v1).toContain('apiV1.put("/site"');
    expect(v1).toContain('handleSiteAsset(c, "cover", "jpeg")');
    expect(v1).toContain('apiV1.get("/admin/stats"');
    // Token management / export never enter /api/v1.
    expect(v1).not.toContain("tokens");
    expect(v1).not.toContain("export");
  });

  it("search keyword capped and private-inclusive via searchPosts", () => {
    expect(v1).toContain("keyword.length > 100");
    expect(v1).toContain("searchPosts(c.env, keyword, cursor, limit)");
  });

  it("site asset JPEG validation: cover/avatar caps, square avatar, EXIF path", () => {
    const cover = validateSiteAsset(
      { bytes: jpegHeader(1600, 900), declaredMime: "image/jpeg", fileName: "cover.jpg" },
      "cover", { width: 1600, height: 900 }, "jpeg",
    );
    expect(cover.ok).toBe(true);
    const avatar = validateSiteAsset(
      { bytes: jpegHeader(512, 512), declaredMime: "image/jpeg", fileName: "avatar.jpg" },
      "avatar", { width: 512, height: 512 }, "jpeg",
    );
    expect(avatar.ok).toBe(true);
    const notSquare = validateSiteAsset(
      { bytes: jpegHeader(512, 256), declaredMime: "image/jpeg", fileName: "avatar.jpg" },
      "avatar", undefined, "jpeg",
    );
    expect(notSquare.ok).toBe(false);
    // Web path still WebP-only.
    const webJpeg = validateSiteAsset(
      { bytes: jpegHeader(800, 450), declaredMime: "image/jpeg", fileName: "cover.jpg" },
      "cover",
    );
    expect(webJpeg.ok).toBe(false);
    expect(siteAssetKey("cover", "abc", "jpg")).toBe("site/cover/abc.jpg");
    expect(siteAssetKey("avatar", "abc")).toBe("site/avatar/abc.webp");
  });

  it("client v1.1.1 wires manage/site/history views", () => {
    const script = JSON.parse(readFileSync("scripting/tiny-moments/script.json", "utf8"));
    expect(script.version).toBe("1.1.1");
    const home = readFileSync("scripting/tiny-moments/views/home.tsx", "utf8");
    expect(home).toContain("ManageView");
    expect(home).toContain("SiteAdminView");
    const manage = readFileSync("scripting/tiny-moments/views/manage.tsx", "utf8");
    expect(manage).toContain("多选模式");
    expect(manage).toContain("批量删除");
    expect(manage).toContain("HistoryView");
    expect(manage).toContain("selected.length > 0");
    expect(manage).toContain("LazyVGrid");
    expect(manage).toContain("checkmark.circle.fill");
    expect(manage).toContain("size={64}");
    expect(manage).toContain("formatShanghaiDateTime(post.createdAt)");
    expect(manage).not.toContain("post.createdAt.slice(0, 16)");
    expect(home).toContain("formatShanghaiDateTime(post.createdAt)");
    expect(home).toContain("size={64}");
    const siteAdmin = readFileSync("scripting/tiny-moments/views/site-admin.tsx", "utf8");
    expect(siteAdmin).toContain("数据概览");
    expect(siteAdmin).toContain("网页后台");
    const thumb = readFileSync("scripting/tiny-moments/views/thumb.tsx", "utf8");
    expect(thumb).toContain("clipShape");
    expect(thumb).not.toContain("aspectRatio={{");
    expect(thumb).toContain("if (!url) return null");
    expect(home).toContain('lineLimit={1}');
    expect(home).toContain('font="footnote"');
    const clientApi = readFileSync("scripting/tiny-moments/api.ts", "utf8");
    for (const m of ["searchPosts", "setPinned", "setVisibility", "batchPosts", "listHistory", "restoreRevision", "updateSite", "uploadSiteAsset", "adminStats"]) {
      expect(clientApi).toContain(m);
    }
  });
});
