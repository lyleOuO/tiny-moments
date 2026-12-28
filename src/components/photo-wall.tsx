import { resolveVersions } from "../lib/images";
import { formatCardTime } from "../lib/util";
import { mediaUrls, type PhotoWallItem } from "../services/store";

/**
 * Photo wall items (2026-12-29): CSS-columns masonry (2 columns on
 * phones, 3 wider) so every image keeps its natural ratio — width/
 * height attributes reserve the box before the lazy thumb loads, no
 * CLS. Clicking opens PhotoSwipe over the whole loaded wall; under
 * each image a caption row carries the post date and a 「原动态」 link
 * back to the post (the chosen jump-back entry). Private images only
 * ever reach the admin and carry a lock pill.
 */
export function PhotoWallItemView(props: {
  item: PhotoWallItem;
  timeZone: string;
}) {
  const { item } = props;
  const m = item.media;
  const resolved = resolveVersions(m);
  const urls = mediaUrls(m);
  const known = resolved.width && resolved.height;
  const isPrivate = item.visibility === "private";
  const thumbW = resolved.thumbWidth ?? 640;
  const displayW = resolved.width ?? undefined;
  const srcset = resolved.legacy
    ? undefined
    : displayW && displayW > thumbW
      ? `${urls.thumbUrl} ${thumbW}w, ${urls.displayUrl} ${displayW}w`
      : `${urls.thumbUrl} ${thumbW}w`;
  return (
    <figure class="tm-photo">
      <a
        href={urls.displayUrl}
        class="media-item tm-photo-item"
        data-lightbox-item
        data-pswp-width={String(resolved.width ?? 1200)}
        data-pswp-height={String(resolved.height ?? 1200)}
        {...(known
          ? { "data-pswp-known": "1" }
          : { "data-pswp-fallback": "natural" })}
        aria-label={isPrivate ? "查看大图（仅自己可见）" : "查看大图"}
      >
        <img
          src={urls.thumbUrl}
          srcset={srcset}
          sizes="(max-width: 639px) 50vw, 220px"
          width={resolved.thumbWidth ?? resolved.width ?? undefined}
          height={resolved.thumbHeight ?? resolved.height ?? undefined}
          alt="动态图片"
          loading="lazy"
          decoding="async"
        />
        <span class="media-error" hidden>
          图片加载失败
        </span>
        {isPrivate ? (
          <span class="tm-photo-lock">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            仅自己可见
          </span>
        ) : null}
      </a>
      <figcaption class="tm-photo-caption">
        <time datetime={new Date(item.postCreatedAt).toISOString()}>
          {formatCardTime(item.postCreatedAt, Date.now(), props.timeZone)}
        </time>
        <a class="tm-photo-origin" href={`/post/${item.postId}`}>
          原动态
        </a>
      </figcaption>
    </figure>
  );
}
