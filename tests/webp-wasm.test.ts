declare const process: { cwd(): string };
import { describe, expect, it } from "vitest";
import encode, { init } from "@jsquash/webp/encode";
import { detectImageType, parseImageDimensions } from "../src/lib/images";

/**
 * Real WASM encode in Node (the same @jsquash/webp encoder the browser
 * lazy-loads on iOS Safari, where Canvas cannot encode WebP). Verifies
 * the output is a valid WebP the server header parser accepts.
 */
describe("WASM WebP encoder fallback", () => {
  it("encodes ImageData to a valid WebP with correct dimensions", async () => {
    const width = 64;
    const height = 48;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = (i * 7) % 256;
      data[i * 4 + 1] = (i * 13) % 256;
      data[i * 4 + 2] = (i * 29) % 256;
      data[i * 4 + 3] = 255;
    }
    const imageData = { data, width, height } as ImageData;

    // Node: hand the encoder the wasm bytes directly (the browser path
    // uses locateFile URLs instead). SIMD build matches Node's support;
    // fall back to the plain build if SIMD validation fails.
    // @ts-expect-error node types are not installed in this project
    const { readFileSync } = await import("node:fs");
    const encDir = `${process.cwd()}/node_modules/@jsquash/webp/codec/enc`;
    const simdBytes = readFileSync(`${encDir}/webp_enc_simd.wasm`);
    const wasmBinary = WebAssembly.validate(simdBytes)
      ? simdBytes
      : readFileSync(`${encDir}/webp_enc.wasm`);
    await init({ wasmBinary });
    const buffer: ArrayBuffer = await encode(imageData, {
      quality: 82,
      method: 2,
      alpha_quality: 100,
    });
    const bytes = new Uint8Array(buffer);
    expect(bytes.length).toBeGreaterThan(0);
    // RIFF....WEBP magic bytes.
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WEBP");
    expect(detectImageType(bytes)?.mimeType).toBe("image/webp");
    expect(parseImageDimensions(bytes, "webp")).toEqual({
      width,
      height,
    });
  }, 30_000);
});
