/**
 * Share long image chunk (PRD v1.4 4.7) — NOT in the first-screen HTML.
 * app.ts injects this bundle the first time a visitor clicks 生成长图,
 * then dispatches `tm:share-long` with { postId, trigger }.
 *
 * Everything happens in the browser: post data comes from the existing
 * public GET /api/posts/:id, images are same-origin display versions
 * (Canvas is never tainted), the QR code is generated locally (uqr,
 * bundled into this lazy chunk only) and the result is previewed as a
 * Blob URL the visitor can long-press-save (iOS) or download.
 * The card is always light-background, whatever the system scheme.
 */
import { encode as encodeQr } from "uqr";
import {
  BODY_FONT_SIZE,
  BODY_LINE_HEIGHT,
  BLOCK_GAP,
  FOOTER_HEIGHT,
  HEADER_HEIGHT,
  HEADING_FONT_SIZE,
  HEADING_LINE_HEIGHT,
  LONG_IMAGE_CONTENT_WIDTH,
  LONG_IMAGE_PADDING,
  LONG_IMAGE_WIDTH,
  SECTION_GAP,
  collageLayout,
  detailUrl,
  layoutBody,
  longImageFilename,
  longImageHeight,
  markdownToPlainBlocks,
  type BlockType,
} from "./share-image-core";

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const INK = "#1f2328";
const MUTED = "#59636f";
const BORDER = "#e5e0d5";
const PRIMARY = "#0f766e";
const SURFACE_MUTED = "#f1eee8";

interface ShareAssets {
  siteName?: string;
  avatarUrl?: string | null;
  siteTimezone?: string;
}

interface ApiPost {
  id: string;
  content: string;
  created_at: number;
  media: { display_url: string; width: number | null; height: number | null }[];
}

function readAssets(): ShareAssets {
  try {
    const el = document.getElementById("tm-assets");
    return el?.textContent ? (JSON.parse(el.textContent) as ShareAssets) : {};
  } catch {
    return {};
  }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => resolve(null), 20000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Draw `img` covering the box (object-fit: cover equivalent). */
function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (img.naturalWidth - sw) / 2;
  const sy = (img.naturalHeight - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function formatPostDate(ts: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleString("zh-CN");
  }
}

async function renderLongImage(postId: string): Promise<{ blob: Blob; createdAt: number }> {
  const assets = readAssets();
  const siteName = assets.siteName || "Tiny Moments";
  const timeZone = assets.siteTimezone || "Asia/Shanghai";

  const res = await fetch(`/api/posts/${encodeURIComponent(postId)}`);
  const body = (await res.json()) as {
    ok: boolean;
    data?: ApiPost;
    error?: { message: string };
  };
  if (!body.ok || !body.data) {
    throw new Error(body.error?.message ?? "动态加载失败，请重试。");
  }
  const post = body.data;
  const url = detailUrl(window.location.origin, post.id);

  const [avatar, ...photos] = await Promise.all([
    assets.avatarUrl ? loadImage(assets.avatarUrl) : Promise.resolve(null),
    ...post.media.slice(0, 9).map((m) => loadImage(m.display_url)),
  ]);

  const blocks = markdownToPlainBlocks(post.content);
  const first = post.media[0];
  const firstAspect =
    first?.width && first?.height ? first.width / first.height : 4 / 3;
  const collage = collageLayout(post.media.length, firstAspect);

  // Measure with a scratch context using the real draw fonts.
  const scratch = document.createElement("canvas").getContext("2d");
  if (!scratch) throw new Error("当前浏览器不支持生成长图。");
  const fontFor = (style: BlockType): string => {
    if (style === "heading") return `700 ${HEADING_FONT_SIZE}px ${FONT_STACK}`;
    if (style === "code")
      return `${BODY_FONT_SIZE - 4}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    return `${BODY_FONT_SIZE}px ${FONT_STACK}`;
  };
  const bodyLayout = layoutBody(blocks, (text, style) => {
    scratch.font = fontFor(style);
    return scratch.measureText(text).width;
  });
  const height = longImageHeight(bodyLayout.height, collage.height);

  const canvas = document.createElement("canvas");
  canvas.width = LONG_IMAGE_WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前浏览器不支持生成长图。");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, LONG_IMAGE_WIDTH, height);
  ctx.textBaseline = "alphabetic";

  const left = LONG_IMAGE_PADDING;
  let y = LONG_IMAGE_PADDING;

  // ---- Header: avatar + site name + date
  const avatarSize = 112;
  ctx.save();
  ctx.beginPath();
  ctx.arc(left + avatarSize / 2, y + avatarSize / 2, avatarSize / 2, 0, Math.PI * 2);
  ctx.clip();
  if (avatar) {
    drawCover(ctx, avatar, left, y, avatarSize, avatarSize);
  } else {
    ctx.fillStyle = PRIMARY;
    ctx.fillRect(left, y, avatarSize, avatarSize);
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 52px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.fillText([...siteName.trim()][0] ?? "T", left + avatarSize / 2, y + avatarSize / 2 + 19);
    ctx.textAlign = "left";
  }
  ctx.restore();
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(left + avatarSize / 2, y + avatarSize / 2, avatarSize / 2 - 1, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = INK;
  ctx.font = `700 44px ${FONT_STACK}`;
  ctx.fillText(siteName, left + avatarSize + 32, y + 52, LONG_IMAGE_CONTENT_WIDTH - avatarSize - 32);
  ctx.fillStyle = MUTED;
  ctx.font = `30px ${FONT_STACK}`;
  ctx.fillText(formatPostDate(post.created_at, timeZone), left + avatarSize + 32, y + 102);
  y += HEADER_HEIGHT;

  // ---- Body
  if (bodyLayout.blocks.length) {
    y += SECTION_GAP;
    for (const block of bodyLayout.blocks) {
      if (block.type === "hr") {
        ctx.strokeStyle = BORDER;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(left, y + 1);
        ctx.lineTo(left + LONG_IMAGE_CONTENT_WIDTH, y + 1);
        ctx.stroke();
        y += block.height;
        continue;
      }
      const lineHeight =
        block.type === "heading" ? HEADING_LINE_HEIGHT : block.type === "code" ? 50 : BODY_LINE_HEIGHT;
      const indent = block.type === "quote" ? 36 : block.type === "code" ? 28 : 0;
      if (block.type === "quote") {
        ctx.fillStyle = PRIMARY;
        ctx.fillRect(left, y + 6, 6, block.height - BLOCK_GAP - 12);
      }
      if (block.type === "code") {
        ctx.fillStyle = SURFACE_MUTED;
        roundedRect(ctx, left, y - 8, LONG_IMAGE_CONTENT_WIDTH, block.height - BLOCK_GAP + 16, 16);
        ctx.fill();
      }
      ctx.font = fontFor(block.type);
      ctx.fillStyle = block.type === "quote" ? MUTED : INK;
      block.lines.forEach((line, i) => {
        const fontSize = block.type === "heading" ? HEADING_FONT_SIZE : BODY_FONT_SIZE;
        ctx.fillText(line, left + indent, y + i * lineHeight + fontSize);
      });
      y += block.height;
    }
    y -= BLOCK_GAP;
  }

  // ---- Photo collage (max 9, ninth carries +N)
  if (collage.cells.length) {
    y += SECTION_GAP;
    for (const cell of collage.cells) {
      const cx = left + cell.x;
      const cy = y + cell.y;
      ctx.save();
      roundedRect(ctx, cx, cy, cell.w, cell.h, 18);
      ctx.clip();
      const img = photos[cell.index];
      if (img) {
        drawCover(ctx, img, cx, cy, cell.w, cell.h);
      } else {
        // Single-image failure becomes a visible placeholder block;
        // the rest of the card still generates (PRD 4.7 choice).
        ctx.fillStyle = SURFACE_MUTED;
        ctx.fillRect(cx, cy, cell.w, cell.h);
        ctx.fillStyle = MUTED;
        ctx.font = `30px ${FONT_STACK}`;
        ctx.textAlign = "center";
        ctx.fillText("图片加载失败", cx + cell.w / 2, cy + cell.h / 2 + 10);
        ctx.textAlign = "left";
      }
      if (collage.overflow > 0 && cell.index === collage.shown - 1) {
        ctx.fillStyle = "rgb(0 0 0 / 0.45)";
        ctx.fillRect(cx, cy, cell.w, cell.h);
        ctx.fillStyle = "#ffffff";
        ctx.font = `700 56px ${FONT_STACK}`;
        ctx.textAlign = "center";
        ctx.fillText(`+${collage.overflow}`, cx + cell.w / 2, cy + cell.h / 2 + 20);
        ctx.textAlign = "left";
      }
      ctx.restore();
    }
    y += collage.height;
  }

  // ---- Footer: site name + link text + QR code
  y += SECTION_GAP;
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(left + LONG_IMAGE_CONTENT_WIDTH, y);
  ctx.stroke();
  const footerTop = y;
  ctx.fillStyle = INK;
  ctx.font = `700 38px ${FONT_STACK}`;
  ctx.fillText(siteName, left, footerTop + 72, LONG_IMAGE_CONTENT_WIDTH - 300);
  ctx.fillStyle = MUTED;
  ctx.font = `28px ${FONT_STACK}`;
  ctx.fillText("扫码查看这篇动态", left, footerTop + 126);
  ctx.font = `26px ${FONT_STACK}`;
  // Link text may be long (workers.dev): shrink to fit one line.
  let linkSize = 26;
  while (linkSize > 18 && ctx.measureText(url).width > LONG_IMAGE_CONTENT_WIDTH - 300) {
    linkSize -= 2;
    ctx.font = `${linkSize}px ${FONT_STACK}`;
  }
  ctx.fillText(url, left, footerTop + 182, LONG_IMAGE_CONTENT_WIDTH - 300);

  const qr = encodeQr(url, { ecc: "M", border: 2 });
  const qrSize = 248;
  const qrX = left + LONG_IMAGE_CONTENT_WIDTH - qrSize;
  const qrY = footerTop + (FOOTER_HEIGHT - qrSize) / 2;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(qrX, qrY, qrSize, qrSize);
  ctx.fillStyle = "#000000";
  const moduleSize = qrSize / qr.size;
  qr.data.forEach((row, rowIndex) => {
    row.forEach((dark, colIndex) => {
      if (!dark) return;
      ctx.fillRect(
        qrX + colIndex * moduleSize,
        qrY + rowIndex * moduleSize,
        Math.ceil(moduleSize),
        Math.ceil(moduleSize),
      );
    });
  });

  return new Promise<{ blob: Blob; createdAt: number }>((resolve, reject) => {
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (blob) resolve({ blob, createdAt: post.created_at });
      else reject(new Error("长图生成失败，请重试。"));
    }, "image/png");
  });
}

// ------------------------------------------------------------- preview UI

let previewCleanup: (() => void) | null = null;

function closePreview(): void {
  previewCleanup?.();
  previewCleanup = null;
}

function showPreview(blob: Blob, filename: string, trigger: HTMLElement | null): void {
  closePreview();
  const objectUrl = URL.createObjectURL(blob);
  const overlay = document.createElement("div");
  overlay.className = "tm-share-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "分享长图预览");
  overlay.innerHTML = `
    <div class="tm-share-panel">
      <div class="tm-share-head">
        <span>分享长图</span>
        <button type="button" class="tm-share-close" aria-label="关闭">✕</button>
      </div>
      <div class="tm-share-scroll"><img class="tm-share-img" alt="生成的分享长图" /></div>
      <p class="tm-share-hint">长按图片保存到相册，或点下方按钮下载。</p>
      <a class="tm-btn tm-btn-primary tm-share-download">保存图片</a>
    </div>`;
  const img = overlay.querySelector<HTMLImageElement>(".tm-share-img");
  if (img) img.src = objectUrl;
  const download = overlay.querySelector<HTMLAnchorElement>(".tm-share-download");
  if (download) {
    download.href = objectUrl;
    download.download = filename;
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") closePreview();
  };
  previewCleanup = () => {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
    URL.revokeObjectURL(objectUrl);
    trigger?.focus({ preventScroll: true });
  };
  overlay
    .querySelector(".tm-share-close")
    ?.addEventListener("click", closePreview);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closePreview();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLButtonElement>(".tm-share-close")?.focus();
}

function showError(message: string, retry: () => void): void {
  closePreview();
  const overlay = document.createElement("div");
  overlay.className = "tm-share-overlay";
  overlay.setAttribute("role", "alertdialog");
  overlay.setAttribute("aria-label", "长图生成失败");
  overlay.innerHTML = `
    <div class="tm-share-panel tm-share-panel-small">
      <p class="tm-share-error"></p>
      <div class="tm-share-actions">
        <button type="button" class="tm-btn tm-btn-secondary tm-share-cancel">关闭</button>
        <button type="button" class="tm-btn tm-btn-primary tm-share-retry">重试</button>
      </div>
    </div>`;
  const text = overlay.querySelector(".tm-share-error");
  if (text) text.textContent = message;
  previewCleanup = () => overlay.remove();
  overlay.querySelector(".tm-share-cancel")?.addEventListener("click", closePreview);
  overlay.querySelector(".tm-share-retry")?.addEventListener("click", () => {
    closePreview();
    retry();
  });
  document.body.appendChild(overlay);
}

const generating = new Set<string>();

async function generate(postId: string, trigger: HTMLButtonElement | null): Promise<void> {
  if (generating.has(postId)) return;
  generating.add(postId);
  const original = trigger?.innerHTML;
  if (trigger) {
    trigger.disabled = true;
    trigger.setAttribute("aria-busy", "true");
    trigger.textContent = "生成中…";
  }
  try {
    const { blob, createdAt } = await renderLongImage(postId);
    showPreview(blob, longImageFilename(createdAt, postId), trigger);
  } catch (err) {
    showError(
      err instanceof Error ? err.message : "长图生成失败，请重试。",
      () => void generate(postId, trigger),
    );
  } finally {
    generating.delete(postId);
    if (trigger) {
      trigger.disabled = false;
      trigger.removeAttribute("aria-busy");
      if (original !== undefined) trigger.innerHTML = original;
    }
  }
}

window.addEventListener("tm:share-long", (event) => {
  const detail = (event as CustomEvent<{ postId: string; trigger?: HTMLButtonElement }>)
    .detail;
  if (!detail?.postId) return;
  void generate(detail.postId, detail.trigger ?? null);
});

(window as unknown as { __tmShareReady?: boolean }).__tmShareReady = true;
window.dispatchEvent(new CustomEvent("tm:share-ready"));
