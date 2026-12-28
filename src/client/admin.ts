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

// ---- Delete with modal confirmation (PRD 5.2 / 5.6) ----
// The post is hidden immediately; its images are cleaned up afterwards
// in the background, so deletion does not wait for R2.
const DELETE_CONFIRM_TEXT =
  "动态将立即从公开页面隐藏，关联图片随后在后台异步清理，此操作不可恢复。";

const dialog = $<HTMLDialogElement>("delete-dialog");
const dialogText = $("delete-dialog-text");
const dialogError = $("delete-dialog-error");
const confirmButton = $<HTMLButtonElement>("delete-confirm");
let pendingDeleteId: string | null = null;
let lastDeleteTrigger: HTMLButtonElement | null = null;

document
  .querySelectorAll<HTMLButtonElement>("[data-delete-post]")
  .forEach((button) => {
    button.addEventListener("click", () => {
      pendingDeleteId = button.getAttribute("data-delete-post");
      lastDeleteTrigger = button;
      if (dialogText) {
        const label = button.getAttribute("data-post-label") ?? "";
        dialogText.textContent = label
          ? `「${label}」${DELETE_CONFIRM_TEXT}`
          : DELETE_CONFIRM_TEXT;
      }
      if (dialogError) dialogError.hidden = true;
      if (dialog && typeof dialog.showModal === "function") {
        dialog.showModal();
      } else if (window.confirm(`确定要删除这篇动态吗？${DELETE_CONFIRM_TEXT}`)) {
        void performDelete();
      }
    });
  });

async function performDelete(): Promise<void> {
  if (!pendingDeleteId) return;
  if (confirmButton) {
    confirmButton.disabled = true;
    confirmButton.textContent = "删除中…";
  }
  try {
    await api(`/api/posts/${encodeURIComponent(pendingDeleteId)}`, {
      method: "DELETE",
    });
    window.location.reload();
  } catch (err) {
    if (dialogError) {
      dialogError.textContent =
        err instanceof Error ? err.message : "删除失败，请重试。";
      dialogError.hidden = false;
    }
    if (confirmButton) {
      confirmButton.disabled = false;
      confirmButton.textContent = "确认删除";
    }
  }
}

confirmButton?.addEventListener("click", () => void performDelete());
dialog?.addEventListener("close", () => {
  pendingDeleteId = null;
  lastDeleteTrigger?.focus({ preventScroll: true });
});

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
  background_url?: string | null;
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

// ---- Appearance: sliders + primary colour with live preview ----
// Dragging applies the same CSS variables the server injects (shared
// appearanceVars derivation, current colour scheme) to this page, so
// the card opacity, veil, preview card and primary-coloured controls update
// instantly; 保存外观 persists via PUT /api/settings/appearance (the
// existing admin-session + CSRF pattern). 恢复默认 resets the inputs,
// previews, and saves in one click.
const appearanceForm = $<HTMLFormElement>("appearance-form");
if (appearanceForm) {
  const status = $("appearance-status");
  const veilInput = $<HTMLInputElement>("appearance-veil");
  const panelInput = $<HTMLInputElement>("appearance-panel");
  const blurInput = $<HTMLInputElement>("appearance-blur");
  const colorInput = $<HTMLInputElement>("appearance-primary-color");
  const textInput = $<HTMLInputElement>("appearance-primary-text");
  const swatches = Array.from(
    appearanceForm.querySelectorAll<HTMLButtonElement>("[data-primary-preset]"),
  );

  const readAppearance = (): AppearanceSettings =>
    normalizeAppearance({
      veil: veilInput?.value,
      panel: panelInput?.value,
      blur: blurInput?.value,
      primary: textInput?.value,
    });

  const applyPreview = () => {
    const appearance = readAppearance();
    const themeChoice = document.documentElement.dataset.theme;
    const dark =
      themeChoice === "dark" ||
      (themeChoice !== "light" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    const vars = appearanceVars(appearance)[dark ? "dark" : "light"];
    const root = document.documentElement.style;
    root.setProperty("--tm-veil", vars.veil);
    root.setProperty("--tm-panel", vars.panel);
    root.setProperty("--tm-bg-blur", vars.blur);
    root.setProperty("--tm-primary", vars.primary);
    root.setProperty("--tm-primary-hover", vars.primaryHover);
    root.setProperty("--tm-primary-soft", vars.primarySoft);
    root.setProperty("--tm-primary-text", vars.primaryText);
    const setText = (id: string, text: string) => {
      const el = $(id);
      if (el) el.textContent = text;
    };
    setText("appearance-veil-value", `${appearance.veil}%`);
    setText("appearance-panel-value", `${appearance.panel}%`);
    setText("appearance-blur-value", `${appearance.blur}px`);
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

  [veilInput, panelInput, blurInput].forEach((input) =>
    input?.addEventListener("input", applyPreview),
  );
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
    if (veilInput) veilInput.value = d.defaultVeil ?? "6";
    if (panelInput) panelInput.value = d.defaultPanel ?? "82";
    if (blurInput) blurInput.value = d.defaultBlur ?? "3";
    setPrimary(d.defaultPrimary ?? "#0f766e");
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

function wireSiteAsset(kind: "cover" | "avatar" | "background"): void {
  const label = kind === "cover" ? "封面" : kind === "avatar" ? "头像" : "背景图";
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
wireSiteAsset("background");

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
  background_bytes?: number;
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
    if (stats.background_bytes !== undefined) {
      set("stat-background", formatBytes(stats.background_bytes));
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
