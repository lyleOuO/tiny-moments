import { escapeHtml } from "./util";

/**
 * Restricted Markdown renderer (PRD section 6).
 *
 * Instead of parsing arbitrary HTML and sanitizing it afterwards, this
 * renderer only ever emits a fixed allowlist of tags/attributes that it
 * constructs itself. Raw HTML in the source is escaped as text, link
 * protocols are allowlisted, and no event attributes can be produced.
 * That makes XSS through Markdown structurally impossible and avoids a
 * DOM-dependent sanitizer in the Workers runtime.
 *
 * Supported: h1-h3, bold, italic, strikethrough, ordered/unordered lists,
 * blockquotes, inline code, code blocks, links, horizontal rules, tables,
 * and images that reference this site's own /media/:id route.
 */

const SAFE_PROTOCOLS = ["http:", "https:", "mailto:"];

export function isSafeUrl(raw: string): boolean {
  const url = raw.trim();
  if (!url || /[\s<>"'`\\]/.test(url)) return false;
  if (/[\u0000-\u001f\u007f]/.test(url)) return false;
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  if (url.startsWith("#")) return true;
  try {
    const parsed = new URL(url);
    return SAFE_PROTOCOLS.includes(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

function applyEmphasis(escaped: string): string {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
}

export function renderInline(source: string): string {
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    placeholders.push(html);
    return `\u0000${placeholders.length - 1}\u0000`;
  };

  let text = source;
  // Inline code first: contents are literal.
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    stash(`<code>${escapeHtml(code)}</code>`),
  );
  // Images: only this site's uploaded media may be embedded.
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) => {
    if (/^\/media\/[A-Za-z0-9-]+$/.test(url)) {
      return stash(
        `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy" />`,
      );
    }
    return stash(escapeHtml(alt));
  });
  // Links with allowlisted protocols; anything else degrades to plain text.
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, url: string) => {
    const inner = applyEmphasis(escapeHtml(label));
    if (!isSafeUrl(url)) return stash(inner);
    const external = /^https?:/i.test(url);
    const attrs = external ? ' target="_blank" rel="noopener noreferrer nofollow"' : "";
    return stash(`<a href="${escapeHtml(url)}"${attrs}>${inner}</a>`);
  });


  const rendered = applyEmphasis(escapeHtml(text));
  return rendered.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => placeholders[Number(index)] ?? "");
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes("-");
}

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block.
    const fence = line.match(/^```([A-Za-z0-9_-]*)\s*$/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++; // closing fence (or EOF)
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    // Headings h1-h3 only (PRD section 6).
    const heading = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule.
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // Blockquote.
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`);
      continue;
    }

    // Table (optional in PRD, supported in basic form).
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const head = header.map((cell) => `<th>${renderInline(cell)}</th>`).join("");
      const body = rows
        .map(
          (row) =>
            `<tr>${header.map((_h, idx) => `<td>${renderInline(row[idx] ?? "")}</td>`).join("")}</tr>`,
        )
        .join("");
      out.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      continue;
    }

    // Lists.
    const unordered = /^\s*[-*+]\s+/;
    const ordered = /^\s*\d+[.)]\s+/;
    if (unordered.test(line) || ordered.test(line)) {
      const isOrdered = ordered.test(line);
      const pattern = isOrdered ? ordered : unordered;
      const items: string[] = [];
      while (i < lines.length && pattern.test(lines[i])) {
        items.push(lines[i].replace(pattern, ""));
        i++;
      }
      const tag = isOrdered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</${tag}>`);
      continue;
    }

    // Paragraph: gather until a blank line or another block starts.
    const paragraph: string[] = [line.trim()];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (
        !next.trim() ||
        /^```/.test(next) ||
        /^#{1,3}\s+/.test(next) ||
        /^\s*>\s?/.test(next) ||
        unordered.test(next) ||
        ordered.test(next) ||
        /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(next)
      ) {
        break;
      }
      paragraph.push(next.trim());
      i++;
    }
    out.push(`<p>${paragraph.map((part) => renderInline(part)).join("<br />")}</p>`);
  }

  return out.join("\n");
}
