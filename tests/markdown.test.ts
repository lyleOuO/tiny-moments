import { describe, expect, it } from "vitest";
import { isSafeUrl, renderMarkdown } from "../src/lib/markdown";

describe("renderMarkdown supported syntax", () => {
  it("renders headings, emphasis, lists, quote, code, hr, table", () => {
    const html = renderMarkdown(
      [
        "# 标题",
        "",
        "一段 **粗体**、*斜体*、~~删除线~~ 和 `code`。",
        "",
        "- 一",
        "- 二",
        "",
        "1. 第一",
        "2. 第二",
        "",
        "> 引用",
        "",
        "```",
        "const x = 1 < 2;",
        "```",
        "",
        "---",
        "",
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
      ].join("\n"),
    );
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>删除线</del>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<ul><li>一</li><li>二</li></ul>");
    expect(html).toContain("<ol><li>第一</li><li>第二</li></ol>");
    expect(html).toContain("<blockquote><p>引用</p></blockquote>");
    expect(html).toContain("const x = 1 &lt; 2;");
    expect(html).toContain("<hr />");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<td>2</td>");
  });

  it("renders safe links with noopener and own-media images", () => {
    const html = renderMarkdown("[链接](https://example.com) ![图](/media/abc-123)");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('<img src="/media/abc-123"');
  });
});

describe("renderMarkdown XSS resistance", () => {
  const payloads = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "[点我](javascript:alert(1))",
    "[点我](JaVaScRiPt:alert(1))",
    "[点我](data:text/html,<script>alert(1)</script>)",
    "![x](https://evil.example/x.png)",
    '<a href="https://example.com" onclick="alert(1)">x</a>',
    "**<svg onload=alert(1)>**",
    "`<script>alert(1)</script>`",
  ];

  it.each(payloads)("neutralizes %s", (payload) => {
    const html = renderMarkdown(payload);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<svg");
    // No event-handler attribute inside an actual (unescaped) tag.
    expect(html).not.toMatch(/<[^>]*\son(error|click|load)\s*=/i);
    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html).not.toContain("evil.example");
  });

  it("escapes raw HTML as visible text", () => {
    expect(renderMarkdown("<b>hi</b>")).toContain("&lt;b&gt;hi&lt;/b&gt;");
  });
});

describe("isSafeUrl", () => {
  it("allows http/https/mailto/relative, rejects dangerous schemes", () => {
    expect(isSafeUrl("https://example.com")).toBe(true);
    expect(isSafeUrl("mailto:a@example.com")).toBe(true);
    expect(isSafeUrl("/post/1")).toBe(true);
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeUrl("//evil.example")).toBe(false);
    expect(isSafeUrl('https://example.com/"onclick="x')).toBe(false);
  });
});
