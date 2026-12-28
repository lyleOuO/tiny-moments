import { resolveVersions } from "../lib/images";
import { mediaUrls, type PostWithMedia } from "../services/store";
import type { MediaRow } from "../types";

/**
 * Image grid per PRD v1.3 sections 4.4 / 4.5 / 10.6:
 * 1 -> single image at natural ratio (max 70dvh, contain)
 * 2 -> 2 cols, 3 -> 3 cols, 4 -> 2x2, 5-12 -> 3 cols, all 1:1 cells.
 * Home loads thumb (640px longest side) + srcset/sizes with
 * loading="lazy"; the detail page loads display (first image eager +
 * fetchpriority="high"). The anchor always points at display for
 * PhotoSwipe, with real D1 dimensions when known; legacy single-version
 * images fall back to their one URL and let the lightbox read natural
 * size on the client.
 *
 * No inline styles anywhere (CSP): the single-image ratio is reserved by
 * the img width/height attributes, grid cells by CSS aspect-ratio.
 * Layout lives in app.css (.tm-grid / .tm-grid-2 / .tm-grid-3 /
 * .tm-grid-single, 6px gap); media-item / media-error class names are
 * kept because app.ts depends on them for broken-image placeholders.
 */
function gridClass(count: number): string {
  if (count === 1) return "tm-grid tm-grid-single";
  if (count === 2 || count === 4) return "tm-grid tm-grid-2";
  return "tm-grid tm-grid-3";
}

/**
 * sizes, calibrated in PRD 4.4: 680px content column, 16px page gutters,
 * 6px grid gap (breakpoint 712px = 680 + 2*16).
 */
function sizesFor(count: number): string {
  if (count === 1) return "(max-width: 712px) calc(100vw - 32px), 680px";
  if (count === 2 || count === 4)
    return "(max-width: 712px) calc((100vw - 38px) / 2), 337px";
  return "(max-width: 712px) calc((100vw - 44px) / 3), 218px";
}

interface CellImage {
  src: string;
  srcset?: string;
  sizes?: string;
  width?: number;
  height?: number;
}

function cellImage(m: MediaRow, detail: boolean, count: number): CellImage {
  const resolved = resolveVersions(m);
  const urls = mediaUrls(m);
  if (detail || resolved.legacy) {
    return {
      src: urls.displayUrl,
      width: resolved.width ?? undefined,
      height: resolved.height ?? undefined,
    };
  }
  const thumbW = resolved.thumbWidth ?? 640;
  const displayW = resolved.width ?? undefined;
  return {
    src: urls.thumbUrl,
    srcset:
      displayW && displayW > thumbW
        ? `${urls.thumbUrl} ${thumbW}w, ${urls.displayUrl} ${displayW}w`
        : `${urls.thumbUrl} ${thumbW}w`,
    sizes: sizesFor(count),
    width: resolved.thumbWidth ?? undefined,
    height: resolved.thumbHeight ?? undefined,
  };
}

function anchorAttrs(m: MediaRow) {
  const resolved = resolveVersions(m);
  const urls = mediaUrls(m);
  const known = resolved.width && resolved.height;
  return {
    href: urls.displayUrl,
    "data-pswp-width": String(resolved.width ?? 1200),
    "data-pswp-height": String(resolved.height ?? 1200),
    // Lightbox must not overwrite D1 dimensions with the thumb's natural
    // size; only legacy/unknown images use the natural-size fallback.
    ...(known ? { "data-pswp-known": "1" } : { "data-pswp-fallback": "natural" }),
  };
}

export function ImageGrid(props: { post: PostWithMedia; detail?: boolean }) {
  const { post } = props;
  const detail = props.detail ?? false;
  const media = post.media;
  if (media.length === 0) return null;

  const altFor = (index: number) =>
    post.title ? `${post.title} · 图片 ${index + 1}` : `动态图片 ${index + 1}`;

  return (
    <div class={gridClass(media.length)} data-lightbox-group>
      {media.map((m, index) => {
        const img = cellImage(m, detail, media.length);
        const first = detail && index === 0;
        return (
          <a
            {...anchorAttrs(m)}
            class="media-item"
            data-lightbox-item
            data-index={String(index)}
            aria-label={
              media.length === 1 ? "查看大图" : `查看第 ${index + 1} 张图片`
            }
          >
            <img
              src={img.src}
              srcset={img.srcset}
              sizes={img.sizes}
              width={img.width}
              height={img.height}
              alt={altFor(index)}
              loading={first ? "eager" : "lazy"}
              fetchpriority={first ? "high" : undefined}
              decoding="async"
            />
            <span class="media-error" hidden>
              图片加载失败
            </span>
          </a>
        );
      })}
    </div>
  );
}
