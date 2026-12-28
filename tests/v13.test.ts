import { describe, expect, it } from "vitest";
import {
  checkBatchLimits,
  qualitySteps,
} from "../src/client/image-compress";
import {
  clearDraft,
  draftKey,
  loadDraft,
  saveDraft,
  type DraftStorage,
} from "../src/client/local-draft";
import { siteAssetKey, validateSiteAsset } from "../src/lib/images";
import { canTransition, isPublicStatus } from "../src/lib/media-state";
import { buildRssFeed } from "../src/lib/rss";
import {
  dayKey,
  dayLabel,
  escapeXml,
  groupPostsByDay,
  sha256Hex,
  timingSafeHexEqual,
  verifyAdminPassword,
} from "../src/lib/util";

function webpVp8x(width: number, height: number, extraBytes = 0): Uint8Array {
  const b = new Uint8Array(30 + extraBytes);
  b.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  b.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  b.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  b[24] = w & 0xff;
  b[25] = (w >> 8) & 0xff;
  b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff;
  b[28] = (h >> 8) & 0xff;
  b[29] = (h >> 16) & 0xff;
  return b;
}

describe("media state machine (PRD 10.7)", () => {
  it("allows pending -> ready -> deleting -> deleted and failure retry", () => {
    expect(canTransition("pending", "ready")).toBe(true);
    expect(canTransition("ready", "deleting")).toBe(true);
    expect(canTransition("deleting", "deleted")).toBe(true);
    expect(canTransition("deleting", "failed")).toBe(true);
    expect(canTransition("failed", "deleting")).toBe(true);
    expect(canTransition("pending", "failed")).toBe(true);
  });

  it("rejects illegal transitions; same-state re-trigger is idempotent", () => {
    expect(canTransition("ready", "pending")).toBe(false);
    expect(canTransition("deleted", "ready")).toBe(false);
    expect(canTransition("deleted", "deleting")).toBe(false);
    expect(canTransition("ready", "deleted")).toBe(false);
    expect(canTransition("deleting", "deleting")).toBe(true);
  });

  it("only ready (or legacy null) media is public", () => {
    expect(isPublicStatus("ready")).toBe(true);
    expect(isPublicStatus(null)).toBe(true);
    expect(isPublicStatus("pending")).toBe(false);
    expect(isPublicStatus("deleting")).toBe(false);
    expect(isPublicStatus("failed")).toBe(false);
  });
});

describe("date grouping (Asia/Shanghai)", () => {
  // 2026-12-28 21:00 CST = 13:00 UTC.
  const now = Date.UTC(2026, 11, 28, 13, 0);
  it("labels today / yesterday / older dates", () => {
    expect(dayLabel(Date.UTC(2026, 11, 28, 2, 0), now)).toBe("今天");
    expect(dayLabel(Date.UTC(2026, 11, 27, 10, 0), now)).toBe("昨天");
    expect(dayLabel(Date.UTC(2026, 11, 20, 10, 0), now)).toBe("2026年12月20日");
  });

  it("day key respects the timezone boundary (UTC evening is next day CST)", () => {
    expect(dayKey(Date.UTC(2026, 11, 28, 16, 30))).toBe("2026-12-29");
    expect(dayKey(Date.UTC(2026, 11, 28, 15, 30))).toBe("2026-12-28");
  });

  it("groups consecutive posts and merges the same day", () => {
    const groups = groupPostsByDay(
      [
        { created_at: Date.UTC(2026, 11, 28, 12, 0) },
        { created_at: Date.UTC(2026, 11, 28, 2, 0) },
        { created_at: Date.UTC(2026, 11, 27, 10, 0) },
      ],
      now,
    );
    expect(groups.map((g) => [g.key, g.label, g.posts.length])).toEqual([
      ["2026-12-28", "今天", 2],
      ["2026-12-27", "昨天", 1],
    ]);
  });
});

describe("RSS feed", () => {
  it("escapes XML and strips illegal control characters", () => {
    expect(escapeXml(`a & b <c> "d" 'e'`)).toBe(
      "a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;",
    );
    expect(escapeXml("x\u0001y")).toBe("xy");
  });

  it("builds items with summary, link and thumb enclosure, no raw HTML", () => {
    const xml = buildRssFeed({
      siteName: "Tiny & Moments",
      siteDescription: "desc <b>",
      origin: "https://example.com",
      now: Date.UTC(2026, 11, 28),
      items: [
        {
          id: "p1",
          title: "标题 & <x>",
          content: "正文 **粗体** <script>alert(1)</script>",
          created_at: Date.UTC(2026, 11, 28, 1, 0),
          thumbUrl: "/media/m1/thumb",
        },
        {
          id: "p2",
          title: null,
          content: "",
          created_at: Date.UTC(2026, 11, 27, 1, 0),
          thumbUrl: null,
        },
      ],
    });
    expect(xml).toContain("<title>Tiny &amp; Moments</title>");
    expect(xml).toContain("标题 &amp; &lt;x&gt;");
    expect(xml).not.toContain("<script>");
    expect(xml).toContain('url="https://example.com/media/m1/thumb"');
    expect(xml).toContain("<title>图片动态</title>");
    expect(xml.match(/<item>/g)).toHaveLength(2);
  });
});

describe("quality downgrade steps (PRD 10.3)", () => {
  it("display 0.82 -> 0.60 and thumb 0.75 -> 0.55", () => {
    expect(qualitySteps(0.82, 0.6)).toEqual([0.82, 0.77, 0.72, 0.67, 0.62, 0.6]);
    expect(qualitySteps(0.75, 0.55)).toEqual([0.75, 0.7, 0.65, 0.6, 0.55]);
  });
  it("never goes below the floor", () => {
    expect(Math.min(...qualitySteps(0.82, 0.6))).toBe(0.6);
    expect(qualitySteps(0.6, 0.6)).toEqual([0.6]);
  });
});

describe("batch limits (PRD 10.3)", () => {
  it("accepts a normal batch", () => {
    const result = checkBatchLimits([
      { size: 5 * 1024 * 1024, pixels: 12_000_000, compressedSize: 800_000 },
      { size: 4 * 1024 * 1024, pixels: 8_000_000, compressedSize: 600_000 },
    ]);
    expect(result.ok).toBe(true);
    expect(result.message).toBeNull();
  });

  it("rejects original total > 60 MB, pixels > 300 MP, compressed > 20 MB, count > 12", () => {
    expect(
      checkBatchLimits(Array.from({ length: 7 }, () => ({ size: 10 * 1024 * 1024 }))).ok,
    ).toBe(false);
    expect(
      checkBatchLimits(Array.from({ length: 7 }, () => ({ size: 1, pixels: 50_000_000 }))).ok,
    ).toBe(false);
    expect(
      checkBatchLimits([{ size: 1, compressedSize: 21 * 1024 * 1024 }]).ok,
    ).toBe(false);
    expect(
      checkBatchLimits(Array.from({ length: 13 }, () => ({ size: 1 }))).ok,
    ).toBe(false);
  });
});

describe("admin password verification (PRD 5.1)", () => {
  it("prefers the sha256 hash and compares in constant time", async () => {
    const hash = `sha256:${await sha256Hex("correct horse")}`;
    expect(await verifyAdminPassword("correct horse", { ADMIN_PASSWORD_HASH: hash })).toEqual({
      ok: true,
      via: "hash",
    });
    expect(
      (await verifyAdminPassword("wrong", { ADMIN_PASSWORD_HASH: hash })).ok,
    ).toBe(false);
    // Hash configured: plaintext fallback must NOT bypass it.
    expect(
      (
        await verifyAdminPassword("legacy", {
          ADMIN_PASSWORD_HASH: hash,
          ADMIN_PASSWORD: "legacy",
        })
      ).ok,
    ).toBe(false);
  });

  it("falls back to plaintext only when no hash is configured", async () => {
    expect(await verifyAdminPassword("legacy", { ADMIN_PASSWORD: "legacy" })).toEqual({
      ok: true,
      via: "plain",
    });
    expect((await verifyAdminPassword("nope", { ADMIN_PASSWORD: "legacy" })).ok).toBe(false);
    expect(await verifyAdminPassword("x", {})).toEqual({
      ok: false,
      reason: "not_configured",
    });
    expect(
      await verifyAdminPassword("x", { ADMIN_PASSWORD_HASH: "sha256:not-hex" }),
    ).toEqual({ ok: false, reason: "bad_hash_config" });
  });

  it("timingSafeHexEqual handles length differences", () => {
    expect(timingSafeHexEqual("ab", "ab")).toBe(true);
    expect(timingSafeHexEqual("ab", "ac")).toBe(false);
    expect(timingSafeHexEqual("ab", "abc")).toBe(false);
    expect(timingSafeHexEqual("", "")).toBe(true);
  });
});

describe("cover/avatar validation (PRD 10.3)", () => {
  it("accepts a WebP cover within 300 KB / 1600px", () => {
    const result = validateSiteAsset({ bytes: webpVp8x(1600, 533) }, "cover", {
      width: 1600,
      height: 533,
    });
    expect(result.ok).toBe(true);
  });

  it("rejects oversize cover, non-square avatar, oversize avatar, non-WebP", () => {
    const bigCover = validateSiteAsset(
      { bytes: webpVp8x(1600, 533, 300 * 1024) },
      "cover",
    );
    expect(bigCover.ok).toBe(false);
    const wideAvatar = validateSiteAsset({ bytes: webpVp8x(512, 256) }, "avatar");
    expect(wideAvatar.ok).toBe(false);
    const bigAvatar = validateSiteAsset(
      { bytes: webpVp8x(512, 512, 30 * 1024) },
      "avatar",
    );
    expect(bigAvatar.ok).toBe(false);
    const svg = validateSiteAsset(
      { bytes: new TextEncoder().encode("<svg></svg>") },
      "avatar",
    );
    expect(svg.ok).toBe(false);
    const lying = validateSiteAsset({ bytes: webpVp8x(512, 512) }, "avatar", {
      width: 256,
      height: 512,
    });
    expect(lying.ok).toBe(false);
  });

  it("site asset keys live under site/cover|avatar/", () => {
    expect(siteAssetKey("cover", "a1")).toBe("site/cover/a1.webp");
    expect(siteAssetKey("avatar", "a2")).toBe("site/avatar/a2.webp");
  });
});

describe("local draft (PRD 5.3)", () => {
  function memoryStorage(): DraftStorage & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };
  }

  it("saves/loads title, content and media ids; keys differ per mode", () => {
    const storage = memoryStorage();
    expect(draftKey("new")).not.toBe(draftKey("edit", "p1"));
    expect(
      saveDraft(draftKey("new"), { title: "t", content: "c", mediaIds: ["m1", "m2"] }, { storage, now: 1000 }),
    ).toBe(true);
    expect(loadDraft(draftKey("new"), { storage, now: 2000 })).toEqual({
      title: "t",
      content: "c",
      mediaIds: ["m1", "m2"],
      savedAt: 1000,
    });
    clearDraft(draftKey("new"), { storage });
    expect(loadDraft(draftKey("new"), { storage, now: 2000 })).toBeNull();
  });

  it("expires after 7 days and tolerates corrupt data", () => {
    const storage = memoryStorage();
    saveDraft("k", { title: "", content: "x", mediaIds: [] }, { storage, now: 0 });
    expect(loadDraft("k", { storage, now: 7 * 24 * 60 * 60 * 1000 + 1 })).toBeNull();
    storage.map.set("k", "{not json");
    expect(loadDraft("k", { storage, now: 0 })).toBeNull();
  });
});
