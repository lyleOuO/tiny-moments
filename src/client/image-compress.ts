/**
 * Browser-side image compression (PRD v1.2 chapter 10, MVP).
 *
 * Every selected image is decoded in the admin's browser, EXIF orientation
 * is applied, and two versions are encoded with native Canvas APIs (zero
 * added dependencies): display (longest side <=1920px, WebP q0.82) and
 * thumb (longest side 480px, WebP q0.75). Canvas redraw strips all EXIF /
 * GPS metadata. The original file is never uploaded. Browsers without WebP
 * encoding fall back to JPEG (display q0.85 / thumb q0.80).
 */

export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;
export const MAX_ORIGINAL_SIDE = 12000;
export const MAX_ORIGINAL_PIXELS = 60_000_000;
export const DISPLAY_MAX_LONGEST = 1920;
export const THUMB_MAX_LONGEST = 480;

export interface CompressedImage {
  display: Blob;
  thumb: Blob;
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  format: "webp" | "jpeg";
  warnings: string[];
}

export class ImageCompressError extends Error {}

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

const ACCEPTED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/gif",
];
const ACCEPTED_EXTS = ["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"];

export function fileExtension(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

export function isHeic(file: File): boolean {
  const ext = fileExtension(file.name);
  return file.type === "image/heic" || file.type === "image/heif" || ext === "heic" || ext === "heif";
}

/**
 * Pre-flight check before an image enters the processing queue.
 * Returns a user-facing rejection message, or null when acceptable.
 * HEIC passes here and is decided by the decode probe in compressImage.
 */
export function describeOriginalRejected(file: File): string | null {
  const ext = fileExtension(file.name);
  const typeOk =
    ACCEPTED_TYPES.includes(file.type) ||
    ((file.type === "" || file.type === "application/octet-stream") &&
      ACCEPTED_EXTS.includes(ext));
  if (!typeOk) {
    return `只支持 JPG、PNG、WebP 图片（HEIC 视浏览器解码能力），已跳过：${file.name}`;
  }
  if (file.size === 0) return `图片文件为空，已跳过：${file.name}`;
  if (file.size > MAX_ORIGINAL_BYTES) {
    return `单张原始图片不能超过 20 MB，已跳过：${file.name}`;
  }
  return null;
}

/** Detect animated GIF / WebP / APNG from header bytes (first-frame policy). */
export function detectAnimated(bytes: Uint8Array): boolean {
  const ascii = (o: number, len: number) =>
    Array.from(bytes.slice(o, o + len), (b) => String.fromCharCode(b)).join("");
  if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) {
    // Count image descriptor blocks (0x2C) — a rough but effective probe.
    let frames = 0;
    for (let i = 13; i < bytes.length && frames < 2; i++) {
      if (bytes[i] === 0x2c) frames++;
    }
    return frames > 1 || bytes.length > 0; // treat any GIF as animated-capable
  }
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    // Scan chunk FourCCs for ANIM (bounded to the header region).
    const limit = Math.min(bytes.length - 4, 4096);
    for (let i = 12; i < limit; i++) {
      if (ascii(i, 4) === "ANIM") return true;
    }
    return false;
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(1, 3) === "PNG") {
    const limit = Math.min(bytes.length - 4, 4096);
    for (let i = 8; i < limit; i++) {
      if (ascii(i, 4) === "acTL") return true;
    }
  }
  return false;
}

// ------------------------------------------------------------- WebP probe

let webpProbe: Promise<boolean> | null = null;

export function supportsWebpEncode(): Promise<boolean> {
  if (!webpProbe) {
    webpProbe = (async () => {
      try {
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
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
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
      const timer = setTimeout(() => reject(new Error("decode timeout")), 30_000);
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

// ------------------------------------------------------------------ encode

function drawScaled(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  fillWhite: boolean,
): HTMLCanvasElement {
  // Step down by halves for large reductions to avoid aliasing, then a
  // final high-quality draw to the exact target size.
  let current: CanvasImageSource = source;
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
    stepCtx.drawImage(current, 0, 0, stepWidth, stepHeight);
    current = step;
    currentWidth = stepWidth;
    currentHeight = stepHeight;
  }
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageCompressError("浏览器不支持 Canvas 图片处理。");
  if (fillWhite) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(current, 0, 0, targetWidth, targetHeight);
  return canvas;
}

function hasTransparency(canvas: HTMLCanvasElement): boolean {
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Compress one original file into display + thumb versions.
 * Throws ImageCompressError with a user-facing message on any failure;
 * never falls back to uploading the original (PRD 10.4).
 */
export async function compressImage(file: File): Promise<CompressedImage> {
  const rejected = describeOriginalRejected(file);
  if (rejected) throw new ImageCompressError(rejected);

  const warnings: string[] = [];
  try {
    const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
    if (detectAnimated(head)) warnings.push("动图将以静态图片（首帧）发布。");
  } catch {
    // Animation probe is best-effort only.
  }

  let decoded: DecodedSource;
  try {
    decoded = await decodeImage(file);
  } catch {
    if (isHeic(file)) {
      throw new ImageCompressError(
        `「${file.name}」是 HEIC 图片，当前浏览器无法解码。请在相册中将它转换为 JPG 后再上传，或换用支持 HEIC 的浏览器。`,
      );
    }
    throw new ImageCompressError(`「${file.name}」无法解码，可能已损坏，请换一张图片。`);
  }

  try {
    const { width, height } = decoded;
    if (!width || !height) {
      throw new ImageCompressError(`「${file.name}」无法读取尺寸，请换一张图片。`);
    }
    if (Math.max(width, height) > MAX_ORIGINAL_SIDE || width * height > MAX_ORIGINAL_PIXELS) {
      throw new ImageCompressError(
        `「${file.name}」像素尺寸过大（${width}×${height}），请缩小后再上传。`,
      );
    }

    const displayDims = scaledDimensions(width, height, DISPLAY_MAX_LONGEST);
    const thumbDims = scaledDimensions(width, height, THUMB_MAX_LONGEST);
    const useWebp = await supportsWebpEncode();
    const format: "webp" | "jpeg" = useWebp ? "webp" : "jpeg";
    const mime = useWebp ? "image/webp" : "image/jpeg";
    if (!useWebp) warnings.push("当前浏览器不支持 WebP 编码，已回退为 JPEG。");

    // JPEG has no alpha: fill white first, and warn when it actually matters.
    const thumbCanvas = drawScaled(
      decoded.source,
      width,
      height,
      thumbDims.width,
      thumbDims.height,
      false,
    );
    const transparent = !useWebp && hasTransparency(thumbCanvas);
    if (transparent) warnings.push("透明背景在 JPEG 回退下将被填白。");

    const displayCanvas = drawScaled(
      decoded.source,
      width,
      height,
      displayDims.width,
      displayDims.height,
      !useWebp,
    );
    const finalThumbCanvas = useWebp
      ? thumbCanvas
      : drawScaled(decoded.source, width, height, thumbDims.width, thumbDims.height, true);

    const [display, thumb] = await Promise.all([
      canvasToBlob(displayCanvas, mime, useWebp ? 0.82 : 0.85),
      canvasToBlob(finalThumbCanvas, mime, useWebp ? 0.75 : 0.8),
    ]);
    if (!display || !thumb || display.size === 0 || thumb.size === 0) {
      throw new ImageCompressError(`「${file.name}」压缩失败，请重试。`);
    }
    if (useWebp && (display.type !== "image/webp" || thumb.type !== "image/webp")) {
      throw new ImageCompressError(`「${file.name}」WebP 编码失败，请重试。`);
    }
    return {
      display,
      thumb,
      width: displayDims.width,
      height: displayDims.height,
      thumbWidth: thumbDims.width,
      thumbHeight: thumbDims.height,
      format,
      warnings,
    };
  } finally {
    decoded.release();
  }
}
