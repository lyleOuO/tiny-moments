// Admin editor (PRD v1.1 5.3/5.4): EasyMDE Markdown editing + the existing
// upload queue. EasyMDE autosave and its own image upload are OFF; preview is
// rendered by the server (/api/preview) so no unsanitized HTML is injected.
// Album multi-select (no capture) + camera (capture) merge into one list.
import EasyMDE from "easymde";
import "easymde/dist/easymde.min.css";

const MAX_IMAGES = 12;
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ALLOWED_EXTS = ["jpg", "jpeg", "png", "webp"];

interface InitialMedia {
  type: "existing";
  id: string;
  url: string;
}
interface Initial {
  mode: "new" | "edit";
  post: { id: string; title: string; content: string; media: InitialMedia[] } | null;
}
interface Item {
  kind: "existing" | "new";
  id?: string;
  pendingId?: string;
  file?: File;
  name: string;
  previewUrl: string;
  objectUrl?: string;
  status: "uploading" | "done" | "error";
  progress: number;
  error?: string;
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
    status.textContent =
      item.status === "uploading"
        ? `上传中 ${Math.round(item.progress || 0)}%`
        : item.status === "error"
          ? `上传失败：${item.error || "请重试"}`
          : item.kind === "existing"
            ? "已保存"
            : "已上传，发布后可见";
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
    if (item.status === "error") actionButton("重试", () => upload(item));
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
  if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
  dirty = true;
  render();
}

function updatePublishState(): void {
  const uploading = items.some((i) => i.status === "uploading");
  publishButton.disabled = submitting || uploading;
  publishButton.textContent = submitting
    ? "发布中…"
    : uploading
      ? "图片上传中…"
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

function upload(item: Item): void {
  if (!item.file) return;
  item.status = "uploading";
  item.progress = 0;
  item.error = "";
  render();
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  xhr.upload.addEventListener("progress", (event) => {
    if (event.lengthComputable) {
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
    } else {
      item.status = "error";
      item.error = body?.error?.message ?? "网络错误";
    }
    render();
  });
  xhr.addEventListener("error", () => {
    item.status = "error";
    item.error = "网络中断";
    render();
  });
  const data = new FormData();
  data.append("file", item.file);
  xhr.send(data);
}

function describeRejected(file: File): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (file.type === "image/heic" || file.type === "image/heif" || ext === "heic" || ext === "heif") {
    return `「${file.name}」是 HEIC/HEIF 格式，暂不支持。请在相册中将它转换为 JPG 后再上传。`;
  }
  const typeOk =
    ALLOWED_TYPES.includes(file.type) ||
    ((file.type === "" || file.type === "application/octet-stream") &&
      ALLOWED_EXTS.includes(ext));
  if (!typeOk) return `只支持 JPG、PNG、WebP 图片，已跳过：${file.name}`;
  if (file.size > MAX_BYTES) return `单张图片不能超过 10 MB，已跳过：${file.name}`;
  return null;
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
    const rejected = describeRejected(file);
    if (rejected) {
      messages.push(rejected);
      continue;
    }
    const objectUrl = URL.createObjectURL(file);
    const item: Item = {
      kind: "new",
      file,
      name: file.name,
      previewUrl: objectUrl,
      objectUrl,
      status: "uploading",
      progress: 0,
    };
    items.push(item);
    dirty = true;
    upload(item);
  }
  if (messages.length) showError(messages.join(" "));
  render();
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
  if (items.some((i) => i.status === "uploading")) {
    showError("还有图片正在上传，请等上传完成后再发布。");
    return;
  }
  if (items.some((i) => i.status === "error")) {
    showError("有图片上传失败，请重试成功或移除后再发布。");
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
