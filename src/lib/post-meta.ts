/**
 * Post meta markers (PRD 21.13 mood/weather, 21.14 city location).
 *
 * Mood/weather is a fixed preset enum chosen manually in the writing
 * desk — never free text, never auto weather, never triggers GPS.
 * City is a city-level name only (e.g. 武汉): coordinates are never
 * accepted or stored anywhere (DB / export / API / logs).
 */

export interface MoodOption {
  value: string;
  icon: string;
  label: string;
}

export const MOOD_OPTIONS: MoodOption[] = [
  { value: "sunny", icon: "☀️", label: "晴" },
  { value: "cloudy", icon: "⛅", label: "多云" },
  { value: "overcast", icon: "☁️", label: "阴" },
  { value: "rain", icon: "🌧️", label: "雨" },
  { value: "snow", icon: "❄️", label: "雪" },
  { value: "happy", icon: "😊", label: "开心" },
  { value: "calm", icon: "🍃", label: "平静" },
  { value: "tired", icon: "😮‍💨", label: "疲惫" },
  { value: "miss", icon: "🌙", label: "想念" },
  { value: "love", icon: "💗", label: "心动" },
];

const MOOD_BY_VALUE = new Map(MOOD_OPTIONS.map((o) => [o.value, o]));

export function moodOption(value: string | null | undefined): MoodOption | null {
  if (!value) return null;
  return MOOD_BY_VALUE.get(value) ?? null;
}

export type MoodParse =
  | { ok: true; mood: string | null; provided: boolean }
  | { ok: false; error: string };

/** Omitted = not provided (keep on edit); null/"" = clear; enum only. */
export function parseMood(raw: unknown, provided: boolean): MoodParse {
  if (!provided || raw === undefined) return { ok: true, mood: null, provided: false };
  if (raw === null || raw === "") return { ok: true, mood: null, provided: true };
  if (typeof raw !== "string" || !MOOD_BY_VALUE.has(raw)) {
    return { ok: false, error: "心情/天气标记不正确，请从预设中选择。" };
  }
  return { ok: true, mood: raw, provided: true };
}

export const MAX_CITY_LENGTH = 30;

/**
 * Coordinate-looking input must never land in the city column:
 * "30.59,114.30", "30.59 114.30", "30.5928° N" etc. are rejected.
 */
export function looksLikeCoordinates(value: string): boolean {
  const v = value.trim();
  if (/^-?\d{1,3}(\.\d+)?\s*[,，\s]\s*-?\d{1,3}(\.\d+)?$/.test(v)) return true;
  if (/\d\s*[°º]/.test(v)) return true;
  if (/^-?\d+(\.\d+)?$/.test(v)) return true;
  return false;
}

export type CityParse =
  | { ok: true; city: string | null; provided: boolean }
  | { ok: false; error: string };

/**
 * City name validation (21.14): trimmed, length-capped, letters /
 * CJK / spaces / hyphen / middle dot only — no digits, no coordinate
 * strings, no markup. Omitted = keep on edit; null/"" = clear.
 */
export function parseCity(raw: unknown, provided: boolean): CityParse {
  if (!provided || raw === undefined) return { ok: true, city: null, provided: false };
  if (raw === null) return { ok: true, city: null, provided: true };
  if (typeof raw !== "string") return { ok: false, error: "城市名格式不正确。" };
  const city = raw.trim().replace(/\s+/g, " ");
  if (!city) return { ok: true, city: null, provided: true };
  if ([...city].length > MAX_CITY_LENGTH) {
    return { ok: false, error: `城市名不能超过 ${MAX_CITY_LENGTH} 字。` };
  }
  if (looksLikeCoordinates(city) || /\d/.test(city)) {
    return { ok: false, error: "地点只填城市名（如「武汉」），不要填坐标。" };
  }
  if (!/^[\p{L}][\p{L}\s·・.'-]*$/u.test(city)) {
    return { ok: false, error: "城市名只能包含文字、空格与间隔号。" };
  }
  return { ok: true, city, provided: true };
}

/**
 * Truncate a reverse-geocode result to city level. BigDataCloud's
 * client API returns `city` (city-level) and `locality` (suburb /
 * district level — deliberately NOT used as fallback when it is
 * finer than city; only used when no city is present at all, e.g.
 * small towns, and still validated as a plain name). Any trailing
 * 市/区/县 suffix handling: keep the name as returned except a
 * trailing 区/县 part after 市 is dropped.
 */
export function cityFromReverseGeocode(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const raw =
    typeof record.city === "string" && record.city.trim()
      ? record.city
      : typeof record.locality === "string"
        ? record.locality
        : "";
  let city = raw.trim();
  // "武汉市江汉区" style concatenations: keep up to 市 inclusive.
  const shi = city.indexOf("市");
  if (shi > 0 && shi < city.length - 1) city = city.slice(0, shi + 1);
  const parsed = parseCity(city, true);
  return parsed.ok ? parsed.city : null;
}

/** Escape a search keyword for SQL LIKE ... ESCAPE '\'. */
export function escapeLikeKeyword(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export const MAX_SEARCH_KEYWORD_LENGTH = 100;

export function normalizeSearchKeyword(raw: string | null | undefined): string {
  return (raw ?? "").trim().slice(0, MAX_SEARCH_KEYWORD_LENGTH);
}
