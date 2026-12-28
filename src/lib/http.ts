import type { Context } from "hono";
import type { Env } from "../types";

export type AppContext = Context<{ Bindings: Env }>;

function requestId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** Unified response shape (PRD v1.5 11.2): {ok,data,request_id}. */
export function ok<T>(c: AppContext, data: T, status = 200): Response {
  return c.json({ ok: true, data, request_id: requestId() }, status as never);
}

export function fail(c: AppContext, status: number, code: string, message: string): Response {
  return c.json(
    { ok: false, error: { code, message }, request_id: requestId() },
    status as never,
  );
}
