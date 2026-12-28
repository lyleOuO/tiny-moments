import { describe, expect, it } from "vitest";
import {
  describeOriginalRejected,
  detectAnimated,
  scaledDimensions,
} from "../src/client/image-compress";
import {
  detectImageType,
  dualVersionKey,
  mediaObjectKeys,
  parseImageDimensions,
  resolveVersions,
  summarizeStorage,
  validateDualImage,
  type MediaVersionFields,
} from "../src/lib/images";

// ---- synthetic header fixtures (header parsing must not need full decode) ----

function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([0, 0, 0, 13], 8);
  b.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  const view = new DataView(b.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return b;
}

function jpegHeader(width: number, height: number): Uint8Array {
  // SOI, APP0 (JFIF), SOF0 with dimensions, EOI.
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

function webpVp8x(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); // RIFF....WEBP
  b.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0], 12); // VP8X + size
  const w = width - 1;
  const h = height - 1;
  b.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff], 24);
  b.set([h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 27);
  return b;
}

function webpVp8l(width: number, height: number): Uint8Array {
  const b = new Uint8Array(25);
  b.set([0x52, 0x49, 0x46, 0x46, 17, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  b.set([0x56, 0x50, 0x38, 0x4c, 5, 0, 0, 0], 12); // VP8L + size
  b[20] = 0x2f;
  const bits = (width - 1) | ((height - 1) << 14);
  b[21] = bits & 0xff;
  b[22] = (bits >> 8) & 0xff;
  b[23] = (bits >> 16) & 0xff;
  b[24] = (bits >> 24) & 0xff;
  return b;
}

function webpVp8(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  b.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  b.set([0x56, 0x50, 0x38, 0x20, 10, 0, 0, 0], 12); // "VP8 " + size
  b.set([0x9d, 0x01, 0x2a], 23);
  b[26] = width & 0xff;
  b[27] = (width >> 8) & 0x3f;
  b[28] = height & 0xff;
  b[29] = (height >> 8) & 0x3f;
  return b;
}

describe("detectImageType (magic bytes, not declared MIME)", () => {
  it("detects JPEG / PNG / WebP", () => {
    expect(detectImageType(jpegHeader(10, 10))?.mimeType).toBe("image/jpeg");
    expect(detectImageType(pngHeader(10, 10))?.mimeType).toBe("image/png");
    expect(detectImageType(webpVp8x(10, 10))?.mimeType).toBe("image/webp");
  });

  it("rejects SVG, executables, disguised and truncated content", () => {
    expect(detectImageType(new TextEncoder().encode('<svg onload="alert(1)">'))).toBeNull();
    expect(detectImageType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))).toBeNull(); // MZ exe
    expect(detectImageType(new TextEncoder().encode("<html><script>"))).toBeNull();
    expect(detectImageType(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(detectImageType(new Uint8Array([]))).toBeNull();
  });
});

describe("parseImageDimensions (header only)", () => {
  it("parses PNG IHDR", () => {
    expect(parseImageDimensions(pngHeader(4000, 3000), "png")).toEqual({
      width: 4000,
      height: 3000,
    });
  });
  it("parses JPEG SOF0 after APP segments", () => {
    expect(parseImageDimensions(jpegHeader(1920, 1080), "jpeg")).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(parseImageDimensions(jpegHeader(1080, 1920), "jpeg")).toEqual({
      width: 1080,
      height: 1920,
    });
  });
  it("parses WebP VP8X / VP8L / VP8", () => {
    expect(parseImageDimensions(webpVp8x(1920, 1440), "webp")).toEqual({
      width: 1920,
      height: 1440,
    });
    expect(parseImageDimensions(webpVp8l(480, 360), "webp")).toEqual({
      width: 480,
      height: 360,
    });
    expect(parseImageDimensions(webpVp8(800, 600), "webp")).toEqual({
      width: 800,
      height: 600,
    });
  });
  it("returns null for corrupt headers", () => {
    expect(parseImageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "jpeg")).toBeNull();
    expect(parseImageDimensions(webpVp8x(10, 10).slice(0, 16), "webp")).toBeNull();
    expect(parseImageDimensions(pngHeader(0, 100), "png")).toBeNull();
  });
});

const LIMITS = { displayMaxBytes: 2 * 1024 * 1024, thumbMaxBytes: 300 * 1024 };

describe("validateDualImage (PRD 10.9 server-side checks)", () => {
  it("accepts a consistent WebP pair", () => {
    const result = validateDualImage(
      { bytes: webpVp8x(1920, 1440), declaredMime: "image/webp", fileName: "display.webp" },
      { bytes: webpVp8x(640, 480), declaredMime: "image/webp", fileName: "thumb.webp" },
      LIMITS,
      { format: "webp", width: 1920, height: 1440, thumbWidth: 640, thumbHeight: 480 },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.image.format).toBe("webp");
      expect(result.image.display.width).toBe(1920);
      expect(result.image.thumb.width).toBe(640);
    }
  });

  it("rejects JPEG pairs (WebP only, PRD v1.3) and accepts small WebP images", () => {
    const jpeg = validateDualImage(
      { bytes: jpegHeader(400, 300), declaredMime: "image/jpeg", fileName: "display.jpg" },
      { bytes: jpegHeader(400, 300), declaredMime: "image/jpeg", fileName: "thumb.jpg" },
      LIMITS,
    );
    expect(jpeg.ok).toBe(false);
    if (!jpeg.ok) expect(jpeg.code).toBe("unsupported_type");
    const small = validateDualImage(
      { bytes: webpVp8x(400, 300), declaredMime: "image/webp", fileName: "display.webp" },
      { bytes: webpVp8x(400, 300), declaredMime: "image/webp", fileName: "thumb.webp" },
      LIMITS,
    );
    expect(small.ok).toBe(true);
  });

  it("rejects an uncompressed oversize display (4000px original)", () => {
    const result = validateDualImage(
      { bytes: webpVp8x(4000, 3000) },
      { bytes: webpVp8x(640, 480) },
      LIMITS,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("dimensions_too_large");
  });

  it("rejects SVG / PNG stored formats and MIME spoofing", () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(validateDualImage({ bytes: svg }, { bytes: webpVp8x(640, 480) }, LIMITS).ok).toBe(false);
    expect(
      validateDualImage({ bytes: pngHeader(800, 600) }, { bytes: pngHeader(480, 360) }, LIMITS).ok,
    ).toBe(false);
    const spoof = validateDualImage(
      { bytes: webpVp8x(1920, 1440), declaredMime: "image/jpeg", fileName: "display.jpg" },
      { bytes: webpVp8x(640, 480) },
      LIMITS,
    );
    expect(spoof.ok).toBe(false);
  });

  it("rejects ratio mismatch, wrong thumb size, and lying metadata", () => {
    const ratio = validateDualImage(
      { bytes: webpVp8x(1920, 1440) },
      { bytes: webpVp8x(480, 480) },
      LIMITS,
    );
    expect(ratio.ok).toBe(false);
    if (!ratio.ok) expect(ratio.code).toBe("ratio_mismatch");

    const thumbSize = validateDualImage(
      { bytes: webpVp8x(1920, 1440) },
      { bytes: webpVp8x(240, 180) },
      LIMITS,
    );
    expect(thumbSize.ok).toBe(false);
    if (!thumbSize.ok) expect(thumbSize.code).toBe("thumb_size_mismatch");

    const lying = validateDualImage(
      { bytes: webpVp8x(1920, 1440) },
      { bytes: webpVp8x(640, 480) },
      LIMITS,
      { width: 1000, height: 1440 },
    );
    expect(lying.ok).toBe(false);
    if (!lying.ok) expect(lying.code).toBe("metadata_mismatch");
  });

  it("rejects oversize files per version", () => {
    const big = new Uint8Array(LIMITS.thumbMaxBytes + 1);
    big.set(webpVp8x(640, 480));
    const result = validateDualImage({ bytes: webpVp8x(1920, 1440) }, { bytes: big }, LIMITS);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("too_large");
  });
});

describe("dual-version paths and legacy resolution", () => {
  const date = new Date(Date.UTC(2026, 11, 28));
  it("keys are moments/YYYY/MM/{image_id}/thumb|display.ext", () => {
    expect(dualVersionKey(date, "img-1", "thumb", "webp")).toBe(
      "moments/2026/12/img-1/thumb.webp",
    );
    expect(dualVersionKey(date, "img-1", "display", "jpg")).toBe(
      "moments/2026/12/img-1/display.jpg",
    );
  });

  const legacy: MediaVersionFields = {
    r2_key: "moments/2026/12/post-1/img-1.jpg",
    mime_type: "image/jpeg",
    file_size: 2_000_000,
    thumb_key: null,
    display_key: null,
  };
  const dual: MediaVersionFields = {
    r2_key: "moments/2026/12/img-2/display.webp",
    mime_type: "image/webp",
    file_size: 300_000,
    thumb_key: "moments/2026/12/img-2/thumb.webp",
    display_key: "moments/2026/12/img-2/display.webp",
    format: "webp",
    width: 1920,
    height: 1440,
    thumb_width: 480,
    thumb_height: 360,
    display_size: 300_000,
    thumb_size: 30_000,
  };

  it("legacy rows fall back to the single r2_key for both versions", () => {
    const resolved = resolveVersions(legacy);
    expect(resolved.legacy).toBe(true);
    expect(resolved.thumbKey).toBe(legacy.r2_key);
    expect(resolved.displayKey).toBe(legacy.r2_key);
    expect(mediaObjectKeys(legacy)).toEqual([legacy.r2_key]);
  });

  it("dual rows resolve both keys and real dimensions", () => {
    const resolved = resolveVersions(dual);
    expect(resolved.legacy).toBe(false);
    expect(resolved.width).toBe(1920);
    expect(mediaObjectKeys(dual)).toEqual([dual.thumb_key, dual.display_key]);
  });

  it("storage summary splits thumb / display / legacy without double counting", () => {
    const summary = summarizeStorage([legacy, dual, dual]);
    expect(summary.imageCount).toBe(3);
    expect(summary.thumbBytes).toBe(60_000);
    expect(summary.displayBytes).toBe(600_000);
    expect(summary.legacyBytes).toBe(2_000_000);
    expect(summary.totalBytes).toBe(2_660_000);
  });
});

describe("browser compression helpers", () => {
  it("scaledDimensions caps the longest side and never upscales", () => {
    expect(scaledDimensions(4000, 3000, 1920)).toEqual({ width: 1920, height: 1440 });
    expect(scaledDimensions(3000, 4000, 640)).toEqual({ width: 480, height: 640 });
    expect(scaledDimensions(800, 600, 1920)).toEqual({ width: 800, height: 600 });
    expect(scaledDimensions(400, 300, 640)).toEqual({ width: 400, height: 300 });
  });

  it("describeOriginalRejected enforces 10 MB and formats, allows HEIC probe", () => {
    const big = new File([new Uint8Array(1024)], "big.jpg", { type: "image/jpeg" });
    Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
    expect(describeOriginalRejected(big)).toContain("10 MB");
    const svg = new File(["<svg/>"], "x.svg", { type: "image/svg+xml" });
    expect(describeOriginalRejected(svg)).not.toBeNull();
    const heic = new File([new Uint8Array(10)], "IMG_1.HEIC", { type: "image/heic" });
    expect(describeOriginalRejected(heic)).toBeNull();
    const jpg = new File([new Uint8Array(10)], "a.jpg", { type: "image/jpeg" });
    expect(describeOriginalRejected(jpg)).toBeNull();
  });

  it("detectAnimated flags GIF / animated WebP / APNG headers", () => {
    expect(detectAnimated(new TextEncoder().encode("GIF89a...."))).toBe(true);
    const webp = webpVp8x(100, 100);
    const animated = new Uint8Array(40);
    animated.set(webp);
    animated.set([0x41, 0x4e, 0x49, 0x4d], 30); // ANIM
    expect(detectAnimated(animated)).toBe(true);
    expect(detectAnimated(webpVp8x(100, 100))).toBe(false);
    const apng = pngHeader(100, 100);
    const withActl = new Uint8Array(48);
    withActl.set(apng);
    withActl.set([0x61, 0x63, 0x54, 0x4c], 40); // acTL
    expect(detectAnimated(withActl)).toBe(true);
    expect(detectAnimated(pngHeader(100, 100))).toBe(false);
  });
});
