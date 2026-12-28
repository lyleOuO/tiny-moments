export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  /** Workers Secret. Never stored in the repo or D1. */
  ADMIN_PASSWORD?: string;
  SESSION_TTL_DAYS?: string;
  /** Original (pre-compression) image cap in MB, enforced in the browser. */
  MAX_IMAGE_MB?: string;
  /** Processed display version cap in MB, enforced by the upload API. */
  MAX_DISPLAY_MB?: string;
  /** Processed thumb version cap in MB, enforced by the upload API. */
  MAX_THUMB_MB?: string;
}

export interface PostRow {
  id: string;
  title: string | null;
  content: string;
  created_at: number;
  updated_at: number;
}

export interface MediaRow {
  id: string;
  post_id: string;
  r2_key: string;
  mime_type: string;
  file_size: number;
  sort_order: number;
  created_at: number;
  thumb_key: string | null;
  display_key: string | null;
  format: string | null;
  width: number | null;
  height: number | null;
  thumb_width: number | null;
  thumb_height: number | null;
  display_size: number | null;
  thumb_size: number | null;
}

export interface PendingUploadRow {
  id: string;
  r2_key: string;
  mime_type: string;
  file_size: number;
  created_at: number;
  expires_at: number;
  thumb_key: string | null;
  display_key: string | null;
  format: string | null;
  width: number | null;
  height: number | null;
  thumb_width: number | null;
  thumb_height: number | null;
  display_size: number | null;
  thumb_size: number | null;
}

export interface SiteSettings {
  site_name: string;
  site_description: string;
}

export const MAX_IMAGES_PER_POST = 12;
export const MAX_TITLE_LENGTH = 120;
export const MAX_CONTENT_LENGTH = 20000;
export const SESSION_COOKIE = "tm_session";

function mbVar(value: string | undefined, fallback: number, cap: number): number {
  const mb = Number(value ?? String(fallback));
  const safe = Number.isFinite(mb) && mb > 0 && mb <= cap ? mb : fallback;
  return Math.floor(safe * 1024 * 1024);
}

/** Original image cap (20 MB, PRD 10.3) — checked in the browser pre-compression. */
export function maxImageBytes(env: Env): number {
  return mbVar(env.MAX_IMAGE_MB, 20, 50);
}

/** Processed display version cap (12 MB, PRD 10.9) — checked by the upload API. */
export function maxDisplayBytes(env: Env): number {
  return mbVar(env.MAX_DISPLAY_MB, 12, 50);
}

/** Processed thumb version cap (4 MB, PRD 10.9) — checked by the upload API. */
export function maxThumbBytes(env: Env): number {
  return mbVar(env.MAX_THUMB_MB, 4, 20);
}

export function sessionTtlMs(env: Env): number {
  const days = Number(env.SESSION_TTL_DAYS ?? "30");
  const safe = Number.isFinite(days) && days > 0 && days <= 365 ? days : 30;
  return Math.floor(safe * 24 * 60 * 60 * 1000);
}
