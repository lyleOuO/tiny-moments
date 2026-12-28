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
    .querySelectorAll<HTMLButtonElement>("[data-theme-choice]")
    .forEach((button) => {
      const active = button.dataset.themeChoice === choice;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
}

if (typeof document !== "undefined") {
  apply(readChoice());
  document.addEventListener("DOMContentLoaded", () => {
    apply(readChoice());
    document
      .querySelectorAll<HTMLButtonElement>("[data-theme-choice]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          const choice = normalizeThemeChoice(
            button.dataset.themeChoice ?? null,
          );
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
