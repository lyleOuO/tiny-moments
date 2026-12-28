// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyEditorTab } from "../src/lib/editor-tabs";
import {
  collapsedHeightForLineRects,
  LOCATED_HIGHLIGHT_MS,
  scheduleLocatedClear,
} from "../src/lib/feed-layout";

const css = readFileSync("src/styles/app.css", "utf8");
const pages = readFileSync("src/routes/pages.tsx", "utf8");
const editorClient = readFileSync("src/client/editor.ts", "utf8");
const appClient = readFileSync("src/client/app.ts", "utf8");
const adminClient = readFileSync("src/client/admin.ts", "utf8");

function ruleBody(selector: string): string {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThan(-1);
  const open = css.indexOf("{", at);
  const close = css.indexOf("}", open);
  return css.slice(open, close);
}

describe("locate highlight is lightweight and fades (real-device fix 1)", () => {
  it("uses a 1px inset ring + faint wash, no outline/offset, 2.6s forwards", () => {
    // 2026-12-29 卡片式: the card variant tints its border + inset ring
    // and fades back to the plain card; the admin row keeps the wash.
    const body = ruleBody(".tm-post.is-located {");
    expect(body).toContain("inset 0 0 0 1px");
    expect(body).toContain("border-color:");
    expect(body).toContain(
      "animation: tm-located-card-fade 2.6s ease-out forwards",
    );
    expect(body).not.toContain("outline");
    expect(css).toContain("@keyframes tm-located-card-fade");
    expect(css).toContain("@keyframes tm-located-fade");
  });

  it("reduced motion: no animation, JS timer ends the static highlight", () => {
    const reduced = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    expect(reduced).toContain(".tm-post.is-located");
    expect(reduced).toContain("animation: none !important");
    expect(LOCATED_HIGHLIGHT_MS).toBe(2600);
    let scheduledMs = -1;
    let fire: () => void = () => {};
    const removed: string[] = [];
    scheduleLocatedClear(
      { classList: { remove: (n: string) => removed.push(n) } },
      (fn, ms) => {
        fire = fn;
        scheduledMs = ms;
      },
    );
    expect(scheduledMs).toBe(2600);
    expect(removed).toEqual([]);
    fire();
    expect(removed).toEqual(["is-located"]);
    // Both the feed and the admin list clear it.
    expect(appClient).toContain("scheduleLocatedClear(located)");
    expect(adminClient).toContain("scheduleLocatedClear(locatedRow)");
  });
});

describe("collapsed long post: whole lines, tight bottom (fix 2)", () => {
  it("no mask fade leaving residual half-text", () => {
    const body = ruleBody(".tm-post-body.is-collapsed {");
    expect(body).toContain("overflow: hidden");
    expect(body).not.toContain("mask-image");
    expect(css).not.toContain("mask-image");
  });

  it("clips exactly at the 6th line bottom despite paragraph margins", () => {
    // 8 lines, 27.2px line-height, a paragraph gap before line 4 and 7.
    const tops = [100, 127.2, 154.4, 190.4, 217.6, 244.8, 280.8, 308];
    const rects = tops.map((top) => ({
      top,
      bottom: top + 27.2,
      width: 300,
      height: 27.2,
    }));
    // 6th line bottom (272) relative to body top (100) = 172, which is
    // NOT the naive 1.7em*6=163.2 grid that would slice line 6.
    expect(collapsedHeightForLineRects(rects, 100)).toBe(172);
    // Exactly 6 lines: nothing to collapse.
    expect(collapsedHeightForLineRects(rects.slice(0, 6), 100)).toBeNull();
    // Same-line rects (mixed inline sizes) merge into one line.
    const merged = [
      ...rects,
      { top: 101, bottom: 130, width: 40, height: 29 },
    ];
    expect(collapsedHeightForLineRects(merged, 100)).toBe(172);
  });

  it("全文 button slack overlaps card padding instead of adding blank", () => {
    const body = ruleBody(".tm-post-more {");
    expect(body).toContain("min-height: var(--tm-touch-target)");
    expect(body).toContain("margin-bottom: -10px");
  });
});

describe("cover identity readable, avatar never overlaps text (fix 3)", () => {
  it("deep bottom scrim + strong text shadow", () => {
    const scrim = ruleBody(".tm-cover::after {");
    expect(scrim).toContain("rgb(0 0 0 / 0.68)");
    expect(scrim).toContain("height: 55%");
    expect(ruleBody(".tm-cover-name {")).toContain("rgb(0 0 0 / 0.65)");
    // desc below cover: near-black bold (2026-12-29), no shadow
    expect(ruleBody(".tm-cover-desc {\n    display: -webkit-box;")).toContain("color: var(--tm-text)");
    expect(ruleBody(".tm-cover-desc {\n    display: -webkit-box;")).toContain("font-weight: 700");
  });

  it("text column reserves avatar width + gap", () => {
    const body = ruleBody(".tm-cover-text {");
    expect(body).toContain(
      "max-width: calc(100% - var(--tm-avatar-size) - var(--tm-space-3))",
    );
    expect(body).toContain("min-width: 0");
    expect(ruleBody(".tm-avatar {")).toContain("flex: none");
  });
});

describe("editor order + preview + fixed publish bar (fix 4)", () => {
  it("form order: editor, images, date, private, publish", () => {
    const form = pages.slice(pages.indexOf('id="editor-form"'));
    const order = [
      'class="tm-write"',
      'id="photos"',
      'id="editor-date"',
      'id="editor-private"',
      'class="tm-publish-bar"',
    ].map((marker) => form.indexOf(marker));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Tabs live inside tm-write, tight above the panes.
    expect(form.indexOf('id="tab-preview"')).toBeLessThan(
      form.indexOf('id="write-edit-pane"'),
    );
  });

  it("preview tab actually un-hides the server-rendered [hidden] pane", () => {
    // Reproduce the server-rendered state: preview pane hidden=true.
    const pane = (hidden: boolean) => {
      const classes = new Set<string>();
      return {
        hidden: hidden as boolean | string,
        classes,
        classList: { remove: (n: string) => void classes.delete(n) },
      };
    };
    const edit = pane(false);
    const preview = pane(true);
    const tab = () => {
      const attrs = new Map<string, string>();
      const classes = new Set<string>();
      return {
        attrs,
        classes,
        setAttribute: (n: string, v: string) => void attrs.set(n, v),
        classList: {
          toggle: (n: string, force?: boolean) =>
            void (force ? classes.add(n) : classes.delete(n)),
        },
      };
    };
    const tabEdit = tab();
    const tabPreview = tab();
    applyEditorTab("preview", { edit, preview }, { edit: tabEdit, preview: tabPreview });
    expect(preview.hidden).toBe(false);
    expect(edit.hidden).toBe(true);
    expect(tabPreview.attrs.get("aria-selected")).toBe("true");
    applyEditorTab("edit", { edit, preview }, { edit: tabEdit, preview: tabPreview });
    expect(edit.hidden).toBe(false);
    expect(preview.hidden).toBe(true);
    // The client must use this helper, not class-only toggling.
    expect(editorClient).toContain("applyEditorTab(");
    expect(editorClient).not.toContain('classList.toggle("hidden"');
  });

  it("publish bar is fixed above the bottom nav, form reserves its height", () => {
    const body = ruleBody(".tm-publish-bar {");
    expect(body).toContain("position: fixed");
    expect(body).toContain("bottom: calc(56px + env(safe-area-inset-bottom))");
    expect(ruleBody("#editor-form {")).toContain("padding-bottom");
  });
});

describe("仅自己可见 row (fix 5)", () => {
  it("label nowrap + non-shrinking, hint wraps to its own line when narrow", () => {
    expect(pages).toContain('class="tm-private-row"');
    expect(pages).toContain('class="tm-private-label">仅自己可见</span>');
    expect(pages).toContain('class="tm-private-hint"');
    const label = ruleBody(".tm-private-label {");
    expect(label).toContain("white-space: nowrap");
    expect(label).toContain("flex: none");
    const hint = ruleBody(".tm-private-hint {");
    expect(hint).toContain("flex: 1 1 14rem");
    expect(ruleBody(".tm-private-row {")).toContain("flex-wrap: wrap");
  });
});
