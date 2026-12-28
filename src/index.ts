import { Hono } from "hono";
import { api } from "./routes/api";
import { pages } from "./routes/pages";
import { getSettings, runCleanup } from "./services/store";
import type { Env } from "./types";
import { NotFoundPage } from "./components/layout";

const app = new Hono<{ Bindings: Env }>();

app.route("/api", api);
app.route("/", pages);

app.notFound(async (c) => {
  if (c.req.path.startsWith("/api/")) {
    return c.json({ ok: false, error: { code: "not_found", message: "接口不存在。" } }, 404);
  }
  const settings = await getSettings(c.env).catch(() => ({
    site_name: "Tiny Moments",
    site_description: "",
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
  /** Daily maintenance: expired sessions, stale staging uploads, R2 cleanup retries. */
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runCleanup(env).then((result) => console.log("Cleanup finished", result)),
    );
  },
};
