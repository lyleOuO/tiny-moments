import type { Child } from "hono/jsx";
import { ASSETS } from "../generated/assets";
import { appearanceCss } from "../lib/appearance";
import { jsonForHtml } from "../lib/util";
import type { SiteSettings } from "../types";

export interface PageMeta {
  title: string;
  description: string;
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
  /** Footer entry switches 登录/管理后台 by session (PRD v1.5 4.8). */
  isAdmin?: boolean;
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
        <link rel="stylesheet" href={ASSETS.appCss} />
        {/* Appearance settings (2026-12-29): server-clamped numbers +
            validated hex only, injected as CSS variables after app.css
            so front/admin/login/photos all share them; the dark block
            inside keeps the system-scheme flip. */}
        <style
          dangerouslySetInnerHTML={{ __html: appearanceCss(settings.appearance) }}
        />
        {kind === "public" ? (
          <noscript>
            <style>{".tm-post-body.is-collapsed{max-height:none;overflow:visible}"}</style>
          </noscript>
        ) : null}
        {kind === "editor" ? <link rel="stylesheet" href={ASSETS.editorCss} /> : null}
      </head>
      <body class={settings.background ? "tm-has-bg" : undefined}>
        {settings.background ? (
          <div class="tm-bg-layer" aria-hidden="true">
            <img
              src={settings.background.url}
              alt=""
              width={settings.background.width}
              height={settings.background.height}
              fetchpriority="low"
              decoding="async"
            />
          </div>
        ) : null}
        {showHeader && kind === "public" ? (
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
          <p class="tm-footer-intro">
            {settings.site_name} · 记录日常的小瞬间
          </p>
          <p class="tm-footer-powered">
            由{" "}
            <a
              class="tm-footer-link"
              href="https://www.cloudflare.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              Cloudflare
            </a>{" "}
            与{" "}
            <a
              class="tm-footer-link"
              href="https://muse.ai"
              target="_blank"
              rel="noopener noreferrer"
            >
              Muse
            </a>{" "}
            驱动
          </p>
          {/* Small links line (2026-12-29 照片墙): 照片墙 · 登录/管理后台.
              The two original lines keep their wording; the login entry
              moved here so it is not duplicated. */}
          <p class="tm-footer-links">
            <a class="tm-footer-link" href="/photos">
              照片墙
            </a>
            {kind === "public" ? (
              <>
                <span aria-hidden="true"> · </span>
                {props.isAdmin ? (
                  <a class="tm-footer-link" href="/admin">
                    管理后台
                  </a>
                ) : (
                  <a class="tm-footer-link" href="/login">
                    登录
                  </a>
                )}
              </>
            ) : null}
          </p>
        </footer>
        {kind === "public" ? (
          <>
            {/* Lazy chunk URLs for app.ts (lightbox on first image
                click); not referenced by the first-screen HTML. */}
            <script
              type="application/json"
              id="tm-assets"
              dangerouslySetInnerHTML={{
                __html: jsonForHtml({
                  lightboxJs: ASSETS.lightboxJs,
                  lightboxCss: ASSETS.lightboxCss,
                  siteTimezone: settings.site_timezone,
                  siteName: settings.site_name,
                  avatarUrl: settings.avatar?.url ?? null,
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

export function NotFoundPage(props: { settings: SiteSettings; isAdmin?: boolean }) {
  return (
    <Layout
      settings={props.settings}
      kind="public"
      isAdmin={props.isAdmin}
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
