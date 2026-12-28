/**
 * Delete-with-undo UI (PRD v1.5 21.4), shared by the admin list
 * (admin.ts) and the admin detail page (app.ts) so both delete
 * entries behave identically: confirm dialog -> post hides at once
 * -> ~8s toast with 撤销 / 关闭 -> expiry or dismiss finalizes.
 * Multiple deletes stack independent toasts.
 */

interface DeleteResult {
  id: string;
  undo_until?: number;
  undo_window_ms?: number;
}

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

const CONFIRM_TEXT = "动态将立即隐藏，删除后约 8 秒内可以撤销。";

function toastHost(): HTMLElement {
  let host = document.getElementById("tm-delete-toasts");
  if (!host) {
    host = document.createElement("div");
    host.id = "tm-delete-toasts";
    host.className = "tm-delete-toasts";
    document.body.appendChild(host);
  }
  return host;
}

function showUndoToast(
  id: string,
  undoUntil: number,
  onRestored: () => void,
  onFinalized?: () => void,
): void {
  const host = toastHost();
  const toast = document.createElement("div");
  toast.className = "tm-delete-toast";
  toast.setAttribute("role", "status");
  const text = document.createElement("span");
  text.className = "tm-delete-toast-text";
  const undoButton = document.createElement("button");
  undoButton.type = "button";
  undoButton.className = "tm-delete-toast-undo";
  undoButton.textContent = "撤销";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "tm-delete-toast-close";
  closeButton.textContent = "关闭";
  closeButton.setAttribute("aria-label", "关闭撤销提示，删除生效");
  toast.appendChild(text);
  toast.appendChild(undoButton);
  toast.appendChild(closeButton);
  host.appendChild(toast);

  let settled = false;
  const tick = () => {
    const remain = Math.max(0, Math.ceil((undoUntil - Date.now()) / 1000));
    text.textContent = `动态已删除，${remain} 秒内可撤销`;
  };
  tick();
  const timer = window.setInterval(tick, 250);

  const finish = () => {
    if (settled) return;
    settled = true;
    window.clearInterval(timer);
    window.clearTimeout(expiry);
    toast.remove();
  };
  const finalize = () => {
    if (settled) return;
    finish();
    onFinalized?.();
    void api(`/api/posts/${encodeURIComponent(id)}/delete-finalize`, {
      method: "POST",
      body: "{}",
    }).catch(() => {
      // Maintenance finalizes expired windows too; nothing to surface.
    });
  };
  const expiry = window.setTimeout(
    finalize,
    Math.max(0, undoUntil - Date.now()),
  );

  undoButton.addEventListener("click", () => {
    if (settled) return;
    undoButton.disabled = true;
    undoButton.textContent = "恢复中…";
    void api(`/api/posts/${encodeURIComponent(id)}/restore`, {
      method: "POST",
      body: "{}",
    })
      .then(() => {
        finish();
        onRestored();
      })
      .catch((err) => {
        text.textContent =
          err instanceof Error ? err.message : "撤销失败，动态已删除。";
        undoButton.remove();
        window.setTimeout(finish, 2500);
      });
  });
  closeButton.addEventListener("click", finalize);
}

export function installDeleteUndo(): void {
  const dialog = document.getElementById(
    "delete-dialog",
  ) as HTMLDialogElement | null;
  const dialogText = document.getElementById("delete-dialog-text");
  const dialogError = document.getElementById("delete-dialog-error");
  const confirmButton = document.getElementById(
    "delete-confirm",
  ) as HTMLButtonElement | null;
  const cancelButton = document.getElementById("delete-cancel");
  let pendingId: string | null = null;
  let pendingTrigger: HTMLButtonElement | null = null;

  const performDelete = async (): Promise<void> => {
    if (!pendingId) return;
    const id = pendingId;
    const trigger = pendingTrigger;
    if (confirmButton) {
      confirmButton.disabled = true;
      confirmButton.textContent = "删除中…";
    }
    try {
      const result = await api<DeleteResult>(
        `/api/posts/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      dialog?.close();
      const redirect = trigger?.getAttribute("data-delete-redirect");
      // Admin list: drop the row in place so the toast (and further
      // deletes) stay usable; undo reloads at the restored row.
      const row = trigger?.closest("li");
      if (row) row.remove();
      const undoUntil =
        result.undo_until ?? Date.now() + (result.undo_window_ms ?? 8000);
      showUndoToast(
        id,
        undoUntil,
        () => {
          window.location.href = redirect
            ? `/post/${encodeURIComponent(id)}`
            : `/admin?locate=${encodeURIComponent(id)}`;
        },
        // Detail page: leave only when the delete becomes final
        // (expiry or dismiss); undo navigates back to the detail.
        redirect && !row
          ? () => {
              window.location.href = redirect;
            }
          : undefined,
      );
    } catch (err) {
      if (dialogError) {
        dialogError.textContent =
          err instanceof Error ? err.message : "删除失败，请重试。";
        dialogError.hidden = false;
      }
    } finally {
      if (confirmButton) {
        confirmButton.disabled = false;
        confirmButton.textContent = "确认删除";
      }
    }
  };

  document
    .querySelectorAll<HTMLButtonElement>("[data-delete-post]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        pendingId = button.getAttribute("data-delete-post");
        pendingTrigger = button;
        if (dialogText) {
          const label = button.getAttribute("data-post-label") ?? "";
          dialogText.textContent = label
            ? `「${label}」${CONFIRM_TEXT}`
            : CONFIRM_TEXT;
        }
        if (dialogError) dialogError.hidden = true;
        if (dialog && typeof dialog.showModal === "function") {
          dialog.showModal();
        } else if (window.confirm(`确定要删除这篇动态吗？${CONFIRM_TEXT}`)) {
          void performDelete();
        }
      });
    });

  confirmButton?.addEventListener("click", () => void performDelete());
  cancelButton?.addEventListener("click", () => dialog?.close());
  dialog?.addEventListener("close", () => {
    pendingTrigger?.focus({ preventScroll: true });
  });
}
