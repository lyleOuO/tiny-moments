import type { Context } from "hono";
import type { Env } from "../types";

export type AppContext = Context<{ Bindings: Env }>;

export function ok<T>(c: AppContext, data: T, status = 200): Response {
  return c.json({ ok: true, data }, status as never);
}

export function fail(c: AppContext, status: number, code: string, message: string): Response {
  return c.json({ ok: false, error: { code, message } }, status as never);
}
