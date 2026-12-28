(function () {
  "use strict";

  function api(path, options) {
    return fetch(path, Object.assign({ headers: { "content-type": "application/json" } }, options || {}))
      .then(function (res) {
        return res.json().then(function (body) {
          if (!body.ok) throw new Error(body.error.message || "请求失败");
          return body.data;
        });
      });
  }

  document.querySelectorAll("[data-delete-post]").forEach(function (button) {
    button.addEventListener("click", function () {
      if (!window.confirm("确定要删除这篇动态吗？图片也会一起删除，此操作不可恢复。")) return;
      button.disabled = true;
      api("/api/posts/" + button.getAttribute("data-delete-post"), { method: "DELETE" })
        .then(function () { window.location.reload(); })
        .catch(function (err) {
          window.alert(err.message);
          button.disabled = false;
        });
    });
  });

  var logout = document.getElementById("logout");
  if (logout) {
    logout.addEventListener("click", function () {
      logout.disabled = true;
      api("/api/auth/logout", { method: "POST", body: "{}" })
        .then(function () { window.location.href = "/"; })
        .catch(function () { window.location.href = "/login"; });
    });
  }

  var settingsForm = document.getElementById("settings-form");
  if (settingsForm) {
    var status = document.getElementById("settings-status");
    settingsForm.addEventListener("submit", function (event) {
      event.preventDefault();
      status.textContent = "保存中…";
      api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({
          site_name: settingsForm.site_name.value,
          site_description: settingsForm.site_description.value,
        }),
      })
        .then(function () { status.textContent = "已保存，刷新页面即可看到新名称。"; })
        .catch(function (err) { status.textContent = err.message; });
    });
  }
})();
