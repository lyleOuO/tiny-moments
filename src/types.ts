export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  /** Workers Secret. Never stored in the repo or D1. */
  ADMIN_PASSWORD?: string;
  SESSION_TTL_DAYS?: string;
  MAX_IMAGE_MB?: string;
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
}

export interface PendingUploadRow {
  id: string;
  r2_key: string;
  mime_type: string;
  file_size: number;
  created_at: number;
  expires_at: number;
}

export interface SiteSettings {
  site_name: string;
  site_description: string;
}

export const MAX_IMAGES_PER_POST = 12;
export const MAX_TITLE_LENGTH = 120;
export const MAX_CONTENT_LENGTH = 20000;
export const SESSION_COOKIE = "tm_session";

export function maxImageBytes(env: Env): number {
  const mb = Number(env.MAX_IMAGE_MB ?? "10");
  const safe = Number.isFinite(mb) && mb > 0 && mb <= 50 ? mb : 10;
  return Math.floor(safe * 1024 * 1024);
}

export function sessionTtlMs(env: Env): number {
  const days = Number(env.SESSION_TTL_DAYS ?? "30");
  const safe = Number.isFinite(days) && days > 0 && days <= 365 ? days : 30;
  return Math.floor(safe * 24 * 60 * 60 * 1000);
}
