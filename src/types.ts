import type { AppearanceSettings } from "./lib/appearance";

export type { AppearanceSettings };

export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  /** Workers Secret (legacy plaintext, transitional fallback only). */
  ADMIN_PASSWORD?: string;
  /** Workers Secret: "sha256:<hex>" of the admin password (PRD v1.3 5.1). */
  ADMIN_PASSWORD_HASH?: string;
  SESSION_TTL_DAYS?: string;
  /** Original (pre-compression) image cap in MB, enforced in the browser. */
  MAX_IMAGE_MB?: string;
  /** Processed display version cap in MB, enforced by the upload API. */
  MAX_DISPLAY_MB?: string;
  /** Processed thumb version cap in MB, enforced by the upload API. */
  MAX_THUMB_MB?: string;
  MAX_THUMB_KB?: string;
}

export interface PostRow {
  id: string;
  title: string | null;
  content: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  /** 'public' | 'private' (PRD v1.5 4.7); legacy rows default to public. */
  visibility: string;
  /** Epoch ms when pinned; null = not pinned (2026-12-29). */
  pinned_at: number | null;
  /** Delete-undo deadline (21.4); null unless soft-deleted via web. */
  delete_undo_until?: number | null;
  /** updated_at before soft-delete, restored verbatim on undo. */
  delete_prev_updated_at?: number | null;
  /** Mood/weather preset enum (21.13); null = none. */
  mood?: string | null;
  /** City-level location name only (21.14); never coordinates. */
  city?: string | null;
  publish_idempotency_key: string | null;
  publish_request_hash: string | null;
}

export interface ApiTokenRow {
  id: string;
  name: string;
  token_hash: string;
  /** Comma-separated subset of read,write,delete. */
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  window_start: number;
  window_count: number;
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
  status: string;
  upload_idempotency_key: string | null;
  upload_fingerprint: string | null;
  updated_at: number | null;
  /** LQIP 4x3 colour grid hex (21.1); null for legacy media. */
  placeholder?: string | null;
  /** Removed from post but kept for edit history (21.16); null=attached. */
  detached_at?: number | null;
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
  status: string;
  upload_idempotency_key: string | null;
  upload_fingerprint: string | null;
  updated_at: number | null;
  placeholder?: string | null;
}

export interface SiteAsset {
  /** R2 object key, e.g. site/cover/{asset_id}.webp */
  key: string;
  asset_id: string;
  width: number;
  height: number;
  size: number;
}

export interface SiteSettings {
  site_name: string;
  site_description: string;
  site_timezone: string;
  cover: (SiteAsset & { url: string }) | null;
  avatar: (SiteAsset & { url: string }) | null;
  /** Primary colour only (background image removed 2026-12-29). */
  appearance: AppearanceSettings;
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

/** Original image cap (10 MB, PRD v1.3 10.3) — checked in the browser. */
export function maxImageBytes(env: Env): number {
  return mbVar(env.MAX_IMAGE_MB, 10, 50);
}

/** Display hard cap (2 MB, PRD v1.3 10.3) — checked by the upload API. */
export function maxDisplayBytes(env: Env): number {
  const raw = Number(env.MAX_DISPLAY_MB ?? "2");
  const mb = Number.isFinite(raw) && raw > 0 && raw <= 50 ? raw : 2;
  return Math.floor(mb * 1024 * 1024);
}

/** Thumb hard cap (300 KB, PRD v1.3 10.3). MAX_THUMB_KB overrides; legacy
 * MAX_THUMB_MB values above 1 are treated as stale v1.2 config and ignored. */
export function maxThumbBytes(env: Env & { MAX_THUMB_KB?: string }): number {
  const kb = Number(env.MAX_THUMB_KB ?? "");
  if (Number.isFinite(kb) && kb > 0 && kb <= 4096) return Math.floor(kb * 1024);
  const mb = Number(env.MAX_THUMB_MB ?? "");
  if (Number.isFinite(mb) && mb > 0 && mb <= 1) return Math.floor(mb * 1024 * 1024);
  return 300 * 1024;
}

export function sessionTtlMs(env: Env): number {
  const days = Number(env.SESSION_TTL_DAYS ?? "30");
  const safe = Number.isFinite(days) && days > 0 && days <= 365 ? days : 30;
  return Math.floor(safe * 24 * 60 * 60 * 1000);
}
