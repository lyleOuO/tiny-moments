/**
 * Browser-side image compression (PRD v1.3 chapter 10, MVP).
 *
 * Every selected image is decoded in the admin's browser, EXIF orientation
 * is applied, and two WebP versions are encoded with native Canvas APIs
 * (zero added dependencies): display (longest side <=1920px, quality from
 * 0.82 stepping down to 0.60 until <=1.5 MB) and thumb (longest side
 * 640px, quality from 0.75 down to 0.55 until <=150 KB). Canvas redraw
 * strips all EXIF / GPS metadata and preserves transparency. The original
 * file is never uploaded.
 *
 * Only WebP is stored (PRD 10.4): native Canvas WebP encoding is used
 * when available; browsers without it (iOS Safari) lazily load a WASM
 * libwebp encoder chunk (webp-encoder.ts) instead. There is still no
 * JPEG / original fallback — if both encoders fail the image is blocked
 * with a clear, actionable message. HEIC/HEIF/AVIF go through a decode
 * probe; animated images keep only their first frame, with a warning.
 */

import { placeholderFromPixels } from "../lib/placeholder";

export const MAX_ORIGINAL_BYTES = 10 * 1024 * 1024;
export const MAX_ORIGINAL_SIDE = 12000;
export const MAX_ORIGINAL_PIXELS = 50_000_000;
export const MAX_IMAGES_PER_POST = 12;
export const MAX_BATCH_ORIGINAL_BYTES = 60 * 1024 * 1024;
export const MAX_BATCH_ORIGINAL_PIXELS = 300_000_000;
export const MAX_BATCH_COMPRESSED_BYTES = 20 * 1024 * 1024;

export const DISPLAY_MAX_LONGEST = 1920;
export const DISPLAY_START_QUALITY = 0.82;
export const DISPLAY_QUALITY_FLOOR = 0.6;
export const DISPLAY_TARGET_BYTES = Math.floor(1.5 * 1024 * 1024);
export const DISPLAY_HARD_BYTES = 2 * 1024 * 1024;

export const THUMB_MAX_LONGEST = 640;
export const THUMB_START_QUALITY = 0.75;
export const THUMB_QUALITY_FLOOR = 0.55;
export const THUMB_TARGET_BYTES = 150 * 1024;
export const THUMB_HARD_BYTES = 300 * 1024;

export const COVER_MAX_LONGEST = 1600;
export const COVER_TARGET_BYTES = 300 * 1024;
export const AVATAR_SIZE = 512;
export const AVATAR_TARGET_BYTES = 30 * 1024;

export interface CompressedImage {
  display: Blob;
  thumb: Blob;
  /** Display dimensions (EXIF orientation applied). */
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  /** Decoded original dimensions, for batch pixel accounting. */
  originalWidth: number;
  originalHeight: number;
  format: "webp";
  warnings: string[];
  /** LQIP 4x3 colour grid hex (21.1); null when sampling failed. */
  placeholder: string | null;
}

export interface SiteAsset {
  blob: Blob;
  width: number;
  height: number;
}

export class ImageCompressError extends Error {}

// ------------------------------------------------------------ pure helpers

/** Scale (w,h) so the longest side is at most maxLongest; never upscale. */
export function scaledDimensions(
  width: number,
  height: number,
  maxLongest: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxLongest) return { width, height };
  const scale = maxLongest / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Quality ladder for the target-size loop (PRD 10.3): start, then step
 * down (default 0.05) until the floor, which is always the last step.
 * e.g. qualitySteps(0.82, 0.6) -> [0.82, 0.77, 0.72, 0.67, 0.62, 0.6]
 */
export function qualitySteps(
  start: number,
  floor: number,
  step = 0.05,
): number[] {
  if (!(step > 0)) return [start];
  if (start <= floor) return [start];
  const steps: number[] = [];
  for (let q = start; q > floor; q -= step) {
    steps.push(Math.round(q * 100) / 100);
  }
  if (steps[steps.length - 1] !== floor) steps.push(floor);
  return steps;
}

/** Human-readable byte size, e.g. "512 B", "82.5 KB", "1.4 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"] as const;
  let value = bytes / 1024;
  let unit: string = units[0];
  for (let i = 0; i < units.length; i++) {
    unit = units[i];
    if (value < 1024 || i === units.length - 1) break;
    value /= 1024;
  }
  const text =
    value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${unit}`;
}

export interface BatchItem {
  /** Original file size in bytes. */
  size: number;
  /** Original pixel count, when already decoded. */
  pixels?: number;
  /** display + thumb bytes, once compressed. */
  compressedSize?: number;
}

export interface BatchLimitsResult {
  ok: boolean;
  count: number;
  originalBytes: number;
  originalPixels: number;
  compressedBytes: number;
  violations: string[];
  /** First violation, for direct display; null when within limits. */
  message: string | null;
}

/**
 * Single-post batch ceilings (PRD 10.3): at most 12 images, originals
 * totalling <=60 MB / <=300 MP, compressed pairs totalling <=20 MB.
 */
export function checkBatchLimits(items: BatchItem[]): BatchLimitsResult {
  const originalBytes = items.reduce((sum, i) => sum + (i.size || 0), 0);
  const originalPixels = items.reduce((sum, i) => sum + (i.pixels || 0), 0);
  const compressedBytes = items.reduce(
    (sum, i) => sum + (i.compressedSize || 0),
    0,
  );
  const violations: string[] = [];
  if (items.length > MAX_IMAGES_PER_POST) {
    violations.push(`每篇最多 ${MAX_IMAGES_PER_POST} 张图片。`);
  }
  if (originalBytes > MAX_BATCH_ORIGINAL_BYTES) {
    violations.push(
      `所选图片原始总大小 ${formatBytes(originalBytes)} 超过单次上限 60 MB，请减少图片。`,
    );
  }
  if (originalPixels > MAX_BATCH_ORIGINAL_PIXELS) {
    violations.push("所选图片总像素超过单次上限（300MP），请减少图片。");
  }
  if (compressedBytes > MAX_BATCH_COMPRESSED_BYTES) {
    violations.push(
      `压缩后总大小 ${formatBytes(compressedBytes)} 超过上限 20 MB，请移除部分图片后再发布。`,
    );
  }
  return {
    ok: violations.length === 0,
    count: items.length,
    originalBytes,
    originalPixels,
    compressedBytes,
    violations,
    message: violations[0] ?? null,
  };
}

const ACCEPTED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/avif",
  "image/gif",
];
const ACCEPTED_EXTS = ["jpg", "jpeg", "png", "webp", "heic", "heif", "avif", "gif"];

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isHeic(file: { name: string; type: string }): boolean {
  const ext = fileExtension(file.name);
  return (
    file.type === "image/heic" ||
    file.type === "image/heif" ||
    ext === "heic" ||
    ext === "heif"
  );
}

export function isAvif(file: { name: string; type: string }): boolean {
  return file.type === "image/avif" || fileExtension(file.name) === "avif";
}

/**
 * Pre-flight check before an image enters the processing queue.
 * Returns a user-facing rejection message, or null when acceptable.
 * HEIC/AVIF pass here and are decided by the decode probe in compress.
 * Pixel ceilings need decoding and are enforced after decode.
 */
export function describeOriginalRejected(file: {
  name: string;
  size: number;
  type: string;
}): string | null {
  const ext = fileExtension(file.name);
  const typeOk =
    ACCEPTED_TYPES.includes(file.type) ||
    ((file.type === "" || file.type === "application/octet-stream") &&
      ACCEPTED_EXTS.includes(ext));
  if (!typeOk) {
    return `只支持 JPG、PNG、WebP、GIF 图片（HEIC/AVIF 视浏览器解码能力），已跳过：${file.name}`;
  }
  if (file.size === 0) return `图片文件为空，已跳过：${file.name}`;
  if (file.size > MAX_ORIGINAL_BYTES) {
    return `单张原始图片不能超过 10 MB（${file.name} 为 ${formatBytes(file.size)}），已跳过。`;
  }
  return null;
}

/** Detect animated GIF / WebP / APNG from header bytes (first-frame policy). */
export function detectAnimated(bytes: Uint8Array): boolean {
  const ascii = (o: number, len: number) =>
    Array.from(bytes.slice(o, o + len), (b) => String.fromCharCode(b)).join("");
  if (
    bytes.length >= 6 &&
    (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")
  ) {
    return gifFrameCount(bytes) > 1;
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    // VP8X animation flag (byte 20, bit 0x02) or an ANIM chunk.
    if (
      ascii(12, 4) === "VP8X" &&
      bytes.length > 20 &&
      (bytes[20] & 0x02) !== 0
    ) {
      return true;
    }
    const limit = Math.min(bytes.length - 4, 4096);
    for (let i = 12; i < limit; i++) {
      if (ascii(i, 4) === "ANIM") return true;
    }
    return false;
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(1, 3) === "PNG") {
    // acTL must appear before IDAT for APNG.
    const limit = Math.min(bytes.length - 4, 65536);
    for (let i = 8; i < limit; i++) {
      const tag = ascii(i, 4);
      if (tag === "acTL") return true;
      if (tag === "IDAT") return false;
    }
  }
  return false;
}

/** Walk GIF blocks counting image descriptors; stops at truncation. */
function gifFrameCount(bytes: Uint8Array): number {
  // Too short to parse: assume animated so the first-frame warning shows;
  // a truly corrupt file is rejected later at decode time anyway.
  if (bytes.length < 13) return 2;
  let pos = 13; // header (6) + logical screen descriptor (7)
  const packed = bytes[10];
  if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1)); // global color table
  let frames = 0;
  const skipSubBlocks = (): boolean => {
    while (pos < bytes.length) {
      const size = bytes[pos++];
      if (size === 0) return true;
      pos += size;
    }
    return false;
  };
  while (pos < bytes.length) {
    const marker = bytes[pos++];
    if (marker === 0x3b) break; // trailer
    if (marker === 0x21) {
      pos++; // extension label
      if (!skipSubBlocks()) break;
    } else if (marker === 0x2c) {
      frames++;
      if (frames > 1) return frames;
      if (pos + 9 > bytes.length) break;
      const imagePacked = bytes[pos + 8];
      pos += 9;
      if (imagePacked & 0x80) pos += 3 * (1 << ((imagePacked & 0x07) + 1));
      pos++; // LZW minimum code size
      if (!skipSubBlocks()) break;
    } else {
      // Unknown block before any frame: cannot tell, assume animated.
      return frames === 0 ? 2 : frames;
    }
  }
  return frames;
}

// ------------------------------------------------------------- WebP probe

let webpProbe: Promise<boolean> | null = null;

export function supportsWebpEncode(): Promise<boolean> {
  if (!webpProbe) {
    webpProbe = (async () => {
      try {
        if (typeof document === "undefined") return false;
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const blob = await canvasToBlob(canvas, "image/webp", 0.8);
        return blob !== null && blob.type === "image/webp";
      } catch {
        return false;
      }
    })();
  }
  return webpProbe;
}

const WEBP_ENCODE_FAILED_MESSAGE =
  "图片压缩失败：当前浏览器无法完成 WebP 编码。请检查网络后重试；若仍失败，可换一张图片，或在电脑浏览器上发布。";

// ------------------------------------------------- WASM encoder fallback
// iOS Safari Canvas cannot encode WebP. When the native probe fails we
// lazily load the @jsquash/webp WASM encoder chunk (hashed URLs from the
// #tm-assets JSON block, served by Workers Assets — never a CDN). The
// chunk registers window.__tmWebpEncode; nothing loads on first screen.

interface WasmWebpUrls {
  plain: string;
  simd: string;
}
type WasmWebpEncode = (
  imageData: ImageData,
  quality: number,
  urls: WasmWebpUrls,
) => Promise<ArrayBuffer>;

declare global {
  interface Window {
    __tmWebpEncode?: WasmWebpEncode;
  }
}

interface EncoderAssets {
  webpEncoderJs?: string;
  webpWasm?: string;
  webpWasmSimd?: string;
}

let wasmEncoderPromise: Promise<{ encode: WasmWebpEncode; urls: WasmWebpUrls }> | null =
  null;

function loadWasmEncoder(): Promise<{ encode: WasmWebpEncode; urls: WasmWebpUrls }> {
  if (wasmEncoderPromise) return wasmEncoderPromise;
  wasmEncoderPromise = (async () => {
    let assets: EncoderAssets = {};
    try {
      const el = document.getElementById("tm-assets");
      if (el?.textContent) assets = JSON.parse(el.textContent) as EncoderAssets;
    } catch {
      assets = {};
    }
    const { webpEncoderJs, webpWasm, webpWasmSimd } = assets;
    if (!webpEncoderJs || !webpWasm || !webpWasmSimd) {
      throw new ImageCompressError(WEBP_ENCODE_FAILED_MESSAGE);
    }
    const urls = { plain: webpWasm, simd: webpWasmSimd };
    if (!window.__tmWebpEncode) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new ImageCompressError(WEBP_ENCODE_FAILED_MESSAGE)),
          30_000,
        );
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        window.addEventListener("tm:webp-encoder-ready", done, { once: true });
        const script = document.createElement("script");
        script.type = "module";
        script.src = webpEncoderJs;
        script.onerror = () => {
          clearTimeout(timer);
          reject(new ImageCompressError(WEBP_ENCODE_FAILED_MESSAGE));
        };
        document.head.appendChild(script);
      });
    }
    if (!window.__tmWebpEncode) {
      throw new ImageCompressError(WEBP_ENCODE_FAILED_MESSAGE);
    }
    return { encode: window.__tmWebpEncode, urls };
  })().catch((error) => {
    wasmEncoderPromise = null;
    throw error;
  });
  return wasmEncoderPromise;
}

/** Yield so the "压缩中" status can paint before a heavy WASM encode. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function encodeCanvasWebpWasm(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  const { encode, urls } = await loadWasmEncoder();
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageCompressError("浏览器不支持 Canvas 图片处理。");
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  await yieldToUi();
  let buffer: ArrayBuffer;
  try {
    buffer = await encode(imageData, quality, urls);
  } catch {
    throw new ImageCompressError(WEBP_ENCODE_FAILED_MESSAGE);
  }
  return new Blob([buffer], { type: "image/webp" });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => resolve(blob), type, quality);
      return;
    }
    // Very old fallback: data URL -> Blob.
    try {
      const dataUrl = canvas.toDataURL(type, quality);
      const [head, base64] = dataUrl.split(",");
      const mime = /data:([^;]+)/.exec(head)?.[1] ?? type;
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      resolve(new Blob([bytes], { type: mime }));
    } catch {
      resolve(null);
    }
  });
}

/**
 * Encode a canvas as WebP, stepping quality down until the target size
 * is met or the floor is reached (PRD 10.3: at the floor an over-target
 * result is returned; the caller enforces any hard cap).
 */
async function encodeWebpToTarget(
  canvas: HTMLCanvasElement,
  startQuality: number,
  qualityFloor: number,
  targetBytes: number,
): Promise<Blob> {
  const native = await supportsWebpEncode();
  let last: Blob | null = null;
  for (const quality of qualitySteps(startQuality, qualityFloor)) {
    let blob: Blob | null;
    if (native) {
      blob = await canvasToBlob(canvas, "image/webp", quality);
      if (blob && blob.type !== "image/webp") {
        // Probe said yes but encoding fell back: use the WASM encoder.
        blob = await encodeCanvasWebpWasm(canvas, quality);
      }
    } else {
      blob = await encodeCanvasWebpWasm(canvas, quality);
    }
    if (!blob || blob.size === 0) {
      throw new ImageCompressError("图片压缩失败，请重试。");
    }
    last = blob;
    if (blob.size <= targetBytes) return blob;
  }
  // qualitySteps always yields at least one step.
  return last as Blob;
}

// ------------------------------------------------------------------ decode

interface DecodedSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeImage(file: File): Promise<DecodedSource> {
  // Preferred: createImageBitmap with EXIF orientation applied.
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      try {
        const bitmap = await createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      } catch {
        // fall through to Image element decoding
      }
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("decode timeout")),
        30_000,
      );
      img.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      img.onerror = () => {
        clearTimeout(timer);
        reject(new Error("decode failed"));
      };
      img.src = objectUrl;
    });
    // Browsers apply EXIF orientation to <img> by default (image-orientation:
    // from-image), and naturalWidth/Height reflect the oriented size.
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function decodeChecked(file: File): Promise<DecodedSource> {
  let decoded: DecodedSource;
  try {
    decoded = await decodeImage(file);
  } catch {
    if (isHeic(file)) {
      throw new ImageCompressError(
        `「${file.name}」是 HEIC 图片，当前浏览器无法解码。请在相册中将它转换为 JPG 后再上传，或换用支持 HEIC 的浏览器。`,
      );
    }
    if (isAvif(file)) {
      throw new ImageCompressError(
        `「${file.name}」是 AVIF 图片，当前浏览器无法解码。请将它转换为 JPG 后再上传，或换用支持 AVIF 的浏览器。`,
      );
    }
    throw new ImageCompressError(
      `「${file.name}」无法解码，可能已损坏，请换一张图片。`,
    );
  }
  const { width, height } = decoded;
  if (!width || !height) {
    decoded.release();
    throw new ImageCompressError(`「${file.name}」无法读取尺寸，请换一张图片。`);
  }
  if (Math.max(width, height) > MAX_ORIGINAL_SIDE) {
    decoded.release();
    throw new ImageCompressError(
      `「${file.name}」单边超过 12000px（${width}×${height}），请缩小后再上传。`,
    );
  }
  if (width * height > MAX_ORIGINAL_PIXELS) {
    decoded.release();
    throw new ImageCompressError(
      `「${file.name}」总像素超过 50MP（${width}×${height}），请缩小后再上传。`,
    );
  }
  return decoded;
}

// ------------------------------------------------------------------ encode

/**
 * Draw a source region scaled to the target size. Large reductions step
 * down by halves first to avoid aliasing. No background fill: alpha is
 * preserved into the WebP output.
 */
function drawScaled(
  source: CanvasImageSource,
  sourceX: number,
  sourceY: number,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): HTMLCanvasElement {
  let current: CanvasImageSource = source;
  let currentX = sourceX;
  let currentY = sourceY;
  let currentWidth = sourceWidth;
  let currentHeight = sourceHeight;
  while (currentWidth > targetWidth * 2 && currentHeight > targetHeight * 2) {
    const stepWidth = Math.max(targetWidth, Math.floor(currentWidth / 2));
    const stepHeight = Math.max(targetHeight, Math.floor(currentHeight / 2));
    const step = document.createElement("canvas");
    step.width = stepWidth;
    step.height = stepHeight;
    const stepCtx = step.getContext("2d");
    if (!stepCtx) throw new ImageCompressError("浏览器不支持 Canvas 图片处理。");
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = "high";
    stepCtx.drawImage(
      current,
      currentX,
      currentY,
      currentWidth,
      currentHeight,
      0,
      0,
      stepWidth,
      stepHeight,
    );
    current = step;
    currentX = 0;
    currentY = 0;
    currentWidth = stepWidth;
    currentHeight = stepHeight;
  }
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageCompressError("浏览器不支持 Canvas 图片处理。");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    current,
    currentX,
    currentY,
    currentWidth,
    currentHeight,
    0,
    0,
    targetWidth,
    targetHeight,
  );
  return canvas;
}

export type CompressStage = "display" | "thumb";

/**
 * Compress one original file into display + thumb WebP versions.
 * Throws ImageCompressError with a user-facing message on any failure;
 * never falls back to uploading the original (PRD 10.4). `onStage`
 * reports each version as it finishes encoding (byte size included).
 */
export async function compressImage(
  file: File,
  onStage?: (stage: CompressStage, size: number) => void,
  opts: { allowLargeOriginal?: boolean } = {},
): Promise<CompressedImage> {
  // Legacy optimisation (21.3) re-compresses already-stored originals,
  // which may predate the 10 MB upload cap; pixel/side caps still apply
  // at decode time.
  const rejected =
    opts.allowLargeOriginal && file.size > MAX_ORIGINAL_BYTES
      ? describeOriginalRejected(
          new File([new Uint8Array(1)], file.name, { type: file.type }),
        )
      : describeOriginalRejected(file);
  if (rejected) throw new ImageCompressError(rejected);

  const warnings: string[] = [];
  try {
    const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    if (detectAnimated(head)) warnings.push("动图将以静态图片（首帧）发布。");
  } catch {
    // Animation probe is best-effort only.
  }

  const decoded = await decodeChecked(file);
  try {
    const { width, height } = decoded;
    const displayDims = scaledDimensions(width, height, DISPLAY_MAX_LONGEST);
    const thumbDims = scaledDimensions(width, height, THUMB_MAX_LONGEST);

    const displayCanvas = drawScaled(
      decoded.source,
      0,
      0,
      width,
      height,
      displayDims.width,
      displayDims.height,
    );
    const display = await encodeWebpToTarget(
      displayCanvas,
      DISPLAY_START_QUALITY,
      DISPLAY_QUALITY_FLOOR,
      DISPLAY_TARGET_BYTES,
    );
    onStage?.("display", display.size);
    if (display.size > DISPLAY_HARD_BYTES) {
      throw new ImageCompressError(
        `「${file.name}」压缩后仍有 ${formatBytes(display.size)}，超过上限 2 MB，请移除或换一张图片。`,
      );
    }

    const thumbCanvas = drawScaled(
      decoded.source,
      0,
      0,
      width,
      height,
      thumbDims.width,
      thumbDims.height,
    );
    const thumb = await encodeWebpToTarget(
      thumbCanvas,
      THUMB_START_QUALITY,
      THUMB_QUALITY_FLOOR,
      THUMB_TARGET_BYTES,
    );
    onStage?.("thumb", thumb.size);
    if (thumb.size > THUMB_HARD_BYTES) {
      throw new ImageCompressError(
        `「${file.name}」缩略图压缩后仍有 ${formatBytes(thumb.size)}，超过上限 300 KB，请移除或换一张图片。`,
      );
    }

    // LQIP placeholder (21.1): average a 4x3 colour grid from the
    // thumb canvas; failure just means the neutral-block fallback.
    let placeholder: string | null = null;
    try {
      const ctx = thumbCanvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        const pixels = ctx.getImageData(
          0,
          0,
          thumbDims.width,
          thumbDims.height,
        ).data;
        placeholder = placeholderFromPixels(
          pixels,
          thumbDims.width,
          thumbDims.height,
        );
      }
    } catch {
      placeholder = null;
    }

    return {
      display,
      thumb,
      placeholder,
      width: displayDims.width,
      height: displayDims.height,
      thumbWidth: thumbDims.width,
      thumbHeight: thumbDims.height,
      originalWidth: width,
      originalHeight: height,
      format: "webp",
      warnings,
    };
  } finally {
    decoded.release();
  }
}

/**
 * Compress a site cover / avatar through the same pipeline (PRD 10.3):
 * cover longest side <=1600px and <=300 KB; avatar center-cropped square
 * <=512px and <=30 KB. Unlike post images these are hard targets —
 * quality steps down first, then dimensions shrink, and anything still
 * over the limit is rejected instead of saved.
 */
export async function compressSiteAsset(
  file: File,
  kind: "cover" | "avatar",
): Promise<SiteAsset> {
  const rejected = describeOriginalRejected(file);
  if (rejected) throw new ImageCompressError(rejected);

  const decoded = await decodeChecked(file);
  try {
    const { width, height } = decoded;
    const targetBytes =
      kind === "cover" ? COVER_TARGET_BYTES : AVATAR_TARGET_BYTES;
    const label = kind === "cover" ? "封面" : "头像";

    // Source region + initial output size.
    let sourceX = 0;
    let sourceY = 0;
    let sourceWidth = width;
    let sourceHeight = height;
    let outWidth: number;
    let outHeight: number;
    if (kind === "avatar") {
      const side = Math.min(width, height);
      sourceX = Math.floor((width - side) / 2);
      sourceY = Math.floor((height - side) / 2);
      sourceWidth = side;
      sourceHeight = side;
      outWidth = Math.min(AVATAR_SIZE, side);
      outHeight = outWidth;
    } else {
      const dims = scaledDimensions(width, height, COVER_MAX_LONGEST);
      outWidth = dims.width;
      outHeight = dims.height;
    }

    // Quality ladder first; if still over the hard target, shrink the
    // output dimensions and retry (floor: half the initial size).
    const minLongest = Math.max(
      64,
      Math.floor(Math.max(outWidth, outHeight) / 2),
    );
    for (;;) {
      const canvas = drawScaled(
        decoded.source,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        outWidth,
        outHeight,
      );
      const blob = await encodeWebpToTarget(canvas, 0.82, 0.5, targetBytes);
      if (blob.size <= targetBytes) {
        return { blob, width: outWidth, height: outHeight };
      }
      if (Math.max(outWidth, outHeight) <= minLongest) {
        throw new ImageCompressError(
          `${label}压缩后仍有 ${formatBytes(blob.size)}，超过上限 ${formatBytes(targetBytes)}，请换一张图片。`,
        );
      }
      outWidth = Math.max(1, Math.floor(outWidth * 0.8));
      outHeight = Math.max(1, Math.floor(outHeight * 0.8));
    }
  } finally {
    decoded.release();
  }
}
