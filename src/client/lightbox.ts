/**
 * PhotoSwipe lightbox chunk (PRD v1.3 4.5 / 10.6).
 *
 * This bundle is NOT referenced by the initial HTML. app.ts injects it
 * (plus its CSS) the first time a visitor clicks an image, then asks it
 * to open via a `tm:open-lightbox` CustomEvent on window:
 *   detail: { group: HTMLElement, index: number, trigger: HTMLAnchorElement }
 * where `group` is the [data-lightbox-group] element holding the post's
 * a[data-lightbox-item] anchors. Later clicks reuse the loaded chunk.
 *
 * Dimensions come from D1 display metadata rendered by the server
 * (data-pswp-known). Only legacy single-version images without stored
 * dimensions fall back to the loaded <img> natural size — home thumbnails
 * must never overwrite the display dimensions. Opening is never blocked
 * waiting for dimensions.
 */
import PhotoSwipe from "photoswipe";
import PhotoSwipeLightbox from "photoswipe/lightbox";
import "photoswipe/style.css";

export interface OpenLightboxDetail {
  group: HTMLElement;
  index: number;
  trigger: HTMLAnchorElement;
}

function syncDimensions(anchor: HTMLAnchorElement): void {
  if (anchor.dataset.pswpKnown === "1") return;
  const img = anchor.querySelector("img");
  if (!img) return;
  const apply = () => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      anchor.dataset.pswpWidth = String(img.naturalWidth);
      anchor.dataset.pswpHeight = String(img.naturalHeight);
    }
  };
  if (img.complete) apply();
  else img.addEventListener("load", apply, { once: true });
}

let lastTrigger: HTMLAnchorElement | null = null;
let lastGroupCount = 0;
let lastAnchors: HTMLAnchorElement[] = [];

// Hero zoom from the thumbnail (21.1), ~250ms; reduced-motion users
// get an instant open/close with no animation at all.
const prefersReducedMotion =
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const lightbox = new PhotoSwipeLightbox({
  gallery: "[data-lightbox-group]",
  children: "a[data-lightbox-item]",
  pswpModule: PhotoSwipe,
  showHideAnimationType: prefersReducedMotion ? "none" : "zoom",
  showAnimationDuration: prefersReducedMotion ? 0 : 250,
  hideAnimationDuration: prefersReducedMotion ? 0 : 250,
  bgOpacity: 0.95,
  spacing: 0.12,
  loop: false,
  pinchToClose: true,
  closeOnVerticalDrag: true,
  counter: true,
  closeTitle: "关闭",
  zoomTitle: "缩放",
  arrowPrevTitle: "上一张",
  arrowNextTitle: "下一张",
  errorMsg: "图片加载失败",
});

// Single-image posts: no prev/next arrows, no counter (PRD 4.5).
lightbox.addFilter("uiElement", (element, data) => {
  if (
    lastGroupCount <= 1 &&
    (data.name === "arrowPrev" ||
      data.name === "arrowNext" ||
      data.name === "counter")
  ) {
    element.style.display = "none";
  }
  return element;
});

// Photo-wall caption (2026-12-29, Weibo reference): below the image,
// the owning post's plain-text excerpt + date as one tappable block
// jumping to the original post; updates as slides change. Feed/detail
// anchors carry no data-post-url, so the block stays hidden there.
// Pure-image posts show the date + 查看原动态 instead of an excerpt.
lightbox.on("uiRegister", () => {
  lightbox.pswp?.ui?.registerElement({
    name: "tm-caption",
    order: 9,
    isButton: false,
    appendTo: "wrapper",
    onInit: (element, pswp) => {
      element.className = "tm-pswp-caption";
      const link = document.createElement("a");
      link.className = "tm-pswp-caption-link";
      const text = document.createElement("span");
      text.className = "tm-pswp-caption-text";
      const meta = document.createElement("span");
      meta.className = "tm-pswp-caption-meta";
      link.appendChild(text);
      link.appendChild(meta);
      element.appendChild(link);
      const update = () => {
        const anchor = lastAnchors[pswp.currIndex];
        const url = anchor?.dataset.postUrl;
        if (!url) {
          element.style.display = "none";
          return;
        }
        element.style.display = "";
        link.href = url;
        const caption = anchor.dataset.postCaption?.trim() ?? "";
        const date = anchor.dataset.postDate ?? "";
        text.textContent = caption || "查看原动态";
        const truncated = anchor.dataset.postTruncated === "1";
        meta.textContent = caption
          ? truncated
            ? `${date} · 全文阅读 ›`
            : `${date} · 查看原动态 ›`
          : `${date} ›`;
        link.setAttribute(
          "aria-label",
          caption
            ? `${caption}（${date}，${truncated ? "全文阅读" : "查看原动态"}）`
            : `查看原动态（${date}）`,
        );
      };
      pswp.on("change", update);
      update();
    },
  });
});

// Return focus to the clicked thumbnail after closing (PRD 4.5 / 13.4).
lightbox.on("destroy", () => {
  lastTrigger?.focus({ preventScroll: true });
});

// NOTE: lightbox.init() is deliberately not called. It would bind its
// own click handlers to the groups present right now, double-handling
// clicks that app.ts already intercepts (and swallowing ctrl/cmd-click
// "open in new tab"). app.ts owns click interception for every group —
// including ones appended by "load more" — and drives opening through
// the event below; loadAndOpen works without init().
window.addEventListener("tm:open-lightbox", (event) => {
  const detail = (event as CustomEvent<OpenLightboxDetail>).detail;
  if (!detail?.group) return;
  const anchors = Array.from(
    detail.group.querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]"),
  );
  if (anchors.length === 0) return;
  anchors.forEach(syncDimensions);
  lastAnchors = anchors;
  lastGroupCount = anchors.length;
  lastTrigger = detail.trigger ?? null;
  const index = Math.min(Math.max(detail.index || 0, 0), anchors.length - 1);
  lightbox.loadAndOpen(index, { gallery: detail.group });
});

// Tell app.ts the chunk is ready (it also resolves on script load; this
// covers the case where the script was already present in the page).
(window as unknown as { __tmLightboxReady?: boolean }).__tmLightboxReady = true;
window.dispatchEvent(new CustomEvent("tm:lightbox-ready"));
