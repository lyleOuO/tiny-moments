/**
 * LQIP placeholder data (PRD 21.1): a 4x3 grid of average colours,
 * encoded as 72 hex chars (12 cells x RRGGBB) — well under the
 * ~100-byte budget, generated client-side during compression,
 * stored as a plain string, rendered server-side as a tiny blurred
 * SVG behind the real image. Legacy media without placeholder data
 * falls back to a neutral secondary-colour block.
 */

export const PLACEHOLDER_COLS = 4;
export const PLACEHOLDER_ROWS = 3;
export const PLACEHOLDER_HEX_LENGTH = PLACEHOLDER_COLS * PLACEHOLDER_ROWS * 6;

export function isValidPlaceholder(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === PLACEHOLDER_HEX_LENGTH &&
    /^[0-9a-f]+$/i.test(value)
  );
}

export function normalizePlaceholder(value: unknown): string | null {
  return isValidPlaceholder(value) ? value.toLowerCase() : null;
}

/** Cell colours as #rrggbb strings, row-major; null when invalid. */
export function placeholderColors(value: string | null | undefined): string[] | null {
  if (!isValidPlaceholder(value)) return null;
  const colors: string[] = [];
  for (let i = 0; i < value.length; i += 6) {
    colors.push(`#${value.slice(i, i + 6).toLowerCase()}`);
  }
  return colors;
}

/**
 * Inline SVG data URI for the placeholder background. Rendered at
 * 4x3 viewBox and scaled up with a CSS blur, so cells melt into a
 * same-tone blur. Only validated hex colours reach this string.
 */
export function placeholderBackground(value: string | null | undefined): string | null {
  const colors = placeholderColors(value);
  if (!colors) return null;
  const rects = colors
    .map((color, i) => {
      const x = i % PLACEHOLDER_COLS;
      const y = Math.floor(i / PLACEHOLDER_COLS);
      return `<rect x='${x}' y='${y}' width='1.05' height='1.05' fill='${color}'/>`;
    })
    .join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${PLACEHOLDER_COLS} ${PLACEHOLDER_ROWS}' preserveAspectRatio='none'>${rects}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Average a 4x3 colour grid out of raw RGBA pixels (client-side,
 * from a downscaled canvas). Alpha is composited over white so
 * transparent images still produce a sensible tone.
 */
export function placeholderFromPixels(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
): string | null {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return null;
  let hex = "";
  for (let row = 0; row < PLACEHOLDER_ROWS; row++) {
    for (let col = 0; col < PLACEHOLDER_COLS; col++) {
      const x0 = Math.floor((col * width) / PLACEHOLDER_COLS);
      const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / PLACEHOLDER_COLS));
      const y0 = Math.floor((row * height) / PLACEHOLDER_ROWS);
      const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / PLACEHOLDER_ROWS));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1 && y < height; y++) {
        for (let x = x0; x < x1 && x < width; x++) {
          const i = (y * width + x) * 4;
          const a = pixels[i + 3] / 255;
          r += pixels[i] * a + 255 * (1 - a);
          g += pixels[i + 1] * a + 255 * (1 - a);
          b += pixels[i + 2] * a + 255 * (1 - a);
          n++;
        }
      }
      if (n === 0) return null;
      const channel = (sum: number) =>
        Math.min(255, Math.max(0, Math.round(sum / n)))
          .toString(16)
          .padStart(2, "0");
      hex += channel(r) + channel(g) + channel(b);
    }
  }
  return hex;
}
