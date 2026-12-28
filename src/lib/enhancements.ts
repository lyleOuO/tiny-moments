/**
 * PRD v1.5 chapter 21, first batch pure helpers:
 * 21.4 delete undo window, 21.9 writing-desk counts. Kept dependency-free so unit tests can
 * pin the exact口径 without a database or DOM.
 */

export const DELETE_UNDO_WINDOW_MS = 8_000;

export function deleteUndoUntil(deletedAt: number): number {
  return deletedAt + DELETE_UNDO_WINDOW_MS;
}

export function canUndoDelete(
  deletedAt: number | null,
  undoUntil: number | null,
  now: number,
): boolean {
  return deletedAt !== null && undoUntil !== null && now <= undoUntil;
}

/**
 * Writing-desk字数口径 (21.9,定版): Unicode code points excluding
 * whitespace; Markdown marker symbols ARE counted (they are part of
 * the source the author typed), and the UI label says so.
 */
export function countContentChars(content: string): number {
  return [...content.replace(/\s/gu, "")].length;
}

export function editorCountLabel(content: string, imageCount: number, maxImages = 12): string {
  const full = imageCount >= maxImages ? "（已满）" : "";
  return `${countContentChars(content)} 字（含 Markdown 符号） · ${imageCount}/${maxImages} 图${full}`;
}


