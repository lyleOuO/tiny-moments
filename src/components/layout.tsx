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
  /** Footer capsule login button switches 登录/管理后台 by session. */
  isAdmin?: boolean;
  /** Highlight the matching footer capsule button (photos page). */
  footerCurrent?: "photos";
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
        {/* Browser chrome follows the effective scheme; theme.js
            (below) rewrites these to the chosen light/dark value. */}
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#faf9f7" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161412" />
        {meta.noindex || kind !== "public" ? (
          <meta name="robots" content="noindex, nofollow" />
        ) : null}
        <link rel="stylesheet" href={ASSETS.appCss} />
        {/* Appearance (primary colour): validated hex only, injected
            as CSS variables after app.css so front/admin/login/photos
            all share it; the dark block keeps the system-scheme flip. */}
        <style
          dangerouslySetInnerHTML={{ __html: appearanceCss(settings.appearance) }}
        />
        {/* Theme choice (light/system/dark, localStorage) applied
            synchronously before first paint — same-origin bundle, so
            CSP script-src 'self' needs no inline script or hash. */}
        <script src={ASSETS.themeJs}></script>
        {kind === "public" ? (
          <noscript>
            <style>{".tm-post-body.is-collapsed{max-height:none;overflow:visible}"}</style>
          </noscript>
        ) : null}
        {kind === "editor" ? <link rel="stylesheet" href={ASSETS.editorCss} /> : null}
      </head>
      <body>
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
          {/* Footer capsule (2026-12-29 owner correction): one pill
              with three icon buttons — 照片墙 / 明暗模式 (click cycles
              浅色→深色→跟随系统, icon follows current mode) / 登录状态
              (未登录=登录图标→/login, 已登录=管理后台图标→/admin).
              Current page's button is highlighted. */}
          <div class="tm-footer-capsule" role="group" aria-label="照片墙、明暗模式与登录">
            <a
              class={`tm-footer-capsule-btn${props.footerCurrent === "photos" ? " is-current" : ""}`}
              href="/photos"
              aria-label="照片墙"
              aria-current={props.footerCurrent === "photos" ? "page" : undefined}
              title="照片墙"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="9" cy="9" r="2" />
                <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
              </svg>
            </a>
            <button
              type="button"
              class="tm-footer-capsule-btn"
              data-theme-cycle
              data-theme-current="system"
              aria-label="明暗模式：跟随系统，点击切换为浅色"
              title="明暗模式：跟随系统，点击切换为浅色"
            >
              <svg class="tm-theme-icon tm-theme-icon-light" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
              <svg class="tm-theme-icon tm-theme-icon-dark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z" />
              </svg>
              <svg class="tm-theme-icon tm-theme-icon-system" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="12" rx="2" />
                <path d="M8 20h8M12 16v4" />
              </svg>
            </button>
            {kind === "login" ? (
              <a
                class="tm-footer-capsule-btn is-current"
                href="/login"
                aria-label="登录（当前页）"
                aria-current="page"
                title="登录"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <path d="m10 17 5-5-5-5" />
                  <path d="M15 12H3" />
                </svg>
              </a>
            ) : props.isAdmin || kind === "admin" || kind === "editor" ? (
              <a
                class={`tm-footer-capsule-btn${kind === "admin" || kind === "editor" ? " is-current" : ""}`}
                href="/admin"
                aria-label="管理后台（已登录）"
                aria-current={kind === "admin" || kind === "editor" ? "page" : undefined}
                title="管理后台"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </a>
            ) : (
              <a
                class="tm-footer-capsule-btn"
                href="/login"
                aria-label="登录"
                title="登录"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                  <path d="m10 17 5-5-5-5" />
                  <path d="M15 12H3" />
                </svg>
              </a>
            )}
          </div>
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
