/**
 * Theme preference (2026-12-29, owner request — replaces the old
 * system-only口径): light / system / dark, default system, persisted
 * in localStorage `tm-theme`. This bundle is loaded synchronously in
 * <head> (same-origin, CSP script-src 'self' compatible — no inline
 * script) so data-theme is set before first paint: no flash. CSS keys
 * dark tokens off :root[data-theme="dark"] plus the system media
 * query unless data-theme="light" forces light.
 */
export type ThemeChoice = "light" | "system" | "dark";
export const THEME_STORAGE_KEY = "tm-theme";

export function normalizeThemeChoice(value: string | null): ThemeChoice {
  return value === "light" || value === "dark" ? value : "system";
}

/** Footer capsule cycle order: 浅色 → 深色 → 跟随系统 → 浅色. */
export function nextThemeChoice(choice: ThemeChoice): ThemeChoice {
  return choice === "light" ? "dark" : choice === "dark" ? "system" : "light";
}

export const THEME_LABELS: Record<ThemeChoice, string> = {
  light: "浅色",
  dark: "深色",
  system: "跟随系统",
};

export function effectiveTheme(
  choice: ThemeChoice,
  systemDark: boolean,
): "light" | "dark" {
  return choice === "system" ? (systemDark ? "dark" : "light") : choice;
}

function readChoice(): ThemeChoice {
  try {
    return normalizeThemeChoice(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

function apply(choice: ThemeChoice): void {
  const root = document.documentElement;
  root.dataset.theme = choice;
  const dark =
    effectiveTheme(
      choice,
      window.matchMedia("(prefers-color-scheme: dark)").matches,
    ) === "dark";
  document
    .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    .forEach((meta) => {
      meta.content = dark ? "#161412" : "#faf9f7";
      meta.removeAttribute("media");
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-theme-cycle]")
    .forEach((button) => {
      button.dataset.themeCurrent = choice;
      const label = `明暗模式：${THEME_LABELS[choice]}，点击切换为${THEME_LABELS[nextThemeChoice(choice)]}`;
      button.setAttribute("aria-label", label);
      button.title = label;
    });
}

if (typeof document !== "undefined") {
  apply(readChoice());
  document.addEventListener("DOMContentLoaded", () => {
    apply(readChoice());
    document
      .querySelectorAll<HTMLButtonElement>("[data-theme-cycle]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const choice = nextThemeChoice(readChoice());
          try {
            window.localStorage.setItem(THEME_STORAGE_KEY, choice);
          } catch {
            // Private mode etc.: still apply for this page.
          }
          apply(choice);
        });
      });
  });
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener?.("change", () => apply(readChoice()));
}
