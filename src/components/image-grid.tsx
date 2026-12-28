import { resolveVersions } from "../lib/images";
import { mediaUrls, type PostWithMedia } from "../services/store";
import type { MediaRow } from "../types";

/**
 * Image grid per PRD v1.2 sections 4.4/4.5/10.6:
 * 1 -> single large image at natural ratio (max 70dvh, contain)
 * 2 -> 2 cols, 3 -> 3 cols, 4 -> 2x2, 5-12 -> 3 cols, all 1:1 cells.
 * Home loads thumb + srcset/sizes with loading="lazy"; the detail page
 * loads display (first image fetchpriority="high"). The anchor always
 * points at display for PhotoSwipe, with real D1 dimensions when known;
 * legacy single-version images fall back to their one URL and let the
 * lightbox read natural size on the client.
 */
function gridColsClass(count: number): string {
  if (count === 2 || count === 4) return "grid-cols-2";
  return "grid-cols-3";
}

function sizesFor(count: number): string {
  if (count === 1) return "(max-width: 640px) 100vw, 640px";
  if (count === 2 || count === 4) return "(max-width: 640px) 50vw, 320px";
  return "(max-width: 640px) 33vw, 213px";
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
  const thumbW = resolved.thumbWidth ?? 480;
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

  if (media.length === 1) {
    const m = media[0];
    const img = cellImage(m, detail, 1);
    const resolved = resolveVersions(m);
    const ratio =
      resolved.width && resolved.height
        ? `aspect-ratio: ${resolved.width} / ${resolved.height}`
        : undefined;
    return (
      <div class="mt-3" data-lightbox-group>
        <a
          {...anchorAttrs(m)}
          class="media-item relative block cursor-zoom-in overflow-hidden rounded-lg bg-base-200"
          data-lightbox-item
          data-index="0"
          aria-label="查看大图"
          style={ratio}
        >
          <img
            src={img.src}
            srcset={img.srcset}
            sizes={img.sizes}
            width={img.width}
            height={img.height}
            alt={altFor(0)}
            loading={detail ? "eager" : "lazy"}
            fetchpriority={detail ? "high" : undefined}
            decoding="async"
            class="mx-auto max-h-[70dvh] w-auto max-w-full object-contain"
          />
          <span class="media-error absolute inset-0 flex items-center justify-center bg-base-200 text-sm text-base-content/55" hidden>
            图片加载失败
          </span>
        </a>
      </div>
    );
  }

  return (
    <div class={`mt-3 grid gap-1.5 sm:gap-2 ${gridColsClass(media.length)}`} data-lightbox-group>
      {media.map((m, index) => {
        const img = cellImage(m, detail, media.length);
        return (
          <a
            {...anchorAttrs(m)}
            class="media-item relative block aspect-square cursor-zoom-in overflow-hidden rounded-lg bg-base-200"
            data-lightbox-item
            data-index={String(index)}
            aria-label={`查看第 ${index + 1} 张图片`}
          >
            <img
              src={img.src}
              srcset={img.srcset}
              sizes={img.sizes}
              width={img.width}
              height={img.height}
              alt={altFor(index)}
              loading={detail && index === 0 ? "eager" : "lazy"}
              fetchpriority={detail && index === 0 ? "high" : undefined}
              decoding="async"
              class="absolute inset-0 h-full w-full object-cover"
            />
            <span class="media-error absolute inset-0 flex items-center justify-center bg-base-200 px-1 text-center text-sm text-base-content/55" hidden>
              图片加载失败
            </span>
          </a>
        );
      })}
    </div>
  );
}
