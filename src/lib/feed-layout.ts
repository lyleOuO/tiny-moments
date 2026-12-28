/**
 * Feed layout rules (PRD v1.4 sections 4.2 / 4.4), shared by the SSR
 * components and the load-more client code so both render identically.
 */

/** Information-flow / detail grids show at most 3 images (PRD 4.4). */
export const MAX_VISIBLE_IMAGES = 3;

/** Long posts collapse to this many rendered lines in the feed (PRD 4.2). */
export const COLLAPSE_LINES = 6;

export function visibleImageCount(total: number): number {
  return Math.min(Math.max(total, 0), MAX_VISIBLE_IMAGES);
}

/** Hidden remainder shown as "+N" on the third cell (0 = no overlay). */
export function overflowImageCount(total: number): number {
  return Math.max(total - MAX_VISIBLE_IMAGES, 0);
}

export function gridColumnsForCount(total: number): 1 | 2 | 3 {
  const visible = visibleImageCount(total);
  if (visible <= 1) return 1;
  if (visible === 2) return 2;
  return 3;
}

/**
 * Grid `sizes`, calibrated in PRD 4.4: 680px content column, 16px page
 * gutters, 6px grid gap (breakpoint 712px = 680 + 2*16). Column count
 * follows the visible cells, so 4-12 images use the 3-column sizes.
 */
export function sizesForCount(total: number): string {
  const cols = gridColumnsForCount(total);
  if (cols === 1) return "(max-width: 712px) calc(100vw - 32px), 680px";
  if (cols === 2) return "(max-width: 712px) calc((100vw - 38px) / 2), 337px";
  return "(max-width: 712px) calc((100vw - 44px) / 3), 218px";
}

/**
 * Whether a rendered body overflows the 6-line collapse height.
 * `scrollHeight` is the full content height even while clipped.
 */
export function isOverflowingLines(
  scrollHeight: number,
  lineHeight: number,
  lines = COLLAPSE_LINES,
): boolean {
  if (!(scrollHeight > 0) || !(lineHeight > 0)) return false;
  return scrollHeight > lineHeight * lines + 2;
}

/**
 * Rough server-side estimate of rendered lines, used only to pre-collapse
 * likely-long posts before JS runs (avoids a flash of full text). The
 * client re-measures and expands again when the estimate was too eager;
 * without JS a <noscript> override keeps the full text readable.
 * ~21 CJK chars fit a 375px line at 16px; block markers add lines.
 */
export function estimateRenderedLines(content: string): number {
  const text = content.trim();
  if (!text) return 0;
  let lines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      lines += 0.5;
      continue;
    }
    const plain = line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[#>*`~|-]/g, "")
      .trim();
    lines += Math.max(1, Math.ceil(plain.length / 21));
  }
  return lines;
}

export function likelyLongPost(content: string): boolean {
  return estimateRenderedLines(content) > COLLAPSE_LINES;
}
