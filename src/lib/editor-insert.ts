/**
 * Markdown toolbar insertion for the mobile native-textarea editor
 * (2026-12-28 cursor fix). Pure functions over (value, selection) so the
 * selection math is unit-testable without a DOM; the client applies the
 * result and restores focus + selection, which is exactly what
 * CodeMirror on iOS Safari failed to do reliably.
 */
export interface InsertResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export type MarkdownAction =
  | "bold"
  | "italic"
  | "strikethrough"
  | "heading"
  | "quote"
  | "unordered-list"
  | "ordered-list"
  | "link"
  | "code"
  | "horizontal-rule";

function wrap(
  value: string,
  start: number,
  end: number,
  before: string,
  after: string,
  placeholder: string,
): InsertResult {
  const selected = value.slice(start, end) || placeholder;
  const next = value.slice(0, start) + before + selected + after + value.slice(end);
  const selStart = start + before.length;
  return { value: next, selectionStart: selStart, selectionEnd: selStart + selected.length };
}

/** Prefix every line touched by the selection (heading/quote/lists). */
function prefixLines(
  value: string,
  start: number,
  end: number,
  prefixFor: (index: number) => string,
): InsertResult {
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = value.indexOf("\n", end);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split("\n");
  const nextBlock = lines.map((line, i) => prefixFor(i) + line).join("\n");
  const next = value.slice(0, lineStart) + nextBlock + value.slice(lineEnd);
  return {
    value: next,
    selectionStart: start + prefixFor(0).length,
    selectionEnd: end + (nextBlock.length - block.length),
  };
}

export function applyMarkdownAction(
  action: MarkdownAction,
  value: string,
  start: number,
  end: number,
): InsertResult {
  const s = Math.max(0, Math.min(start, value.length));
  const e = Math.max(s, Math.min(end, value.length));
  switch (action) {
    case "bold":
      return wrap(value, s, e, "**", "**", "加粗文字");
    case "italic":
      return wrap(value, s, e, "*", "*", "斜体文字");
    case "strikethrough":
      return wrap(value, s, e, "~~", "~~", "删除线文字");
    case "code":
      return wrap(value, s, e, "`", "`", "代码");
    case "link": {
      const selected = value.slice(s, e) || "链接文字";
      const inserted = `[${selected}](https://)`;
      const urlStart = s + selected.length + 3;
      return {
        value: value.slice(0, s) + inserted + value.slice(e),
        selectionStart: urlStart,
        selectionEnd: urlStart + "https://".length,
      };
    }
    case "heading":
      return prefixLines(value, s, e, () => "## ");
    case "quote":
      return prefixLines(value, s, e, () => "> ");
    case "unordered-list":
      return prefixLines(value, s, e, () => "- ");
    case "ordered-list":
      return prefixLines(value, s, e, (i) => `${i + 1}. `);
    case "horizontal-rule": {
      const before = s > 0 && value[s - 1] !== "\n" ? "\n\n" : s > 0 ? "\n" : "";
      const inserted = `${before}---\n`;
      return {
        value: value.slice(0, s) + inserted + value.slice(e),
        selectionStart: s + inserted.length,
        selectionEnd: s + inserted.length,
      };
    }
  }
}
