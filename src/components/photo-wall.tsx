import { resolveVersions } from "../lib/images";
import { placeholderBackground } from "../lib/placeholder";
import { excerptFromMarkdown, formatDateTime } from "../lib/util";
import { mediaUrls, type PhotoWallItem } from "../services/store";

/**
 * Photo album /photos (2026-12-29, Weibo 我的相册 reference): month
 * groups newest-first — a left label column (big 「12月」, small year
 * below unless it is the current year) beside a 3-column square-crop
 * grid (object-fit: cover, small gaps, no text inside the grid).
 * Clicking opens PhotoSwipe at the original ratio; the lightbox
 * shows the post's text excerpt below the image as a tappable block
 * jumping to the original post (data-post-* on the anchor, rendered
 * by lightbox.ts). Private images only ever
 * reach the admin and carry a lock corner badge. Auto-load fragments
 * render the same groups; app.ts merges a fragment's first group
 * into the wall's last group when the month continues across pages,
 * so the month label never repeats.
 */
export function photoMonthKey(ts: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}`;
}

export interface PhotoMonthGroup {
  key: string;
  year: string;
  month: string;
  items: PhotoWallItem[];
}

export function groupPhotosByMonth(
  photos: PhotoWallItem[],
  timeZone: string,
): PhotoMonthGroup[] {
  const groups: PhotoMonthGroup[] = [];
  for (const item of photos) {
    let key: string;
    try {
      key = photoMonthKey(item.postCreatedAt, timeZone);
    } catch {
      key = photoMonthKey(item.postCreatedAt, "Asia/Shanghai");
    }
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(item);
    } else {
      const [year, month] = key.split("-");
      groups.push({ key, year, month, items: [item] });
    }
  }
  return groups;
}

export function PhotoWallGroups(props: {
  photos: PhotoWallItem[];
  timeZone: string;
  now?: number;
}) {
  const groups = groupPhotosByMonth(props.photos, props.timeZone);
  let currentYear: string;
  try {
    currentYear = photoMonthKey(props.now ?? Date.now(), props.timeZone).slice(0, 4);
  } catch {
    currentYear = photoMonthKey(props.now ?? Date.now(), "Asia/Shanghai").slice(0, 4);
  }
  return (
    <>
      {groups.map((group) => (
        <section
          class="tm-photo-group"
          data-month-key={group.key}
          aria-label={`${group.year}年${Number(group.month)}月照片`}
        >
          <div class="tm-photo-month" aria-hidden="true">
            <span class="tm-photo-month-num">{group.month}月</span>
            {group.year !== currentYear ? (
              <span class="tm-photo-month-year">{group.year}</span>
            ) : null}
          </div>
          <div class="tm-photo-grid">
            {group.items.map((item) => (
              <PhotoWallItemView item={item} timeZone={props.timeZone} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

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
  // Short excerpt only (1–2 lines in the lightbox); the full text is
  // read on the original post via the 全文阅读 entry.
  const plain = excerptFromMarkdown(item.postContent ?? "", 10000);
  const caption = excerptFromMarkdown(item.postContent ?? "", 72);
  const truncated = plain.length > 72;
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
        data-post-url={`/post/${item.postId}`}
        data-post-caption={caption}
        data-post-truncated={truncated ? "1" : undefined}
        data-post-date={formatDateTime(item.postCreatedAt)}
      >
        <span
          class="tm-lqip"
          aria-hidden="true"
          style={
            placeholderBackground(m.placeholder)
              ? `background-image:${placeholderBackground(m.placeholder)}`
              : undefined
          }
        ></span>
        <img
          class="tm-lqip-img"
          src={urls.thumbUrl}
          srcset={srcset}
          sizes="(max-width: 712px) 30vw, 200px"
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
          <span class="tm-photo-lock" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <rect x="5" y="11" width="14" height="9" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
          </span>
        ) : null}
      </a>
    </figure>
  );
}
