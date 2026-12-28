// Public pages: image lightbox, broken-image placeholder, load more.
(function () {
  "use strict";

  function markBroken(img) {
    img.classList.add("is-broken");
    var holder = img.closest(".media-item");
    var note = holder && holder.querySelector(".media-error");
    if (note) note.hidden = false;
  }
  document.querySelectorAll(".media-item img").forEach(function (img) {
    img.addEventListener("error", function () { markBroken(img); });
    if (img.complete && img.naturalWidth === 0 && img.src) markBroken(img);
  });

  // ---- Lightbox (prev / next / close, keyboard, swipe) ----
  var lightbox = document.getElementById("lightbox");
  if (lightbox) {
    var lightboxImg = lightbox.querySelector(".lightbox-img");
    var counter = lightbox.querySelector(".lightbox-counter");
    var group = [];
    var index = 0;

    function show(i) {
      if (!group.length) return;
      index = (i + group.length) % group.length;
      lightboxImg.src = group[index];
      counter.textContent = index + 1 + " / " + group.length;
      lightbox.querySelector("[data-lightbox-prev]").style.display = group.length > 1 ? "" : "none";
      lightbox.querySelector("[data-lightbox-next]").style.display = group.length > 1 ? "" : "none";
    }
    function open(items, start) {
      group = items;
      lightbox.hidden = false;
      document.body.style.overflow = "hidden";
      show(start);
    }
    function close() {
      lightbox.hidden = true;
      lightboxImg.removeAttribute("src");
      document.body.style.overflow = "";
    }
    document.addEventListener("click", function (event) {
      var item = event.target.closest("[data-lightbox-item]");
      if (!item) return;
      var holder = item.closest("[data-lightbox-group]");
      var items = Array.prototype.map.call(
        holder.querySelectorAll("[data-lightbox-item] img"),
        function (img) { return img.src; },
      );
      open(items, Number(item.getAttribute("data-index") || 0));
    });
    lightbox.querySelector("[data-lightbox-close]").addEventListener("click", close);
    lightbox.querySelector("[data-lightbox-prev]").addEventListener("click", function () { show(index - 1); });
    lightbox.querySelector("[data-lightbox-next]").addEventListener("click", function () { show(index + 1); });
    lightbox.addEventListener("click", function (event) { if (event.target === lightbox) close(); });
    document.addEventListener("keydown", function (event) {
      if (lightbox.hidden) return;
      if (event.key === "Escape") close();
      if (event.key === "ArrowLeft") show(index - 1);
      if (event.key === "ArrowRight") show(index + 1);
    });
    var touchX = null;
    lightbox.addEventListener("touchstart", function (e) { touchX = e.changedTouches[0].clientX; }, { passive: true });
    lightbox.addEventListener("touchend", function (e) {
      if (touchX === null) return;
      var dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 48) show(index + (dx < 0 ? 1 : -1));
      touchX = null;
    }, { passive: true });
  }

  // ---- Load more (cursor pagination) ----
  var loadMore = document.getElementById("load-more");
  if (loadMore) {
    var status = document.getElementById("load-more-status");
    var timeline = document.getElementById("timeline");
    var loading = false;

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, function (ch) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
      });
    }
    function formatTime(ts) {
      return new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false,
      }).format(new Date(ts));
    }
    function cardHtml(post) {
      var title = post.title
        ? '<h2 class="post-title"><a href="/post/' + post.id + '">' + escapeHtml(post.title) + "</a></h2>"
        : "";
      var media = "";
      if (post.media.length) {
        var cls = post.media.length === 1 ? "media-single" : "media-grid";
        media = '<div class="' + cls + '" data-lightbox-group>' + post.media.map(function (m, i) {
          return '<button type="button" class="media-item" data-lightbox-item data-index="' + i +
            '" aria-label="查看第 ' + (i + 1) + ' 张图片"><img src="' + m.url +
            '" alt="" loading="lazy" decoding="async" /><span class="media-error" hidden>图片加载失败</span></button>';
        }).join("") + "</div>";
      }
      // content_html is sanitized by the server-side restricted renderer.
      return '<article class="post" data-post-id="' + post.id + '">' +
        '<div class="post-meta"><time>' + formatTime(post.created_at) + '</time>' +
        '<a class="post-permalink" href="/post/' + post.id + '">详情</a></div>' +
        title + '<div class="post-body markdown">' + post.content_html + "</div>" + media + "</article>";
    }

    loadMore.addEventListener("click", function () {
      if (loading) return;
      loading = true;
      loadMore.disabled = true;
      status.textContent = "加载中…";
      var cursor = loadMore.getAttribute("data-cursor");
      fetch("/api/posts?limit=10&cursor=" + encodeURIComponent(cursor))
        .then(function (res) { return res.json(); })
        .then(function (body) {
          if (!body.ok) throw new Error(body.error.message);
          body.data.posts.forEach(function (post) {
            var wrapper = document.createElement("div");
            wrapper.innerHTML = cardHtml(post);
            var node = wrapper.firstElementChild;
            node.querySelectorAll(".media-item img").forEach(function (img) {
              img.addEventListener("error", function () { markBroken(img); });
            });
            timeline.appendChild(node);
          });
          if (body.data.next_cursor) {
            loadMore.setAttribute("data-cursor", body.data.next_cursor);
            loadMore.disabled = false;
            status.textContent = "";
          } else {
            loadMore.remove();
            status.textContent = "已经到底啦。";
          }
        })
        .catch(function () {
          status.textContent = "加载失败，请重试。";
          loadMore.disabled = false;
        })
        .finally(function () { loading = false; });
    });
  }
})();
