import { likelyLongPost } from "../lib/feed-layout";
import { renderMarkdown } from "../lib/markdown";
import { formatDateTime, formatTimeOfDay } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import { ImageGrid } from "./image-grid";

/**
 * One moment (PRD v1.5 4.2/4.3/4.7, 2026-12-28 真机反馈修订): no
 * title, no detail button, no sharing entry. Long feed bodies collapse
 * behind 「全文」. Time (with the private lock marker beside it, admin
 * only — visitors never receive private posts) floats at the card's
 * top-right, flush with the body text's right edge, taking no line of
 * its own; body text wraps around it. Detail shows full date/time, no
 * collapse.
 */
export function PostCard(props: {
  post: PostWithMedia;
  detail?: boolean;
  located?: boolean;
}) {
  const { post, detail } = props;
  const hasBody = post.content.trim().length > 0;
  const maybeLong = !detail && hasBody && likelyLongPost(post.content);
  const isPrivate = post.visibility === "private";
  const isPinned = post.pinned_at !== null && post.pinned_at !== undefined;
  return (
    <article
      class={`tm-post${props.located ? " is-located" : ""}`}
      id={`post-${post.id}`}
      data-post-id={post.id}
    >
      <div class="tm-post-meta">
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
        <time
          class="tm-post-time"
          datetime={new Date(post.created_at).toISOString()}
        >
          {detail ? formatDateTime(post.created_at) : formatTimeOfDay(post.created_at)}
        </time>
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
    </article>
  );
}
