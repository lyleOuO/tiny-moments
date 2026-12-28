/**
 * Local draft autosave for the writing desk (PRD v1.3 5.3).
 *
 * Unpublished body / post date / already-uploaded media ids are kept in the
 * browser's localStorage only — never on the server, never image binaries.
 * Drafts expire after 7 days; the "new post" draft and each "edit post"
 * draft use separate keys so they never overwrite each other.
 *
 * All functions tolerate a missing / throwing storage (private mode,
 * quota, disabled cookies) and simply behave as "no draft". A storage
 * implementation can be injected for tests.
 */

export interface DraftData {
  content: string;
  /** 仅自己可见开关 (PRD v1.5 4.7); legacy drafts default to false. */
  visibilityPrivate?: boolean;
  /** 置顶开关 (2026-12-29); legacy drafts default to false. */
  pinned?: boolean;
  /** Mood/weather preset (21.13); legacy drafts default to null. */
  mood?: string | null;
  /** City name only (21.14) — coordinates are never drafted. */
  city?: string | null;
  /** datetime-local value for the backdated 动态日期, or null. */
  postDate: string | null;
  /** Ordered ids of already-uploaded (ready) media. */
  mediaIds: string[];
  /** Epoch milliseconds when the draft was saved. */
  savedAt: number;
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DraftOptions {
  storage?: DraftStorage | null;
  /** Injectable clock for tests; defaults to Date.now(). */
  now?: number;
}

export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Storage key for a draft: new-post and per-post edit drafts are separate. */
export function draftKey(mode: "new" | "edit", postId?: string | null): string {
  return mode === "edit" && postId
    ? `tiny-moments:draft:edit:${postId}`
    : "tiny-moments:draft:new";
}

function defaultStorage(): DraftStorage | null {
  try {
    if (typeof window === "undefined") return null;
    // Access itself can throw in some privacy modes.
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveOptions(
  arg?: DraftStorage | DraftOptions | null,
): { storage: DraftStorage | null; now: number } {
  if (arg && typeof (arg as DraftStorage).getItem === "function") {
    return { storage: arg as DraftStorage, now: Date.now() };
  }
  const opts = (arg ?? {}) as DraftOptions;
  return {
    storage: opts.storage === undefined ? defaultStorage() : opts.storage,
    now: typeof opts.now === "number" ? opts.now : Date.now(),
  };
}

function isExpired(savedAt: number, now: number): boolean {
  return !Number.isFinite(savedAt) || now - savedAt > DRAFT_TTL_MS;
}

/**
 * Load a draft, or null when there is none, it is corrupt, or it expired
 * (expired / corrupt entries are removed best-effort).
 */
export function loadDraft(
  key: string,
  options?: DraftStorage | DraftOptions | null,
): DraftData | null {
  const { storage, now } = resolveOptions(options);
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftData> | null;
    if (!parsed || typeof parsed !== "object") throw new Error("bad draft");
    const savedAt = typeof parsed.savedAt === "number" ? parsed.savedAt : NaN;
    if (isExpired(savedAt, now)) {
      clearDraft(key, storage);
      return null;
    }
    // Legacy drafts may carry a title field (removed 2026-12-28);
    // it is simply ignored.
    return {
      content: typeof parsed.content === "string" ? parsed.content : "",
      visibilityPrivate: parsed.visibilityPrivate === true,
      pinned: parsed.pinned === true,
      mood: typeof parsed.mood === "string" && parsed.mood ? parsed.mood : null,
      city: typeof parsed.city === "string" && parsed.city ? parsed.city : null,
      postDate:
        typeof parsed.postDate === "string" && parsed.postDate
          ? parsed.postDate
          : null,
      mediaIds: Array.isArray(parsed.mediaIds)
        ? parsed.mediaIds.filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          )
        : [],
      savedAt,
    };
  } catch {
    clearDraft(key, storage);
    return null;
  }
}

/**
 * Save a draft (savedAt defaults to now). Returns false when storage is
 * unavailable or full; callers should not block editing on that.
 */
export function saveDraft(
  key: string,
  data: Omit<DraftData, "savedAt"> & { savedAt?: number },
  options?: DraftStorage | DraftOptions | null,
): boolean {
  const { storage, now } = resolveOptions(options);
  if (!storage) return false;
  const payload: DraftData = {
    content: data.content ?? "",
    visibilityPrivate: data.visibilityPrivate === true,
    pinned: data.pinned === true,
    mood: data.mood ?? null,
    city: data.city ?? null,
    postDate: data.postDate ?? null,
    mediaIds: [...(data.mediaIds ?? [])],
    savedAt: typeof data.savedAt === "number" ? data.savedAt : now,
  };
  try {
    storage.setItem(key, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

/** Remove a draft (after publish, discard, or expiry). Never throws. */
export function clearDraft(
  key: string,
  options?: DraftStorage | DraftOptions | null,
): void {
  const { storage } = resolveOptions(options);
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Best effort only.
  }
}

/** True when a draft holds anything worth offering to restore. */
export function draftHasContent(draft: DraftData | null): boolean {
  return Boolean(
    draft &&
      (draft.content.trim() ||
        draft.mediaIds.length > 0 ||
        draft.visibilityPrivate ||
        draft.pinned ||
        draft.mood ||
        draft.city),
  );
}
