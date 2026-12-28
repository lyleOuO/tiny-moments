/**
 * Admin home actions (PRD v1.3 5.2 / 5.6 / 8.4 / 10.8): delete with
 * modal confirmation (post hides immediately, images are cleaned up
 * asynchronously), logout, site settings (name / description / cover /
 * avatar) and storage statistics refresh.
 * No PhotoSwipe / EasyMDE on this page.
 */
import {
  appearanceVars,
  normalizeAppearance,
  normalizeHexColor,
  type AppearanceSettings,
} from "../lib/appearance";
import { scheduleLocatedClear } from "../lib/feed-layout";
import { installDeleteUndo } from "./delete-undo";
import { compressSiteAsset, formatBytes } from "./image-compress";

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const isFormData =
    typeof FormData !== "undefined" && options?.body instanceof FormData;
  const res = await fetch(path, {
    ...options,
    headers: isFormData
      ? { ...(options?.headers ?? {}) }
      : { "content-type": "application/json", ...(options?.headers ?? {}) },
  });
  const body = (await res.json()) as {
    ok: boolean;
    data?: T;
    error?: { message: string };
  };
  if (!body.ok) throw new Error(body.error?.message ?? "请求失败");
  return body.data as T;
}

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

// ---- Delete with undo toast (21.4, shared with detail page) ----
installDeleteUndo();

// ---- Pin / unpin (2026-12-29) ----
// Toggles in place; the homepage pinned section picks it up on next load.
document
  .querySelectorAll<HTMLButtonElement>("[data-pin-post]")
  .forEach((button) => {
    button.addEventListener("click", async () => {
      const id = button.getAttribute("data-pin-post");
      if (!id || button.disabled) return;
      const nextPinned = button.getAttribute("data-pinned") !== "1";
      button.disabled = true;
      try {
        await api(`/api/posts/${encodeURIComponent(id)}/pin`, {
          method: "POST",
          body: JSON.stringify({ pinned: nextPinned }),
        });
        button.setAttribute("data-pinned", nextPinned ? "1" : "0");
        button.setAttribute("aria-pressed", nextPinned ? "true" : "false");
        button.textContent = nextPinned ? "取消置顶" : "置顶";
        const row = button.closest("li");
        const meta = row?.querySelector("span");
        if (meta) {
          meta.textContent = nextPinned
            ? `${meta.textContent ?? ""} · 置顶`
            : (meta.textContent ?? "").replace(/ · 置顶$/, "");
        }
      } catch (err) {
        window.alert(err instanceof Error ? err.message : "置顶操作失败，请重试。");
      } finally {
        button.disabled = false;
      }
    });
  });

// ---- Logout ----
const logout = $<HTMLButtonElement>("logout");
logout?.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    window.location.href = "/";
  } catch {
    window.location.href = "/login";
  }
});

// ---- Site settings: name / description ----
interface SiteSettings {
  site_name?: string;
  site_description?: string;
  cover_url?: string | null;
  avatar_url?: string | null;
  [key: string]: unknown;
}

const settingsForm = $<HTMLFormElement>("settings-form");
if (settingsForm) {
  const status = $("settings-status");
  const nameInput = settingsForm.elements.namedItem(
    "site_name",
  ) as HTMLInputElement | null;
  const descInput = settingsForm.elements.namedItem(
    "site_description",
  ) as HTMLTextAreaElement | null;
  settingsForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (status) {
      status.textContent = "保存中…";
      status.className = "tm-settings-status is-pending";
    }
    try {
      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          site_name: nameInput?.value ?? "",
          site_description: descInput?.value ?? "",
        }),
      });
      if (status) {
        status.textContent = "已保存，刷新页面即可看到新名称。";
        status.className = "tm-settings-status is-success";
      }
    } catch (err) {
      if (status) {
        status.textContent =
          err instanceof Error ? err.message : "保存失败，请重试。";
        status.className = "tm-settings-status is-error";
      }
    }
  });
}

// ---- Appearance: primary colour with live preview ----
// Picking a colour applies the same CSS variables the server injects
// (shared appearanceVars derivation, current colour scheme) to this
// page, so the preview card and primary-coloured controls update
// instantly; 保存外观 persists via PUT /api/settings/appearance (the
// existing admin-session + CSRF pattern). 恢复默认 resets the input,
// previews, and saves in one click.
const appearanceForm = $<HTMLFormElement>("appearance-form");
if (appearanceForm) {
  const status = $("appearance-status");
  const colorInput = $<HTMLInputElement>("appearance-primary-color");
  const textInput = $<HTMLInputElement>("appearance-primary-text");
  const swatches = Array.from(
    appearanceForm.querySelectorAll<HTMLButtonElement>("[data-primary-preset]"),
  );

  const readAppearance = (): AppearanceSettings =>
    normalizeAppearance({ primary: textInput?.value });

  const applyPreview = () => {
    const appearance = readAppearance();
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const vars = appearanceVars(appearance)[dark ? "dark" : "light"];
    const root = document.documentElement.style;
    root.setProperty("--tm-primary", vars.primary);
    root.setProperty("--tm-primary-hover", vars.primaryHover);
    root.setProperty("--tm-primary-soft", vars.primarySoft);
    root.setProperty("--tm-primary-text", vars.primaryText);
    root.setProperty("--tm-secondary", vars.secondary);
    root.setProperty("--tm-accent", vars.accent);
    swatches.forEach((swatch) => {
      const active = swatch.dataset.primaryPreset === appearance.primary;
      swatch.classList.toggle("is-active", active);
      swatch.setAttribute("aria-pressed", active ? "true" : "false");
    });
  };

  const setPrimary = (value: string) => {
    if (textInput) textInput.value = value;
    if (colorInput && normalizeHexColor(value)) colorInput.value = value;
    applyPreview();
  };

  colorInput?.addEventListener("input", () => setPrimary(colorInput.value));
  textInput?.addEventListener("input", () => {
    if (normalizeHexColor(textInput.value)) setPrimary(textInput.value.trim());
  });
  swatches.forEach((swatch) =>
    swatch.addEventListener("click", () => {
      const value = swatch.dataset.primaryPreset;
      if (value) setPrimary(value);
    }),
  );

  const saveAppearance = async (doneText: string) => {
    if (status) {
      status.textContent = "保存中…";
      status.className = "tm-settings-status is-pending";
    }
    try {
      await api("/api/settings/appearance", {
        method: "PUT",
        body: JSON.stringify(readAppearance()),
      });
      if (status) {
        status.textContent = doneText;
        status.className = "tm-settings-status is-success";
      }
    } catch (err) {
      if (status) {
        status.textContent =
          err instanceof Error ? err.message : "保存失败，请重试。";
        status.className = "tm-settings-status is-error";
      }
    }
  };

  appearanceForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveAppearance("外观已保存，全站生效。");
  });

  $("appearance-reset")?.addEventListener("click", () => {
    const d = appearanceForm.dataset;
    setPrimary(d.defaultPrimary ?? "#2f27ce");
    void saveAppearance("已恢复默认外观。");
  });
}

// ---- Site settings: cover / avatar (PRD 8.4 / 10.3) ----
// Compressed in the browser through the same WebP pipeline (cover
// <=1600px / <=300 KB, avatar square <=512px / <=30 KB), then uploaded
// as multipart. Removing sends DELETE to the same endpoint.
const assetStatus = $("site-asset-status");

function setAssetStatus(message: string, state?: "pending" | "success" | "error"): void {
  if (!assetStatus) return;
  assetStatus.textContent = message;
  assetStatus.className = state
    ? `tm-site-asset-status is-${state}`
    : "tm-site-asset-status";
}

function wireSiteAsset(kind: "cover" | "avatar"): void {
  const label = kind === "cover" ? "封面" : "头像";
  const fileInput = $<HTMLInputElement>(`${kind}-file`);
  const removeButton = $<HTMLButtonElement>(`${kind}-remove`);
  const preview = $<HTMLImageElement>(`${kind}-preview`);
  const endpoint = `/api/settings/${kind}`;
  let busy = false;

  const setBusy = (value: boolean) => {
    busy = value;
    if (fileInput) fileInput.disabled = value;
    if (removeButton) removeButton.disabled = value;
  };

  const applySettings = (settings: SiteSettings | undefined) => {
    const url = settings?.[`${kind}_url`];
    if (preview && typeof url === "string" && url) {
      preview.src = url;
      preview.hidden = false;
    } else if (preview && url === null) {
      preview.removeAttribute("src");
      preview.hidden = true;
    }
  };

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = ""; // allow re-selecting the same file later
    if (!file || busy) return;
    setBusy(true);
    setAssetStatus(`${label}压缩中…`, "pending");
    try {
      const asset = await compressSiteAsset(file, kind);
      setAssetStatus(
        `${label}上传中…（${asset.width}×${asset.height}，${formatBytes(asset.blob.size)}）`,
        "pending",
      );
      const data = new FormData();
      data.append("file", asset.blob, `${kind}.webp`);
      data.append("width", String(asset.width));
      data.append("height", String(asset.height));
      const settings = await api<SiteSettings>(endpoint, {
        method: "POST",
        body: data,
      });
      applySettings(settings);
      if (preview && !preview.getAttribute("src")) {
        // Server did not echo a URL: show the just-uploaded image.
        preview.src = URL.createObjectURL(asset.blob);
        preview.hidden = false;
      }
      setAssetStatus(`${label}已更新（${formatBytes(asset.blob.size)}）。`, "success");
      void refreshStats();
    } catch (err) {
      setAssetStatus(
        err instanceof Error ? err.message : `${label}更新失败，请重试。`,
        "error",
      );
    } finally {
      setBusy(false);
    }
  });

  removeButton?.addEventListener("click", async () => {
    if (busy) return;
    if (!window.confirm(`确定要移除${label}吗？`)) return;
    setBusy(true);
    setAssetStatus(`正在移除${label}…`, "pending");
    try {
      const settings = await api<SiteSettings>(endpoint, {
        method: "DELETE",
      });
      applySettings(settings);
      if (preview) {
        preview.removeAttribute("src");
        preview.hidden = true;
      }
      setAssetStatus(`${label}已移除。`, "success");
      void refreshStats();
    } catch (err) {
      setAssetStatus(
        err instanceof Error ? err.message : `${label}移除失败，请重试。`,
        "error",
      );
    } finally {
      setBusy(false);
    }
  });
}

wireSiteAsset("cover");
wireSiteAsset("avatar");

// ---- Storage statistics (server-rendered first, refreshed from the API) ----
interface StorageStats {
  post_count: number;
  image_count: number;
  thumb_bytes: number;
  display_bytes: number;
  legacy_bytes: number;
  total_bytes: number;
  cover_bytes?: number;
  avatar_bytes?: number;
  pending_uploads?: number;
  pending_media?: number;
  deleting_media?: number;
  failed_media?: number;
  cleanup_tasks?: number;
}

async function refreshStats(): Promise<void> {
  if (!document.getElementById("stat-total")) return;
  try {
    const stats = await api<StorageStats>("/api/admin/storage-stats");
    const set = (id: string, value: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    };
    set("stat-posts", String(stats.post_count));
    set("stat-images", String(stats.image_count));
    set("stat-total", formatBytes(stats.total_bytes));
    set("stat-thumb", formatBytes(stats.thumb_bytes));
    set("stat-display", formatBytes(stats.display_bytes));
    set("stat-legacy", formatBytes(stats.legacy_bytes));
    set("stat-cleanup", String(stats.cleanup_tasks ?? 0));
    set(
      "stat-pending",
      String(stats.pending_media ?? stats.pending_uploads ?? 0),
    );
    // v1.3 additions; elements may not exist on older markup.
    if (stats.cover_bytes !== undefined) {
      set("stat-cover", formatBytes(stats.cover_bytes));
    }
    if (stats.avatar_bytes !== undefined) {
      set("stat-avatar", formatBytes(stats.avatar_bytes));
    }
    if (stats.deleting_media !== undefined) {
      set("stat-deleting", String(stats.deleting_media));
    }
    if (stats.failed_media !== undefined) {
      set("stat-failed", String(stats.failed_media));
    }
  } catch {
    // Server-rendered numbers remain visible if the refresh fails.
  }
}

void refreshStats();

// ---- API Token management (data section, PRD v1.5 ch.11) ----
// Plaintext is shown once in #token-created; it is never stored here.
const tokenForm = $<HTMLFormElement>("token-form");
const tokenCreated = $("token-created");
const tokenError = $("token-error");

function showTokenOnce(action: string, name: string, token: string): void {
  if (!tokenCreated) return;
  tokenCreated.hidden = false;
  tokenCreated.textContent = "";
  const label = document.createElement("span");
  label.textContent = `${action}「${name}」的 Token（只显示一次，请立即复制保存）：`;
  const code = document.createElement("span");
  code.className = "tm-token-plain";
  code.textContent = token;
  tokenCreated.appendChild(label);
  tokenCreated.appendChild(document.createElement("br"));
  tokenCreated.appendChild(code);
}

function setTokenError(message: string): void {
  if (tokenError) tokenError.textContent = message;
}

interface TokenCreated {
  token: string;
  name: string;
}

tokenForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  setTokenError("");
  const nameInput = $<HTMLInputElement>("token-name");
  const scopes: string[] = [];
  if ($<HTMLInputElement>("token-scope-read")?.checked) scopes.push("read");
  if ($<HTMLInputElement>("token-scope-write")?.checked) scopes.push("write");
  if ($<HTMLInputElement>("token-scope-delete")?.checked) scopes.push("delete");
  if (scopes.length === 0) {
    setTokenError("请至少选择一项权限。");
    return;
  }
  const button = $<HTMLButtonElement>("token-create");
  if (button) button.disabled = true;
  try {
    const created = await api<TokenCreated>("/api/admin/tokens", {
      method: "POST",
      body: JSON.stringify({ name: nameInput?.value ?? "", scopes }),
    });
    showTokenOnce("已生成", created.name, created.token);
    if (nameInput) nameInput.value = "";
    window.setTimeout(() => window.location.reload(), 15000);
  } catch (err) {
    setTokenError(err instanceof Error ? err.message : "生成失败，请重试。");
  } finally {
    if (button) button.disabled = false;
  }
});

document
  .querySelectorAll<HTMLButtonElement>("[data-revoke-token]")
  .forEach((button) => {
    button.addEventListener("click", async () => {
      const name = button.getAttribute("data-token-name") ?? "";
      if (!window.confirm(`确定吊销 Token「${name}」吗？吊销后立即失效。`)) return;
      button.disabled = true;
      try {
        await api(
          `/api/admin/tokens/${encodeURIComponent(button.getAttribute("data-revoke-token") ?? "")}`,
          { method: "DELETE" },
        );
        window.location.reload();
      } catch (err) {
        setTokenError(err instanceof Error ? err.message : "吊销失败，请重试。");
        button.disabled = false;
      }
    });
  });

document
  .querySelectorAll<HTMLButtonElement>("[data-rotate-token]")
  .forEach((button) => {
    button.addEventListener("click", async () => {
      const name = button.getAttribute("data-token-name") ?? "";
      if (!window.confirm(`轮换 Token「${name}」吗？旧 Token 将立即失效。`)) return;
      button.disabled = true;
      try {
        const created = await api<TokenCreated>(
          `/api/admin/tokens/${encodeURIComponent(button.getAttribute("data-rotate-token") ?? "")}/rotate`,
          { method: "POST", body: "{}" },
        );
        showTokenOnce("已轮换", created.name, created.token);
        window.setTimeout(() => window.location.reload(), 15000);
      } catch (err) {
        setTokenError(err instanceof Error ? err.message : "轮换失败，请重试。");
        button.disabled = false;
      }
    });
  });

// Edit-save locate: highlight row is server-marked; scroll it into view.
const locatedRow = document.querySelector<HTMLElement>(
  ".tm-admin-post-row.is-located",
);
if (locatedRow) {
  window.requestAnimationFrame(() => {
    locatedRow.scrollIntoView({ block: "center" });
  });
  // Same lightweight 2.6s fade + class removal as the public feed.
  scheduleLocatedClear(locatedRow);
}

// ---- Batch management (21.17) ----
{
  const toggle = $<HTMLButtonElement>("batch-toggle");
  const tools = $("batch-tools");
  const selectAll = $<HTMLInputElement>("batch-select-all");
  const countLabel = $("batch-count");
  const status = $("batch-status");
  const checkboxes = () =>
    Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-batch-select]"),
    );
  const selectedIds = () =>
    checkboxes()
      .filter((box) => box.checked)
      .map((box) => box.getAttribute("data-batch-select") ?? "")
      .filter(Boolean);
  const refreshCount = () => {
    const n = selectedIds().length;
    if (countLabel) countLabel.textContent = `已选 ${n} 条`;
    if (selectAll) {
      const all = checkboxes();
      selectAll.checked = all.length > 0 && n === all.length;
      selectAll.indeterminate = n > 0 && n < all.length;
    }
  };
  let batchMode = false;
  toggle?.addEventListener("click", () => {
    batchMode = !batchMode;
    toggle.setAttribute("aria-pressed", batchMode ? "true" : "false");
    toggle.textContent = batchMode ? "退出批量管理" : "批量管理";
    if (tools) tools.hidden = !batchMode;
    document
      .querySelectorAll<HTMLElement>(".tm-batch-check")
      .forEach((label) => (label.hidden = !batchMode));
    if (!batchMode) {
      checkboxes().forEach((box) => (box.checked = false));
      if (status) status.textContent = "";
    }
    refreshCount();
  });
  selectAll?.addEventListener("change", () => {
    checkboxes().forEach((box) => (box.checked = selectAll.checked));
    refreshCount();
  });
  checkboxes().forEach((box) => box.addEventListener("change", refreshCount));

  interface BatchResult {
    succeeded: number;
    failed: number;
    undo_until?: number;
    undo_window_ms?: number;
    results: { id: string; ok: boolean; error?: string }[];
  }
  const ACTION_LABELS: Record<string, string> = {
    private: "设为仅自己可见",
    public: "恢复公开",
    pin: "置顶",
    unpin: "取消置顶",
    delete: "删除",
  };
  document
    .querySelectorAll<HTMLButtonElement>("[data-batch-action]")
    .forEach((button) => {
      button.addEventListener("click", async () => {
        const action = button.getAttribute("data-batch-action") ?? "";
        const ids = selectedIds();
        if (ids.length === 0) {
          if (status) status.textContent = "请先勾选动态。";
          return;
        }
        if (
          action === "delete" &&
          !window.confirm(
            `确定删除选中的 ${ids.length} 条动态吗？将立即隐藏，约 8 秒内可整批撤销。`,
          )
        ) {
          return;
        }
        button.disabled = true;
        if (status) status.textContent = `${ACTION_LABELS[action] ?? "处理"}中…`;
        try {
          const result = await api<BatchResult>("/api/batch/posts", {
            method: "POST",
            body: JSON.stringify({ action, ids }),
          });
          const failedNote =
            result.failed > 0
              ? `，${result.failed} 条失败（${result.results
                  .filter((r) => !r.ok)
                  .map((r) => r.error ?? "失败")
                  .join("；")}）`
              : "";
          if (action === "delete" && result.succeeded > 0) {
            const doneIds = result.results.filter((r) => r.ok).map((r) => r.id);
            doneIds.forEach((id) => {
              document
                .querySelector(`[data-batch-select="${CSS.escape(id)}"]`)
                ?.closest("li")
                ?.remove();
            });
            refreshCount();
            showBatchUndoToast(doneIds, result.undo_until ?? Date.now() + 8000);
            if (status)
              status.textContent = `已删除 ${result.succeeded} 条${failedNote}。`;
          } else {
            if (status)
              status.textContent = `已${ACTION_LABELS[action] ?? "处理"} ${result.succeeded} 条${failedNote}，刷新中…`;
            window.setTimeout(() => window.location.reload(), 600);
          }
        } catch (err) {
          if (status)
            status.textContent =
              err instanceof Error ? err.message : "批量操作失败，请重试。";
        } finally {
          button.disabled = false;
        }
      });
    });

  function showBatchUndoToast(ids: string[], undoUntil: number): void {
    let host = document.getElementById("tm-delete-toasts");
    if (!host) {
      host = document.createElement("div");
      host.id = "tm-delete-toasts";
      host.className = "tm-delete-toasts";
      document.body.appendChild(host);
    }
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
    toast.appendChild(text); toast.appendChild(undoButton); toast.appendChild(closeButton);
    host.appendChild(toast);
    let settled = false;
    const tick = () => {
      const remain = Math.max(0, Math.ceil((undoUntil - Date.now()) / 1000));
      text.textContent = `已删除 ${ids.length} 条，${remain} 秒内可整批撤销`;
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
      void api("/api/batch/delete-finalize", {
        method: "POST",
        body: JSON.stringify({ ids }),
      }).catch(() => undefined);
    };
    const expiry = window.setTimeout(finalize, Math.max(0, undoUntil - Date.now()));
    undoButton.addEventListener("click", () => {
      if (settled) return;
      undoButton.disabled = true;
      undoButton.textContent = "恢复中…";
      void api<BatchResult>("/api/batch/restore", {
        method: "POST",
        body: JSON.stringify({ ids }),
      })
        .then((result) => {
          finish();
          if (status)
            status.textContent = `已恢复 ${result.succeeded} 条${result.failed ? `，${result.failed} 条未能恢复` : ""}，刷新中…`;
          window.setTimeout(() => window.location.reload(), 600);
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
}

// ---- Edit history restore (21.16) ----
document
  .querySelectorAll<HTMLButtonElement>("[data-restore-revision]")
  .forEach((button) => {
    button.addEventListener("click", async () => {
      const postId = button.getAttribute("data-post-id") ?? "";
      const revisionId = button.getAttribute("data-restore-revision") ?? "";
      if (
        !window.confirm(
          "恢复到这一版吗？当前内容会先进入历史，之后仍可恢复回来。",
        )
      ) {
        return;
      }
      const status = $("history-status");
      button.disabled = true;
      try {
        await api(
          `/api/posts/${encodeURIComponent(postId)}/history/${encodeURIComponent(revisionId)}/restore`,
          { method: "POST", body: "{}" },
        );
        if (status) status.textContent = "已恢复，正在打开动态…";
        window.location.href = `/post/${encodeURIComponent(postId)}`;
      } catch (err) {
        if (status)
          status.textContent =
            err instanceof Error ? err.message : "恢复失败，请重试。";
        button.disabled = false;
      }
    });
  });

// ---- Legacy image optimisation (21.3) ----
{
  const startButton = $<HTMLButtonElement>("optimize-start");
  const stopButton = $<HTMLButtonElement>("optimize-stop");
  const status = $("optimize-status");
  let stopped = false;
  stopButton?.addEventListener("click", () => {
    stopped = true;
    if (status) status.textContent = "正在中断，当前这张处理完即停…";
  });
  startButton?.addEventListener("click", async () => {
    stopped = false;
    startButton.disabled = true;
    if (stopButton) stopButton.hidden = false;
    const { compressImage } = await import("./image-compress");
    try {
      const plan = await api<{
        candidates: { id: string; current_bytes: number }[];
        total: number;
      }>("/api/admin/optimize-media");
      if (plan.total === 0) {
        if (status) status.textContent = "没有待优化图片。";
        return;
      }
      if (
        !window.confirm(
          `将逐张把 ${plan.total} 张存量图片转为 WebP 双版本，可随时中断。开始吗？`,
        )
      ) {
        return;
      }
      let done = 0;
      let optimized = 0;
      let skipped = 0;
      let failed = 0;
      let saved = 0;
      for (const candidate of plan.candidates) {
        if (stopped) break;
        if (status)
          status.textContent = `优化中 ${done + 1}/${plan.total}（已省 ${formatBytes(saved)}）…`;
        try {
          const res = await fetch(`/media/${encodeURIComponent(candidate.id)}/display`);
          if (!res.ok) throw new Error("原图读取失败");
          const blob = await res.blob();
          const ext = blob.type.includes("png")
            ? "png"
            : blob.type.includes("webp")
              ? "webp"
              : "jpg";
          const file = new File([blob], `legacy.${ext}`, {
            type: blob.type || "image/jpeg",
          });
          const compressed = await compressImage(file, undefined, {
            allowLargeOriginal: true,
          });
          const form = new FormData();
          form.append("display", compressed.display, "display.webp");
          form.append("thumb", compressed.thumb, "thumb.webp");
          if (compressed.placeholder) form.append("placeholder", compressed.placeholder);
          const result = await api<{
            optimized: boolean;
            saved_bytes?: number;
          }>(`/api/media/${encodeURIComponent(candidate.id)}/optimize`, {
            method: "POST",
            body: form,
          });
          if (result.optimized) {
            optimized++;
            saved += result.saved_bytes ?? 0;
          } else {
            skipped++;
          }
        } catch {
          failed++;
        }
        done++;
      }
      if (status) {
        status.textContent =
          `${stopped ? "已中断。" : "优化完成。"}处理 ${done}/${plan.total} 张：` +
          `成功 ${optimized}、未变小跳过 ${skipped}、失败 ${failed}，共省 ${formatBytes(saved)}。` +
          (failed > 0 ? "失败图片原图完好，可再次点击重试。" : "");
      }
      if (optimized > 0 && !stopped) {
        window.setTimeout(() => window.location.reload(), 2500);
      }
    } catch (err) {
      if (status)
        status.textContent =
          err instanceof Error ? err.message : "优化失败，请重试。";
    } finally {
      startButton.disabled = false;
      if (stopButton) stopButton.hidden = true;
    }
  });
}
