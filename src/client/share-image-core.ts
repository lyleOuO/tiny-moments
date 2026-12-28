/**
 * Pure layout logic for the Weibo-style share long image (PRD v1.4 4.7).
 * No DOM / Canvas here: markdown -> plain blocks, text wrapping via an
 * injected measure function, collage geometry and total-height maths.
 * share-image.ts (the lazy chunk) does the actual Canvas drawing.
 */

export const LONG_IMAGE_WIDTH = 1080;
export const LONG_IMAGE_PADDING = 72;
export const LONG_IMAGE_CONTENT_WIDTH =
  LONG_IMAGE_WIDTH - LONG_IMAGE_PADDING * 2; // 936
/** Body text height cap; beyond it the text truncates (PRD 4.7). */
export const LONG_IMAGE_BODY_MAX_HEIGHT = 6000;
export const LONG_IMAGE_MAX_HEIGHT = 10000;
export const LONG_IMAGE_MAX_PHOTOS = 9;

export type BlockType = "p" | "heading" | "quote" | "code" | "list" | "hr";

export interface PlainBlock {
  type: BlockType;
  text: string;
  level?: number;
}

function stripInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images: shown in the collage
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label, url) =>
      url && url !== label && /^https?:\/\//.test(url)
        ? `${label}（${url}）`
        : label,
    )
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim();
}

/**
 * Markdown -> plain-text blocks for the long image (PRD 4.7): markers are
 * dropped, list items keep their bullet/number, quotes and code keep
 * their text, tables become space-separated rows, hr becomes a rule.
 */
export function markdownToPlainBlocks(content: string): PlainBlock[] {
  const blocks: PlainBlock[] = [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let quote: string[] = [];
  let code: string[] | null = null;

  const flushParagraph = () => {
    const text = stripInline(paragraph.join("\n")).trim();
    if (text) blocks.push({ type: "p", text });
    paragraph = [];
  };
  const flushQuote = () => {
    const text = stripInline(quote.join("\n")).trim();
    if (text) blocks.push({ type: "quote", text });
    quote = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (code !== null) {
      if (/^```/.test(line.trim())) {
        blocks.push({ type: "code", text: code.join("\n") });
        code = null;
      } else {
        code.push(raw);
      }
      continue;
    }
    if (/^```/.test(line.trim())) {
      flushParagraph();
      flushQuote();
      code = [];
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      flushQuote();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushQuote();
      const text = stripInline(heading[2]);
      if (text) {
        blocks.push({ type: "heading", text, level: heading[1].length });
      }
      continue;
    }
    if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      flushParagraph();
      flushQuote();
      blocks.push({ type: "hr", text: "" });
      continue;
    }
    if (/^>/.test(trimmed)) {
      flushParagraph();
      quote.push(trimmed.replace(/^>\s?/, ""));
      continue;
    }
    const listItem = /^([-*+]|\d+[.)])\s+(.*)$/.exec(trimmed);
    if (listItem) {
      flushParagraph();
      flushQuote();
      const marker = /^\d/.test(listItem[1]) ? listItem[1] : "•";
      const text = stripInline(listItem[2]);
      if (text) blocks.push({ type: "list", text: `${marker} ${text}` });
      continue;
    }
    if (/^\|.*\|$/.test(trimmed)) {
      // Table row; the |---|---| separator row is dropped.
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
      flushParagraph();
      flushQuote();
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((cell) => stripInline(cell))
        .filter(Boolean);
      if (cells.length) blocks.push({ type: "p", text: cells.join("   ") });
      continue;
    }
    flushQuote();
    paragraph.push(line);
  }
  if (code !== null && code.length) {
    blocks.push({ type: "code", text: code.join("\n") });
  }
  flushParagraph();
  flushQuote();
  return blocks;
}

export type MeasureFn = (text: string, style: BlockType) => number;

/** Greedy character wrap (CJK-friendly); explicit newlines are kept. */
export function wrapText(
  text: string,
  maxWidth: number,
  style: BlockType,
  measure: MeasureFn,
): string[] {
  const out: string[] = [];
  for (const segment of text.split("\n")) {
    if (!segment) {
      out.push("");
      continue;
    }
    let current = "";
    for (const ch of segment) {
      if (current && measure(current + ch, style) > maxWidth) {
        out.push(current.replace(/\s+$/, ""));
        current = ch === " " ? "" : ch;
      } else {
        current += ch;
      }
    }
    if (current || segment === "") out.push(current.replace(/\s+$/, ""));
  }
  return out.length ? out : [""];
}

export interface LaidOutBlock {
  type: BlockType;
  level?: number;
  lines: string[];
  /** Height of this block including its bottom gap. */
  height: number;
}

export const BODY_FONT_SIZE = 34;
export const BODY_LINE_HEIGHT = 58;
export const HEADING_FONT_SIZE = 42;
export const HEADING_LINE_HEIGHT = 64;
export const BLOCK_GAP = 26;

function blockMetrics(type: BlockType): { lineHeight: number; indent: number } {
  if (type === "heading") return { lineHeight: HEADING_LINE_HEIGHT, indent: 0 };
  if (type === "quote") return { lineHeight: BODY_LINE_HEIGHT, indent: 36 };
  if (type === "code") return { lineHeight: 50, indent: 28 };
  return { lineHeight: BODY_LINE_HEIGHT, indent: 0 };
}

export interface BodyLayout {
  blocks: LaidOutBlock[];
  height: number;
  truncated: boolean;
}

/**
 * Wrap every block and cap the total body height at
 * LONG_IMAGE_BODY_MAX_HEIGHT, truncating on a line boundary with a
 * "……（全文见链接）" tail (PRD 4.7).
 */
export function layoutBody(
  blocks: PlainBlock[],
  measure: MeasureFn,
  maxHeight = LONG_IMAGE_BODY_MAX_HEIGHT,
): BodyLayout {
  const laid: LaidOutBlock[] = [];
  let height = 0;
  let truncated = false;
  for (const block of blocks) {
    if (block.type === "hr") {
      const h = BLOCK_GAP + 2;
      if (height + h > maxHeight) {
        truncated = true;
        break;
      }
      laid.push({ type: "hr", lines: [], height: h });
      height += h;
      continue;
    }
    const { lineHeight, indent } = blockMetrics(block.type);
    const lines = wrapText(
      block.text,
      LONG_IMAGE_CONTENT_WIDTH - indent,
      block.type,
      measure,
    );
    const kept: string[] = [];
    for (const line of lines) {
      const needed = lineHeight + (kept.length === 0 ? BLOCK_GAP : 0);
      if (height + needed > maxHeight) {
        truncated = true;
        break;
      }
      kept.push(line);
      height += lineHeight;
    }
    if (kept.length) {
      height += BLOCK_GAP;
      laid.push({
        type: block.type,
        level: block.level,
        lines: kept,
        height: kept.length * lineHeight + BLOCK_GAP,
      });
    }
    if (truncated) break;
  }
  if (truncated) {
    const tail = "……（全文见链接）";
    laid.push({
      type: "p",
      lines: [tail],
      height: BODY_LINE_HEIGHT + BLOCK_GAP,
    });
    height += BODY_LINE_HEIGHT + BLOCK_GAP;
  }
  // The last block's trailing gap is not part of the visual body.
  const total = laid.length ? height - BLOCK_GAP : 0;
  return { blocks: laid, height: total, truncated };
}

export interface CollageCell {
  x: number;
  y: number;
  w: number;
  h: number;
  index: number;
}

export interface CollageLayout {
  cells: CollageCell[];
  height: number;
  shown: number;
  overflow: number;
}

const COLLAGE_GAP = 12;

/**
 * Photo collage geometry (PRD 4.7): 1 large (by aspect, capped),
 * 2 side by side, 3 in a row, 4 as 2x2, 5-6 three columns/two rows,
 * 7-9 three columns/three rows; beyond 9 the ninth cell carries +N.
 * Coordinates are relative to the collage's top-left.
 */
export function collageLayout(
  total: number,
  firstAspect = 4 / 3,
  contentWidth = LONG_IMAGE_CONTENT_WIDTH,
): CollageLayout {
  const shown = Math.min(Math.max(total, 0), LONG_IMAGE_MAX_PHOTOS);
  const overflow = Math.max(total - LONG_IMAGE_MAX_PHOTOS, 0);
  if (shown === 0) return { cells: [], height: 0, shown, overflow };
  if (shown === 1) {
    const aspect = firstAspect > 0 ? firstAspect : 4 / 3;
    let w = contentWidth;
    let h = w / aspect;
    if (h > 1100) {
      h = 1100;
      w = Math.min(contentWidth, h * aspect);
    }
    if (h < 360) h = Math.min(360, contentWidth / Math.max(aspect, 0.2));
    return {
      cells: [{ x: (contentWidth - w) / 2, y: 0, w, h, index: 0 }],
      height: h,
      shown,
      overflow,
    };
  }
  const cols = shown === 2 ? 2 : shown === 4 ? 2 : 3;
  const rows = Math.ceil(shown / cols);
  const cell = (contentWidth - COLLAGE_GAP * (cols - 1)) / cols;
  const cells: CollageCell[] = [];
  for (let i = 0; i < shown; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    cells.push({
      x: col * (cell + COLLAGE_GAP),
      y: row * (cell + COLLAGE_GAP),
      w: cell,
      h: cell,
      index: i,
    });
  }
  return {
    cells,
    height: rows * cell + (rows - 1) * COLLAGE_GAP,
    shown,
    overflow,
  };
}

export const HEADER_HEIGHT = 150;
export const FOOTER_HEIGHT = 320;
export const SECTION_GAP = 44;

/** Total canvas height for header + body + collage + footer. */
export function longImageHeight(bodyHeight: number, collageHeight: number): number {
  const parts = [
    LONG_IMAGE_PADDING,
    HEADER_HEIGHT,
    bodyHeight > 0 ? SECTION_GAP + bodyHeight : 0,
    collageHeight > 0 ? SECTION_GAP + collageHeight : 0,
    SECTION_GAP,
    FOOTER_HEIGHT,
    LONG_IMAGE_PADDING,
  ];
  return Math.min(
    Math.ceil(parts.reduce((a, b) => a + b, 0)),
    LONG_IMAGE_MAX_HEIGHT,
  );
}

/** QR code payload: the post detail page on the current origin. */
export function detailUrl(origin: string, postId: string): string {
  return `${origin.replace(/\/$/, "")}/post/${encodeURIComponent(postId)}`;
}

export function longImageFilename(createdAt: number, postId: string): string {
  const d = new Date(createdAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  return `tiny-moments-${stamp}-${postId.slice(0, 8)}.png`;
}
