import { renderMarkdown } from "../lib/markdown";
import { escapeHtml, formatDateTime } from "../lib/util";
import type { PostWithMedia } from "../services/store";
import type { SiteSettings } from "../types";

export interface PageMeta {
  title: string;
  description: string;
  canonical?: string;
  ogImage?: string;
  ogType?: string;
}

export function layout(settings: SiteSettings, meta: PageMeta, body: string, scripts: string[] = []): string {
  const scriptTags = scripts.map((src) => `<script src="${src}" defer></script>`).join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${escapeHtml(meta.title)}</title>
<meta name="description" content="${escapeHtml(meta.description)}" />
${meta.canonical ? `<link rel="canonical" href="${escapeHtml(meta.canonical)}" />` : ""}
<meta property="og:title" content="${escapeHtml(meta.title)}" />
<meta property="og:description" content="${escapeHtml(meta.description)}" />
<meta property="og:type" content="${escapeHtml(meta.ogType ?? "website")}" />
${meta.canonical ? `<meta property="og:url" content="${escapeHtml(meta.canonical)}" />` : ""}
${meta.ogImage ? `<meta property="og:image" content="${escapeHtml(meta.ogImage)}" />` : ""}
<link rel="stylesheet" href="/css/app.css" />
</head>
<body>
<header class="site-header">
  <a class="site-name" href="/">${escapeHtml(settings.site_name)}</a>
  ${settings.site_description ? `<p class="site-desc">${escapeHtml(settings.site_description)}</p>` : ""}
</header>
<main class="container">
${body}
</main>
<footer class="site-footer">${escapeHtml(settings.site_name)} · 记录日常的小瞬间</footer>
<div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="图片浏览">
  <button type="button" class="lightbox-close" data-lightbox-close aria-label="关闭">×</button>
  <button type="button" class="lightbox-prev" data-lightbox-prev aria-label="上一张">‹</button>
  <img class="lightbox-img" alt="" />
  <button type="button" class="lightbox-next" data-lightbox-next aria-label="下一张">›</button>
  <div class="lightbox-counter" aria-live="polite"></div>
</div>
<script src="/js/app.js" defer></script>
${scriptTags}
</body>
</html>`;
}

export function mediaGrid(post: PostWithMedia): string {
  if (post.media.length === 0) return "";
  const countClass = post.media.length === 1 ? "media-single" : "media-grid";
  const images = post.media
    .map(
      (m, index) => `<button type="button" class="media-item" data-lightbox-item data-index="${index}" aria-label="查看第 ${index + 1} 张图片">
        <img src="/media/${m.id}" alt="" loading="lazy" decoding="async" />
        <span class="media-error" hidden>图片加载失败</span>
      </button>`,
    )
    .join("");
  return `<div class="${countClass}" data-lightbox-group>${images}</div>`;
}

export function postCard(post: PostWithMedia, options: { detail?: boolean } = {}): string {
  const long = post.content.length > 600;
  const title = post.title
    ? options.detail
      ? `<h1 class="post-title">${escapeHtml(post.title)}</h1>`
      : `<h2 class="post-title"><a href="/post/${post.id}">${escapeHtml(post.title)}</a></h2>`
    : "";
  const updated =
    options.detail && post.updated_at > post.created_at
      ? `<span class="post-updated">· 编辑于 ${formatDateTime(post.updated_at)}</span>`
      : "";
  const more =
    !options.detail && long ? `<a class="post-more" href="/post/${post.id}">阅读全文</a>` : "";
  const permalink = options.detail
    ? ""
    : `<a class="post-permalink" href="/post/${post.id}">详情</a>`;
  return `<article class="post" data-post-id="${post.id}">
  <div class="post-meta"><time datetime="${new Date(post.created_at).toISOString()}">${formatDateTime(post.created_at)}</time>${updated}${permalink}</div>
  ${title}
  <div class="post-body markdown${!options.detail && long ? " is-truncated" : ""}">${renderMarkdown(post.content)}</div>
  ${more}
  ${mediaGrid(post)}
</article>`;
}

export function notFoundPage(settings: SiteSettings): string {
  return layout(
    settings,
    { title: `页面不存在 · ${settings.site_name}`, description: "这个页面不存在或已被删除。" },
    `<section class="empty-state"><h1>404</h1><p>这篇动态不存在，或已经被删除。</p><p><a href="/">返回首页</a></p></section>`,
  );
}
