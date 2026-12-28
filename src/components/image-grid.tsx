import {
  gridColumnsForCount,
  overflowImageCount,
  sizesForCount,
  visibleImageCount,
} from "../lib/feed-layout";
import { resolveVersions } from "../lib/images";
import { placeholderBackground } from "../lib/placeholder";
import { mediaUrls, type PostWithMedia } from "../services/store";
import type { MediaRow } from "../types";

/**
 * Image grid per PRD v1.4 sections 4.4 / 4.5 / 10.6: feed/archive
 * cards show at most 3 images (1 large at natural ratio, 2 side by
 * side, 3 in a row, 1:1 cells); beyond 3 the third cell carries a
 * "+N" overlay (N = total - 3) and the remaining images exist only
 * as hidden lightbox anchors — no <img>, so no grid request fires
 * for them — while PhotoSwipe still browses all (max 12).
 * Detail page (2026-12-29 owner request): ALL images are shown
 * (max 12, three-column square grid, no folding, no "+N"); a single
 * image keeps its large natural ratio. Home loads thumb +
 * srcset/sizes lazily; detail loads display (first eager).
 * media-item / media-error class names are kept for app.ts.
 */
function gridClass(total: number, detail: boolean): string {
  if (detail && total > 1) return "tm-grid tm-grid-3 tm-grid-detail";
  const cols = gridColumnsForCount(total);
  return cols === 1 ? "tm-grid tm-grid-single" : `tm-grid tm-grid-${cols}`;
}

interface CellImage {
  src: string;
  srcset?: string;
  sizes?: string;
  width?: number;
  height?: number;
}

function cellImage(m: MediaRow, detail: boolean, total: number): CellImage {
  const resolved = resolveVersions(m);
  const urls = mediaUrls(m);
  if (resolved.legacy || (detail && total === 1)) {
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
    sizes: detail ? sizesForCount(3) : sizesForCount(total),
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
    ...(known ? { "data-pswp-known": "1" } : { "data-pswp-fallback": "natural" }),
  };
}

export function ImageGrid(props: { post: PostWithMedia; detail?: boolean }) {
  const { post } = props;
  const detail = props.detail ?? false;
  const media = post.media;
  const total = media.length;
  if (total === 0) return null;
  const visible = detail ? total : visibleImageCount(total);
  const overflow = detail ? 0 : overflowImageCount(total);

  return (
    <div class={gridClass(total, detail)} data-lightbox-group>
      {media.map((m, index) => {
        if (index >= visible) {
          // Hidden lightbox anchor: carries display URL + dimensions for
          // PhotoSwipe but no <img>, so nothing is fetched until the
          // lightbox opens (PRD 4.4).
          return (
            <a
              {...anchorAttrs(m)}
              class="tm-lightbox-hidden"
              data-lightbox-item
              data-index={String(index)}
              aria-hidden="true"
              tabindex={-1}
            ></a>
          );
        }
        const img = cellImage(m, detail, total);
        const lqip = placeholderBackground(m.placeholder);
        const first = detail && index === 0;
        const isOverflowCell = overflow > 0 && index === visible - 1;
        return (
          <a
            {...anchorAttrs(m)}
            class="media-item"
            data-lightbox-item
            data-index={String(index)}
            aria-label={
              isOverflowCell
                ? `查看全部 ${total} 张图片，还有 ${overflow} 张未显示`
                : total === 1
                  ? "查看大图"
                  : `查看第 ${index + 1} 张图片`
            }
          >
            <span
              class="tm-lqip"
              aria-hidden="true"
              style={lqip ? `background-image:${lqip}` : undefined}
            ></span>
            <img
              class="tm-lqip-img"
              src={img.src}
              srcset={img.srcset}
              sizes={img.sizes}
              width={img.width}
              height={img.height}
              alt={`动态图片 ${index + 1}`}
              loading={first ? "eager" : "lazy"}
              fetchpriority={first ? "high" : undefined}
              decoding="async"
            />
            <span class="media-error" hidden>
              图片加载失败
            </span>
            {isOverflowCell ? (
              <span class="tm-grid-more" aria-hidden="true">
                +{overflow}
              </span>
            ) : null}
          </a>
        );
      })}
    </div>
  );
}
