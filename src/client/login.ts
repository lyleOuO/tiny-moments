// Admin login submit (PRD v1.1 5.1). Session cookie is set by the server.
const form = document.getElementById("login-form") as HTMLFormElement;
const error = document.getElementById("login-error") as HTMLElement;
const submit = document.getElementById("login-submit") as HTMLButtonElement;
const password = form.elements.namedItem("password") as HTMLInputElement;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  error.hidden = true;
  submit.disabled = true;
  submit.textContent = "登录中…";
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: password.value }),
    });
    const body = (await res.json()) as { ok: boolean; error?: { message: string } };
    if (!body.ok) throw new Error(body.error?.message ?? "登录失败，请重试。");
    window.location.href = "/admin";
  } catch (err) {
    error.textContent = err instanceof Error ? err.message : "登录失败，请重试。";
    error.hidden = false;
    submit.disabled = false;
    submit.textContent = "登录";
  }
});
