// Admin editor (PRD v1.1 5.3/5.4): EasyMDE Markdown editing + the existing
// upload queue. EasyMDE autosave and its own image upload are OFF; preview is
// rendered by the server (/api/preview) so no unsanitized HTML is injected.
// Album multi-select (no capture) + camera (capture) merge into one list.
import EasyMDE from "easymde";
import "easymde/dist/easymde.min.css";
import {
  compressImage,
  describeOriginalRejected,
  type CompressedImage,
} from "./image-compress";

const MAX_IMAGES = 12;
const MAX_CONCURRENT = 2;

interface InitialMedia {
  type: "existing";
  id: string;
  url: string;
}
interface Initial {
  mode: "new" | "edit";
  post: { id: string; title: string; content: string; media: InitialMedia[] } | null;
}
type ItemStatus = "queued" | "compressing" | "uploading" | "done" | "error";

interface Item {
  kind: "existing" | "new";
  id?: string;
  pendingId?: string;
  file?: File;
  compressed?: CompressedImage;
  name: string;
  previewUrl: string;
  objectUrl?: string;
  status: ItemStatus;
  progress: number;
  error?: string;
  warnings?: string[];
  cancelled?: boolean;
  xhr?: XMLHttpRequest;
}

const initial = JSON.parse(
  document.getElementById("editor-initial")?.textContent ?? '{"mode":"new","post":null}',
) as Initial;
const form = document.getElementById("editor-form") as HTMLFormElement;
const titleInput = form.elements.namedItem("title") as HTMLInputElement;
const contentInput = document.getElementById("content") as HTMLTextAreaElement;
const photosInput = document.getElementById("photos") as HTMLInputElement;
const cameraInput = document.getElementById("camera") as HTMLInputElement;
const photosLabel = document.getElementById("photos-label") as HTMLElement;
const cameraLabel = document.getElementById("camera-label") as HTMLElement;
const photoList = document.getElementById("photo-list") as HTMLUListElement;
const photoCount = document.getElementById("photo-count") as HTMLElement;
const errorBox = document.getElementById("editor-error") as HTMLElement;
const publishButton = document.getElementById("publish") as HTMLButtonElement;

let items: Item[] = (initial.post?.media ?? []).map((m) => ({
  kind: "existing",
  id: m.id,
  name: "已上传图片",
  previewUrl: m.url,
  status: "done",
  progress: 100,
}));
let submitting = false;
let finished = false;
let dirty = false;

// ---- EasyMDE (text-labelled toolbar: no FontAwesome CDN, PRD 7.2) ----
let previewToken = 0;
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
  "|",
  {
    name: "preview",
    action: EasyMDE.togglePreview,
    className: "no-disable",
    title: "预览",
    text: "预览",
    noDisable: true,
  },
] as unknown as EasyMDE.Options["toolbar"];

// If EasyMDE ever fails to initialise, fall back to the plain textarea so
// uploading and publishing are never blocked by the editor widget.
let editor: EasyMDE | null = null;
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
  inputStyle: "textarea",
  previewClass: "markdown",
  previewRender: (plainText, preview) => {
    const token = ++previewToken;
    preview.innerHTML = "<p>生成预览中…</p>";
    fetch("/api/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: plainText }),
    })
      .then((res) => res.json() as Promise<{ ok: boolean; data?: { html: string } }>)
      .then((body) => {
        if (token !== previewToken) return;
        // Server-side allowlisted renderer output only (PRD 5.3/6).
        preview.innerHTML = body.ok
          ? body.data?.html || "<p>（空）</p>"
          : "<p>预览失败</p>";
      })
      .catch(() => {
        if (token === previewToken) preview.innerHTML = "<p>预览失败，请检查网络。</p>";
      });
    return null; // async: we fill the preview element ourselves
  },
  });
} catch {
  editor = null;
  contentInput.hidden = false;
}
editor?.codemirror.on("change", () => {
  dirty = true;
});
contentInput.addEventListener("input", () => {
  dirty = true;
});
titleInput.addEventListener("input", () => {
  dirty = true;
});

// ---- Upload queue ----
function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function render(): void {
  photoCount.textContent = items.length
    ? `已选 ${items.length} / ${MAX_IMAGES} 张，可拖拽或用 ↑ ↓ 调整顺序`
    : "未选择图片";
  photoList.innerHTML = "";
  items.forEach((item, index) => {
    const li = document.createElement("li");
    li.className =
      "photo-item flex items-center gap-3 rounded-box border border-base-300 bg-base-100 p-2";
    li.draggable = true;
    li.dataset.index = String(index);

    const img = document.createElement("img");
    img.className = "h-16 w-16 flex-none rounded-lg object-cover";
    img.src = item.previewUrl;
    img.alt = `第 ${index + 1} 张图片预览`;
    li.appendChild(img);

    const main = document.createElement("div");
    main.className = "min-w-0 flex-1";
    const name = document.createElement("div");
    name.className = "truncate text-sm";
    name.textContent = `${index + 1}. ${item.name}`;
    main.appendChild(name);

    const progress = document.createElement("progress");
    progress.className = "progress progress-primary mt-1 w-full";
    progress.max = 100;
    progress.value = item.progress || 0;
    progress.setAttribute("aria-label", `第 ${index + 1} 张图片上传进度`);
    main.appendChild(progress);

    const status = document.createElement("div");
    status.className = `text-sm ${item.status === "error" ? "text-error" : "text-base-content/60"}`;
    const warningText = item.warnings?.length ? ` ${item.warnings.join(" ")}` : "";
    status.textContent =
      item.status === "queued"
        ? "等待处理…"
        : item.status === "compressing"
          ? "压缩中…"
          : item.status === "uploading"
            ? `上传中 ${Math.round(item.progress || 0)}%`
            : item.status === "error"
              ? `处理失败：${item.error || "请重试"}`
              : item.kind === "existing"
                ? "已保存"
                : `已上传，发布后可见${warningText}`;
    main.appendChild(status);
    li.appendChild(main);

    const actions = document.createElement("div");
    actions.className = "flex flex-none flex-col gap-1";
    const actionButton = (label: string, handler: () => void, disabled = false) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-ghost btn-sm min-h-11 px-2";
      button.textContent = label;
      button.disabled = disabled;
      button.addEventListener("click", handler);
      actions.appendChild(button);
    };
    actionButton("↑ 上移", () => move(index, -1), index === 0);
    actionButton("↓ 下移", () => move(index, 1), index === items.length - 1);
    if (item.status === "error") actionButton("重试", () => retry(item));
    actionButton("移除", () => remove(index));
    li.appendChild(actions);

    // Drag to reorder (desktop); up/down buttons remain the fallback.
    li.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData("text/plain", String(index));
      li.classList.add("is-dragging");
    });
    li.addEventListener("dragend", () => li.classList.remove("is-dragging"));
    li.addEventListener("dragover", (event) => {
      event.preventDefault();
      li.classList.add("is-drop-target");
    });
    li.addEventListener("dragleave", () => li.classList.remove("is-drop-target"));
    li.addEventListener("drop", (event) => {
      event.preventDefault();
      li.classList.remove("is-drop-target");
      const from = Number(event.dataTransfer?.getData("text/plain"));
      if (Number.isInteger(from) && from !== index) {
        const [moved] = items.splice(from, 1);
        items.splice(index, 0, moved);
        dirty = true;
        render();
      }
    });

    photoList.appendChild(li);
  });
  updatePublishState();
}

function move(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= items.length) return;
  [items[index], items[target]] = [items[target], items[index]];
  dirty = true;
  render();
}

function remove(index: number): void {
  const [item] = items.splice(index, 1);
  item.cancelled = true;
  item.xhr?.abort();
  if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
  dirty = true;
  render();
  pumpQueue();
}

function updatePublishState(): void {
  const busy = items.some(
    (i) => i.status === "queued" || i.status === "compressing" || i.status === "uploading",
  );
  publishButton.disabled = submitting || busy;
  publishButton.textContent = submitting
    ? "发布中…"
    : busy
      ? "图片处理中…"
      : initial.mode === "new"
        ? "发布"
        : "保存";
  const full = items.length >= MAX_IMAGES;
  photosInput.disabled = full;
  cameraInput.disabled = full;
  for (const label of [photosLabel, cameraLabel]) {
    label.classList.toggle("btn-disabled", full);
    label.setAttribute("aria-disabled", String(full));
  }
}

// ---- Compress + upload pipeline (PRD 10.2/10.5): at most 2 images are
// processed at once so 12 large photos do not exhaust phone memory. ----
let activeWorkers = 0;

function pumpQueue(): void {
  while (activeWorkers < MAX_CONCURRENT) {
    const next = items.find((i) => i.kind === "new" && i.status === "queued" && !i.cancelled);
    if (!next) return;
    activeWorkers++;
    void processItem(next).finally(() => {
      activeWorkers--;
      pumpQueue();
    });
  }
}

async function processItem(item: Item): Promise<void> {
  if (!item.file || item.cancelled) return;
  try {
    if (!item.compressed) {
      item.status = "compressing";
      item.progress = 0;
      render();
      item.compressed = await compressImage(item.file);
      item.warnings = item.compressed.warnings;
      if (item.cancelled) return;
      // Preview from the generated thumb (also fixes HEIC previews).
      if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
      item.objectUrl = URL.createObjectURL(item.compressed.thumb);
      item.previewUrl = item.objectUrl;
    }
    await uploadCompressed(item);
  } catch (err) {
    if (item.cancelled) return;
    item.status = "error";
    item.error = err instanceof Error ? err.message : "处理失败，请重试。";
    render();
  }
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
      let body: { ok: boolean; data?: { id: string }; error?: { message: string } } | null =
        null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* handled below */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.ok && body.data) {
        item.status = "done";
        item.progress = 100;
        item.pendingId = body.data.id;
        render();
        resolve();
      } else {
        reject(new Error(body?.error?.message ?? "上传失败，请重试。"));
      }
    });
    xhr.addEventListener("error", () => reject(new Error("网络中断，上传失败。")));
    xhr.addEventListener("abort", () => resolve());
    const ext = compressed.format === "webp" ? "webp" : "jpg";
    const data = new FormData();
    data.append("display", compressed.display, `display.${ext}`);
    data.append("thumb", compressed.thumb, `thumb.${ext}`);
    data.append("width", String(compressed.width));
    data.append("height", String(compressed.height));
    data.append("thumb_width", String(compressed.thumbWidth));
    data.append("thumb_height", String(compressed.thumbHeight));
    data.append("format", compressed.format);
    xhr.send(data);
  });
}

function retry(item: Item): void {
  item.status = "queued";
  item.error = "";
  item.progress = 0;
  render();
  pumpQueue();
}

function addFiles(fileList: FileList | null): void {
  showError("");
  let files = Array.from(fileList ?? []);
  const room = MAX_IMAGES - items.length;
  const messages: string[] = [];
  if (files.length > room) {
    messages.push(
      `每篇最多 ${MAX_IMAGES} 张图片，已忽略超出的 ${files.length - Math.max(room, 0)} 张。`,
    );
    files = files.slice(0, Math.max(room, 0));
  }
  for (const file of files) {
    const rejected = describeOriginalRejected(file);
    if (rejected) {
      messages.push(rejected);
      continue;
    }
    const objectUrl = URL.createObjectURL(file);
    items.push({
      kind: "new",
      file,
      name: file.name,
      previewUrl: objectUrl,
      objectUrl,
      status: "queued",
      progress: 0,
    });
    dirty = true;
  }
  if (messages.length) showError(messages.join(" "));
  render();
  pumpQueue();
}

photosInput.addEventListener("change", () => {
  addFiles(photosInput.files);
  photosInput.value = ""; // allow re-selecting the same photo later
});
cameraInput.addEventListener("change", () => {
  addFiles(cameraInput.files);
  cameraInput.value = "";
});

window.addEventListener("beforeunload", (event) => {
  if (!finished && (dirty || items.some((i) => i.kind === "new"))) {
    event.preventDefault();
    event.returnValue = "";
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting) return;
  showError("");
  if (
    items.some(
      (i) => i.status === "queued" || i.status === "compressing" || i.status === "uploading",
    )
  ) {
    showError("还有图片正在压缩或上传，请等处理完成后再发布。");
    return;
  }
  if (items.some((i) => i.status === "error")) {
    showError("有图片处理失败，请重试成功或移除后再发布。");
    return;
  }
  const content = editor ? editor.value() : contentInput.value;
  if (!content.trim() && items.length === 0) {
    showError("正文和图片不能同时为空。");
    return;
  }
  submitting = true;
  updatePublishState();
  const payload = {
    title: titleInput.value.trim() || null,
    content,
    media: items.map((item) =>
      item.kind === "existing"
        ? { type: "existing", id: item.id }
        : { type: "pending", id: item.pendingId },
    ),
  };
  const isNew = initial.mode === "new";
  try {
    const res = await fetch(isNew ? "/api/posts" : `/api/posts/${initial.post?.id}`, {
      method: isNew ? "POST" : "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as {
      ok: boolean;
      data?: { id: string };
      error?: { message: string };
    };
    if (!body.ok || !body.data) throw new Error(body.error?.message ?? "发布失败");
    finished = true;
    window.location.href = `/post/${body.data.id}`;
  } catch (err) {
    // Keep the editor contents intact so the admin can retry (PRD 5.4/5.5).
    submitting = false;
    showError(
      `${err instanceof Error ? err.message : "发布失败"} 你的编辑内容已保留，可以直接重试。`,
    );
    updatePublishState();
  }
});

render();
