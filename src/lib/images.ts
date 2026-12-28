export type ImageKind = "jpeg" | "png" | "webp";

export interface DetectedImage {
  kind: ImageKind;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  extension: "jpg" | "png" | "webp";
}

/**
 * Detect the real image type from magic bytes (PRD section 9).
 * The browser-supplied MIME type / extension is never trusted on its own.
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

export function stagingKey(now: Date, uploadId: string, extension: string): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `moments/${yyyy}/${mm}/staging/${uploadId}.${extension}`;
}

export function finalKey(now: Date, postId: string, imageId: string, extension: string): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `moments/${yyyy}/${mm}/${postId}/${imageId}.${extension}`;
}
