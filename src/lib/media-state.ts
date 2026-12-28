/**
 * Media state machine (PRD v1.3 section 10.7).
 * pending -> ready -> deleting -> deleted / failed, failed -> deleting.
 * deleted is terminal. Repeated delete triggers are idempotent.
 */
export type MediaStatus = "pending" | "ready" | "deleting" | "deleted" | "failed";

const TRANSITIONS: Record<MediaStatus, MediaStatus[]> = {
  pending: ["ready", "deleting", "failed"],
  ready: ["deleting"],
  deleting: ["deleted", "failed"],
  failed: ["deleting", "deleted"],
  deleted: [],
};

export function isMediaStatus(value: unknown): value is MediaStatus {
  return (
    value === "pending" ||
    value === "ready" ||
    value === "deleting" ||
    value === "deleted" ||
    value === "failed"
  );
}

export function canTransition(from: MediaStatus, to: MediaStatus): boolean {
  if (from === to) return true; // idempotent re-trigger of the same state
  return TRANSITIONS[from].includes(to);
}

/** Statuses whose media may be shown publicly (when attached to a visible post). */
export function isPublicStatus(status: string | null | undefined): boolean {
  return status === "ready" || status === null || status === undefined;
}
