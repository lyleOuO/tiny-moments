import type { PostWithMedia } from "../services/store";

/**
 * Image grid per PRD v1.1 section 4.4:
 * 1 -> single large image at natural ratio (max 70dvh, contain)
 * 2 -> 2 cols, 3 -> 3 cols, 4 -> 2x2, 5-12 -> 3 cols, all 1:1 cells.
 * Each cell is an <a> so PhotoSwipe (lightbox.ts) can open the original;
 * data-pswp-width/height start as placeholders and are corrected from the
 * loaded image's natural size on the client (no DB change, PRD 4.5).
 */
function gridColsClass(count: number): string {
  if (count === 2 || count === 4) return "grid-cols-2";
  return "grid-cols-3";
}

export function ImageGrid(props: { post: PostWithMedia; eagerFirst?: boolean }) {
  const { post } = props;
  const media = post.media;
  if (media.length === 0) return null;

  const altFor = (index: number) =>
    post.title ? `${post.title} · 图片 ${index + 1}` : `动态图片 ${index + 1}`;

  if (media.length === 1) {
    const m = media[0];
    return (
      <div class="mt-3" data-lightbox-group>
        <a
          href={`/media/${m.id}`}
          class="media-item relative block cursor-zoom-in overflow-hidden rounded-lg bg-base-200"
          data-lightbox-item
          data-index="0"
          data-pswp-width="1600"
          data-pswp-height="1200"
          aria-label="查看大图"
        >
          <img
            src={`/media/${m.id}`}
            alt={altFor(0)}
            loading={props.eagerFirst ? "eager" : "lazy"}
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
      {media.map((m, index) => (
        <a
          href={`/media/${m.id}`}
          class="media-item relative block aspect-square cursor-zoom-in overflow-hidden rounded-lg bg-base-200"
          data-lightbox-item
          data-index={String(index)}
          data-pswp-width="1200"
          data-pswp-height="1200"
          aria-label={`查看第 ${index + 1} 张图片`}
        >
          <img
            src={`/media/${m.id}`}
            alt={altFor(index)}
            loading={props.eagerFirst && index === 0 ? "eager" : "lazy"}
            decoding="async"
            class="absolute inset-0 h-full w-full object-cover"
          />
          <span class="media-error absolute inset-0 flex items-center justify-center bg-base-200 px-1 text-center text-sm text-base-content/55" hidden>
            图片加载失败
          </span>
        </a>
      ))}
    </div>
  );
}
