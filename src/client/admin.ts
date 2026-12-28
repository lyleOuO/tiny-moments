// Admin list actions: delete (daisyUI modal confirm), logout, site
// settings, and storage statistics refresh (PRD 10.8).
// No PhotoSwipe / EasyMDE on this page (PRD v1.1 12.2).
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options?.headers ?? {}) },
  });
  const body = (await res.json()) as {
    ok: boolean;
    data?: T;
    error?: { message: string };
  };
  if (!body.ok) throw new Error(body.error?.message ?? "请求失败");
  return body.data as T;
}

// ---- Delete with modal confirmation (PRD 5.2 / 5.6) ----
const dialog = document.getElementById("delete-dialog") as HTMLDialogElement | null;
const dialogText = document.getElementById("delete-dialog-text") as HTMLElement | null;
const dialogError = document.getElementById("delete-dialog-error") as HTMLElement | null;
const confirmButton = document.getElementById("delete-confirm") as HTMLButtonElement | null;
let pendingDeleteId: string | null = null;
let lastDeleteTrigger: HTMLButtonElement | null = null;

document.querySelectorAll<HTMLButtonElement>("[data-delete-post]").forEach((button) => {
  button.addEventListener("click", () => {
    pendingDeleteId = button.getAttribute("data-delete-post");
    lastDeleteTrigger = button;
    if (dialogText) {
      const label = button.getAttribute("data-post-label") ?? "";
      dialogText.textContent = label
        ? `「${label}」和它关联的图片都会一起删除，此操作不可恢复。`
        : "动态和它关联的图片都会一起删除，此操作不可恢复。";
    }
    if (dialogError) dialogError.hidden = true;
    if (dialog && typeof dialog.showModal === "function") {
      dialog.showModal();
    } else if (window.confirm("确定要删除这篇动态吗？图片也会一起删除，此操作不可恢复。")) {
      void performDelete();
    }
  });
});

async function performDelete(): Promise<void> {
  if (!pendingDeleteId || !confirmButton) return;
  confirmButton.disabled = true;
  confirmButton.textContent = "删除中…";
  try {
    await api(`/api/posts/${pendingDeleteId}`, { method: "DELETE" });
    window.location.reload();
  } catch (err) {
    if (dialogError) {
      dialogError.textContent = err instanceof Error ? err.message : "删除失败，请重试。";
      dialogError.hidden = false;
    }
    confirmButton.disabled = false;
    confirmButton.textContent = "确认删除";
  }
}

confirmButton?.addEventListener("click", () => void performDelete());
dialog?.addEventListener("close", () => {
  pendingDeleteId = null;
  lastDeleteTrigger?.focus({ preventScroll: true });
});

// ---- Logout ----
const logout = document.getElementById("logout") as HTMLButtonElement | null;
logout?.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    window.location.href = "/";
  } catch {
    window.location.href = "/login";
  }
});

// ---- Site settings ----
const settingsForm = document.getElementById("settings-form") as HTMLFormElement | null;
if (settingsForm) {
  const status = document.getElementById("settings-status") as HTMLElement;
  const nameInput = settingsForm.elements.namedItem("site_name") as HTMLInputElement;
  const descInput = settingsForm.elements.namedItem(
    "site_description",
  ) as HTMLTextAreaElement;
  settingsForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "保存中…";
    status.className = "min-h-6 text-base-content/60";
    try {
      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          site_name: nameInput.value,
          site_description: descInput.value,
        }),
      });
      status.textContent = "已保存，刷新页面即可看到新名称。";
      status.className = "min-h-6 text-success";
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "保存失败，请重试。";
      status.className = "min-h-6 text-error";
    }
  });
}

// ---- Storage statistics (server-rendered first, refreshed from the API) ----
interface StorageStats {
  post_count: number;
  image_count: number;
  thumb_bytes: number;
  display_bytes: number;
  legacy_bytes: number;
  total_bytes: number;
  pending_uploads: number;
  cleanup_tasks: number;
}

const fmtBytes = (n: number): string =>
  n >= 1024 * 1024 * 1024
    ? `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;

if (document.getElementById("stat-total")) {
  api<StorageStats>("/api/admin/storage-stats")
    .then((stats) => {
      const set = (id: string, value: string) => {
        const el = document.getElementById(id);
        if (el) el.textContent = value;
      };
      set("stat-posts", String(stats.post_count));
      set("stat-images", String(stats.image_count));
      set("stat-total", fmtBytes(stats.total_bytes));
      set("stat-thumb", fmtBytes(stats.thumb_bytes));
      set("stat-display", fmtBytes(stats.display_bytes));
      set("stat-legacy", fmtBytes(stats.legacy_bytes));
      set("stat-cleanup", String(stats.cleanup_tasks));
      set("stat-pending", String(stats.pending_uploads));
    })
    .catch(() => {
      // Server-rendered numbers remain visible if the refresh fails.
    });
}
