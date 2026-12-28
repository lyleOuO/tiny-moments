// Mobile-first editor: multi-select from the photo album, preview before
// upload, per-file progress / failure / retry, reorder, and a publish flow
// that never submits while an image is missing or still uploading.
(function () {
  "use strict";
  var MAX_IMAGES = 12;
  var MAX_BYTES = 10 * 1024 * 1024;
  var ALLOWED = ["image/jpeg", "image/png", "image/webp"];

  var initial = JSON.parse(document.getElementById("editor-initial").textContent);
  var form = document.getElementById("editor-form");
  var titleInput = form.title;
  var contentInput = document.getElementById("content");
  var previewBox = document.getElementById("preview");
  var photosInput = document.getElementById("photos");
  var photoList = document.getElementById("photo-list");
  var photoCount = document.getElementById("photo-count");
  var errorBox = document.getElementById("editor-error");
  var publishButton = document.getElementById("publish");
  var submitting = false;
  var finished = false;

  var items = [];
  if (initial.post) {
    titleInput.value = initial.post.title || "";
    contentInput.value = initial.post.content || "";
    items = initial.post.media.map(function (m) {
      return { kind: "existing", id: m.id, previewUrl: m.url, name: "已上传图片", status: "done", progress: 100 };
    });
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  function render() {
    photoCount.textContent = items.length
      ? "已选 " + items.length + " / " + MAX_IMAGES + " 张，可用 ↑ ↓ 调整顺序"
      : "未选择图片";
    photoList.innerHTML = "";
    items.forEach(function (item, index) {
      var li = document.createElement("li");
      li.className = "photo-item";

      var img = document.createElement("img");
      img.className = "photo-thumb";
      img.src = item.previewUrl;
      img.alt = "";
      li.appendChild(img);

      var main = document.createElement("div");
      main.className = "photo-main";
      var name = document.createElement("div");
      name.className = "photo-name";
      name.textContent = index + 1 + ". " + item.name;
      main.appendChild(name);

      var progress = document.createElement("div");
      progress.className = "photo-progress";
      var bar = document.createElement("div");
      bar.className = "photo-progress-bar";
      bar.style.width = (item.progress || 0) + "%";
      progress.appendChild(bar);
      main.appendChild(progress);

      var status = document.createElement("div");
      status.className = "photo-status" + (item.status === "error" ? " is-error" : "");
      status.textContent =
        item.status === "uploading" ? "上传中 " + Math.round(item.progress || 0) + "%" :
        item.status === "error" ? "上传失败：" + (item.error || "请重试") :
        item.kind === "existing" ? "已保存" : "已上传，发布后可见";
      main.appendChild(status);
      li.appendChild(main);

      var actions = document.createElement("div");
      actions.className = "photo-actions";
      function actionButton(label, handler, disabled) {
        var button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.disabled = !!disabled;
        button.addEventListener("click", handler);
        actions.appendChild(button);
      }
      actionButton("↑ 上移", function () { move(index, -1); }, index === 0);
      actionButton("↓ 下移", function () { move(index, 1); }, index === items.length - 1);
      if (item.status === "error") actionButton("重试", function () { upload(item); });
      actionButton("移除", function () { remove(index); });
      li.appendChild(actions);

      photoList.appendChild(li);
    });
    updatePublishState();
  }

  function move(index, delta) {
    var target = index + delta;
    if (target < 0 || target >= items.length) return;
    var tmp = items[index];
    items[index] = items[target];
    items[target] = tmp;
    render();
  }

  function remove(index) {
    var item = items[index];
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    items.splice(index, 1);
    render();
  }

  function updatePublishState() {
    var uploading = items.some(function (i) { return i.status === "uploading"; });
    publishButton.disabled = submitting || uploading;
    publishButton.textContent = submitting
      ? "发布中…"
      : uploading
        ? "图片上传中…"
        : initial.mode === "new" ? "发布" : "保存";
  }

  function upload(item) {
    item.status = "uploading";
    item.progress = 0;
    item.error = "";
    render();
    var xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.upload.addEventListener("progress", function (event) {
      if (event.lengthComputable) {
        item.progress = (event.loaded / event.total) * 100;
        render();
      }
    });
    xhr.addEventListener("load", function () {
      var body = null;
      try { body = JSON.parse(xhr.responseText); } catch (e) { /* handled below */ }
      if (xhr.status >= 200 && xhr.status < 300 && body && body.ok) {
        item.status = "done";
        item.progress = 100;
        item.pendingId = body.data.id;
      } else {
        item.status = "error";
        item.error = body && body.error ? body.error.message : "网络错误";
      }
      render();
    });
    xhr.addEventListener("error", function () {
      item.status = "error";
      item.error = "网络中断";
      render();
    });
    var data = new FormData();
    data.append("file", item.file);
    xhr.send(data);
  }

  photosInput.addEventListener("change", function () {
    showError("");
    var files = Array.prototype.slice.call(photosInput.files || []);
    photosInput.value = ""; // allow re-selecting the same photo later
    var room = MAX_IMAGES - items.length;
    if (files.length > room) {
      showError("每篇最多 " + MAX_IMAGES + " 张图片，已忽略超出的 " + (files.length - room) + " 张。");
      files = files.slice(0, Math.max(room, 0));
    }
    files.forEach(function (file) {
      if (ALLOWED.indexOf(file.type) === -1) {
        showError("只支持 JPG、PNG、WebP 图片，已跳过：" + file.name);
        return;
      }
      if (file.size > MAX_BYTES) {
        showError("单张图片不能超过 10 MB，已跳过：" + file.name);
        return;
      }
      var objectUrl = URL.createObjectURL(file);
      var item = {
        kind: "new", file: file, name: file.name, previewUrl: objectUrl,
        objectUrl: objectUrl, status: "uploading", progress: 0,
      };
      items.push(item);
      upload(item);
    });
    render();
  });

  // Edit / preview tabs (preview uses the server's exact renderer).
  document.querySelectorAll("[data-tab]").forEach(function (tab) {
    tab.addEventListener("click", function () {
      var preview = tab.getAttribute("data-tab") === "preview";
      document.querySelectorAll("[data-tab]").forEach(function (t) {
        t.setAttribute("aria-selected", String(t === tab));
      });
      contentInput.hidden = preview;
      previewBox.hidden = !preview;
      if (preview) {
        previewBox.innerHTML = "<p class='muted'>生成预览中…</p>";
        fetch("/api/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: contentInput.value }),
        })
          .then(function (res) { return res.json(); })
          .then(function (body) {
            previewBox.innerHTML = body.ok ? body.data.html || "<p class='muted'>（空）</p>" : "<p class='form-error'>预览失败</p>";
          })
          .catch(function () { previewBox.innerHTML = "<p class='form-error'>预览失败，请检查网络。</p>"; });
      }
    });
  });

  window.addEventListener("beforeunload", function (event) {
    if (!finished && (contentInput.value.trim() || items.some(function (i) { return i.kind === "new"; }))) {
      event.preventDefault();
      event.returnValue = "";
    }
  });

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (submitting) return;
    showError("");
    if (items.some(function (i) { return i.status === "uploading"; })) {
      showError("还有图片正在上传，请等上传完成后再发布。");
      return;
    }
    if (items.some(function (i) { return i.status === "error"; })) {
      showError("有图片上传失败，请重试成功或移除后再发布。");
      return;
    }
    if (!contentInput.value.trim() && items.length === 0) {
      showError("正文和图片不能同时为空。");
      return;
    }
    submitting = true;
    updatePublishState();
    var payload = {
      title: titleInput.value.trim() || null,
      content: contentInput.value,
      media: items.map(function (item) {
        return item.kind === "existing"
          ? { type: "existing", id: item.id }
          : { type: "pending", id: item.pendingId };
      }),
    };
    var isNew = initial.mode === "new";
    fetch(isNew ? "/api/posts" : "/api/posts/" + initial.post.id, {
      method: isNew ? "POST" : "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    })
      .then(function (res) { return res.json(); })
      .then(function (body) {
        if (!body.ok) throw new Error(body.error.message || "发布失败");
        finished = true;
        window.location.href = "/post/" + body.data.id;
      })
      .catch(function (err) {
        // Keep the editor contents intact so the admin can retry.
        submitting = false;
        showError((err.message || "发布失败") + " 你的编辑内容已保留，可以直接重试。");
        updatePublishState();
      });
  });

  render();
})();
