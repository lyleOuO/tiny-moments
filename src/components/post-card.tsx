import { likelyLongPost } from "../lib/feed-layout";
import { renderMarkdown } from "../lib/markdown";
import { formatDateTime, formatTimeOfDay } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import { ImageGrid } from "./image-grid";

/**
 * One moment (PRD v1.4 sections 4.2 / 4.3 / 4.7): no title, no detail
 * button. Feed bodies longer than 6 rendered lines collapse behind a
 * 「全文」/「收起」 toggle that expands in place (app.ts measures and
 * wires it; the full HTML is always in the page, so no-JS readers and
 * search engines see everything). The footer row carries the 生成长图
 * entry on the left and the post time on the far right. The detail
 * page shows the full date/time and never collapses.
 */
export function PostCard(props: { post: PostWithMedia; detail?: boolean }) {
  const { post, detail } = props;
  const hasBody = post.content.trim().length > 0;
  const maybeLong = !detail && hasBody && likelyLongPost(post.content);
  return (
    <article class="tm-post" data-post-id={post.id}>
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
      <div class="tm-post-footer">
        <button
          type="button"
          class="tm-share-long"
          data-share-long
          data-post-id={post.id}
          aria-label="生成分享长图"
        >
          <svg
            class="tm-share-long-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="5" y="3" width="14" height="18" rx="2" />
            <circle cx="10" cy="9" r="1.6" />
            <path d="M5 17l4.5-4.5 3 3L16 12l3 3" />
          </svg>
          生成长图
        </button>
        <time
          class="tm-post-time"
          datetime={new Date(post.created_at).toISOString()}
        >
          {detail ? formatDateTime(post.created_at) : formatTimeOfDay(post.created_at)}
        </time>
      </div>
    </article>
  );
}
