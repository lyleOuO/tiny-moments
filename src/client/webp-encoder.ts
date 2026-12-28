/**
 * Lazy WASM WebP encoder chunk (iOS Safari fallback).
 *
 * iOS Safari's Canvas cannot encode WebP, so image-compress.ts loads this
 * module (via a <script type="module"> tag, only after the native probe
 * fails and the admin actually picks an image) and calls the registered
 * global. Encoding uses @jsquash/webp (libwebp via WASM, Squoosh-derived);
 * the .wasm files are served from Workers Assets with hashed names handed
 * over through the #tm-assets JSON block — never a CDN.
 *
 * The editor/admin first screen never loads this chunk or the WASM.
 */
import encode, { init } from "@jsquash/webp/encode";

export interface WasmWebpUrls {
  /** Non-SIMD encoder wasm URL. */
  plain: string;
  /** SIMD encoder wasm URL (used when the browser supports WASM SIMD). */
  simd: string;
}

export type WasmWebpEncode = (
  imageData: ImageData,
  quality: number,
  urls: WasmWebpUrls,
) => Promise<ArrayBuffer>;

let initPromise: Promise<unknown> | null = null;

const encodeWebpWasm: WasmWebpEncode = async (imageData, quality, urls) => {
  if (!initPromise) {
    initPromise = init({
      // @jsquash/webp picks the SIMD or plain codec internally; map the
      // requested file name to the hashed Workers Assets URL.
      locateFile: (path: string) =>
        path.includes("simd") ? urls.simd : urls.plain,
    }).catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  await initPromise;
  return encode(imageData, {
    quality: Math.round(quality * 100),
    // method 2 keeps 1920px encodes on iPhone acceptably fast; the
    // quality ladder in image-compress.ts still enforces target sizes.
    method: 2,
    alpha_quality: 100,
  });
};

declare global {
  interface Window {
    __tmWebpEncode?: WasmWebpEncode;
  }
}

window.__tmWebpEncode = encodeWebpWasm;
window.dispatchEvent(new CustomEvent("tm:webp-encoder-ready"));
