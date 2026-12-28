// Public pages: broken-image placeholders + cursor "load more" (PRD v1.1 4.2).
// The PhotoSwipe lightbox lives in lightbox.ts; EasyMDE is never loaded here.

export function markBroken(img: HTMLImageElement): void {
  img.classList.add("is-broken");
  const holder = img.closest(".media-item");
  const note = holder?.querySelector<HTMLElement>(".media-error");
  if (note) note.hidden = false;
}

interface QueryRoot {
  querySelectorAll<T extends Element>(selectors: string): NodeListOf<T>;
}

export function watchBrokenImages(root: QueryRoot): void {
  root.querySelectorAll<HTMLImageElement>(".media-item img").forEach((img) => {
    img.addEventListener("error", () => markBroken(img));
    if (img.complete && img.naturalWidth === 0 && img.src) markBroken(img);
  });
}

watchBrokenImages(document);

// ---- Load more (cursor pagination, appends without resetting scroll) ----
interface ApiMedia {
  id: string;
  url: string;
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

const loadMore = document.getElementById("load-more") as HTMLButtonElement | null;
if (loadMore) {
  const status = document.getElementById("load-more-status") as HTMLElement;
  const timeline = document.getElementById("timeline") as HTMLElement;
  let loading = false;

  const escapeHtml = (value: string): string =>
    value.replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string,
    );

  const formatTime = (ts: number): string =>
    new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ts));

  // Mirrors src/components/image-grid.tsx + post-card.tsx markup so appended
  // posts look identical and are picked up by the lightbox delegation.
  function mediaHtml(post: ApiPost): string {
    if (post.media.length === 0) return "";
    const altFor = (i: number) =>
      post.title ? `${escapeHtml(post.title)} · 图片 ${i + 1}` : `动态图片 ${i + 1}`;
    // Mirrors image-grid.tsx home rendering: thumb + srcset/sizes, lazy,
    // anchor to display with D1 dimensions for PhotoSwipe (PRD 10.6).
    const sizes =
      post.media.length === 1
        ? "(max-width: 640px) 100vw, 640px"
        : post.media.length === 2 || post.media.length === 4
          ? "(max-width: 640px) 50vw, 320px"
          : "(max-width: 640px) 33vw, 213px";
    const cell = (m: ApiMedia, i: number, single: boolean) => {
      const known = m.width && m.height;
      const thumbW = m.thumb_width ?? 480;
      const srcset =
        m.thumb_url !== m.display_url && m.width && m.width > thumbW
          ? ` srcset="${m.thumb_url} ${thumbW}w, ${m.display_url} ${m.width}w" sizes="${sizes}"`
          : m.thumb_url !== m.display_url
            ? ` srcset="${m.thumb_url} ${thumbW}w" sizes="${sizes}"`
            : "";
      const dims =
        m.thumb_width && m.thumb_height
          ? ` width="${m.thumb_width}" height="${m.thumb_height}"`
          : "";
      const pswp = `data-pswp-width="${m.width ?? 1200}" data-pswp-height="${m.height ?? 1200}"${known ? ' data-pswp-known="1"' : ' data-pswp-fallback="natural"'}`;
      const imgClass = single
        ? "mx-auto max-h-[70dvh] w-auto max-w-full object-contain"
        : "absolute inset-0 h-full w-full object-cover";
      const anchorClass = single
        ? "media-item relative block cursor-zoom-in overflow-hidden rounded-lg bg-base-200"
        : "media-item relative block aspect-square cursor-zoom-in overflow-hidden rounded-lg bg-base-200";
      const ratio =
        single && known ? ` style="aspect-ratio: ${m.width} / ${m.height}"` : "";
      return `<a href="${m.display_url}" class="${anchorClass}" data-lightbox-item data-index="${i}" ${pswp} aria-label="查看${single ? "大图" : `第 ${i + 1} 张图片`}"${ratio}><img src="${m.thumb_url}"${srcset}${dims} alt="${altFor(i)}" loading="lazy" decoding="async" class="${imgClass}" /><span class="media-error absolute inset-0 flex items-center justify-center bg-base-200 px-1 text-center text-sm text-base-content/55" hidden>图片加载失败</span></a>`;
    };
    if (post.media.length === 1) {
      return `<div class="mt-3" data-lightbox-group>${cell(post.media[0], 0, true)}</div>`;
    }
    const cols = post.media.length === 2 || post.media.length === 4 ? "grid-cols-2" : "grid-cols-3";
    const cells = post.media.map((m, i) => cell(m, i, false)).join("");
    return `<div class="mt-3 grid gap-1.5 sm:gap-2 ${cols}" data-lightbox-group>${cells}</div>`;
  }

  function cardHtml(post: ApiPost): string {
    const title = post.title
      ? `<h2 class="mt-1 text-xl font-bold leading-snug"><a href="/post/${post.id}" class="text-base-content no-underline">${escapeHtml(post.title)}</a></h2>`
      : "";
    // content_html is sanitized by the server-side restricted renderer.
    const body = post.content_html.trim()
      ? `<div class="markdown mt-2">${post.content_html}</div>`
      : "";
    return `<article class="py-6" data-post-id="${post.id}"><div class="flex flex-wrap items-center gap-x-2 text-sm text-base-content/55"><time datetime="${new Date(post.created_at).toISOString()}">${formatTime(post.created_at)}</time><a href="/post/${post.id}" class="-mr-2 ml-auto inline-flex min-h-11 items-center px-2 text-primary">详情</a></div>${title}${body}${mediaHtml(post)}</article>`;
  }

  loadMore.addEventListener("click", async () => {
    if (loading) return;
    loading = true;
    loadMore.disabled = true;
    status.textContent = "加载中…";
    try {
      const cursor = loadMore.getAttribute("data-cursor") ?? "";
      const res = await fetch(`/api/posts?limit=10&cursor=${encodeURIComponent(cursor)}`);
      const body = (await res.json()) as {
        ok: boolean;
        data?: { posts: ApiPost[]; next_cursor: string | null };
        error?: { message: string };
      };
      if (!body.ok || !body.data) throw new Error(body.error?.message ?? "加载失败");
      for (const post of body.data.posts) {
        const wrapper = document.createElement("div");
        wrapper.innerHTML = cardHtml(post);
        const node = wrapper.firstElementChild as HTMLElement;
        watchBrokenImages(node);
        timeline.appendChild(node);
      }
      // Let lightbox.ts refresh PhotoSwipe dimensions for the new images.
      document.dispatchEvent(new CustomEvent("tm:posts-appended"));
      if (body.data.next_cursor) {
        loadMore.setAttribute("data-cursor", body.data.next_cursor);
        loadMore.disabled = false;
        status.textContent = "";
      } else {
        loadMore.remove();
        status.textContent = "已经到底啦。";
      }
    } catch {
      status.textContent = "加载失败，请重试。";
      loadMore.disabled = false;
    } finally {
      loading = false;
    }
  });
}
