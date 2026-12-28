/**
 * Embed card enhancement (PRD 21.19/21.20), shared by public pages
 * and the writing-desk preview.
 *
 * Server rendering emits placeholder cards (data-embed). This module
 * fills title/cover via our own /api/embeds/meta proxy (the page
 * itself never contacts NetEase/Bilibili before a click, cover image
 * excepted once metadata returns), and only on an explicit play
 * click swaps in the official player iframe — no autoplay, no
 * preloaded player. Metadata failure keeps the placeholder card,
 * whose ↗ link still reaches the original.
 */

interface EmbedMetaResponse {
  ok: boolean;
  data?: {
    title: string | null;
    subtitle: string | null;
    cover: string | null;
    duration: string | null;
    player_url: string | null;
  };
}

const metaCache = new Map<string, Promise<EmbedMetaResponse["data"] | null>>();

function fetchMeta(url: string): Promise<EmbedMetaResponse["data"] | null> {
  let pending = metaCache.get(url);
  if (!pending) {
    pending = fetch(`/api/embeds/meta?url=${encodeURIComponent(url)}`)
      .then((res) => res.json() as Promise<EmbedMetaResponse>)
      .then((body) => (body.ok ? (body.data ?? null) : null))
      .catch(() => null);
    metaCache.set(url, pending);
  }
  return pending;
}

function enhanceCard(card: HTMLElement): void {
  if (card.dataset.embedReady === "1") return;
  card.dataset.embedReady = "1";
  const url = card.dataset.embedUrl ?? "";
  const play = card.querySelector<HTMLButtonElement>("[data-embed-play]");
  let playerUrl: string | null = null;

  if (url) {
    void fetchMeta(url).then((meta) => {
      if (!meta) return;
      playerUrl = meta.player_url;
      const title = card.querySelector<HTMLElement>("[data-embed-title]");
      const sub = card.querySelector<HTMLElement>("[data-embed-sub]");
      const cover = card.querySelector<HTMLElement>("[data-embed-cover]");
      if (title && meta.title) title.textContent = meta.title;
      if (sub) {
        const parts = [meta.subtitle, meta.duration].filter(Boolean);
        if (parts.length) sub.textContent = parts.join(" · ");
      }
      if (cover && meta.cover) {
        const img = document.createElement("img");
        img.src = meta.cover;
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        img.addEventListener("error", () => img.remove());
        cover.textContent = "";
        cover.appendChild(img);
        card.classList.add("has-cover");
      }
      if (play && meta.title) {
        play.setAttribute("aria-label", `播放：${meta.title}`);
      }
    });
  }

  card
    .querySelector<HTMLElement>("[data-embed-cover]")
    ?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      play?.click();
    });

  play?.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const start = (resolvedPlayerUrl: string | null) => {
      if (!resolvedPlayerUrl) {
        // Degrade: open the original link instead of a dead button.
        if (url) window.open(url, "_blank", "noopener");
        return;
      }
      const isSong = card.dataset.embedType === "netease-song";
      const iframe = document.createElement("iframe");
      iframe.src = resolvedPlayerUrl;
      iframe.className = "tm-embed-frame";
      iframe.title =
        card.querySelector<HTMLElement>("[data-embed-title]")?.textContent ??
        (isSong ? "网易云音乐播放器" : "哔哩哔哩播放器");
      iframe.loading = "lazy";
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      iframe.allow = isSong
        ? "autoplay; encrypted-media"
        : "autoplay; fullscreen; picture-in-picture; encrypted-media";
      iframe.allowFullscreen = true;
      card.replaceChildren(iframe);
      card.classList.add("is-playing");
    };
    if (playerUrl) start(playerUrl);
    else if (url) void fetchMeta(url).then((meta) => start(meta?.player_url ?? null));
    else start(null);
  });
}

export function enhanceEmbeds(root: {
  querySelectorAll<T extends Element>(selectors: string): NodeListOf<T>;
}): void {
  root
    .querySelectorAll<HTMLElement>("[data-embed]")
    .forEach((card) => enhanceCard(card));
}
