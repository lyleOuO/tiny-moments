/**
 * Public pages (PRD v1.5 4.2 / 4.4 / 4.5 / 10.6).
 *
 * - Long-post collapse: bodies over 6 rendered lines fold behind a
 *   「全文」/「收起」 toggle that expands in place (no detail button).
 * - Publish-then-locate: a server-marked .is-located post is scrolled
 *   into view and highlighted (PRD v1.5).
 * - Broken-image placeholders.
 * - Cursor "load more" that appends cards into the continuous card
 *   feed (2026-12-29 卡片式: no date-group headings, each card carries
 *   its full date-time bottom-left), and the same pattern on /photos
 *   appending server-rendered wall fragments.
 * - PhotoSwipe is NOT loaded up front: the first image click injects
 *   the lightbox CSS/JS (URLs from the #tm-assets JSON) exactly once,
 *   then asks it to open via `tm:open-lightbox`. If loading fails the
 *   click degrades to opening the display image in a new window.
 * EasyMDE is never loaded here.
 */

import {
  collapsedHeightForLineRects,
  gridColumnsForCount,
  isOverflowingLines,
  likelyLongPost,
  overflowImageCount,
  scheduleLocatedClear,
  sizesForCount,
  visibleImageCount,
  type LineRectLike,
} from "../lib/feed-layout";
import { moodOption } from "../lib/post-meta";
import { placeholderBackground } from "../lib/placeholder";
import { installDeleteUndo } from "./delete-undo";
import { enhanceEmbeds } from "./embeds";

const DEFAULT_TIME_ZONE = "Asia/Shanghai";

function siteTimeZone(): string {
  return readAssets()?.siteTimezone || DEFAULT_TIME_ZONE;
}

function zonedDayKey(timestamp: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Card footer time, mirroring the server's formatCardTime: 今天/昨天
 * plus clock time, older posts the full date — always unambiguous,
 * always in the site timezone (from the #tm-assets JSON).
 */
export function cardTimeLabel(
  timestamp: number,
  now: number = Date.now(),
  timeZone: string = siteTimeZone(),
): string {
  const render = (tz: string): string => {
    const time = new Intl.DateTimeFormat("zh-CN", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(timestamp));
    const key = zonedDayKey(timestamp, tz);
    if (key === zonedDayKey(now, tz)) return `今天 ${time}`;
    if (key === zonedDayKey(now - 86_400_000, tz)) return `昨天 ${time}`;
    return `${key} ${time}`;
  };
  try {
    return render(timeZone);
  } catch {
    return render(DEFAULT_TIME_ZONE);
  }
}

export { gridColumnsForCount, sizesForCount };

// ------------------------------------------------------- broken-image note

export function markBroken(img: HTMLImageElement): void {
  img.classList.add("is-broken");
  const holder = img.closest(".tm-media-item, .media-item");
  holder?.classList.add("is-broken");
  const note = holder?.querySelector<HTMLElement>(
    ".tm-media-error, .media-error",
  );
  if (note) note.hidden = false;
}

interface QueryRoot {
  querySelectorAll<T extends Element>(selectors: string): NodeListOf<T>;
}

export function watchBrokenImages(root: QueryRoot): void {
  root
    .querySelectorAll<HTMLImageElement>(
      ".tm-media-item img, .media-item img",
    )
    .forEach((img) => {
      img.addEventListener("error", () => markBroken(img));
      if (img.complete && img.naturalWidth === 0 && img.src) markBroken(img);
    });
}

/**
 * LQIP fade-in (21.1): images start transparent only when JS is on
 * (html.tm-js), over their blurred placeholder / neutral block, and
 * fade in on load. Cached-complete images are marked immediately.
 */
export function watchLqipImages(root: QueryRoot): void {
  root.querySelectorAll<HTMLImageElement>(".tm-lqip-img").forEach((img) => {
    const done = () => img.classList.add("is-loaded");
    if (img.complete && img.naturalWidth > 0) done();
    else {
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    }
  });
}

// ------------------------------------------------------------- lightbox IO

interface TmAssets {
  lightboxJs?: string;
  lightboxCss?: string;
  siteTimezone?: string;
  siteName?: string;
  avatarUrl?: string | null;
}

function readAssets(): TmAssets | null {
  try {
    const el = document.getElementById("tm-assets");
    if (!el?.textContent) return null;
    return JSON.parse(el.textContent) as TmAssets;
  } catch {
    return null;
  }
}

let lightboxReady = false;
let lightboxPromise: Promise<void> | null = null;

function ensureLightbox(): Promise<void> {
  if (lightboxReady) return Promise.resolve();
  if (
    (window as unknown as { __tmLightboxReady?: boolean }).__tmLightboxReady
  ) {
    lightboxReady = true;
    return Promise.resolve();
  }
  if (lightboxPromise) return lightboxPromise;

  const assets = readAssets();
  if (!assets?.lightboxJs) {
    return Promise.reject(new Error("lightbox assets not configured"));
  }
  const jsUrl = assets.lightboxJs;

  lightboxPromise = new Promise<void>((resolve, reject) => {
    const done = () => {
      lightboxReady = true;
      resolve();
    };
    const fail = () => {
      // Allow a later click to retry the injection.
      lightboxPromise = null;
      reject(new Error("lightbox failed to load"));
    };

    if (assets.lightboxCss) {
      const existingCss = document.querySelector(
        'link[data-tm-lightbox-css="1"]',
      );
      if (!existingCss) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = assets.lightboxCss;
        link.dataset.tmLightboxCss = "1";
        document.head.appendChild(link);
      }
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${CSS.escape(jsUrl)}"]`,
    );
    if (existingScript) {
      // Already injected (or server-rendered): wait for it to signal.
      window.addEventListener("tm:lightbox-ready", done, { once: true });
      existingScript.addEventListener("load", done, { once: true });
      existingScript.addEventListener("error", fail, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = jsUrl;
    script.async = true;
    script.dataset.tmLightboxJs = "1";
    script.addEventListener("load", done, { once: true });
    script.addEventListener("error", () => {
      script.remove();
      fail();
    });
    document.head.appendChild(script);
  });
  return lightboxPromise;
}

function installLightboxInterception(): void {
  // Capture phase so PhotoSwipe's own handlers (if any) never double-open;
  // modified clicks keep their native "open in new tab" behaviour.
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as Element | null;
      const anchor = target?.closest?.(
        "a[data-lightbox-item]",
      ) as HTMLAnchorElement | null;
      if (!anchor) return;
      event.preventDefault();
      event.stopPropagation();

      const group =
        anchor.closest<HTMLElement>("[data-lightbox-group]") ??
        anchor.parentElement ??
        anchor;
      const anchors = Array.from(
        group.querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]"),
      );
      const found = anchors.indexOf(anchor);
      const index =
        found >= 0 ? found : Number(anchor.dataset.index ?? 0) || 0;

      ensureLightbox()
        .then(() => {
          window.dispatchEvent(
            new CustomEvent("tm:open-lightbox", {
              detail: { group, index, trigger: anchor },
            }),
          );
        })
        .catch(() => {
          // Degrade to the display image itself (PRD 4.5): never a dead click.
          window.open(anchor.href, "_blank", "noopener");
        });
    },
    true,
  );
}

// ------------------------------------------------------- 全文 collapse

/**
 * Measure each feed body; only bodies taller than 6 lines keep the
 * collapsed class and reveal their 「全文」 button (PRD 4.2). Short
 * bodies that the server pre-collapsed on estimate are expanded again.
 */
/**
 * Clip a collapsed body exactly at the 6th line's bottom (measured
 * from the text line boxes), so no half line or faded residual shows
 * above 「全文」 and no blank zone is reserved for one. Falls back to
 * the CSS `1.7em * 6` clip when measurement is unavailable.
 */
function applyCollapsedHeight(body: HTMLElement): void {
  try {
    const rects: LineRectLike[] = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let node = walker.nextNode();
    while (node) {
      if (node.textContent?.trim()) {
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          rects.push({
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          });
        }
      }
      node = walker.nextNode();
    }
    const height = collapsedHeightForLineRects(
      rects,
      body.getBoundingClientRect().top,
    );
    if (height !== null) body.style.maxHeight = `${height}px`;
    else body.style.removeProperty("max-height");
  } catch {
    body.style.removeProperty("max-height");
  }
}

function collapseBody(body: HTMLElement): void {
  // Measure before clipping so line boxes are the expanded layout's.
  applyCollapsedHeight(body);
  body.classList.add("is-collapsed");
}

function expandBody(body: HTMLElement): void {
  body.classList.remove("is-collapsed");
  body.style.removeProperty("max-height");
}

export function initCollapsibles(root: QueryRoot): void {
  root
    .querySelectorAll<HTMLElement>("[data-collapsible]")
    .forEach((wrap) => {
      if (wrap.dataset.collapseReady === "1") return;
      const body = wrap.querySelector<HTMLElement>("[data-post-body]");
      const toggle = wrap.querySelector<HTMLButtonElement>(
        "[data-expand-toggle]",
      );
      if (!body || !toggle) return;
      wrap.dataset.collapseReady = "1";
      const style = window.getComputedStyle(body);
      const lineHeight =
        parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.7;
      if (isOverflowingLines(body.scrollHeight, lineHeight)) {
        collapseBody(body);
        toggle.hidden = false;
        toggle.setAttribute("aria-expanded", "false");
        toggle.textContent = "全文";
      } else {
        expandBody(body);
        toggle.hidden = true;
      }
    });
}

/** Re-measure collapsed clips after viewport/font changes reflow text. */
function refreshCollapsedHeights(): void {
  document
    .querySelectorAll<HTMLElement>("[data-collapsible]")
    .forEach((wrap) => {
      const body = wrap.querySelector<HTMLElement>("[data-post-body]");
      const toggle = wrap.querySelector<HTMLButtonElement>(
        "[data-expand-toggle]",
      );
      if (
        body &&
        toggle &&
        !toggle.hidden &&
        toggle.getAttribute("aria-expanded") === "false"
      ) {
        applyCollapsedHeight(body);
      }
    });
}

function installExpandToggle(): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const toggle = target?.closest?.(
      "[data-expand-toggle]",
    ) as HTMLButtonElement | null;
    if (!toggle) return;
    const wrap = toggle.closest<HTMLElement>("[data-collapsible]");
    const body = wrap?.querySelector<HTMLElement>("[data-post-body]");
    if (!wrap || !body) return;
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    if (expanded) {
      collapseBody(body);
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "全文";
      // If the post top has scrolled out of view, bring it back (PRD 4.2).
      const article = wrap.closest<HTMLElement>(".tm-post");
      if (article && article.getBoundingClientRect().top < 0) {
        article.scrollIntoView({ block: "start" });
      }
    } else {
      expandBody(body);
      toggle.setAttribute("aria-expanded", "true");
      toggle.textContent = "收起";
    }
  });
}

// ---------------------------------------------------------- card -> detail

/**
 * Whole-card click to detail (2026-12-29, owner request): feed /
 * archive / pinned / auto-loaded cards carry data-detail-href; a click
 * anywhere on the card navigates EXCEPT on interactive descendants —
 * images (lightbox), body links, the 全文/收起 toggle, buttons and
 * form controls keep their own behaviour — and never while the reader
 * has a text selection (selecting/copying must not navigate). The
 * footer time is a real <a>, so keyboard / no-JS navigation works
 * without this handler; detail-page cards have no data-detail-href
 * and never self-navigate. Modifier/middle clicks keep browser
 * semantics via the time link instead of being hijacked here.
 */
export const CARD_NAV_EXCLUDE_SELECTOR =
  "a, button, input, textarea, select, label, [data-expand-toggle], [data-lightbox-item]";

export function cardNavigationHref(
  target: { closest?: (selector: string) => unknown } | null | undefined,
  selectionText: string,
): string | null {
  if (!target?.closest) return null;
  if (selectionText.trim().length > 0) return null;
  if (target.closest(CARD_NAV_EXCLUDE_SELECTOR)) return null;
  const card = target.closest("[data-detail-href]") as
    | { getAttribute?: (name: string) => string | null }
    | null;
  return card?.getAttribute?.("data-detail-href") || null;
}

function installCardNavigation(): void {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = cardNavigationHref(
      event.target as Element | null,
      window.getSelection()?.toString() ?? "",
    );
    if (href) window.location.assign(href);
  });
}

// --------------------------------------------------------------- load more

interface ApiMedia {
  id: string;
  url?: string;
  thumb_url: string;
  display_url: string;
  width: number | null;
  height: number | null;
  thumb_width: number | null;
  thumb_height: number | null;
  placeholder?: string | null;
}

interface ApiPost {
  id: string;
  title: string | null;
  content?: string;
  content_html: string;
  visibility?: string;
  pinned?: boolean;
  pinned_at?: number | null;
  mood?: string | null;
  city?: string | null;
  created_at: number;
  media: ApiMedia[];
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) =>
    (
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }) as Record<string, string>
    )[ch],
  );

// Mirrors the server PostCard / image grid markup (tm- classes) so
// appended posts look identical and join the lightbox delegation.
function mediaHtml(post: ApiPost): string {
  if (!post.media?.length) return "";
  const total = post.media.length;
  const visible = visibleImageCount(total);
  const overflow = overflowImageCount(total);
  const cols = gridColumnsForCount(total);
  const sizes = sizesForCount(total);
  const cell = (m: ApiMedia, i: number) => {
    const displayUrl = m.display_url || m.url || m.thumb_url;
    const known = Boolean(m.width && m.height);
    const pswp = `data-pswp-width="${m.width ?? 1200}" data-pswp-height="${m.height ?? 1200}"${
      known ? ' data-pswp-known="1"' : ' data-pswp-fallback="natural"'
    }`;
    if (i >= visible) {
      // Hidden lightbox anchor only: no <img>, no grid request (PRD 4.4).
      return `<a href="${escapeHtml(displayUrl)}" class="tm-lightbox-hidden" data-lightbox-item data-index="${i}" ${pswp} aria-hidden="true" tabindex="-1"></a>`;
    }
    const thumbUrl = m.thumb_url || displayUrl;
    const thumbW = m.thumb_width ?? 640;
    const srcset =
      thumbUrl !== displayUrl
        ? m.width && m.width > thumbW
          ? ` srcset="${escapeHtml(thumbUrl)} ${thumbW}w, ${escapeHtml(displayUrl)} ${m.width}w" sizes="${sizes}"`
          : ` srcset="${escapeHtml(thumbUrl)} ${thumbW}w" sizes="${sizes}"`
        : "";
    const dims =
      m.thumb_width && m.thumb_height
        ? ` width="${m.thumb_width}" height="${m.thumb_height}"`
        : "";
    const isOverflowCell = overflow > 0 && i === visible - 1;
    const label = isOverflowCell
      ? `查看全部 ${total} 张图片，还有 ${overflow} 张未显示`
      : total === 1
        ? "查看大图"
        : `查看第 ${i + 1} 张图片`;
    const overlay = isOverflowCell
      ? `<span class="tm-grid-more" aria-hidden="true">+${overflow}</span>`
      : "";
    const lqip = placeholderBackground(m.placeholder);
    const lqipSpan = `<span class="tm-lqip" aria-hidden="true"${lqip ? ` style="background-image:${escapeHtml(lqip)}"` : ""}></span>`;
    return `<a href="${escapeHtml(displayUrl)}" class="media-item" data-lightbox-item data-index="${i}" ${pswp} aria-label="${label}">${lqipSpan}<img class="tm-lqip-img" src="${escapeHtml(thumbUrl)}"${srcset}${dims} alt="动态图片 ${i + 1}" loading="lazy" decoding="async" /><span class="media-error" hidden>图片加载失败</span>${overlay}</a>`;
  };
  const cells = post.media.map((m, i) => cell(m, i)).join("");
  const gridClass =
    cols === 1 ? "tm-grid tm-grid-single" : `tm-grid tm-grid-${cols}`;
  return `<div class="${gridClass}" data-lightbox-group>${cells}</div>`;
}

const PIN_ICON =
  '<svg class="tm-pinned-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 7 3 3H7l3-3-1-7Z" /><path d="M12 14v7" /></svg>';

const LOCK_ICON =
  '<svg class="tm-private-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>';

function cardHtml(post: ApiPost): string {
  const id = escapeHtml(post.id);
  const assets = readAssets();
  const siteName = assets?.siteName || "Tiny Moments";
  const avatar = assets?.avatarUrl
    ? `<img class="tm-post-avatar" src="${escapeHtml(assets.avatarUrl)}" width="38" height="38" alt="" loading="lazy" decoding="async" />`
    : `<span class="tm-post-avatar tm-post-avatar-fallback" aria-hidden="true">${escapeHtml([...siteName.trim()][0] ?? "T")}</span>`;
  // content_html is sanitized by the server-side restricted renderer.
  const hasBody = Boolean(post.content_html?.trim());
  const maybeLong = hasBody && likelyLongPost(post.content ?? "");
  const body = hasBody
    ? `<div class="tm-post-body-wrap" data-collapsible><div class="tm-markdown tm-post-body${maybeLong ? " is-collapsed" : ""}" data-post-body>${post.content_html}</div><button type="button" class="tm-post-more" data-expand-toggle aria-expanded="false" hidden>全文</button></div>`
    : "";
  const pinBadge =
    post.pinned || post.pinned_at
      ? `<span class="tm-pinned-badge">${PIN_ICON}置顶</span>`
      : "";
  const badge =
    post.visibility === "private"
      ? `<span class="tm-private-badge">${LOCK_ICON}仅自己可见</span>`
      : "";
  const marks =
    pinBadge || badge ? `<span class="tm-post-marks">${pinBadge}${badge}</span>` : "";
  const head = `<div class="tm-post-head">${avatar}<span class="tm-post-author">${escapeHtml(siteName)}</span>${marks}</div>`;
  const label = cardTimeLabel(post.created_at);
  const detailHref = `/post/${id}`;
  const mood = moodOption(post.mood);
  const meta =
    mood || post.city
      ? `<span class="tm-post-meta">${mood ? `<span class="tm-post-mood"><span aria-hidden="true">${mood.icon}</span> ${escapeHtml(mood.label)}</span>` : ""}${post.city ? `<span class="tm-post-city"><span aria-hidden="true">📍</span> ${escapeHtml(post.city)}</span>` : ""}</span>`
      : "";
  const foot = `<div class="tm-post-foot"><a class="tm-post-time tm-post-detail-link" href="${detailHref}" aria-label="查看 ${escapeHtml(label)} 的动态详情"><time datetime="${new Date(post.created_at).toISOString()}">${escapeHtml(label)}</time></a>${meta}</div>`;
  return `<article class="tm-post is-clickable" id="post-${id}" data-post-id="${id}" data-detail-href="${detailHref}">${head}${body}${mediaHtml(post)}${foot}</article>`;
}

function appendPost(timeline: HTMLElement, post: ApiPost): void {
  // Never duplicate a card already on the page (pinned section / retry).
  if (document.getElementById(`post-${post.id}`)) return;
  // Continuous card feed: append straight into the timeline, no
  // date-group heading is ever inserted across pages.
  const wrapper = document.createElement("div");
  wrapper.innerHTML = cardHtml(post);
  const node = wrapper.firstElementChild as HTMLElement | null;
  if (!node) return;
  watchBrokenImages(node);
  watchLqipImages(node);
  enhanceEmbeds(node);
  timeline.appendChild(node);
  initCollapsibles(node);
}

/**
 * Auto-load + manual fallback (2026-12-29): an IntersectionObserver on
 * the sentinel below the timeline fetches the next cursor page as the
 * reader nears the bottom (600px root margin); the 加载更多 link stays
 * as the manual/retry control (and as a real link it still paginates
 * with JS disabled). One in-flight request at a time; a failure stops
 * auto-load until the reader taps retry, so a dead network cannot spin.
 * Archive views carry data-month so paging stays inside that month.
 * Appended cards reuse appendPost, so 全文 collapse, broken-image
 * notes and the delegated lightbox all keep working.
 */
function installLoadMore(): void {
  const loadMore = document.getElementById(
    "load-more",
  ) as HTMLAnchorElement | null;
  const timeline = document.getElementById("timeline");
  if (!loadMore || !timeline) return;
  const status = document.getElementById("load-more-status");
  const sentinel = document.getElementById("load-more-sentinel");
  const month = loadMore.getAttribute("data-month");
  let loading = false;
  let failed = false;
  let observer: IntersectionObserver | null = null;

  const nearBottom = (): boolean => {
    const target = sentinel ?? loadMore;
    if (!target.isConnected) return false;
    return target.getBoundingClientRect().top <= window.innerHeight + 600;
  };

  async function loadNext(): Promise<void> {
    if (loading || !loadMore!.isConnected) return;
    const cursor = loadMore!.getAttribute("data-cursor") ?? "";
    if (!cursor) return;
    loading = true;
    failed = false;
    loadMore!.setAttribute("aria-busy", "true");
    loadMore!.setAttribute("aria-disabled", "true");
    loadMore!.textContent = "加载中…";
    if (status) status.textContent = "加载中…";
    try {
      const monthQuery = month ? `&month=${encodeURIComponent(month)}` : "";
      const res = await fetch(
        `/api/posts?limit=10&cursor=${encodeURIComponent(cursor)}${monthQuery}`,
      );
      const body = (await res.json()) as {
        ok: boolean;
        data?: { posts: ApiPost[]; next_cursor: string | null };
        posts?: ApiPost[];
        next_cursor?: string | null;
        error?: { message: string };
      };
      const data = body.data ?? body;
      if (!body.ok || !data.posts) {
        throw new Error(body.error?.message ?? "加载失败");
      }
      for (const post of data.posts) appendPost(timeline!, post);
      document.dispatchEvent(new CustomEvent("tm:posts-appended"));
      if (data.next_cursor) {
        loadMore!.setAttribute("data-cursor", data.next_cursor);
        loadMore!.href = `/?${month ? `month=${month}&` : ""}cursor=${encodeURIComponent(data.next_cursor)}`;
        loadMore!.textContent = "加载更多";
        if (status) status.textContent = "";
      } else {
        observer?.disconnect();
        loadMore!.remove();
        sentinel?.remove();
        if (status) status.textContent = "已经到底啦。";
      }
    } catch {
      failed = true;
      if (status) status.textContent = "加载失败，请重试。";
      loadMore!.textContent = "重试加载";
    } finally {
      loading = false;
      loadMore!.removeAttribute("aria-busy");
      loadMore!.removeAttribute("aria-disabled");
    }
    // Short pages can leave the sentinel still in range; keep filling
    // until it moves out of range (observer alone would not re-fire).
    if (!failed && loadMore!.isConnected && nearBottom()) void loadNext();
  }

  loadMore.addEventListener("click", (event) => {
    event.preventDefault();
    void loadNext();
  });

  if (typeof IntersectionObserver !== "undefined" && sentinel) {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !failed) {
          void loadNext();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(sentinel);
  }
}

/**
 * Photo-wall auto-load (2026-12-29): same observer/manual pattern as
 * the feed, but the server returns a rendered HTML fragment
 * (/photos?fragment=1&cursor=…) with the next cursor in the
 * X-Next-Cursor header, so wall markup has a single source. A failure
 * stops auto-load and the link becomes the retry control; with JS off
 * the link simply renders that page server-side.
 */
function installPhotoLoadMore(): void {
  const loadMore = document.getElementById(
    "photos-load-more",
  ) as HTMLAnchorElement | null;
  const wall = document.getElementById("photo-wall");
  if (!loadMore || !wall) return;
  const status = document.getElementById("photos-load-more-status");
  const sentinel = document.getElementById("photos-load-more-sentinel");
  let loading = false;
  let failed = false;
  let observer: IntersectionObserver | null = null;

  const nearBottom = (): boolean => {
    const target = sentinel ?? loadMore;
    if (!target.isConnected) return false;
    return target.getBoundingClientRect().top <= window.innerHeight + 600;
  };

  async function loadNext(): Promise<void> {
    if (loading || !loadMore!.isConnected) return;
    const cursor = loadMore!.getAttribute("data-cursor") ?? "";
    if (!cursor) return;
    loading = true;
    failed = false;
    loadMore!.setAttribute("aria-busy", "true");
    loadMore!.setAttribute("aria-disabled", "true");
    loadMore!.textContent = "加载中…";
    if (status) status.textContent = "加载中…";
    try {
      const res = await fetch(
        `/photos?fragment=1&cursor=${encodeURIComponent(cursor)}`,
        { headers: { accept: "text/html" } },
      );
      if (!res.ok) throw new Error("加载失败");
      const html = await res.text();
      const nextCursor = res.headers.get("x-next-cursor");
      const holder = document.createElement("div");
      holder.innerHTML = html;
      watchBrokenImages(holder);
      watchLqipImages(holder);
      // Month-group continuity: if the fragment's first group is the
      // same month as the wall's last group, merge its cells into
      // that grid instead of repeating the month label.
      const lastGroup = wall!.querySelector<HTMLElement>(
        ".tm-photo-group:last-of-type",
      );
      const firstGroup = holder.querySelector<HTMLElement>(".tm-photo-group");
      if (
        lastGroup &&
        firstGroup &&
        lastGroup.dataset.monthKey &&
        lastGroup.dataset.monthKey === firstGroup.dataset.monthKey
      ) {
        const lastGrid = lastGroup.querySelector(".tm-photo-grid");
        const firstGrid = firstGroup.querySelector(".tm-photo-grid");
        if (lastGrid && firstGrid) {
          while (firstGrid.firstElementChild) {
            lastGrid.appendChild(firstGrid.firstElementChild);
          }
          firstGroup.remove();
        }
      }
      while (holder.firstElementChild) {
        wall!.appendChild(holder.firstElementChild);
      }
      if (nextCursor) {
        loadMore!.setAttribute("data-cursor", nextCursor);
        loadMore!.href = `/photos?cursor=${encodeURIComponent(nextCursor)}`;
        loadMore!.textContent = "加载更多";
        if (status) status.textContent = "";
      } else {
        observer?.disconnect();
        loadMore!.remove();
        sentinel?.remove();
        if (status) status.textContent = "已经到底啦。";
      }
    } catch {
      failed = true;
      if (status) status.textContent = "加载失败，请重试。";
      loadMore!.textContent = "重试加载";
    } finally {
      loading = false;
      loadMore!.removeAttribute("aria-busy");
      loadMore!.removeAttribute("aria-disabled");
    }
    if (!failed && loadMore!.isConnected && nearBottom()) void loadNext();
  }

  loadMore.addEventListener("click", (event) => {
    event.preventDefault();
    void loadNext();
  });

  if (typeof IntersectionObserver !== "undefined" && sentinel) {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !failed) {
          void loadNext();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(sentinel);
  }
}

/** Back-to-top (2026-12-29): appears after one screen of scrolling. */
function installBackToTop(): void {
  const button = document.getElementById(
    "back-to-top",
  ) as HTMLButtonElement | null;
  if (!button) return;
  const update = () => {
    button.hidden = window.scrollY <= window.innerHeight;
  };
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  update();
  button.addEventListener("click", () => {
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  });
}

// --------------------------------------------------------------------- init

if (typeof document !== "undefined") {
  document.documentElement.classList.add("tm-js");
  watchBrokenImages(document);
  watchLqipImages(document);
  enhanceEmbeds(document);
  // Capture-phase error listener covers images appended later (error
  // events do not bubble).
  document.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (
        target instanceof HTMLImageElement &&
        target.closest(".tm-media-item, .media-item")
      ) {
        markBroken(target);
      }
    },
    true,
  );
  installLightboxInterception();
  installExpandToggle();
  installCardNavigation();
  // Publish-then-locate: bring the just-published post into view.
  const located = document.querySelector<HTMLElement>(".tm-post.is-located");
  if (located) {
    window.requestAnimationFrame(() => {
      located.scrollIntoView({ block: "center" });
    });
    // Fade is CSS (2.6s forwards); removing the class on the same
    // timer also ends the static reduced-motion highlight.
    scheduleLocatedClear(located);
  }
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshCollapsedHeights, 150);
  });
  document.fonts?.ready.then(refreshCollapsedHeights).catch(() => {});
  installDeleteUndo();
  installLoadMore();
  installPhotoLoadMore();
  installBackToTop();
  initCollapsibles(document);
}
