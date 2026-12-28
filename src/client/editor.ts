/**
 * Admin writing desk (PRD v1.3 5.3 / 5.4 / 5.5, chapter 10).
 *
 * - EasyMDE with a slim text-labelled toolbar; its autosave and built-in
 *   image upload are OFF. Preview is rendered by the server
 *   (/api/preview, debounced, race-guarded) into the side pane / tab —
 *   unsanitized HTML is never injected. If EasyMDE fails to initialise
 *   the plain textarea remains fully usable.
 * - One image queue fed by album multi-select, camera, clipboard paste
 *   and drag-&-drop files; drag to reorder with up/down fallback.
 *   Each image is compressed (display+thumb WebP) and uploaded
 *   individually, at most 2 at a time, with its own idempotency key
 *   (generated when queued, reused on retry) and the display file's
 *   SHA-256 fingerprint. Media and publishing are separate: publishing
 *   only sends body, ordered media_ids, the optional backdated
 *   动态日期 and a publish
 *   idempotency key derived from the payload signature.
 * - Unpublished work is autosaved to localStorage (body / post date /
 *   ready media ids + order, 1s throttle, 7-day expiry, separate keys
 *   for new vs. edit) and offered for restore on return.
 */
import EasyMDE from "easymde";
import { applyEditorTab } from "../lib/editor-tabs";
import { editorCountLabel } from "../lib/enhancements";
import {
  applyMarkdownAction,
  type MarkdownAction,
} from "../lib/editor-insert";
import "easymde/dist/easymde.min.css";
import {
  checkBatchLimits,
  compressImage,
  describeOriginalRejected,
  formatBytes,
  MAX_BATCH_COMPRESSED_BYTES,
  MAX_BATCH_ORIGINAL_BYTES,
  MAX_IMAGES_PER_POST,
  type CompressedImage,
} from "./image-compress";
import { extractEmbeds } from "../lib/embeds";
import { cityFromReverseGeocode } from "../lib/post-meta";
import { enhanceEmbeds } from "./embeds";
import {
  clearDraft,
  draftHasContent,
  draftKey,
  loadDraft,
  saveDraft,
  type DraftData,
} from "./local-draft";

const MAX_CONCURRENT = 2;

// ------------------------------------------------------------------- types

interface InitialMedia {
  id: string;
  url?: string;
  display_size?: number;
  thumb_size?: number;
}
interface Initial {
  mode: "new" | "edit";
  post: {
    id: string;
    content: string;
    visibility?: string;
    pinned?: boolean;
    mood?: string | null;
    city?: string | null;
    created_at?: number;
    media: InitialMedia[];
  } | null;
}

type ItemKind = "existing" | "restored" | "new";
type ItemStatus = "queued" | "compressing" | "uploading" | "ready" | "error";

interface Item {
  /** Stable local id for drag/reorder/focus bookkeeping. */
  localId: string;
  kind: ItemKind;
  /** Server media id once ready (existing / restored / uploaded). */
  mediaId?: string;
  /** Upload idempotency key, generated when queued, reused on retry. */
  idempotencyKey?: string;
  file?: File;
  compressed?: CompressedImage;
  fingerprint?: string;
  name: string;
  previewUrl: string;
  objectUrl?: string;
  status: ItemStatus;
  progress: number;
  displaySize?: number;
  thumbSize?: number;
  pixels?: number;
  error?: string;
  warnings: string[];
  cancelled?: boolean;
  xhr?: XMLHttpRequest;
}

// --------------------------------------------------------------------- DOM

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

function parseInitial(): Initial {
  try {
    const raw = $("editor-initial")?.textContent;
    if (raw) {
      const parsed = JSON.parse(raw) as Initial;
      if (parsed && (parsed.mode === "new" || parsed.mode === "edit")) {
        return { mode: parsed.mode, post: parsed.post ?? null };
      }
    }
  } catch {
    // fall through to defaults
  }
  return { mode: "new", post: null };
}

const initial = parseInitial();
const isNew = initial.mode === "new" || !initial.post;
const postId = initial.post?.id ?? null;

const form = $<HTMLFormElement>("editor-form");
const dateInput = $<HTMLInputElement>("editor-date");
const privateInput = $<HTMLInputElement>("editor-private");
const pinnedInput = $<HTMLInputElement>("editor-pinned");
const cityInput = $<HTMLInputElement>("editor-city");
const locateButton = $<HTMLButtonElement>("editor-locate");
const cityStatus = $("editor-city-status");
const embedHint = $("embed-hint");
const moodButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-mood-option]"),
);
const dateClearButton = $<HTMLButtonElement>("editor-date-clear");
const contentInput = $<HTMLTextAreaElement>("content");
const editPane = $("write-edit-pane");
const previewPane = $("write-preview-pane");
const previewEl = $("write-preview");
const tabEdit = $<HTMLButtonElement>("tab-edit");
const tabPreview = $<HTMLButtonElement>("tab-preview");
const photosInput = $<HTMLInputElement>("photos");
const cameraInput = $<HTMLInputElement>("camera");
const photosLabel = $("photos-label");
const cameraLabel = $("camera-label");
const photoList = $<HTMLUListElement>("photo-list");
const photoCount = $("photo-count");
const errorBox = $("editor-error");
const publishSummary = $("publish-summary");
const editorCount = $("editor-count");
const publishButton = $<HTMLButtonElement>("publish");
const draftBanner = $("draft-banner");
const draftRestoreButton = $<HTMLButtonElement>("draft-restore");
const draftDiscardButton = $<HTMLButtonElement>("draft-discard");

// ------------------------------------------------------------------- state

let items: Item[] = (initial.post?.media ?? []).map((m) => ({
  localId: uuid(),
  kind: "existing" as const,
  mediaId: m.id,
  name: "已上传图片",
  previewUrl: m.url ?? `/media/${m.id}/thumb`,
  status: "ready" as const,
  progress: 100,
  displaySize: m.display_size,
  thumbSize: m.thumb_size,
  warnings: [],
}));
let submitting = false;
let finished = false;
let dirty = false;
let activeWorkers = 0;
let draggingLocalId: string | null = null;
let pendingDraft: DraftData | null = null;
let draftSavedAt: number | null = null;
let draftRestored = false;
let publishKey: { signature: string; key: string } | null = null;

function uuid(): string {
  try {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `tm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function showError(message: string): void {
  if (!errorBox) return;
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

// ------------------------------------------------------------------ editor

let editor: EasyMDE | null = null;

function getContent(): string {
  if (editor) return editor.value();
  return contentInput?.value ?? "";
}

function setContent(value: string): void {
  if (editor) editor.value(value);
  else if (contentInput) contentInput.value = value;
}

function updateEmbedHint(): void {
  if (!embedHint) return;
  const embeds = extractEmbeds(getContent());
  if (embeds.length === 0) {
    embedHint.hidden = true;
    embedHint.textContent = "";
    return;
  }
  const songs = embeds.filter((e) => e.type === "netease-song").length;
  const videos = embeds.filter((e) => e.type === "bilibili-video").length;
  const parts: string[] = [];
  if (songs) parts.push(`${songs} 张网易云歌曲卡片`);
  if (videos) parts.push(`${videos} 张哔哩哔哩视频卡片`);
  embedHint.textContent = `已识别 ${parts.join("、")}，发布后显示为卡片（点击才播放）；超出上限或歌单/番剧等链接会保持普通链接。`;
  embedHint.hidden = false;
}

function onContentChanged(): void {
  dirty = true;
  updateEmbedHint();
  schedulePreview();
  scheduleDraft();
  updatePublishState();
}

// Toolbar buttons need a non-empty className: EasyMDE builds the button
// class from it and an empty one crashed the editor previously.
const toolbar = [
  { name: "bold", action: EasyMDE.toggleBold, className: "tm-tool-btn", title: "加粗", text: "B" },
  { name: "italic", action: EasyMDE.toggleItalic, className: "tm-tool-btn", title: "斜体", text: "I" },
  { name: "strikethrough", action: EasyMDE.toggleStrikethrough, className: "tm-tool-btn", title: "删除线", text: "S" },
  "|",
  { name: "heading", action: EasyMDE.toggleHeadingSmaller, className: "tm-tool-btn", title: "标题", text: "标题" },
  { name: "quote", action: EasyMDE.toggleBlockquote, className: "tm-tool-btn", title: "引用", text: "引用" },
  { name: "unordered-list", action: EasyMDE.toggleUnorderedList, className: "tm-tool-btn", title: "无序列表", text: "• 列表" },
  { name: "ordered-list", action: EasyMDE.toggleOrderedList, className: "tm-tool-btn", title: "有序列表", text: "1. 列表" },
  "|",
  { name: "link", action: EasyMDE.drawLink, className: "tm-tool-btn", title: "链接", text: "链接" },
  { name: "code", action: EasyMDE.toggleCodeBlock, className: "tm-tool-btn", title: "代码", text: "代码" },
  { name: "horizontal-rule", action: EasyMDE.drawHorizontalRule, className: "tm-tool-btn", title: "分割线", text: "—" },
] as unknown as EasyMDE.Options["toolbar"];

/**
 * Mobile cursor fix (2026-12-28): CodeMirror (EasyMDE) on iOS Safari
 * does not reliably move the caret by tap / long-press drag — its
 * hidden input + simulated caret fight native touch selection. Touch
 * devices and narrow screens therefore use the plain textarea (native
 * caret, selection handles and keyboard) with our own Markdown toolbar
 * that inserts syntax around the selection and restores it. Desktop
 * keeps EasyMDE. Markdown input, edit/preview tabs, local draft and
 * publishing are identical in both modes.
 */
const useNativeEditor =
  typeof window !== "undefined" &&
  (window.matchMedia("(pointer: coarse)").matches ||
    window.matchMedia("(max-width: 899px)").matches);

if (contentInput && !useNativeEditor) {
  try {
    editor = new EasyMDE({
      element: contentInput,
      initialValue: initial.post?.content ?? contentInput.value,
      placeholder: "写点什么…支持 Markdown",
      toolbar,
      toolbarTips: false,
      status: false,
      spellChecker: false,
      nativeSpellcheck: false,
      autoDownloadFontAwesome: false,
      autosave: { enabled: false, uniqueId: "tiny-moments" },
      uploadImage: false,
      promptURLs: false,
      forceSync: true,
      minHeight: "12rem",
      autoRefresh: true,
      // No inputStyle override: forcing "textarea" disabled CodeMirror's
      // mobile native selection (2026-12-28 cursor bug root cause).
      previewClass: ["tm-markdown", "markdown"],
      shortcuts: { togglePreview: null, toggleSideBySide: null, toggleFullScreen: null },
      // Only reachable via keyboard if shortcuts change; still server-rendered.
      previewRender: (plainText, preview) => {
        void fetchPreviewHtml(plainText).then((html) => {
          preview.innerHTML = html;
        });
        return null;
      },
    });
    if (!editor.codemirror) throw new Error("EasyMDE init incomplete");
  } catch {
    editor = null;
    contentInput.hidden = false;
    contentInput.classList.remove("hidden");
  }
}
editor?.codemirror.on("change", onContentChanged);
contentInput?.addEventListener("input", () => {
  if (!editor) onContentChanged();
});

if (contentInput && useNativeEditor) {
  contentInput.hidden = false;
  contentInput.classList.add("tm-native-editor");
  contentInput.setAttribute("autocapitalize", "sentences");
  const tools: { action: MarkdownAction; label: string; title: string }[] = [
    { action: "bold", label: "B", title: "加粗" },
    { action: "italic", label: "I", title: "斜体" },
    { action: "strikethrough", label: "S", title: "删除线" },
    { action: "heading", label: "标题", title: "标题" },
    { action: "quote", label: "引用", title: "引用" },
    { action: "unordered-list", label: "• 列表", title: "无序列表" },
    { action: "ordered-list", label: "1. 列表", title: "有序列表" },
    { action: "link", label: "链接", title: "链接" },
    { action: "code", label: "代码", title: "代码" },
    { action: "horizontal-rule", label: "—", title: "分割线" },
  ];
  const bar = document.createElement("div");
  bar.className = "tm-native-toolbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Markdown 工具栏");
  for (const tool of tools) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tm-native-tool";
    button.textContent = tool.label;
    button.title = tool.title;
    button.setAttribute("aria-label", tool.title);
    // Keep the textarea selection: preventDefault on pointerdown stops
    // focus theft (and keyboard dismissal) before we read the range.
    button.addEventListener("pointerdown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      const start = contentInput.selectionStart ?? contentInput.value.length;
      const end = contentInput.selectionEnd ?? start;
      const result = applyMarkdownAction(tool.action, contentInput.value, start, end);
      contentInput.value = result.value;
      contentInput.focus({ preventScroll: true });
      contentInput.setSelectionRange(result.selectionStart, result.selectionEnd);
      onContentChanged();
    });
    bar.appendChild(button);
  }
  contentInput.parentNode?.insertBefore(bar, contentInput);
}
// Backdated 动态日期: edit mode prefills the post's current date in
// local time; new posts start empty (= publish now). The value is
// submitted as an ISO string with timezone offset.
function toLocalInputValue(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const initialDateValue =
  !isNew && initial.post?.created_at ? toLocalInputValue(initial.post.created_at) : "";
if (dateInput && initialDateValue && !dateInput.value) {
  dateInput.value = initialDateValue;
}
dateInput?.addEventListener("change", () => {
  dirty = true;
  scheduleDraft();
  updatePublishState();
});
privateInput?.addEventListener("change", () => {
  dirty = true;
  scheduleDraft();
  updatePublishState();
});
pinnedInput?.addEventListener("change", () => {
  dirty = true;
  scheduleDraft();
  updatePublishState();
});
// Mood/weather marker (21.13): single-select preset, tap again clears.
let selectedMood: string | null = initial.post?.mood ?? null;
function renderMoodSelection(): void {
  for (const button of moodButtons) {
    const active = button.dataset.moodOption === selectedMood;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}
for (const button of moodButtons) {
  button.addEventListener("click", () => {
    const value = button.dataset.moodOption ?? null;
    selectedMood = selectedMood === value ? null : value;
    renderMoodSelection();
    dirty = true;
    scheduleDraft();
    updatePublishState();
  });
}
renderMoodSelection();

cityInput?.addEventListener("input", () => {
  dirty = true;
  scheduleDraft();
  updatePublishState();
});

// City location (21.14): only on explicit click. Coordinates go from
// the browser straight to BigDataCloud's free client API (no key);
// our server never receives them and only the returned city name is
// filled in (editable/clearable, publish uses the visible value).
locateButton?.addEventListener("click", () => {
  const setStatus = (text: string) => {
    if (cityStatus) cityStatus.textContent = text;
  };
  if (!("geolocation" in navigator)) {
    setStatus("这个浏览器不支持定位，可以直接手填城市。");
    return;
  }
  locateButton.disabled = true;
  setStatus("正在定位…");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      fetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=zh`,
      )
        .then((res) => res.json() as Promise<unknown>)
        .then((data) => {
          const city = cityFromReverseGeocode(data);
          if (city && cityInput) {
            cityInput.value = city;
            dirty = true;
            scheduleDraft();
            updatePublishState();
            setStatus(`已填入「${city}」，可以改或清空。`);
          } else {
            setStatus("没识别出城市，可以直接手填。");
          }
        })
        .catch(() => setStatus("定位换取城市失败，可以直接手填，不影响发布。"))
        .finally(() => {
          locateButton.disabled = false;
        });
    },
    (error) => {
      locateButton.disabled = false;
      setStatus(
        error.code === error.PERMISSION_DENIED
          ? "定位被拒绝，可以直接手填城市，不影响发布。"
          : "定位超时或失败，可以直接手填城市，不影响发布。",
      );
    },
    { timeout: 10000, maximumAge: 0 },
  );
});

dateClearButton?.addEventListener("click", () => {
  if (!dateInput || !dateInput.value) return;
  dateInput.value = "";
  dirty = true;
  scheduleDraft();
  updatePublishState();
});

// ----------------------------------------------------------------- preview

let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewToken = 0;

async function fetchPreviewHtml(content: string): Promise<string> {
  const res = await fetch("/api/preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  });
  const body = (await res.json()) as {
    ok: boolean;
    data?: { html: string };
    html?: string;
  };
  const html = body.data?.html ?? body.html;
  if (!body.ok || html === undefined) throw new Error("预览失败");
  return html;
}

async function refreshPreview(): Promise<void> {
  if (!previewEl) return;
  const token = ++previewToken;
  const content = getContent();
  if (!content.trim()) {
    previewEl.innerHTML = "<p>（暂无正文）</p>";
    return;
  }
  try {
    const html = await fetchPreviewHtml(content);
    if (token !== previewToken) return; // a newer edit superseded this
    // Server-side allowlisted renderer output only (PRD 5.3/6).
    previewEl.innerHTML = html || "<p>（空）</p>";
    enhanceEmbeds(previewEl);
  } catch {
    if (token === previewToken) {
      previewEl.innerHTML = "<p>预览失败，请检查网络。</p>";
    }
  }
}

function schedulePreview(): void {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewTimer = null;
    void refreshPreview();
  }, 300);
}

// Mobile edit/preview tabs; on desktop CSS shows both panes regardless
// of [hidden] (PRD 5.3). applyEditorTab toggles the hidden PROPERTY:
// the preview pane is server-rendered with the hidden attribute, and
// toggling only a class left it display:none (selected tab, no preview).
function setTab(which: "edit" | "preview"): void {
  const showPreview = which === "preview";
  applyEditorTab(
    which,
    { edit: editPane, preview: previewPane },
    { edit: tabEdit, preview: tabPreview },
  );
  if (showPreview) {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = null;
    void refreshPreview();
  } else {
    editor?.codemirror.refresh();
  }
}
tabEdit?.addEventListener("click", () => setTab("edit"));
tabPreview?.addEventListener("click", () => setTab("preview"));

// ------------------------------------------------------------- local draft

const draftStorageKey = draftKey(isNew ? "new" : "edit", postId);
let draftTimer: ReturnType<typeof setTimeout> | null = null;

function readyMediaIds(): string[] {
  return items
    .filter((i) => i.status === "ready" && i.mediaId)
    .map((i) => i.mediaId as string);
}

function saveDraftNow(): void {
  const data = {
    content: getContent(),
    visibilityPrivate: privateInput?.checked === true,
    pinned: pinnedInput?.checked === true,
    mood: selectedMood,
    city: cityInput?.value.trim() || null,
    postDate: dateInput?.value || null,
    mediaIds: readyMediaIds(),
  };
  const empty =
    !data.content.trim() &&
    data.mediaIds.length === 0 &&
    !data.postDate &&
    !data.visibilityPrivate &&
    !data.pinned &&
    !data.mood &&
    !data.city;
  if (empty && isNew) {
    clearDraft(draftStorageKey);
    draftSavedAt = null;
    return;
  }
  if (saveDraft(draftStorageKey, data)) {
    draftSavedAt = Date.now();
  }
  updatePublishState();
}

function scheduleDraft(): void {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    saveDraftNow();
  }, 1000);
}

function draftDiffersFromInitial(draft: DraftData): boolean {
  const initialIds = (initial.post?.media ?? []).map((m) => m.id);
  return (
    (draft.visibilityPrivate === true) !==
      (initial.post?.visibility === "private") ||
    (draft.pinned === true) !== (initial.post?.pinned === true) ||
    (draft.mood ?? null) !== (initial.post?.mood ?? null) ||
    (draft.city ?? null) !== (initial.post?.city ?? null) ||
    (draft.postDate ?? "") !== initialDateValue ||
    draft.content !== (initial.post?.content ?? "") ||
    draft.mediaIds.length !== initialIds.length ||
    draft.mediaIds.some((id, i) => id !== initialIds[i])
  );
}

function checkForDraft(): void {
  const draft = loadDraft(draftStorageKey);
  if (!draft) return;
  const worthRestoring =
    draftDiffersFromInitial(draft) && (draftHasContent(draft) || !isNew);
  if (!worthRestoring) {
    if (!draftHasContent(draft) && isNew) clearDraft(draftStorageKey);
    return;
  }
  pendingDraft = draft;
  if (draftBanner) draftBanner.hidden = false;
}

draftRestoreButton?.addEventListener("click", () => {
  if (!pendingDraft) return;
  const draft = pendingDraft;
  pendingDraft = null;
  if (draftBanner) draftBanner.hidden = true;
  if (dateInput) dateInput.value = draft.postDate ?? "";
  if (privateInput) privateInput.checked = draft.visibilityPrivate === true;
  if (pinnedInput) pinnedInput.checked = draft.pinned === true;
  selectedMood = draft.mood ?? null;
  renderMoodSelection();
  if (cityInput) cityInput.value = draft.city ?? "";
  setContent(draft.content);
  // Restored media are already-uploaded ready items; removing one only
  // unreferences it locally (server cleanup handles the rest). Images
  // that never finished uploading cannot be restored — the banner text
  // says so, and the summary keeps the reminder visible.
  replaceItems(
    draft.mediaIds.map((id) => ({
      localId: uuid(),
      kind: "restored" as const,
      mediaId: id,
      name: "已上传图片",
      previewUrl: `/media/${id}/thumb`,
      status: "ready" as const,
      progress: 100,
      warnings: [],
    })),
    new Set(draft.mediaIds),
  );
  dirty = true;
  draftRestored = true;
  draftSavedAt = draft.savedAt;
  schedulePreview();
  render();
});

draftDiscardButton?.addEventListener("click", () => {
  pendingDraft = null;
  clearDraft(draftStorageKey);
  draftSavedAt = null;
  if (draftBanner) draftBanner.hidden = true;
  updatePublishState();
});

/** Swap the whole queue, cancelling in-flight work being replaced. */
function replaceItems(next: Item[], keepMediaIds: Set<string>): void {
  for (const item of items) {
    item.cancelled = true;
    item.xhr?.abort();
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    if (
      item.kind === "new" &&
      item.mediaId &&
      !keepMediaIds.has(item.mediaId)
    ) {
      void deleteMedia(item.mediaId);
    }
  }
  items = next;
}

// -------------------------------------------------------------- queue view

function statusText(item: Item): string {
  switch (item.status) {
    case "queued":
      return "等待处理…";
    case "compressing": {
      const parts: string[] = [];
      parts.push(
        item.displaySize !== undefined
          ? `display ✓ ${formatBytes(item.displaySize)}`
          : "display 编码中…",
      );
      parts.push(
        item.thumbSize !== undefined
          ? `thumb ✓ ${formatBytes(item.thumbSize)}`
          : "thumb 编码中…",
      );
      return `压缩中…（${parts.join(" · ")}）`;
    }
    case "uploading":
      return `上传中 ${Math.round(item.progress || 0)}%`;
    case "error":
      return `处理失败：${item.error || "请重试"}`;
    case "ready":
      if (item.kind === "existing") return "已保存";
      if (item.kind === "restored") return "已上传（暂存恢复）";
      return "已上传，发布后可见";
  }
}

function metaText(item: Item): string {
  const parts: string[] = [];
  if (item.file) parts.push(`原始 ${formatBytes(item.file.size)}`);
  if (item.displaySize !== undefined && item.thumbSize !== undefined) {
    parts.push(
      `压缩后 display ${formatBytes(item.displaySize)} + thumb ${formatBytes(item.thumbSize)} = ${formatBytes(item.displaySize + item.thumbSize)}`,
    );
  } else if (item.status === "ready") {
    parts.push("thumb · display 已就绪");
  }
  return parts.join(" · ");
}

function render(): void {
  if (photoCount) {
    photoCount.textContent = items.length
      ? `已选 ${items.length} / ${MAX_IMAGES_PER_POST} 张${items.length >= MAX_IMAGES_PER_POST ? "（已满）" : ""}，可拖拽或用 ↑ ↓ 调整顺序`
      : "未选择图片";
    photoCount.classList.toggle("is-full", items.length >= MAX_IMAGES_PER_POST);
  }
  if (photoList) {
    // Preserve focus across re-renders (upload progress re-renders often).
    const active = document.activeElement as HTMLElement | null;
    const activeAction =
      active && photoList.contains(active)
        ? {
            action: active.dataset.action,
            localId: active.dataset.localId,
          }
        : null;

    photoList.innerHTML = "";
    items.forEach((item, index) => {
      const li = document.createElement("li");
      li.className = "tm-queue-item";
      li.draggable = true;
      li.dataset.localId = item.localId;
      li.dataset.index = String(index);

      const img = document.createElement("img");
      img.className = "tm-queue-thumb";
      img.src = item.previewUrl;
      img.alt = `第 ${index + 1} 张图片预览`;
      li.appendChild(img);

      const main = document.createElement("div");
      main.className = "tm-queue-body";
      const name = document.createElement("div");
      name.className = "tm-queue-name";
      name.textContent = `${index + 1}. ${item.name}`;
      main.appendChild(name);

      const meta = metaText(item);
      if (meta) {
        const metaEl = document.createElement("div");
        metaEl.className = "tm-queue-meta";
        metaEl.textContent = meta;
        main.appendChild(metaEl);
      }

      if (item.status !== "ready") {
        const progress = document.createElement("progress");
        progress.className = "tm-queue-progress";
        progress.max = 100;
        if (item.status === "uploading") progress.value = item.progress || 0;
        else if (item.status === "queued") progress.value = 0;
        // compressing: no value attribute = indeterminate
        progress.setAttribute(
          "aria-label",
          `第 ${index + 1} 张图片处理进度`,
        );
        main.appendChild(progress);
      }

      const status = document.createElement("div");
      status.className =
        item.status === "error"
          ? "tm-queue-status is-error"
          : "tm-queue-status";
      status.textContent = statusText(item);
      main.appendChild(status);

      for (const warning of item.warnings) {
        const warn = document.createElement("div");
        warn.className = "tm-queue-warning";
        warn.textContent = warning;
        main.appendChild(warn);
      }
      li.appendChild(main);

      const actions = document.createElement("div");
      actions.className = "tm-queue-actions";
      const actionButton = (
        action: string,
        label: string,
        handler: () => void,
        disabled = false,
      ) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tm-queue-btn";
        button.dataset.action = action;
        button.dataset.localId = item.localId;
        button.textContent = label;
        button.disabled = disabled;
        button.addEventListener("click", handler);
        actions.appendChild(button);
      };
      actionButton("up", "↑ 上移", () => move(item.localId, -1), index === 0);
      actionButton(
        "down",
        "↓ 下移",
        () => move(item.localId, 1),
        index === items.length - 1,
      );
      if (item.status === "error") {
        actionButton("retry", "重试", () => retry(item));
      }
      actionButton("remove", "移除", () => remove(item.localId));
      li.appendChild(actions);

      // Drag to reorder (desktop); up/down buttons are the fallback.
      // The custom MIME type keeps this distinct from file drops.
      li.addEventListener("dragstart", (event) => {
        draggingLocalId = item.localId;
        event.dataTransfer?.setData(
          "application/x-tm-photo",
          item.localId,
        );
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        li.classList.add("is-dragging");
      });
      li.addEventListener("dragend", () => {
        draggingLocalId = null;
        li.classList.remove("is-dragging");
      });
      li.addEventListener("dragover", (event) => {
        if (!draggingLocalId || draggingLocalId === item.localId) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        li.classList.add("is-drop-target");
      });
      li.addEventListener("dragleave", () =>
        li.classList.remove("is-drop-target"),
      );
      li.addEventListener("drop", (event) => {
        if (!draggingLocalId) return;
        event.preventDefault();
        event.stopPropagation();
        li.classList.remove("is-drop-target");
        reorder(draggingLocalId, item.localId);
        draggingLocalId = null;
      });

      photoList.appendChild(li);
    });

    if (activeAction?.action && activeAction.localId) {
      photoList
        .querySelector<HTMLButtonElement>(
          `button[data-action="${activeAction.action}"][data-local-id="${activeAction.localId}"]`,
        )
        ?.focus({ preventScroll: true });
    }
  }
  updatePublishState();
}

function indexOfItem(localId: string): number {
  return items.findIndex((i) => i.localId === localId);
}

function move(localId: string, delta: number): void {
  const index = indexOfItem(localId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return;
  [items[index], items[target]] = [items[target], items[index]];
  dirty = true;
  render();
  scheduleDraft();
}

function reorder(fromLocalId: string, toLocalId: string): void {
  const from = indexOfItem(fromLocalId);
  const to = indexOfItem(toLocalId);
  if (from < 0 || to < 0 || from === to) return;
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  dirty = true;
  render();
  scheduleDraft();
}

async function deleteMedia(mediaId: string): Promise<void> {
  try {
    await fetch(`/api/media/${encodeURIComponent(mediaId)}`, {
      method: "DELETE",
    });
  } catch {
    // Unreferenced media is also reaped by server-side expiry cleanup.
  }
}

function remove(localId: string): void {
  const index = indexOfItem(localId);
  if (index < 0) return;
  const [item] = items.splice(index, 1);
  item.cancelled = true;
  item.xhr?.abort();
  if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
  // Newly uploaded media is deleted right away; existing / restored
  // media is only unreferenced here — the server cleans it up when the
  // post is saved (or by expiry), so no DELETE is sent for those.
  if (item.kind === "new" && item.mediaId) void deleteMedia(item.mediaId);
  dirty = true;
  render();
  scheduleDraft();
  pumpQueue();
}

function updatePublishState(): void {
  // 21.9: live字数/图片数, same口径 in EasyMDE + native textarea;
  // getContent() reads whichever editor is active, and every content
  // or queue change funnels through here (input, toolbar, draft
  // restore via render(), queue render()).
  if (editorCount) {
    editorCount.textContent = editorCountLabel(
      getContent(),
      items.length,
      MAX_IMAGES_PER_POST,
    );
    editorCount.classList.toggle("is-full", items.length >= MAX_IMAGES_PER_POST);
  }
  const ready = items.filter((i) => i.status === "ready").length;
  const busy = items.some(
    (i) =>
      i.status === "queued" ||
      i.status === "compressing" ||
      i.status === "uploading",
  );
  const failed = items.filter((i) => i.status === "error").length;

  if (publishButton) {
    publishButton.disabled = submitting || busy;
    publishButton.textContent = submitting
      ? isNew
        ? "发布中…"
        : "保存中…"
      : busy
        ? "图片处理中…"
        : isNew
          ? "发布"
          : "保存";
  }
  if (publishSummary) {
    const parts: string[] = [];
    if (items.length) parts.push(`图片 ${ready}/${items.length} ready`);
    if (failed) parts.push(`${failed} 张失败（重试或移除）`);
    else if (busy) parts.push("图片处理中");
    if (pendingDraft) parts.push("有上次暂存待恢复");
    else if (draftSavedAt) {
      const time = new Intl.DateTimeFormat("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(draftSavedAt));
      parts.push(
        draftRestored ? `已恢复本地暂存（${time}）` : `已暂存本机 ${time}`,
      );
    }
    publishSummary.textContent = parts.join(" · ");
  }
  const full = items.length >= MAX_IMAGES_PER_POST;
  if (photosInput) photosInput.disabled = full;
  if (cameraInput) cameraInput.disabled = full;
  for (const label of [photosLabel, cameraLabel]) {
    if (!label) continue;
    label.classList.toggle("is-disabled", full);
    label.classList.toggle("btn-disabled", full);
    label.setAttribute("aria-disabled", String(full));
  }
}

// ------------------------------------------------------- compress + upload

function pumpQueue(): void {
  while (activeWorkers < MAX_CONCURRENT) {
    const next = items.find(
      (i) => i.kind === "new" && i.status === "queued" && !i.cancelled,
    );
    if (!next) return;
    activeWorkers++;
    void processItem(next).finally(() => {
      activeWorkers--;
      pumpQueue();
    });
  }
}

async function sha256Hex(blob: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      await blob.arrayBuffer(),
    );
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return undefined;
  }
}

async function processItem(item: Item): Promise<void> {
  if (!item.file || item.cancelled) return;
  try {
    if (!item.compressed) {
      item.status = "compressing";
      item.progress = 0;
      item.displaySize = undefined;
      item.thumbSize = undefined;
      render();
      item.compressed = await compressImage(item.file, (stage, size) => {
        if (stage === "display") item.displaySize = size;
        else item.thumbSize = size;
        if (!item.cancelled) render();
      });
      item.warnings = item.compressed.warnings;
      item.displaySize = item.compressed.display.size;
      item.thumbSize = item.compressed.thumb.size;
      item.pixels =
        item.compressed.originalWidth * item.compressed.originalHeight;
      if (item.cancelled) return;
      // Preview from the generated thumb (also fixes HEIC previews).
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      item.objectUrl = URL.createObjectURL(item.compressed.thumb);
      item.previewUrl = item.objectUrl;
      render();
    }
    if (!item.fingerprint) {
      item.fingerprint = await sha256Hex(item.compressed.display);
    }
    await uploadCompressed(item);
    if (!item.cancelled) {
      render();
      scheduleDraft();
    }
  } catch (err) {
    if (item.cancelled) return;
    item.status = "error";
    item.error = err instanceof Error ? err.message : "处理失败，请重试。";
    render();
  }
}

interface UploadResult {
  id: string;
  status?: string;
  display_size?: number;
  thumb_size?: number;
}

function uploadCompressed(item: Item): Promise<void> {
  return new Promise((resolve, reject) => {
    const compressed = item.compressed;
    if (!compressed) {
      reject(new Error("图片尚未压缩完成。"));
      return;
    }
    item.status = "uploading";
    item.progress = 0;
    render();
    const xhr = new XMLHttpRequest();
    item.xhr = xhr;
    xhr.open("POST", "/api/upload");
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && !item.cancelled) {
        item.progress = (event.loaded / event.total) * 100;
        render();
      }
    });
    xhr.addEventListener("load", () => {
      let body: {
        ok: boolean;
        data?: UploadResult;
        error?: { message: string };
      } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // handled below
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.ok && body.data?.id) {
        item.mediaId = body.data.id;
        if (body.data.display_size !== undefined) {
          item.displaySize = body.data.display_size;
        }
        if (body.data.thumb_size !== undefined) {
          item.thumbSize = body.data.thumb_size;
        }
        item.status = "ready";
        item.progress = 100;
        // Removed while the upload was in flight: clean it up now.
        if (item.cancelled) void deleteMedia(body.data.id);
        resolve();
      } else {
        reject(new Error(body?.error?.message ?? "上传失败，请重试。"));
      }
    });
    xhr.addEventListener("error", () =>
      reject(new Error("网络中断，上传失败。")),
    );
    xhr.addEventListener("abort", () => resolve());
    const data = new FormData();
    data.append("display", compressed.display, "display.webp");
    data.append("thumb", compressed.thumb, "thumb.webp");
    data.append("width", String(compressed.width));
    data.append("height", String(compressed.height));
    data.append("thumb_width", String(compressed.thumbWidth));
    data.append("thumb_height", String(compressed.thumbHeight));
    data.append("format", "webp");
    // Same key on every retry: the server returns the same media id.
    data.append("idempotency_key", item.idempotencyKey ?? uuid());
    if (item.fingerprint) data.append("fingerprint", item.fingerprint);
    if (item.compressed?.placeholder) {
      data.append("placeholder", item.compressed.placeholder);
    }
    xhr.send(data);
  });
}

function retry(item: Item): void {
  item.status = "queued";
  item.error = undefined;
  item.progress = 0;
  render();
  pumpQueue();
}

// ------------------------------------------------------------ adding files

function addFiles(fileList: FileList | File[] | null): void {
  const files = Array.from(fileList ?? []);
  if (!files.length) return;
  showError("");
  const messages: string[] = [];
  const room = MAX_IMAGES_PER_POST - items.length;
  let candidates = files;
  if (files.length > room) {
    messages.push(
      `每篇最多 ${MAX_IMAGES_PER_POST} 张图片，已忽略超出的 ${files.length - Math.max(room, 0)} 张。`,
    );
    candidates = files.slice(0, Math.max(room, 0));
  }
  // Batch pre-check (PRD 10.3): originals already in the queue count
  // toward the 60 MB ceiling; an over-limit newcomer is skipped, the
  // ones already queued are unaffected.
  let originalTotal = items.reduce((sum, i) => sum + (i.file?.size ?? 0), 0);
  for (const file of candidates) {
    const rejected = describeOriginalRejected(file);
    if (rejected) {
      messages.push(rejected);
      continue;
    }
    if (originalTotal + file.size > MAX_BATCH_ORIGINAL_BYTES) {
      messages.push(
        `已达单次原始总大小上限 60 MB，未加入：${file.name}`,
      );
      continue;
    }
    originalTotal += file.size;
    const objectUrl = URL.createObjectURL(file);
    items.push({
      localId: uuid(),
      kind: "new",
      idempotencyKey: uuid(),
      file,
      name: file.name,
      previewUrl: objectUrl,
      objectUrl,
      status: "queued",
      progress: 0,
      warnings: [],
    });
    dirty = true;
  }
  if (messages.length) showError(messages.join(" "));
  render();
  scheduleDraft();
  pumpQueue();
}

photosInput?.addEventListener("change", () => {
  addFiles(photosInput.files);
  photosInput.value = ""; // allow re-selecting the same photo later
});
cameraInput?.addEventListener("change", () => {
  addFiles(cameraInput.files);
  cameraInput.value = "";
});

// Paste images anywhere on the desk; text paste is untouched (PRD 5.4).
document.addEventListener("paste", (event) => {
  const files = Array.from(event.clipboardData?.files ?? []).filter(
    (f) => f.type.startsWith("image/") || describeOriginalRejected(f) === null,
  );
  if (!files.length) return;
  event.preventDefault();
  addFiles(files);
});

// Drag files onto the form to add them; reorder drags (custom MIME
// type, no Files) are left to the list items.
if (form) {
  const hasFiles = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");
  form.addEventListener("dragover", (event) => {
    if (hasFiles(event)) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      form.classList.add("is-drop-active");
    } else if (draggingLocalId) {
      event.preventDefault();
    }
  });
  form.addEventListener("dragleave", (event) => {
    if (!form.contains(event.relatedTarget as Node | null)) {
      form.classList.remove("is-drop-active");
    }
  });
  form.addEventListener("drop", (event) => {
    form.classList.remove("is-drop-active");
    if (!hasFiles(event)) return;
    event.preventDefault();
    addFiles(event.dataTransfer?.files ?? null);
  });
}

// ----------------------------------------------------------------- publish

window.addEventListener("beforeunload", (event) => {
  if (!finished && dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

publishButton?.addEventListener("click", () => {
  // If the button is not a submit button, route through the form so the
  // same validation runs exactly once.
  if (publishButton.type === "button") form?.requestSubmit();
});

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting) return;
  showError("");

  // Publish pre-checks (PRD 5.5): content non-empty (pure-image and
  // pure-text both allowed), everything ready, no failures, in limits.
  const content = getContent();
  const busy = items.some(
    (i) =>
      i.status === "queued" ||
      i.status === "compressing" ||
      i.status === "uploading",
  );
  if (busy) {
    showError("还有图片正在压缩或上传，请等处理完成后再发布。");
    return;
  }
  if (items.some((i) => i.status === "error")) {
    showError("有图片处理失败，请重试成功或移除后再发布。");
    return;
  }
  if (!content.trim() && items.length === 0) {
    showError("正文和图片不能同时为空。");
    return;
  }
  const batch = checkBatchLimits(
    items.map((i) => ({
      size: i.file?.size ?? 0,
      pixels: i.pixels,
      compressedSize:
        i.displaySize !== undefined && i.thumbSize !== undefined
          ? i.displaySize + i.thumbSize
          : 0,
    })),
  );
  if (batch.compressedBytes > MAX_BATCH_COMPRESSED_BYTES) {
    showError(batch.message ?? "压缩后总大小超过上限，请移除部分图片。");
    return;
  }
  if (!batch.ok) {
    showError(batch.message ?? "图片超过单次上限，请减少图片。");
    return;
  }

  const dateValue = dateInput?.value ?? "";
  const postDate = dateValue ? new Date(dateValue) : null;
  if (postDate && Number.isNaN(postDate.getTime())) {
    showError("动态日期格式不正确。");
    return;
  }
  if (postDate && postDate.getTime() > Date.now() + 5 * 60 * 1000) {
    showError("动态日期不能晚于现在");
    return;
  }

  const mediaIds = readyMediaIds();
  if (mediaIds.length !== items.length) {
    showError("有图片尚未上传完成，请稍后再发布。");
    return;
  }

  const payload = {
    content,
    media_ids: mediaIds,
    post_date: postDate ? postDate.toISOString() : null,
    visibility: privateInput?.checked ? "private" : "public",
    pinned: pinnedInput?.checked === true,
    mood: selectedMood,
    city: cityInput?.value.trim() || null,
  };
  // Publish idempotency: same payload signature reuses the same key, so
  // a retry after a timeout cannot create a duplicate post.
  const signature = JSON.stringify(payload);
  if (!publishKey || publishKey.signature !== signature) {
    publishKey = { signature, key: uuid() };
  }

  submitting = true;
  updatePublishState();
  try {
    const res = await fetch(
      isNew ? "/api/posts" : `/api/posts/${encodeURIComponent(postId ?? "")}`,
      {
        method: isNew ? "POST" : "PUT",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": publishKey.key,
        },
        body: JSON.stringify({ ...payload, idempotency_key: publishKey.key }),
      },
    );
    const body = (await res.json()) as {
      ok: boolean;
      data?: { id?: string; post?: { id?: string } };
      error?: { message: string };
    };
    if (!body.ok) throw new Error(body.error?.message ?? "发布失败");
    finished = true;
    if (draftTimer) clearTimeout(draftTimer);
    clearDraft(draftStorageKey);
    const id = body.data?.id ?? body.data?.post?.id;
    // Publish-then-locate (PRD v1.5): new posts land on the homepage
    // at the post itself; edits return to the admin list at that row.
    window.location.href = id
      ? isNew
        ? `/?locate=${encodeURIComponent(id)}`
        : `/admin?locate=${encodeURIComponent(id)}`
      : "/admin";
  } catch (err) {
    // Keep editor contents and the local draft so retry just works.
    submitting = false;
    showError(
      `${err instanceof Error ? err.message : "发布失败"} 你的编辑内容已保留，可以直接重试。`,
    );
    updatePublishState();
  }
});

// --------------------------------------------------------------------- init

// Logout lives in the admin nav (AdminShell) on every admin page,
// including the writing desk (PRD v1.4 5.2).
document.getElementById("logout")?.addEventListener("click", async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    window.location.href = "/";
  } catch {
    window.location.href = "/login";
  }
});

updateEmbedHint();
checkForDraft();
setTab("edit");
render();
void refreshPreview();
