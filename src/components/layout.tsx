import type { Child } from "hono/jsx";
import { ASSETS } from "../generated/assets";
import { jsonForHtml } from "../lib/util";
import type { SiteSettings } from "../types";

export interface PageMeta {
  title: string;
  description: string;
  canonical?: string;
  /** Share-card fields; default to title/description when omitted. */
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  ogType?: string;
  /** ISO timestamp for article:published_time (detail pages). */
  publishedTime?: string;
  /** Admin / login / 404 pages: keep them out of search indexes. */
  noindex?: boolean;
}

/**
 * Which client bundle a page loads (PRD v1.3 sections 4.5 / 7.5 / 13.2,
 * per-page loading — never one bundle for the whole site):
 * - public: app.css + app.js only. The PhotoSwipe lightbox JS/CSS is NOT
 *   referenced in the initial HTML; its hashed URLs are handed to app.ts
 *   via the #tm-assets JSON block and loaded on first image click.
 * - editor: app.css + editor.css + editor.js (EasyMDE; never PhotoSwipe)
 * - admin:  app.css + admin.js
 * - login:  app.css + login.js
 *
 * Public chrome uses tm- classes from the project UI foundation layer
 * (src/styles/app.css) — no daisyUI theme semantics or large components.
 */
export type PageKind = "public" | "editor" | "admin" | "login";

export function Layout(props: {
  settings: SiteSettings;
  meta: PageMeta;
  kind: PageKind;
  /** The home page passes false: the cover/profile block replaces the header. */
  showHeader?: boolean;
  children: Child;
}) {
  const { settings, meta, kind } = props;
  const showHeader = props.showHeader ?? true;
  const wide = kind === "editor" || kind === "admin";
  const shell = wide ? "tm-shell tm-shell-wide" : "tm-shell";
  return (
    <html lang="zh-CN">
      <head>
        <meta charset="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
        <title>{meta.title}</title>
        <meta name="description" content={meta.description} />
        {/* Browser chrome follows the system scheme, matching the CSS
            prefers-color-scheme token flip in app.css (no manual toggle,
            no PWA). Values mirror --tm-bg in both schemes. */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#faf9f7" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161412" />
        {meta.noindex || kind !== "public" ? (
          <meta name="robots" content="noindex, nofollow" />
        ) : null}
        {meta.canonical ? <link rel="canonical" href={meta.canonical} /> : null}
        {kind === "public" ? (
          <>
            {/* Share card (Open Graph + Twitter). Attribute values are
                escaped by JSX; admin/login pages emit no OG at all. */}
            <meta property="og:site_name" content={settings.site_name} />
            <meta property="og:title" content={meta.ogTitle ?? meta.title} />
            <meta property="og:description" content={meta.ogDescription ?? meta.description} />
            <meta property="og:type" content={meta.ogType ?? "website"} />
            {meta.canonical ? <meta property="og:url" content={meta.canonical} /> : null}
            {meta.ogImage ? <meta property="og:image" content={meta.ogImage} /> : null}
            {meta.publishedTime ? (
              <meta property="article:published_time" content={meta.publishedTime} />
            ) : null}
            <meta
              name="twitter:card"
              content={meta.ogImage ? "summary_large_image" : "summary"}
            />
            <meta name="twitter:title" content={meta.ogTitle ?? meta.title} />
            <meta name="twitter:description" content={meta.ogDescription ?? meta.description} />
            {meta.ogImage ? <meta name="twitter:image" content={meta.ogImage} /> : null}
          </>
        ) : null}
        <link rel="stylesheet" href={ASSETS.appCss} />
        {kind === "public" ? (
          <noscript>
            <style>{".tm-post-body.is-collapsed{max-height:none;overflow:visible;-webkit-mask-image:none;mask-image:none}"}</style>
          </noscript>
        ) : null}
        {kind === "editor" ? <link rel="stylesheet" href={ASSETS.editorCss} /> : null}
      </head>
      <body>
        {showHeader ? (
          <header class={`${shell} tm-header`}>
            <a href="/" class="tm-site-name">
              {settings.site_name}
            </a>
            {settings.site_description ? (
              <p class="tm-site-desc">{settings.site_description}</p>
            ) : null}
          </header>
        ) : null}
        <main class={`${shell} tm-main`}>{props.children}</main>
        <footer class={`${shell} tm-footer`}>
          <span>{settings.site_name} · 记录日常的小瞬间</span>
        </footer>
        {kind === "public" ? (
          <>
            {/* Lazy chunk URLs for app.ts (lightbox on first image click,
                share long image on first 生成长图 click); neither chunk
                is referenced by the first-screen HTML. Site identity
                rides along for the long-image header. */}
            <script
              type="application/json"
              id="tm-assets"
              dangerouslySetInnerHTML={{
                __html: jsonForHtml({
                  lightboxJs: ASSETS.lightboxJs,
                  lightboxCss: ASSETS.lightboxCss,
                  shareJs: ASSETS.shareJs,
                  siteName: settings.site_name,
                  avatarUrl: settings.avatar?.url ?? null,
                  siteTimezone: settings.site_timezone,
                }),
              }}
            />
            <script src={ASSETS.appJs} defer></script>
          </>
        ) : null}
        {kind === "editor" || kind === "admin" ? (
          <>
            {/* WASM WebP encoder URLs (iOS Safari Canvas cannot encode
                WebP); loaded lazily by image-compress.ts only when the
                native probe fails and an image is picked. */}
            <script
              type="application/json"
              id="tm-assets"
              dangerouslySetInnerHTML={{
                __html: jsonForHtml({
                  webpEncoderJs: ASSETS.webpEncoderJs,
                  webpWasm: ASSETS.webpWasm,
                  webpWasmSimd: ASSETS.webpWasmSimd,
                }),
              }}
            />
            <script
              src={kind === "editor" ? ASSETS.editorJs : ASSETS.adminJs}
              defer
            ></script>
          </>
        ) : null}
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
        noindex: true,
      }}
    >
      <section class="tm-empty">
        <h1 class="tm-empty-title">404</h1>
        <p>这篇动态不存在，或已经被删除。</p>
        <p>
          <a href="/" class="tm-btn tm-btn-primary">
            返回首页
          </a>
        </p>
      </section>
    </Layout>
  );
}
