/**
 * Public pages (PRD v1.3 4.2 / 4.5 / 10.6).
 *
 * - Broken-image placeholders.
 * - Cursor "load more" that appends into the date-grouped timeline,
 *   merging into the last day group when the next page starts on the
 *   same Asia/Shanghai day and opening a new group across days.
 * - PhotoSwipe is NOT loaded up front: the first image click injects
 *   the lightbox CSS/JS (URLs from the #tm-assets JSON) exactly once,
 *   then asks it to open via `tm:open-lightbox`. If loading fails the
 *   click degrades to opening the display image in a new window.
 * EasyMDE is never loaded here.
 */

const TIME_ZONE = "Asia/Shanghai";

// ------------------------------------------------------------ date helpers

const dayPartsFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Asia/Shanghai calendar day of a timestamp, as YYYY-MM-DD. */
export function shanghaiDayKey(timestamp: number): string {
  const parts = dayPartsFormat.formatToParts(new Date(timestamp));
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function shiftDayKey(dayKey: string, deltaDays: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d) + deltaDays * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Group heading for a day key: 今天 / 昨天 / YYYY年M月D日 (PRD 4.2). */
export function dayLabel(dayKey: string, now: number = Date.now()): string {
  const today = shanghaiDayKey(now);
  if (dayKey === today) return "今天";
  if (dayKey === shiftDayKey(today, -1)) return "昨天";
  const [y, m, d] = dayKey.split("-").map(Number);
  return `${y}年${m}月${d}日`;
}

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** HH:mm in Asia/Shanghai — the only time shown inside a day group. */
export function timeLabel(timestamp: number): string {
  return timeFormat.format(new Date(timestamp));
}

/** Grid `sizes` per column count (PRD 4.4: 680px column, 16px margins, 6px gaps). */
export function sizesForCount(count: number): string {
  if (count === 1) return "(max-width: 712px) calc(100vw - 32px), 680px";
  if (count === 2 || count === 4) {
    return "(max-width: 712px) calc((100vw - 38px) / 2), 337px";
  }
  return "(max-width: 712px) calc((100vw - 44px) / 3), 218px";
}

export function gridColumnsForCount(count: number): 1 | 2 | 3 {
  if (count === 1) return 1;
  if (count === 2 || count === 4) return 2;
  return 3;
}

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

// ------------------------------------------------------------- lightbox IO

interface TmAssets {
  lightboxJs?: string;
  lightboxCss?: string;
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
}

interface ApiPost {
  id: string;
  title: string | null;
  content_html: string;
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
  const count = post.media.length;
  const cols = gridColumnsForCount(count);
  const sizes = sizesForCount(count);
  const altFor = (i: number) =>
    post.title
      ? `${escapeHtml(post.title)} · 图片 ${i + 1}`
      : `动态图片 ${i + 1}`;
  const cell = (m: ApiMedia, i: number) => {
    const displayUrl = m.display_url || m.url || m.thumb_url;
    const thumbUrl = m.thumb_url || displayUrl;
    const known = Boolean(m.width && m.height);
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
    const pswp = `data-pswp-width="${m.width ?? 1200}" data-pswp-height="${m.height ?? 1200}"${
      known ? ' data-pswp-known="1"' : ' data-pswp-fallback="natural"'
    }`;
    const ratio =
      cols === 1 && known
        ? ` style="aspect-ratio: ${m.width} / ${m.height}"`
        : "";
    const imgClass =
      cols === 1 ? "tm-media-img tm-media-img--single" : "tm-media-img";
    return `<a href="${escapeHtml(displayUrl)}" class="tm-media-item media-item" data-lightbox-item data-index="${i}" ${pswp} aria-label="查看${cols === 1 ? "大图" : `第 ${i + 1} 张图片`}"${ratio}><img src="${escapeHtml(thumbUrl)}"${srcset}${dims} alt="${altFor(i)}" loading="lazy" decoding="async" class="${imgClass}" /><span class="tm-media-error media-error" hidden>图片加载失败</span></a>`;
  };
  const cells = post.media.map((m, i) => cell(m, i)).join("");
  const gridClass =
    cols === 1 ? "tm-grid tm-grid-single" : `tm-grid tm-grid-${cols}`;
  return `<div class="${gridClass}" data-lightbox-group>${cells}</div>`;
}

function cardHtml(post: ApiPost): string {
  const id = escapeHtml(post.id);
  const title = post.title
    ? `<h2 class="tm-post-title"><a href="/post/${id}">${escapeHtml(post.title)}</a></h2>`
    : "";
  // content_html is sanitized by the server-side restricted renderer.
  const body = post.content_html?.trim()
    ? `<div class="tm-markdown">${post.content_html}</div>`
    : "";
  return `<article class="tm-post" data-post-id="${id}"><div class="tm-post-meta"><time class="tm-post-time" datetime="${new Date(post.created_at).toISOString()}">${timeLabel(post.created_at)}</time><a href="/post/${id}" class="tm-post-detail">详情</a></div>${title}${body}${mediaHtml(post)}</article>`;
}

function appendPost(timeline: HTMLElement, post: ApiPost): void {
  const dayKey = shanghaiDayKey(post.created_at);
  const groups = timeline.querySelectorAll<HTMLElement>(
    ":scope > section.tm-day-group",
  );
  const lastGroup = groups[groups.length - 1] ?? null;

  let container: HTMLElement;
  if (lastGroup && lastGroup.dataset.dayKey === dayKey) {
    // Same Shanghai day as the previous page's tail: merge, no new heading.
    container =
      lastGroup.querySelector<HTMLElement>(".tm-day-posts") ?? lastGroup;
  } else {
    const section = document.createElement("section");
    section.className = "tm-day-group";
    section.dataset.dayKey = dayKey;
    const heading = document.createElement("h2");
    heading.className = "tm-day-group-title";
    heading.textContent = dayLabel(dayKey);
    const posts = document.createElement("div");
    posts.className = "tm-day-posts";
    section.appendChild(heading);
    section.appendChild(posts);
    timeline.appendChild(section);
    container = posts;
  }

  const wrapper = document.createElement("div");
  wrapper.innerHTML = cardHtml(post);
  const node = wrapper.firstElementChild as HTMLElement | null;
  if (!node) return;
  watchBrokenImages(node);
  container.appendChild(node);
}

function installLoadMore(): void {
  const loadMore = document.getElementById(
    "load-more",
  ) as HTMLButtonElement | null;
  const timeline = document.getElementById("timeline");
  if (!loadMore || !timeline) return;
  const status = document.getElementById("load-more-status");
  let loading = false;

  loadMore.addEventListener("click", async () => {
    if (loading) return;
    loading = true;
    loadMore.disabled = true;
    loadMore.setAttribute("aria-busy", "true");
    if (status) status.textContent = "加载中…";
    try {
      const cursor = loadMore.getAttribute("data-cursor") ?? "";
      const res = await fetch(
        `/api/posts?limit=10&cursor=${encodeURIComponent(cursor)}`,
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
      for (const post of data.posts) appendPost(timeline, post);
      document.dispatchEvent(new CustomEvent("tm:posts-appended"));
      if (data.next_cursor) {
        loadMore.setAttribute("data-cursor", data.next_cursor);
        loadMore.disabled = false;
        if (status) status.textContent = "";
      } else {
        loadMore.remove();
        if (status) status.textContent = "已经到底啦。";
      }
    } catch {
      if (status) status.textContent = "加载失败，请重试。";
      loadMore.disabled = false;
    } finally {
      loading = false;
      loadMore.removeAttribute("aria-busy");
    }
  });
}

// --------------------------------------------------------------------- init

if (typeof document !== "undefined") {
  watchBrokenImages(document);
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
  installLoadMore();
}
