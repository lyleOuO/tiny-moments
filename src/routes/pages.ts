import { Hono } from "hono";
import { escapeHtml, excerptFromMarkdown, formatDateTime, jsonForHtml } from "../lib/util";
import { isAdmin } from "../middleware/auth";
import { getPost, getSettings, listPosts } from "../services/store";
import type { Env } from "../types";
import { layout, notFoundPage, postCard } from "../views/layout";

export const pages = new Hono<{ Bindings: Env }>();

const PAGE_SIZE = 10;

pages.get("/", async (c) => {
  const settings = await getSettings(c.env);
  const { posts, nextCursor } = await listPosts(c.env, null, PAGE_SIZE);
  const origin = new URL(c.req.url).origin;
  const body =
    posts.length === 0
      ? `<section class="empty-state"><p>还没有动态。</p><p class="muted">第一篇小瞬间，马上就来。</p></section>`
      : `<section class="timeline" id="timeline">${posts.map((p) => postCard(p)).join("\n")}</section>
         ${
           nextCursor
             ? `<div class="load-more-wrap"><button type="button" id="load-more" data-cursor="${escapeHtml(nextCursor)}">加载更多</button><p class="muted" id="load-more-status" aria-live="polite"></p></div>`
             : ""
         }`;
  return c.html(
    layout(
      settings,
      {
        title: settings.site_name,
        description: settings.site_description || settings.site_name,
        canonical: `${origin}/`,
      },
      body,
    ),
  );
});

pages.get("/post/:id", async (c) => {
  const settings = await getSettings(c.env);
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return c.html(notFoundPage(settings), 404);
  const origin = new URL(c.req.url).origin;
  const description = excerptFromMarkdown(post.content) || settings.site_description;
  const title = post.title ? `${post.title} · ${settings.site_name}` : `${settings.site_name} · ${formatDateTime(post.created_at)}`;
  const body = `<p class="back-link"><a href="/">← 返回首页</a></p>${postCard(post, { detail: true })}`;
  return c.html(
    layout(
      settings,
      {
        title,
        description,
        canonical: `${origin}/post/${post.id}`,
        ogType: "article",
        ogImage: post.media[0] ? `${origin}/media/${post.media[0].id}` : undefined,
      },
      body,
    ),
  );
});

/** Worker-proxied image access; R2 credentials never reach the browser. */
pages.get("/media/:id", async (c) => {
  const media = await c.env.DB.prepare("SELECT r2_key, mime_type FROM media WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ r2_key: string; mime_type: string }>();
  if (!media) return c.text("Not found", 404);
  const object = await c.env.MEDIA.get(media.r2_key);
  if (!object) return c.text("Not found", 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("content-type", media.mime_type);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("etag", object.httpEtag);
  headers.set("x-content-type-options", "nosniff");
  if (c.req.header("if-none-match") === object.httpEtag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
});

pages.get("/login", async (c) => {
  if (await isAdmin(c)) return c.redirect("/admin");
  const settings = await getSettings(c.env);
  const body = `<section class="card narrow">
    <h1>管理员登录</h1>
    <form id="login-form">
      <label>密码
        <input type="password" name="password" autocomplete="current-password" required autofocus />
      </label>
      <p class="form-error" id="login-error" role="alert" hidden></p>
      <button type="submit" class="primary block" id="login-submit">登录</button>
    </form>
  </section>`;
  return c.html(
    layout(settings, { title: `登录 · ${settings.site_name}`, description: "管理员登录" }, body, [
      "/js/login.js",
    ]),
  );
});

pages.get("/admin", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const { posts } = await listPosts(c.env, null, 50);
  const items =
    posts.length === 0
      ? `<p class="muted">还没有已发布的动态。</p>`
      : `<ul class="admin-list">${posts
          .map(
            (p) => `<li>
              <div class="admin-list-main">
                <a href="/post/${p.id}">${escapeHtml(p.title || excerptFromMarkdown(p.content, 60) || "（图片动态）")}</a>
                <span class="muted">${formatDateTime(p.created_at)}${p.media.length ? ` · ${p.media.length} 张图片` : ""}</span>
              </div>
              <div class="admin-list-actions">
                <a class="button" href="/post/${p.id}">查看</a>
                <a class="button" href="/admin/posts/${p.id}/edit">编辑</a>
                <button type="button" class="danger" data-delete-post="${p.id}">删除</button>
              </div>
            </li>`,
          )
          .join("")}</ul>`;
  const body = `<section class="admin-head">
      <h1>管理后台</h1>
      <div class="admin-head-actions">
        <a class="button primary" href="/admin/new">＋ 新建动态</a>
        <a class="button" href="/">查看公开页</a>
        <button type="button" id="logout">退出登录</button>
      </div>
    </section>
    <section class="card"><h2>已发布动态</h2>${items}</section>
    <section class="card">
      <h2>网站设置</h2>
      <form id="settings-form">
        <label>网站名称<input name="site_name" maxlength="60" required value="${escapeHtml(settings.site_name)}" /></label>
        <label>网站简介<textarea name="site_description" maxlength="200" rows="2">${escapeHtml(settings.site_description)}</textarea></label>
        <p class="form-status" id="settings-status" aria-live="polite"></p>
        <button type="submit" class="primary">保存设置</button>
      </form>
    </section>`;
  return c.html(
    layout(settings, { title: `管理后台 · ${settings.site_name}`, description: "管理后台" }, body, [
      "/js/admin.js",
    ]),
  );
});

function editorPage(
  settings: Awaited<ReturnType<typeof getSettings>>,
  mode: "new" | "edit",
  initial: unknown,
): string {
  const heading = mode === "new" ? "新建动态" : "编辑动态";
  const submitLabel = mode === "new" ? "发布" : "保存";
  const body = `<section class="editor">
    <div class="admin-head"><h1>${heading}</h1><a class="button" href="/admin">返回列表</a></div>
    <form id="editor-form" novalidate>
      <label>标题（可选）<input name="title" maxlength="120" placeholder="给这篇动态起个标题" /></label>
      <div class="editor-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="true" data-tab="write">编辑</button>
        <button type="button" role="tab" aria-selected="false" data-tab="preview">预览</button>
      </div>
      <label class="sr-only" for="content">正文（Markdown）</label>
      <textarea id="content" name="content" rows="8" maxlength="20000" placeholder="写点什么…支持 Markdown"></textarea>
      <div id="preview" class="markdown preview-box" hidden></div>
      <div class="upload-box">
        <label class="button primary upload-label" for="photos">📷 选择照片（最多 12 张）</label>
        <input id="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden />
        <p class="muted" id="photo-count">未选择图片</p>
        <ul class="photo-list" id="photo-list"></ul>
      </div>
      <p class="form-error" id="editor-error" role="alert" hidden></p>
      <button type="submit" class="primary block big" id="publish">${submitLabel}</button>
    </form>
  </section>
  <script type="application/json" id="editor-initial">${jsonForHtml(initial)}</script>`;
  return layout(
    settings,
    { title: `${heading} · ${settings.site_name}`, description: heading },
    body,
    ["/js/editor.js"],
  );
}

pages.get("/admin/new", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  return c.html(editorPage(settings, "new", { mode: "new", post: null }));
});

pages.get("/admin/posts/:id/edit", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return c.html(notFoundPage(settings), 404);
  return c.html(
    editorPage(settings, "edit", {
      mode: "edit",
      post: {
        id: post.id,
        title: post.title ?? "",
        content: post.content,
        media: post.media.map((m) => ({ type: "existing", id: m.id, url: `/media/${m.id}` })),
      },
    }),
  );
});
