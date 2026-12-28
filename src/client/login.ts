/**
 * Admin login submit (PRD v1.3 5.1). Session cookie is set by the
 * server; failure messages stay generic so they leak no detail about
 * the password. All element lookups are null-tolerant.
 */
const form = document.getElementById("login-form") as HTMLFormElement | null;
const error = document.getElementById("login-error");
const submit = document.getElementById(
  "login-submit",
) as HTMLButtonElement | null;
const password = form?.elements.namedItem(
  "password",
) as HTMLInputElement | null;

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (error) error.hidden = true;
  if (submit) {
    submit.disabled = true;
    submit.textContent = "登录中…";
  }
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: password?.value ?? "" }),
    });
    const body = (await res.json()) as {
      ok: boolean;
      error?: { message: string };
    };
    if (!body.ok) throw new Error(body.error?.message ?? "登录失败，请重试。");
    window.location.href = "/admin";
  } catch (err) {
    if (error) {
      error.textContent =
        err instanceof Error ? err.message : "登录失败，请重试。";
      error.hidden = false;
    }
    if (submit) {
      submit.disabled = false;
      submit.textContent = "登录";
    }
  }
});
