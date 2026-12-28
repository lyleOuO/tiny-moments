import type { MiddlewareHandler } from "hono";
import { fail, type AppContext } from "../lib/http";
import { sha256Hex } from "../lib/util";
import { SESSION_COOKIE, type Env } from "../types";

export function readCookie(c: AppContext, name: string): string | null {
  const header = c.req.header("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export async function isAdmin(c: AppContext): Promise<boolean> {
  const token = readCookie(c, SESSION_COOKIE);
  if (!token) return false;
  const tokenHash = await sha256Hex(token);
  const session = await c.env.DB.prepare(
    "SELECT id, expires_at FROM admin_sessions WHERE token_hash = ?",
  )
    .bind(tokenHash)
    .first<{ id: string; expires_at: number }>();
  if (!session) return false;
  if (session.expires_at <= Date.now()) {
    await c.env.DB.prepare("DELETE FROM admin_sessions WHERE id = ?").bind(session.id).run();
    return false;
  }
  return true;
}

/** Guard for write APIs: unauthenticated calls get 401 (PRD section 5.1). */
export const requireAdminApi: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!(await isAdmin(c as AppContext))) {
    return fail(c as AppContext, 401, "unauthorized", "请先登录。");
  }
  await next();
};

/**
 * CSRF / origin check for mutating requests (PRD section 11.5).
 * Browsers always send Origin on POST/PUT/DELETE; a missing or mismatched
 * Origin/Referer is rejected. Combined with SameSite=Lax session cookies.
 */
export const csrfGuard: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    await next();
    return;
  }
  const host = c.req.header("host");
  const origin = c.req.header("origin") ?? c.req.header("referer");
  let originHost: string | null = null;
  try {
    originHost = origin ? new URL(origin).host : null;
  } catch {
    originHost = null;
  }
  if (!host || !originHost || originHost !== host) {
    return fail(c as AppContext, 403, "csrf", "请求来源校验失败。");
  }
  await next();
};

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
