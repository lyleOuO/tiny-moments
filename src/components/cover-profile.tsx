import type { SiteSettings } from "../types";

/**
 * Home identity block (PRD v1.3 section 4.2): WeChat-style cover with the
 * avatar / site name / one-line description overlaid bottom-right
 * (PRD v1.4: avatar far right, name/description right-aligned), then a
 * Weibo-style info row (post count, image count, latest update).
 * Deliberately no social chrome: no follow button, follower counts,
 * badges, like / comment / share entries, or visitor counts.
 *
 * Cover is full-bleed edge to edge (WeChat-Moments style, owner
 * reference 2026-12-29): no side inset, no rounding, flush to the top;
 * the square rounded avatar hangs half below the cover's bottom edge
 * over the page background, name/description right-aligned inside the
 * cover beside it. Cover height (desktop 320px / mobile 240px),
 * avatar size (88px / 72px), the bottom scrim, the no-cover gradient
 * fallback and
 * the no-avatar initial placeholder all live in app.css (.tm-cover* /
 * .tm-avatar* / .tm-profile-meta), so the box never collapses or shifts.
 */
function formatLatestDate(ts: number, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  };
  try {
    return new Intl.DateTimeFormat("zh-CN", { ...options, timeZone }).format(
      new Date(ts),
    );
  } catch {
    // A misconfigured site_timezone must not break the home page.
    return new Intl.DateTimeFormat("zh-CN", {
      ...options,
      timeZone: "Asia/Shanghai",
    }).format(new Date(ts));
  }
}

export function CoverProfile(props: {
  settings: SiteSettings;
  postCount: number;
  imageCount: number;
  latestAt: number | null;
}) {
  const { settings, postCount, imageCount, latestAt } = props;
  const initial = [...settings.site_name.trim()][0] ?? "T";
  return (
    <section class="tm-profile" aria-label={`${settings.site_name} 站点信息`}>
      <div class="tm-cover">
        {settings.cover ? (
          <img
            class="tm-cover-img"
            src={settings.cover.url}
            width={settings.cover.width}
            height={settings.cover.height}
            alt=""
            loading="eager"
            fetchpriority="high"
            decoding="async"
          />
        ) : (
          <div class="tm-cover-fallback" aria-hidden="true"></div>
        )}
        <div class="tm-cover-identity">
          <div class="tm-cover-text">
            <h1 class="tm-cover-name">{settings.site_name}</h1>
            {settings.site_description ? (
              <p class="tm-cover-desc">{settings.site_description}</p>
            ) : null}
          </div>
          {settings.avatar ? (
            <img
              class="tm-avatar"
              src={settings.avatar.url}
              width={settings.avatar.width}
              height={settings.avatar.height}
              alt={`${settings.site_name} 头像`}
              decoding="async"
            />
          ) : (
            <span class="tm-avatar tm-avatar-fallback" aria-hidden="true">
              {initial}
            </span>
          )}
        </div>
      </div>
      <div class="tm-profile-meta">
        <span class="tm-stat">
          <strong>{postCount}</strong>动态
        </span>
        <span class="tm-stat">
          <strong>{imageCount}</strong>图片
        </span>
        <span class="tm-profile-updated">
          最近更新{" "}
          {latestAt !== null ? (
            <time datetime={new Date(latestAt).toISOString()}>
              {formatLatestDate(latestAt, settings.site_timezone)}
            </time>
          ) : (
            "—"
          )}
        </span>
      </div>
    </section>
  );
}
