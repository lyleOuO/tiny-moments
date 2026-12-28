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

export interface LineRectLike {
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Exact collapsed height (px, relative to the body top) that ends on a
 * whole line boundary: the bottom of the `lines`-th distinct text line.
 * Paragraph margins / headings shift lines off a plain `1.7em * 6` grid,
 * so clipping on the grid either slices a line in half or leaves a faded
 * half-line; clipping on the measured line bottom leaves neither.
 * Returns null when fewer than `lines` lines were measured.
 */
export function collapsedHeightForLineRects(
  rects: LineRectLike[],
  bodyTop: number,
  lines = COLLAPSE_LINES,
): number | null {
  const sorted = rects
    .filter((r) => r.width > 0 && r.height > 0)
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const lineBottoms: number[] = [];
  let lineTop = Number.NaN;
  for (const rect of sorted) {
    // Rects whose tops sit within a few px belong to the same visual
    // line (mixed inline sizes); a clearly lower top starts a new line.
    if (Number.isNaN(lineTop) || rect.top > lineTop + 4) {
      lineTop = rect.top;
      lineBottoms.push(rect.bottom);
    } else if (rect.bottom > lineBottoms[lineBottoms.length - 1]) {
      lineBottoms[lineBottoms.length - 1] = rect.bottom;
    }
    if (lineBottoms.length > lines) break;
  }
  if (lineBottoms.length <= lines) return null;
  const height = lineBottoms[lines - 1] - bodyTop;
  return height > 0 ? Math.ceil(height) : null;
}

/** How long the publish-then-locate highlight stays before fading out. */
export const LOCATED_HIGHLIGHT_MS = 2600;

interface LocatedElementLike {
  classList: { remove(name: string): void };
}

/**
 * Remove the locate highlight after LOCATED_HIGHLIGHT_MS. The CSS
 * animation fades it over the same span; under prefers-reduced-motion
 * the animation is disabled and this timer is what ends the brief
 * static highlight, so the class never lingers either way.
 */
export function scheduleLocatedClear(
  el: LocatedElementLike,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) =>
    setTimeout(fn, ms),
): void {
  setTimer(() => el.classList.remove("is-located"), LOCATED_HIGHLIGHT_MS);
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
