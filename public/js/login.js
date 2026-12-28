(function () {
  "use strict";
  var form = document.getElementById("login-form");
  var error = document.getElementById("login-error");
  var submit = document.getElementById("login-submit");
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = "登录中…";
    fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: form.password.value }),
    })
      .then(function (res) { return res.json().then(function (body) { return { res: res, body: body }; }); })
      .then(function (result) {
        if (!result.body.ok) throw new Error(result.body.error.message);
        window.location.href = "/admin";
      })
      .catch(function (err) {
        error.textContent = err.message || "登录失败，请重试。";
        error.hidden = false;
        submit.disabled = false;
        submit.textContent = "登录";
      });
  });
})();
