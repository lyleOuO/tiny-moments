/**
 * PRD v1.5 chapter 21, first batch pure helpers:
 * 21.4 delete undo window, 21.7 on-this-day, 21.8 random post,
 * 21.9 writing-desk counts. Kept dependency-free so unit tests can
 * pin the exact口径 without a database or DOM.
 */

export const DELETE_UNDO_WINDOW_MS = 8_000;

export function deleteUndoUntil(deletedAt: number): number {
  return deletedAt + DELETE_UNDO_WINDOW_MS;
}

export function canUndoDelete(
  deletedAt: number | null,
  undoUntil: number | null,
  now: number,
): boolean {
  return deletedAt !== null && undoUntil !== null && now <= undoUntil;
}

/**
 * Writing-desk字数口径 (21.9,定版): Unicode code points excluding
 * whitespace; Markdown marker symbols ARE counted (they are part of
 * the source the author typed), and the UI label says so.
 */
export function countContentChars(content: string): number {
  return [...content.replace(/\s/gu, "")].length;
}

export function editorCountLabel(content: string, imageCount: number, maxImages = 12): string {
  const full = imageCount >= maxImages ? "（已满）" : "";
  return `${countContentChars(content)} 字（含 Markdown 符号） · ${imageCount}/${maxImages} 图${full}`;
}

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
}

export function zonedDateParts(ts: number, timeZone: string): ZonedDateParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day") };
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/**
 * Month/day pairs that count as "on this day" for a prior year
 * (21.7闰年口径,定版): normally the same month/day; when today is
 * Feb 28 in a non-leap year, Feb 29 posts from leap years also match
 * (otherwise they would surface only every four years). When today
 * is Feb 29, only Feb 29 matches.
 */
export function onThisDayMonthDays(
  today: ZonedDateParts,
  priorYear: number,
): { month: number; day: number }[] {
  const pairs = [{ month: today.month, day: today.day }];
  if (
    today.month === 2 &&
    today.day === 28 &&
    !isLeapYear(today.year) &&
    isLeapYear(priorYear)
  ) {
    pairs.push({ month: 2, day: 29 });
  }
  // Feb 29 does not exist in a non-leap prior year: no pair at all.
  return pairs.filter(
    (p) => !(p.month === 2 && p.day === 29 && !isLeapYear(priorYear)),
  );
}

export function yearsAgoLabel(postYear: number, currentYear: number): string {
  const diff = currentYear - postYear;
  return diff > 0 ? `${diff} 年前` : "今年";
}

/** Random offset in [0, count) from a uniform [0,1) source. */
export function randomOffset(count: number, unit: number): number {
  if (count <= 0) return 0;
  const clamped = Math.min(Math.max(unit, 0), 0.999999999);
  return Math.floor(clamped * count);
}
