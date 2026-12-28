import { describe, expect, it } from "vitest";
import { detectImageType, finalKey, stagingKey } from "../src/lib/images";

describe("detectImageType (magic bytes, not declared MIME)", () => {
  it("detects JPEG / PNG / WebP", () => {
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.mimeType).toBe("image/jpeg");
    expect(
      detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mimeType,
    ).toBe("image/png");
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    expect(detectImageType(webp)?.mimeType).toBe("image/webp");
  });

  it("rejects disguised / unsupported content", () => {
    // HTML renamed to .jpg, GIF, empty, truncated PNG signature.
    expect(detectImageType(new TextEncoder().encode("<html><script>"))).toBeNull();
    expect(detectImageType(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(detectImageType(new Uint8Array([]))).toBeNull();
    expect(detectImageType(new Uint8Array([0x89, 0x50, 0x4e]))).toBeNull();
  });
});

describe("R2 keys follow PRD layout", () => {
  const date = new Date(Date.UTC(2026, 11, 28));
  it("final key is moments/YYYY/MM/{post_id}/{image_id}.ext", () => {
    expect(finalKey(date, "post-1", "img-1", "jpg")).toBe("moments/2026/12/post-1/img-1.jpg");
  });
  it("staging key is separate from published posts", () => {
    expect(stagingKey(date, "up-1", "png")).toBe("moments/2026/12/staging/up-1.png");
  });
});
