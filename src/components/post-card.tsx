import { likelyLongPost } from "../lib/feed-layout";
import { renderMarkdown } from "../lib/markdown";
import { moodOption } from "../lib/post-meta";
import { formatCardTime } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import type { SiteSettings } from "../types";
import { ImageGrid } from "./image-grid";

/**
 * One moment as a card (2026-12-29 卡片式, after the Rin Moments
 * reference): solid card surface, small round avatar + site name top-left, pinned /
 * private markers top-right, body + image grid (max 3 +N, PhotoSwipe,
 * 「全文」 collapse unchanged), full date-time bottom-left. Pinned and
 * normal posts share the exact same card — only the marker differs.
 * No date-group headings anywhere: the feed is a continuous card list.
 * Detail is the same card with the body uncollapsed. Feed cards are
 * whole-card clickable to the detail page (app.ts delegation, with
 * image/link/全文/selection exclusions); the footer time is the real
 * keyboard-reachable detail link. Detail cards never self-navigate.
 */
export function PostCard(props: {
  post: PostWithMedia;
  settings?: SiteSettings;
  detail?: boolean;
  located?: boolean;
}) {
  const { post, detail } = props;
  const settings = props.settings;
  const siteName = settings?.site_name ?? "Tiny Moments";
  const initial = [...siteName.trim()][0] ?? "T";
  const hasBody = post.content.trim().length > 0;
  const maybeLong = !detail && hasBody && likelyLongPost(post.content);
  const isPrivate = post.visibility === "private";
  const isPinned = post.pinned_at !== null && post.pinned_at !== undefined;
  const detailHref = `/post/${post.id}`;
  const mood = moodOption(post.mood);
  const city = post.city?.trim() ? post.city.trim() : null;
  const timeLabel = formatCardTime(
    post.created_at,
    Date.now(),
    settings?.site_timezone ?? "Asia/Shanghai",
  );
  return (
    <article
      class={`tm-post${detail ? "" : " is-clickable"}${props.located ? " is-located" : ""}`}
      id={`post-${post.id}`}
      data-post-id={post.id}
      data-detail-href={detail ? undefined : detailHref}
    >
      <div class="tm-post-head">
        {settings?.avatar ? (
          <img
            class="tm-post-avatar"
            src={settings.avatar.url}
            width={38}
            height={38}
            alt=""
            loading="lazy"
            decoding="async"
          />
        ) : (
          <span class="tm-post-avatar tm-post-avatar-fallback" aria-hidden="true">
            {initial}
          </span>
        )}
        <span class="tm-post-author">{siteName}</span>
        {isPinned || isPrivate ? (
          <span class="tm-post-marks">
            {isPinned ? (
              <span class="tm-pinned-badge">
                <svg
                  class="tm-pinned-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9 4h6l-1 7 3 3H7l3-3-1-7Z" />
                  <path d="M12 14v7" />
                </svg>
                置顶
              </span>
            ) : null}
            {isPrivate ? (
              <span class="tm-private-badge">
                <svg
                  class="tm-private-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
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
          </span>
        ) : null}
      </div>
      {hasBody ? (
        detail ? (
          <div
            class="tm-markdown tm-post-body"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(post.content) }}
          />
        ) : (
          <div class="tm-post-body-wrap" data-collapsible>
            <div
              class={`tm-markdown tm-post-body${maybeLong ? " is-collapsed" : ""}`}
              data-post-body
              dangerouslySetInnerHTML={{ __html: renderMarkdown(post.content) }}
            />
            <button
              type="button"
              class="tm-post-more"
              data-expand-toggle
              aria-expanded="false"
              hidden
            >
              全文
            </button>
          </div>
        )
      ) : null}
      <ImageGrid post={post} detail={detail} />
      <div class="tm-post-foot">
        {detail ? (
          <time
            class="tm-post-time"
            datetime={new Date(post.created_at).toISOString()}
          >
            {timeLabel}
          </time>
        ) : (
          <a
            class="tm-post-time tm-post-detail-link"
            href={detailHref}
            aria-label={`查看 ${timeLabel} 的动态详情`}
          >
            <time datetime={new Date(post.created_at).toISOString()}>
              {timeLabel}
            </time>
          </a>
        )}
        {mood || city ? (
          <span class="tm-post-meta">
            {mood ? (
              <span class="tm-post-mood">
                <span aria-hidden="true">{mood.icon}</span> {mood.label}
              </span>
            ) : null}
            {city ? (
              <span class="tm-post-city">
                <span aria-hidden="true">📍</span> {city}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </article>
  );
}
