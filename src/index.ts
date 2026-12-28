import { Hono } from "hono";
import { api, apiV1 } from "./routes/api";
import { pages } from "./routes/pages";
import { getSettings, runCleanup } from "./services/store";
import type { Env } from "./types";
import { NotFoundPage } from "./components/layout";

const app = new Hono<{ Bindings: Env }>();

/**
 * Security headers (PRD v1.3 5.1). Scripts are same-origin only (inline
 * JSON data blocks are not executable); 'wasm-unsafe-eval' permits
 * compiling the same-origin WASM WebP encoder used on iOS Safari (no
 * Canvas WebP encoding) without allowing JS eval. Styles allow inline
 * because EasyMDE/PhotoSwipe set element styles at runtime. Images
 * allow blob: for editor previews and data: for placeholders.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  // Embed card covers only (21.19/21.20): NetEase / Bilibili image
  // hosts; players load click-only from the two official domains.
  "img-src 'self' data: blob: https://*.music.126.net https://i0.hdslb.com https://i1.hdslb.com https://i2.hdslb.com",
  "font-src 'self' data:",
  // BigDataCloud: browser-direct city reverse-geocode (21.14), only
  // after the admin clicks 定位; coordinates never reach this server.
  "connect-src 'self' https://api.bigdatacloud.net",
  "frame-src https://music.163.com https://player.bilibili.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

app.use("*", async (c, next) => {
  await next();
  c.res.headers.set("content-security-policy", CSP);
  c.res.headers.set("x-content-type-options", "nosniff");
  c.res.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  c.res.headers.set("x-frame-options", "DENY");
  c.res.headers.set("permissions-policy", "camera=(self), microphone=(), geolocation=(self)");
});

app.route("/api/v1", apiV1);
app.route("/api", api);
app.route("/", pages);

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ ok: false, error: { code: "not_found", message: "接口不存在。" } }, 404);
  }
  const settings = await getSettings(c.env).catch(() => ({
    site_name: "Tiny Moments",
    site_description: "",
    site_timezone: "Asia/Shanghai",
    cover: null,
    avatar: null,
    appearance: { primary: "#2f27ce" },
  }));
  return c.html(NotFoundPage({ settings }), 404);
});

app.onError((error, c) => {
  console.error("Unhandled error", { path: c.req.path, error: String(error) });
  if (c.req.path.startsWith("/api/")) {
    return c.json({ ok: false, error: { code: "internal_error", message: "服务器出错，请稍后重试。" } }, 500);
  }
  return c.text("服务器出错，请稍后重试。", 500);
});

export default {
  fetch: app.fetch,
  /** Daily maintenance: expired sessions/staging, deleting/failed media
   * cleanup with retry, queued R2 deletions, orphan patrol. */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runCleanup(env).then((result) => console.log("Cleanup finished", result)),
    );
  },
};
