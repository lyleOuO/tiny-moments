import { renderMarkdown } from "../lib/markdown";
import { formatDateTime } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import { ImageGrid } from "./image-grid";

/**
 * One moment in the timeline (PRD v1.3 sections 4.2 / 4.3): no heavy card
 * chrome — entries are separated by whitespace and a hairline divider from
 * the day group. In the feed the time is HH:mm only (the day group carries
 * the date); the detail page shows the full date/time and, when the post
 * was edited, the edit time. All classes are tm- foundation classes; the
 * body uses tm-markdown, the same rendering as the writing-desk preview.
 * Markdown HTML comes from the server-side allowlisted renderer only.
 */
function formatTimeOfDay(ts: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

export function PostCard(props: { post: PostWithMedia; detail?: boolean }) {
  const { post, detail } = props;
  const long = post.content.length > 600;
  const truncated = !detail && long;
  return (
    <article class="tm-post" data-post-id={post.id}>
      <div class="tm-post-meta">
        <time datetime={new Date(post.created_at).toISOString()}>
          {detail ? formatDateTime(post.created_at) : formatTimeOfDay(post.created_at)}
        </time>
        {!detail ? (
          <a href={`/post/${post.id}`} class="tm-post-detail-link">
            详情
          </a>
        ) : null}
      </div>
      {/* Moments have no title (2026-12-28 owner decision): body + images
          only. Legacy posts.title values stay in the DB / exports but are
          never rendered. No "编辑于" line either — with backdated posts
          updated_at > created_at no longer implies an edit. */}
      {post.content.trim() ? (
        <div
          class={`tm-markdown tm-post-body ${truncated ? "is-truncated" : ""}`}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(post.content) }}
        />
      ) : null}
      {truncated ? (
        <a href={`/post/${post.id}`} class="tm-post-more">
          阅读全文
        </a>
      ) : null}
      <ImageGrid post={post} detail={detail} />
    </article>
  );
}
