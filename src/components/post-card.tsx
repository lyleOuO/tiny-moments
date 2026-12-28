import { renderMarkdown } from "../lib/markdown";
import { formatDateTime } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import { ImageGrid } from "./image-grid";

/**
 * One moment in the timeline (PRD v1.1 4.1/4.2): no heavy card chrome,
 * entries are separated by whitespace and a hairline divider from the parent.
 * Markdown HTML comes from the server-side allowlisted renderer only.
 */
export function PostCard(props: {
  post: PostWithMedia;
  detail?: boolean;
  eagerFirst?: boolean;
}) {
  const { post, detail } = props;
  const long = post.content.length > 600;
  const truncated = !detail && long;
  return (
    <article class="py-6" data-post-id={post.id}>
      <div class="flex flex-wrap items-center gap-x-2 text-sm text-base-content/55">
        <time datetime={new Date(post.created_at).toISOString()}>
          {formatDateTime(post.created_at)}
        </time>
        {detail && post.updated_at > post.created_at ? (
          <span>· 编辑于 {formatDateTime(post.updated_at)}</span>
        ) : null}
        {!detail ? (
          <a
            href={`/post/${post.id}`}
            class="-mr-2 ml-auto inline-flex min-h-11 items-center px-2 text-primary"
          >
            详情
          </a>
        ) : null}
      </div>
      {post.title ? (
        detail ? (
          <h1 class="mt-1 text-xl font-bold leading-snug">{post.title}</h1>
        ) : (
          <h2 class="mt-1 text-xl font-bold leading-snug">
            <a href={`/post/${post.id}`} class="text-base-content no-underline">
              {post.title}
            </a>
          </h2>
        )
      ) : null}
      {post.content.trim() ? (
        <div
          class={`markdown mt-2 ${truncated ? "is-truncated" : ""}`}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(post.content) }}
        />
      ) : null}
      {truncated ? (
        <a href={`/post/${post.id}`} class="inline-flex min-h-11 items-center text-primary">
          阅读全文
        </a>
      ) : null}
      <ImageGrid post={post} eagerFirst={props.eagerFirst} />
    </article>
  );
}
