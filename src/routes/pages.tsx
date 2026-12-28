import { Hono } from "hono";
import { AdminShell } from "../components/admin-shell";
import { Layout, NotFoundPage } from "../components/layout";
import { PostCard } from "../components/post-card";
import { excerptFromMarkdown, formatDateTime, jsonForHtml } from "../lib/util";
import { isAdmin } from "../middleware/auth";
import { getPost, getSettings, listPosts } from "../services/store";
import type { Env, SiteSettings } from "../types";

export const pages = new Hono<{ Bindings: Env }>();

const PAGE_SIZE = 10;

// HTML pages must never be long-cached; hashed /dist assets are (PRD 7.7).
pages.use("*", async (c, next) => {
  await next();
  if ((c.res.headers.get("content-type") ?? "").includes("text/html")) {
    c.res.headers.set("cache-control", "no-cache");
  }
});

pages.get("/", async (c) => {
  const settings = await getSettings(c.env);
  const { posts, nextCursor } = await listPosts(c.env, null, PAGE_SIZE);
  const origin = new URL(c.req.url).origin;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      meta={{
        title: settings.site_name,
        description: settings.site_description || settings.site_name,
        canonical: `${origin}/`,
      }}
    >
      {posts.length === 0 ? (
        <section class="py-16 text-center">
          <p class="text-lg">还没有动态。</p>
          <p class="mt-2 text-base-content/60">第一篇小瞬间，马上就来。</p>
        </section>
      ) : (
        <>
          <section id="timeline" class="divide-y divide-base-300">
            {posts.map((post, index) => (
              <PostCard post={post} eagerFirst={index === 0} />
            ))}
          </section>
          {nextCursor ? (
            <div class="mt-2 text-center">
              <button type="button" id="load-more" class="btn btn-outline min-w-36" data-cursor={nextCursor}>
                加载更多
              </button>
              <p class="mt-2 min-h-6 text-sm text-base-content/60" id="load-more-status" aria-live="polite"></p>
            </div>
          ) : null}
        </>
      )}
    </Layout>,
  );
});

pages.get("/post/:id", async (c) => {
  const settings = await getSettings(c.env);
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return c.html(<NotFoundPage settings={settings} />, 404);
  const origin = new URL(c.req.url).origin;
  const description = excerptFromMarkdown(post.content) || settings.site_description;
  const title = post.title
    ? `${post.title} · ${settings.site_name}`
    : `${settings.site_name} · ${formatDateTime(post.created_at)}`;
  return c.html(
    <Layout
      settings={settings}
      kind="public"
      meta={{
        title,
        description,
        canonical: `${origin}/post/${post.id}`,
        ogType: "article",
        ogImage: post.media[0] ? `${origin}/media/${post.media[0].id}` : undefined,
      }}
    >
      <nav aria-label="返回">
        <a href="/" class="-ml-2 inline-flex min-h-11 items-center px-2 text-primary">
          ← 返回首页
        </a>
      </nav>
      <PostCard post={post} detail eagerFirst />
    </Layout>,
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
  return c.html(
    <Layout
      settings={settings}
      kind="login"
      meta={{ title: `登录 · ${settings.site_name}`, description: "管理员登录" }}
    >
      <section class="card mx-auto mt-8 w-full max-w-[420px] border border-base-300 bg-base-100">
        <div class="card-body">
          <h1 class="card-title text-xl">管理员登录</h1>
          <form id="login-form" class="mt-2 flex flex-col gap-4">
            <div>
              <label class="label" for="login-password">
                <span class="label-text font-semibold">密码</span>
              </label>
              <input
                id="login-password"
                type="password"
                name="password"
                autocomplete="current-password"
                required
                autofocus
                class="input input-bordered w-full"
              />
            </div>
            <p class="text-error" id="login-error" role="alert" hidden></p>
            <button type="submit" class="btn btn-primary btn-block" id="login-submit">
              登录
            </button>
          </form>
        </div>
      </section>
    </Layout>,
  );
});

pages.get("/admin", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const { posts } = await listPosts(c.env, null, 50);
  return c.html(
    <Layout
      settings={settings}
      kind="admin"
      meta={{ title: `管理后台 · ${settings.site_name}`, description: "管理后台" }}
    >
      <AdminShell
        heading="管理后台"
        actions={
          <>
            <a class="btn btn-primary" href="/admin/new">
              ＋ 新建动态
            </a>
            <a class="btn btn-ghost" href="/">
              查看公开页
            </a>
            <button type="button" class="btn btn-ghost" id="logout">
              退出登录
            </button>
          </>
        }
      >
        <section class="card border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">已发布动态</h2>
            {posts.length === 0 ? (
              <p class="text-base-content/60">还没有已发布的动态。</p>
            ) : (
              <ul class="divide-y divide-base-300">
                {posts.map((p) => {
                  const label =
                    p.title || excerptFromMarkdown(p.content, 60) || "（图片动态）";
                  return (
                    <li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                      <div class="flex min-w-0 flex-col">
                        <a href={`/post/${p.id}`} class="truncate font-medium text-base-content">
                          {label}
                        </a>
                        <span class="text-sm text-base-content/55">
                          {formatDateTime(p.created_at)}
                          {p.media.length ? ` · ${p.media.length} 张图片` : ""}
                        </span>
                      </div>
                      <div class="flex flex-wrap gap-1">
                        <a class="btn btn-ghost btn-sm min-h-11" href={`/post/${p.id}`}>
                          查看
                        </a>
                        <a class="btn btn-ghost btn-sm min-h-11" href={`/admin/posts/${p.id}/edit`}>
                          编辑
                        </a>
                        <button
                          type="button"
                          class="btn btn-ghost btn-sm min-h-11 text-error"
                          data-delete-post={p.id}
                          data-post-label={label}
                        >
                          删除
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section class="card mt-4 border border-base-300 bg-base-100">
          <div class="card-body">
            <h2 class="card-title text-lg">网站设置</h2>
            <form id="settings-form" class="flex flex-col gap-4">
              <div>
                <label class="label" for="settings-name">
                  <span class="label-text font-semibold">网站名称</span>
                </label>
                <input
                  id="settings-name"
                  name="site_name"
                  maxlength={60}
                  required
                  value={settings.site_name}
                  class="input input-bordered w-full"
                />
              </div>
              <div>
                <label class="label" for="settings-description">
                  <span class="label-text font-semibold">网站简介</span>
                </label>
                <textarea
                  id="settings-description"
                  name="site_description"
                  maxlength={200}
                  rows={2}
                  class="textarea textarea-bordered w-full"
                >
                  {settings.site_description}
                </textarea>
              </div>
              <p class="min-h-6 text-success" id="settings-status" aria-live="polite"></p>
              <div>
                <button type="submit" class="btn btn-primary">
                  保存设置
                </button>
              </div>
            </form>
          </div>
        </section>

        <dialog id="delete-dialog" class="modal" aria-labelledby="delete-dialog-title">
          <div class="modal-box">
            <h3 id="delete-dialog-title" class="text-lg font-bold">
              删除这篇动态？
            </h3>
            <p class="py-4" id="delete-dialog-text">
              动态和它关联的图片都会一起删除，此操作不可恢复。
            </p>
            <p class="text-error" id="delete-dialog-error" role="alert" hidden></p>
            <div class="modal-action">
              <form method="dialog">
                <button class="btn btn-ghost" id="delete-cancel">
                  取消
                </button>
              </form>
              <button type="button" class="btn btn-error" id="delete-confirm">
                确认删除
              </button>
            </div>
          </div>
          <form method="dialog" class="modal-backdrop">
            <button aria-label="关闭">关闭</button>
          </form>
        </dialog>
      </AdminShell>
    </Layout>,
  );
});

interface EditorInitial {
  mode: "new" | "edit";
  post: {
    id: string;
    title: string;
    content: string;
    media: { type: "existing"; id: string; url: string }[];
  } | null;
}

function EditorPage(props: { settings: SiteSettings; initial: EditorInitial }) {
  const { settings, initial } = props;
  const heading = initial.mode === "new" ? "新建动态" : "编辑动态";
  const submitLabel = initial.mode === "new" ? "发布" : "保存";
  return (
    <Layout
      settings={settings}
      kind="editor"
      meta={{ title: `${heading} · ${settings.site_name}`, description: heading }}
    >
      <AdminShell
        heading={heading}
        actions={
          <a class="btn btn-ghost" href="/admin">
            返回列表
          </a>
        }
      >
        <form id="editor-form" class="tm-editor flex flex-col gap-4" novalidate>
          <div>
            <label class="label" for="editor-title">
              <span class="label-text font-semibold">标题（可选）</span>
            </label>
            <input
              id="editor-title"
              name="title"
              maxlength={120}
              placeholder="给这篇动态起个标题"
              value={initial.post?.title ?? ""}
              class="input input-bordered w-full bg-base-100"
            />
          </div>
          <div>
            <label class="label" for="content">
              <span class="label-text font-semibold">正文（Markdown）</span>
            </label>
            <textarea
              id="content"
              name="content"
              rows={8}
              maxlength={20000}
              placeholder="写点什么…支持 Markdown"
              class="textarea textarea-bordered w-full bg-base-100"
            >
              {initial.post?.content ?? ""}
            </textarea>
          </div>

          <div>
            <span class="label">
              <span class="label-text font-semibold">图片（最多 12 张）</span>
            </span>
            <div class="flex flex-wrap gap-2">
              <label class="btn btn-primary flex-1 sm:flex-none" for="photos" id="photos-label">
                从相册选择
              </label>
              <input
                id="photos"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                class="sr-only"
              />
              <label class="btn btn-outline flex-1 sm:flex-none" for="camera" id="camera-label">
                拍照
              </label>
              <input
                id="camera"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                class="sr-only"
              />
            </div>
            <p class="mt-2 text-sm text-base-content/60">
              支持 JPG、PNG、WebP，单张不超过 10 MB；HEIC 等格式请先在相册中转换为 JPG 再上传。
            </p>
            <p class="mt-1 text-sm text-base-content/60" id="photo-count" aria-live="polite">
              未选择图片
            </p>
            <ul class="mt-3 flex flex-col gap-2" id="photo-list"></ul>
          </div>

          <p class="text-error" id="editor-error" role="alert" hidden></p>

          <div class="safe-bottom sticky bottom-0 -mx-1 bg-base-200/95 px-1 pt-2 backdrop-blur">
            <button type="submit" class="btn btn-primary btn-block text-base" id="publish">
              {submitLabel}
            </button>
          </div>
        </form>
        <script
          type="application/json"
          id="editor-initial"
          dangerouslySetInnerHTML={{ __html: jsonForHtml(initial) }}
        />
      </AdminShell>
    </Layout>
  );
}

pages.get("/admin/new", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  return c.html(<EditorPage settings={settings} initial={{ mode: "new", post: null }} />);
});

pages.get("/admin/posts/:id/edit", async (c) => {
  if (!(await isAdmin(c))) return c.redirect("/login");
  const settings = await getSettings(c.env);
  const post = await getPost(c.env, c.req.param("id"));
  if (!post) return c.html(<NotFoundPage settings={settings} />, 404);
  return c.html(
    <EditorPage
      settings={settings}
      initial={{
        mode: "edit",
        post: {
          id: post.id,
          title: post.title ?? "",
          content: post.content,
          media: post.media.map((m) => ({
            type: "existing" as const,
            id: m.id,
            url: `/media/${m.id}`,
          })),
        },
      }}
    />,
  );
});
