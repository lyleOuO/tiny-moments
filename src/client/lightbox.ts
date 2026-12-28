// PhotoSwipe lightbox for public pages only (PRD v1.2 4.5/10.6).
// Dimensions come from D1 display metadata rendered by the server
// (data-pswp-known). Only legacy single-version images without stored
// dimensions fall back to the loaded <img> natural size — home thumbnails
// must never overwrite the display dimensions. Opening the lightbox is
// never blocked waiting for dimensions.
import PhotoSwipe from "photoswipe";
import PhotoSwipeLightbox from "photoswipe/lightbox";
import "photoswipe/style.css";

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

function syncAll(root: {
  querySelectorAll<T extends Element>(selectors: string): NodeListOf<T>;
}): void {
  root
    .querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]")
    .forEach(syncDimensions);
}

syncAll(document);
document.addEventListener("tm:posts-appended", () => syncAll(document));

let lastTrigger: HTMLAnchorElement | null = null;
let lastGroupCount = 0;

// Capture phase: record trigger + refresh dimensions before PhotoSwipe reads them.
document.addEventListener(
  "click",
  (event) => {
    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>(
      "a[data-lightbox-item]",
    );
    if (!anchor) return;
    lastTrigger = anchor;
    const group = anchor.closest("[data-lightbox-group]");
    const anchors = group
      ? group.querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]")
      : [anchor];
    lastGroupCount = anchors.length;
    anchors.forEach(syncDimensions);
  },
  true,
);

const lightbox = new PhotoSwipeLightbox({
  gallery: "[data-lightbox-group]",
  children: "a[data-lightbox-item]",
  pswpModule: PhotoSwipe,
  showHideAnimationType: "zoom",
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
    (data.name === "arrowPrev" || data.name === "arrowNext" || data.name === "counter")
  ) {
    element.style.display = "none";
  }
  return element;
});

// Return focus to the clicked thumbnail after closing (PRD 4.5 / 12.4).
lightbox.on("destroy", () => {
  lastTrigger?.focus({ preventScroll: true });
});

lightbox.init();
