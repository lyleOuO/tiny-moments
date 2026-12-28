/**
 * Image validation and dual-version storage helpers (PRD v1.3 sections 9/10).
 *
 * The browser compresses every image into thumb (longest side 640px) and
 * display (longest side <=1920px) versions before upload. The Worker never
 * trusts that: it re-checks magic bytes and parses WebP/JPEG/PNG headers for
 * real dimensions (no full decode, no Sharp — PRD 10.9).
 */

export type ImageKind = "jpeg" | "png" | "webp";

export interface DetectedImage {
  kind: ImageKind;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  extension: "jpg" | "png" | "webp";
}

/**
 * Detect the real image type from magic bytes (PRD sections 9/10.9).
 * The browser-supplied MIME type / extension is never trusted on its own.
 * SVG, executables and everything else return null.
 */
export function detectImageType(bytes: Uint8Array): DetectedImage | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: "jpeg", mimeType: "image/jpeg", extension: "jpg" };
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((b, i) => bytes[i] === b)) {
    return { kind: "png", mimeType: "image/png", extension: "png" };
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return { kind: "webp", mimeType: "image/webp", extension: "webp" };
  }
  return null;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

function u32be(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function u16be(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function u24le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}
function ascii(b: Uint8Array, o: number, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[o + i]);
  return s;
}

function parsePngDimensions(b: Uint8Array): ImageDimensions | null {
  // Signature (8) + IHDR length (4) + "IHDR" (4) + width/height (4+4 BE).
  if (b.length < 24 || ascii(b, 12, 4) !== "IHDR") return null;
  const width = u32be(b, 16);
  const height = u32be(b, 20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseJpegDimensions(b: Uint8Array): ImageDimensions | null {
  // Walk marker segments until a Start-Of-Frame marker carries dimensions.
  let offset = 2; // skip SOI (FF D8), already verified by magic bytes
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return null;
    let marker = b[offset + 1];
    // Skip padding 0xFF bytes.
    while (marker === 0xff && offset + 2 < b.length) {
      offset++;
      marker = b[offset + 1];
    }
    // Standalone markers without a length field: TEM, RSTn, SOI, EOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) return null; // EOI before any frame
      offset += 2;
      continue;
    }
    const segmentLength = u16be(b, offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > b.length + 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 9 > b.length) return null;
      const height = u16be(b, offset + 5);
      const width = u16be(b, offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (marker === 0xda) return null; // SOS: scan data starts, no SOF found
    offset += 2 + segmentLength;
  }
  return null;
}

/**
 * True when a JPEG carries an EXIF APP1 segment (PRD v1.5 11.6: API
 * uploads must arrive EXIF/GPS-free; the client re-encodes from a decoded
 * bitmap, so any EXIF segment means an unprocessed original — reject).
 */
export function jpegHasExif(b: Uint8Array): boolean {
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return false;
    let marker = b[offset + 1];
    while (marker === 0xff && offset + 2 < b.length) {
      offset++;
      marker = b[offset + 1];
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) return false;
      offset += 2;
      continue;
    }
    const segmentLength = u16be(b, offset + 2);
    if (segmentLength < 2) return false;
    if (marker === 0xe1 && offset + 10 <= b.length && ascii(b, offset + 4, 4) === "Exif") {
      return true;
    }
    if (marker === 0xda) return false; // SOS: metadata segments are over
    offset += 2 + segmentLength;
  }
  return false;
}

/**
 * Remove EXIF (APP1 "Exif") and XMP (APP1) metadata segments from a JPEG
 * without touching image data (2026-12-28 Scripting EXIF fix). The
 * Scripting client runs the identical algorithm before upload because
 * UIImage.toJPEGData may embed an APP1 segment that the API rejects;
 * this copy exists for unit tests and any future server-side use.
 * Non-JPEG or malformed input is returned unchanged.
 */
export function stripJpegMetadataSegments(b: Uint8Array): Uint8Array {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out: number[] = [0xff, 0xd8];
  let offset = 2;
  while (offset + 4 <= b.length) {
    if (b[offset] !== 0xff) return b; // malformed: bail out untouched
    let marker = b[offset + 1];
    let markerStart = offset;
    while (marker === 0xff && offset + 2 < b.length) {
      offset++;
      marker = b[offset + 1];
      markerStart = offset;
    }
    if (marker === 0xda) {
      // SOS: copy the rest verbatim (scan data may contain 0xFF bytes).
      for (let i = markerStart; i < b.length; i++) out.push(b[i]);
      return new Uint8Array(out);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      out.push(0xff, marker);
      offset += 2;
      if (marker === 0xd9) return new Uint8Array(out);
      continue;
    }
    const segmentLength = u16be(b, offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > b.length) return b;
    const isApp1 = marker === 0xe1;
    const isApp0Jfif =
      marker === 0xe0 && ascii(b, offset + 4, 4) === "JFIF";
    // Drop APP1 (EXIF/XMP) and APP13 (Photoshop IRB may carry metadata);
    // keep JFIF APP0 and every coding segment (DQT/DHT/SOF/DRI...).
    if (!isApp1 && marker !== 0xed) {
      for (let i = markerStart; i < offset + 2 + segmentLength; i++) out.push(b[i]);
    } else if (isApp0Jfif) {
      for (let i = markerStart; i < offset + 2 + segmentLength; i++) out.push(b[i]);
    }
    offset += 2 + segmentLength;
  }
  return new Uint8Array(out);
}

function parseWebpDimensions(b: Uint8Array): ImageDimensions | null {
  // RIFF header (12) then the first chunk: FourCC (4) + size (4 LE).
  if (b.length < 21) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8X") {
    // Extended: flags(1) reserved(3) canvas width-1 (24-bit LE) height-1.
    if (b.length < 30) return null;
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  if (chunk === "VP8L") {
    // Lossless: signature byte 0x2F, then 14-bit width-1 and height-1.
    if (b.length < 25 || b[20] !== 0x2f) return null;
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 ") {
    // Lossy: frame tag (3), start code 9D 01 2A, then 14-bit dims with scale.
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    const width = (b[26] | (b[27] << 8)) & 0x3fff;
    const height = (b[28] | (b[29] << 8)) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

/** Parse real pixel dimensions from the image header only (PRD 10.9). */
export function parseImageDimensions(
  bytes: Uint8Array,
  kind: ImageKind,
): ImageDimensions | null {
  if (kind === "png") return parsePngDimensions(bytes);
  if (kind === "jpeg") return parseJpegDimensions(bytes);
  return parseWebpDimensions(bytes);
}

// ------------------------------------------------------------------ limits

export const DISPLAY_MAX_LONGEST = 1920;
export const THUMB_MAX_LONGEST = 640;
export const DISPLAY_MAX_PIXELS = DISPLAY_MAX_LONGEST * DISPLAY_MAX_LONGEST;
export const THUMB_MAX_PIXELS = THUMB_MAX_LONGEST * THUMB_MAX_LONGEST;

export interface VersionInput {
  bytes: Uint8Array;
  /** Browser-declared MIME type (may be empty); cross-checked, never trusted. */
  declaredMime?: string;
  /** Original filename, used only for extension consistency checks. */
  fileName?: string;
}

export interface ValidatedVersion {
  detected: DetectedImage;
  width: number;
  height: number;
  size: number;
}

export interface ValidatedDualImage {
  format: "webp" | "jpeg";
  display: ValidatedVersion;
  thumb: ValidatedVersion;
}

export type DualValidation =
  | { ok: true; image: ValidatedDualImage }
  | { ok: false; status: number; code: string; message: string };

function validateVersion(
  input: VersionInput,
  label: string,
  maxBytes: number,
  maxLongest: number,
  maxPixels: number,
  expectedKind: "webp" | "jpeg" = "webp",
): { ok: true; version: ValidatedVersion } | { ok: false; status: number; code: string; message: string } {
  const { bytes } = input;
  if (bytes.byteLength === 0) {
    return { ok: false, status: 400, code: "invalid_input", message: `${label}文件为空。` };
  }
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: "too_large",
      message: `${label}文件超过 ${maxBytes >= 1024 * 1024 ? `${(maxBytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(maxBytes / 1024)} KB`} 硬上限，请重新处理后上传。`,
    };
  }
  const detected = detectImageType(bytes);
  if (!detected || detected.kind !== expectedKind) {
    // Upload contract: web uploads store WebP only (PRD 10.4); the
    // backend API accepts JPEG only (PRD v1.5 11.6, Scripting cannot
    // encode WebP). PNG originals, SVG, executables land here.
    const want = expectedKind === "webp" ? "WebP" : "JPEG";
    return {
      ok: false,
      status: 415,
      code: "unsupported_type",
      message: `${label}不是有效的 ${want} 图片，已拒绝。`,
    };
  }
  if (expectedKind === "jpeg" && jpegHasExif(bytes)) {
    return {
      ok: false,
      status: 415,
      code: "exif_not_allowed",
      message: `${label}仍带有 EXIF 信息，已拒绝（请经客户端压缩后上传）。`,
    };
  }
  if (input.declaredMime && input.declaredMime !== detected.mimeType) {
    return {
      ok: false,
      status: 415,
      code: "type_mismatch",
      message: `${label}实际类型与声明类型不一致。`,
    };
  }
  const ext = input.fileName?.split(".").pop()?.toLowerCase();
  const extOk = ext === detected.extension || (detected.kind === "jpeg" && ext === "jpeg");
  if (ext && !extOk) {
    return {
      ok: false,
      status: 415,
      code: "type_mismatch",
      message: `${label}扩展名与实际类型不一致。`,
    };
  }
  const dims = parseImageDimensions(bytes, detected.kind);
  if (!dims) {
    return {
      ok: false,
      status: 415,
      code: "invalid_image",
      message: `${label}图片头部损坏或无法识别尺寸，已拒绝。`,
    };
  }
  const longest = Math.max(dims.width, dims.height);
  if (longest > maxLongest || dims.width * dims.height > maxPixels) {
    return {
      ok: false,
      status: 413,
      code: "dimensions_too_large",
      message: `${label}尺寸 ${dims.width}×${dims.height} 超过最长边 ${maxLongest}px 上限，请经浏览器压缩后上传。`,
    };
  }
  return {
    ok: true,
    version: { detected, width: dims.width, height: dims.height, size: bytes.byteLength },
  };
}

export interface DualLimits {
  displayMaxBytes: number;
  thumbMaxBytes: number;
}

/**
 * Validate one image's thumb+display pair (PRD 10.9/11). Both versions must
 * pass, share a format, and agree on aspect ratio; the thumb's longest side
 * must be exactly the 640px cap (or the display size for small images), so
 * the endpoint cannot be used to smuggle an uncompressed original through.
 */
export function validateDualImage(
  displayInput: VersionInput,
  thumbInput: VersionInput,
  limits: DualLimits,
  declared?: {
    format?: string;
    width?: number;
    height?: number;
    thumbWidth?: number;
    thumbHeight?: number;
  },
  expectedFormat: "webp" | "jpeg" = "webp",
): DualValidation {
  const display = validateVersion(
    displayInput,
    "高清图（display）",
    limits.displayMaxBytes,
    DISPLAY_MAX_LONGEST,
    DISPLAY_MAX_PIXELS,
    expectedFormat,
  );
  if (!display.ok) return display;
  const thumb = validateVersion(
    thumbInput,
    "缩略图（thumb）",
    limits.thumbMaxBytes,
    THUMB_MAX_LONGEST,
    THUMB_MAX_PIXELS,
    expectedFormat,
  );
  if (!thumb.ok) return thumb;

  const d = display.version;
  const t = thumb.version;
  if (d.detected.kind !== t.detected.kind) {
    return {
      ok: false,
      status: 400,
      code: "format_mismatch",
      message: "缩略图与高清图格式不一致。",
    };
  }
  const format = expectedFormat;
  if (declared?.format && declared.format !== format) {
    return { ok: false, status: 400, code: "format_mismatch", message: "上报格式与实际格式不一致。" };
  }
  const metaChecks: Array<[number | undefined, number, string]> = [
    [declared?.width, d.width, "高清图宽度"],
    [declared?.height, d.height, "高清图高度"],
    [declared?.thumbWidth, t.width, "缩略图宽度"],
    [declared?.thumbHeight, t.height, "缩略图高度"],
  ];
  for (const [reported, actual, label] of metaChecks) {
    if (reported !== undefined && reported !== actual) {
      return {
        ok: false,
        status: 400,
        code: "metadata_mismatch",
        message: `上报的${label}与图片实际尺寸不一致。`,
      };
    }
  }
  // Aspect-ratio agreement within rounding tolerance.
  const ratioDiff = Math.abs(d.width * t.height - t.width * d.height);
  if (ratioDiff > Math.max(d.width, d.height)) {
    return {
      ok: false,
      status: 400,
      code: "ratio_mismatch",
      message: "缩略图与高清图宽高比不一致。",
    };
  }
  const expectedThumbLongest = Math.min(THUMB_MAX_LONGEST, Math.max(d.width, d.height));
  if (Math.abs(Math.max(t.width, t.height) - expectedThumbLongest) > 1) {
    return {
      ok: false,
      status: 400,
      code: "thumb_size_mismatch",
      message: "缩略图最长边应为 640px（小图与高清图同尺寸）。",
    };
  }
  return { ok: true, image: { format, display: d, thumb: t } };
}

// ------------------------------------------------------------------ paths

/** R2 key for one stored version: moments/YYYY/MM/{image_id}/thumb|display.ext */
export function dualVersionKey(
  now: Date,
  imageId: string,
  variant: "thumb" | "display",
  extension: string,
): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `moments/${yyyy}/${mm}/${imageId}/${variant}.${extension}`;
}

// ------------------------------------------------------- version resolution

export interface MediaVersionFields {
  r2_key: string;
  mime_type: string;
  file_size: number;
  thumb_key?: string | null;
  display_key?: string | null;
  format?: string | null;
  width?: number | null;
  height?: number | null;
  thumb_width?: number | null;
  thumb_height?: number | null;
  display_size?: number | null;
  thumb_size?: number | null;
}

export interface ResolvedVersions {
  /** True for V1.1 single-version rows (no thumb/display keys). */
  legacy: boolean;
  thumbKey: string;
  displayKey: string;
  format: string | null;
  width: number | null;
  height: number | null;
  thumbWidth: number | null;
  thumbHeight: number | null;
  displaySize: number;
  thumbSize: number;
}

/**
 * Resolve which R2 objects back an image (PRD 8.6): dual-version rows use
 * thumb/display keys; legacy rows fall back to the single r2_key for both.
 */
export function resolveVersions(row: MediaVersionFields): ResolvedVersions {
  if (row.thumb_key && row.display_key) {
    return {
      legacy: false,
      thumbKey: row.thumb_key,
      displayKey: row.display_key,
      format: row.format ?? null,
      width: row.width ?? null,
      height: row.height ?? null,
      thumbWidth: row.thumb_width ?? null,
      thumbHeight: row.thumb_height ?? null,
      displaySize: row.display_size ?? row.file_size,
      thumbSize: row.thumb_size ?? 0,
    };
  }
  return {
    legacy: true,
    thumbKey: row.r2_key,
    displayKey: row.r2_key,
    format: row.format ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    thumbWidth: row.thumb_width ?? null,
    thumbHeight: row.thumb_height ?? null,
    displaySize: row.file_size,
    thumbSize: 0,
  };
}

/** Every distinct R2 object key an image owns (for cleanup). */
export function mediaObjectKeys(row: MediaVersionFields): string[] {
  const resolved = resolveVersions(row);
  return [...new Set([resolved.thumbKey, resolved.displayKey])];
}

export interface StorageSummary {
  imageCount: number;
  thumbBytes: number;
  displayBytes: number;
  legacyBytes: number;
  totalBytes: number;
}

/** Summarize storage from media metadata (PRD 10.8 statistics basis). */
export function summarizeStorage(rows: MediaVersionFields[]): StorageSummary {
  let thumbBytes = 0;
  let displayBytes = 0;
  let legacyBytes = 0;
  for (const row of rows) {
    const resolved = resolveVersions(row);
    if (resolved.legacy) {
      legacyBytes += resolved.displaySize;
    } else {
      thumbBytes += resolved.thumbSize;
      displayBytes += resolved.displaySize;
    }
  }
  return {
    imageCount: rows.length,
    thumbBytes,
    displayBytes,
    legacyBytes,
    totalBytes: thumbBytes + displayBytes + legacyBytes,
  };
}

// ------------------------------------------------------- site cover/avatar

export const COVER_MAX_BYTES = 300 * 1024;
export const AVATAR_MAX_BYTES = 30 * 1024;
export const COVER_MAX_LONGEST = 1600;
export const AVATAR_MAX_LONGEST = 512;
export const BACKGROUND_MAX_BYTES = 500 * 1024;
export const BACKGROUND_MAX_LONGEST = 1920;

export type SiteAssetValidation =
  | { ok: true; width: number; height: number; size: number }
  | { ok: false; status: number; code: string; message: string };

/** Validate a cover/avatar WebP upload (PRD v1.3 10.3): WebP only, size and
 * dimension hard caps, header-parsed dimensions, declared metadata rechecked. */
export function validateSiteAsset(
  input: VersionInput,
  kind: "cover" | "avatar" | "background",
  declared?: { width?: number; height?: number },
): SiteAssetValidation {
  const label = kind === "cover" ? "封面图" : kind === "avatar" ? "头像" : "背景图";
  const maxBytes =
    kind === "cover" ? COVER_MAX_BYTES : kind === "avatar" ? AVATAR_MAX_BYTES : BACKGROUND_MAX_BYTES;
  const maxLongest =
    kind === "cover" ? COVER_MAX_LONGEST : kind === "avatar" ? AVATAR_MAX_LONGEST : BACKGROUND_MAX_LONGEST;
  const result = validateVersion(input, label, maxBytes, maxLongest, maxLongest * maxLongest);
  if (!result.ok) return result;
  const { width, height, size } = result.version;
  if (
    (declared?.width !== undefined && declared.width !== width) ||
    (declared?.height !== undefined && declared.height !== height)
  ) {
    return { ok: false, status: 400, code: "metadata_mismatch", message: `上报的${label}尺寸与实际不一致。` };
  }
  if (kind === "avatar" && width !== height) {
    return { ok: false, status: 400, code: "invalid_input", message: "头像应为方形图片。" };
  }
  return { ok: true, width, height, size };
}

/** R2 key for a site asset: site/cover/{asset_id}.webp */
export function siteAssetKey(kind: "cover" | "avatar" | "background", assetId: string): string {
  return `site/${kind}/${assetId}.webp`;
}
