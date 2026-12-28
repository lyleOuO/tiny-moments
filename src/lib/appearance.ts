/**
 * Appearance settings: the primary colour only, adjustable from the
 * admin 站点 section and applied site-wide through CSS variables
 * injected by the layout. (Background image + veil/panel/blur sliders
 * were removed 2026-12-29 at the owner's request; pages are plain
 * solid colour and cards are solid surfaces.)
 *
 * Pure and dependency-free so the admin client can reuse the exact same
 * normalisation + variable derivation for its live preview.
 *
 * Default primary teal #0f766e (dark #14b8a6). A custom primary is
 * lightened for dark mode; the untouched default keeps its hand-picked
 * dark teal.
 */

export interface AppearanceSettings {
  /** Primary colour, lowercase #rrggbb. */
  primary: string;
}

export const APPEARANCE_DEFAULTS: AppearanceSettings = {
  primary: "#0f766e",
};

/** Preset swatches offered beside the custom colour input. */
export const PRIMARY_PRESETS: { name: string; value: string }[] = [
  { name: "青", value: "#0f766e" },
  { name: "玫红", value: "#be123c" },
  { name: "蓝", value: "#1d4ed8" },
  { name: "紫", value: "#6d28d9" },
  { name: "橙", value: "#c2410c" },
  { name: "绿", value: "#166534" },
  { name: "墨灰", value: "#334155" },
];

const DARK_DEFAULT_PRIMARY = "#14b8a6";

/** Validate a hex colour (#rgb or #rrggbb); null when not a hex colour. */
export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return null;
  const hex = match[1].toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

/**
 * Validate the primary colour, falling back to the default for anything
 * missing or illegal. Used identically for stored site_settings values,
 * the save endpoint and the admin preview. Legacy veil/panel/blur keys
 * in old payloads are ignored.
 */
export function normalizeAppearance(
  input: Partial<Record<keyof AppearanceSettings, unknown>> | null | undefined,
): AppearanceSettings {
  const raw = input ?? {};
  return {
    primary: normalizeHexColor(raw.primary) ?? APPEARANCE_DEFAULTS.primary,
  };
}

// ------------------------------------------------------------- colour math

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v))).toString(16).padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** Mix `hex` toward `target` by ratio (0 = hex, 1 = target). */
export function mixHex(hex: string, target: string, ratio: number): string {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  return rgbToHex(
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  );
}

function relativeLuminance(hex: string): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio between two hex colours. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Nudge a primary colour until it reads at >= 4.5:1 on the scheme's card
 * surface (it is used for small link/badge text, not only button fills):
 * darken toward black on light surfaces, lighten toward white on dark.
 * Colours that already pass — including both defaults — are untouched.
 */
function ensureReadable(primary: string, surface: string, dark: boolean): string {
  let color = primary;
  for (let step = 0; step < 20 && contrastRatio(color, surface) < 4.5; step++) {
    color = mixHex(color, dark ? "#ffffff" : "#000000", 0.08);
  }
  return color;
}

export interface AppearanceVars {
  primary: string;
  primaryHover: string;
  primarySoft: string;
  primaryText: string;
}

function varsFor(appearance: AppearanceSettings, dark: boolean): AppearanceVars {
  const basePrimary = dark
    ? appearance.primary === APPEARANCE_DEFAULTS.primary
      ? DARK_DEFAULT_PRIMARY
      : mixHex(appearance.primary, "#ffffff", 0.25)
    : appearance.primary;
  const primary = ensureReadable(basePrimary, dark ? "#201d1a" : "#ffffff", dark);
  return {
    primary,
    primaryHover: dark
      ? mixHex(primary, "#ffffff", 0.18)
      : mixHex(primary, "#000000", 0.12),
    primarySoft: dark
      ? mixHex(primary, "#000000", 0.72)
      : mixHex(primary, "#ffffff", 0.9),
    // Button label: whichever of white / near-black reads better.
    primaryText:
      contrastRatio(primary, "#ffffff") >= contrastRatio(primary, "#0b1512")
        ? "#ffffff"
        : "#0b1512",
  };
}

/** CSS variables for both colour schemes (layout injection + preview). */
export function appearanceVars(appearance: AppearanceSettings): {
  light: AppearanceVars;
  dark: AppearanceVars;
} {
  const normalized = normalizeAppearance(appearance);
  return { light: varsFor(normalized, false), dark: varsFor(normalized, true) };
}

function varBlock(vars: AppearanceVars): string {
  return [
    `--tm-primary:${vars.primary}`,
    `--tm-primary-hover:${vars.primaryHover}`,
    `--tm-primary-soft:${vars.primarySoft}`,
    `--tm-primary-text:${vars.primaryText}`,
  ].join(";");
}

/**
 * The <style> payload the layout injects after app.css. Every value here
 * is a validated hex colour, so interpolating
 * it into CSS is safe; the dark block keeps the system-scheme flip.
 */
export function appearanceCss(appearance: AppearanceSettings): string {
  const { light, dark } = appearanceVars(appearance);
  return `:root{${varBlock(light)}}:root[data-theme="dark"]{${varBlock(dark)}}@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${varBlock(dark)}}}`;
}
