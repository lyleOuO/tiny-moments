/**
 * Edit / preview tab switching for the writing desk (mobile one pane at
 * a time; desktop CSS shows both panes regardless).
 *
 * The preview pane is server-rendered with the `hidden` ATTRIBUTE, so
 * switching must toggle the `hidden` property itself — toggling only a
 * `hidden` class leaves `[hidden] { display: none }` in force and the
 * preview stays invisible even though its tab looks selected (the
 * 2026-12-28 real-device bug). The class is cleared too so no stale
 * utility class can re-hide a pane.
 */
export interface TabPaneLike {
  // boolean in browsers; the Workers DOM types widen it to string too.
  hidden: boolean | string;
  classList: { remove(name: string): void };
}

export interface TabButtonLike {
  setAttribute(name: string, value: string): void;
  classList: { toggle(name: string, force?: boolean): void };
}

export function applyEditorTab(
  which: "edit" | "preview",
  panes: { edit: TabPaneLike | null; preview: TabPaneLike | null },
  tabs: { edit: TabButtonLike | null; preview: TabButtonLike | null },
): void {
  const showPreview = which === "preview";
  if (panes.edit) {
    panes.edit.hidden = showPreview;
    panes.edit.classList.remove("hidden");
  }
  if (panes.preview) {
    panes.preview.hidden = !showPreview;
    panes.preview.classList.remove("hidden");
  }
  tabs.edit?.setAttribute("aria-selected", String(!showPreview));
  tabs.preview?.setAttribute("aria-selected", String(showPreview));
  tabs.edit?.classList.toggle("is-active", !showPreview);
  tabs.preview?.classList.toggle("is-active", showPreview);
}
