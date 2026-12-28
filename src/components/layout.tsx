import type { Child } from "hono/jsx";
import { ASSETS } from "../generated/assets";
import type { SiteSettings } from "../types";

export interface PageMeta {
  title: string;
  description: string;
  canonical?: string;
  ogImage?: string;
  ogType?: string;
}

/**
 * Which client bundle a page loads (PRD v1.1 12.2, per-page loading):
 * - public: app.js + PhotoSwipe lightbox (never EasyMDE)
 * - editor: EasyMDE editor bundle (never PhotoSwipe)
 * - admin:  admin list actions only
 * - login:  login submit only
 */
export type PageKind = "public" | "editor" | "admin" | "login";

export function Layout(props: {
  settings: SiteSettings;
  meta: PageMeta;
  kind: PageKind;
  children: Child;
}) {
  const { settings, meta, kind } = props;
  return (
    <html lang="zh-CN" data-theme="tiny">
      <head>
        <meta charset="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
        <title>{meta.title}</title>
        <meta name="description" content={meta.description} />
        {meta.canonical ? <link rel="canonical" href={meta.canonical} /> : null}
        <meta property="og:title" content={meta.title} />
        <meta property="og:description" content={meta.description} />
        <meta property="og:type" content={meta.ogType ?? "website"} />
        {meta.canonical ? <meta property="og:url" content={meta.canonical} /> : null}
        {meta.ogImage ? <meta property="og:image" content={meta.ogImage} /> : null}
        <link rel="stylesheet" href={ASSETS.appCss} />
        {kind === "public" ? <link rel="stylesheet" href={ASSETS.lightboxCss} /> : null}
        {kind === "editor" ? <link rel="stylesheet" href={ASSETS.editorCss} /> : null}
      </head>
      <body class="min-h-dvh">
        <header class="safe-x mx-auto w-full max-w-[640px] pt-10 pb-2 text-center">
          <a
            href="/"
            class="inline-flex min-h-11 items-center text-[1.7rem] font-bold tracking-wide text-base-content no-underline"
          >
            {settings.site_name}
          </a>
          {settings.site_description ? (
            <p class="mt-1 text-base-content/60">{settings.site_description}</p>
          ) : null}
        </header>
        <main class="safe-x mx-auto w-full max-w-[640px] pt-4 pb-10">{props.children}</main>
        <footer class="safe-x safe-bottom mx-auto w-full max-w-[640px] pb-10 text-center text-sm text-base-content/55">
          {settings.site_name} · 记录日常的小瞬间
        </footer>
        {kind === "public" ? (
          <>
            <script src={ASSETS.appJs} defer></script>
            <script src={ASSETS.lightboxJs} defer></script>
          </>
        ) : null}
        {kind === "editor" ? <script src={ASSETS.editorJs} defer></script> : null}
        {kind === "admin" ? <script src={ASSETS.adminJs} defer></script> : null}
        {kind === "login" ? <script src={ASSETS.loginJs} defer></script> : null}
      </body>
    </html>
  );
}

export function NotFoundPage(props: { settings: SiteSettings }) {
  return (
    <Layout
      settings={props.settings}
      kind="public"
      meta={{
        title: `页面不存在 · ${props.settings.site_name}`,
        description: "这个页面不存在或已被删除。",
      }}
    >
      <section class="py-16 text-center">
        <h1 class="text-4xl font-bold">404</h1>
        <p class="mt-3 text-base-content/60">这篇动态不存在，或已经被删除。</p>
        <p class="mt-6">
          <a href="/" class="btn btn-primary">
            返回首页
          </a>
        </p>
      </section>
    </Layout>
  );
}
