import type { Child } from "hono/jsx";

/**
 * Admin frame with four-section navigation (PRD v1.4 section 5.2):
 * 动态 /admin, 写作台 /admin/new (edit pages highlight 写作台),
 * 站点 /admin/settings, 数据 /admin/data. Mobile gets a top tab row,
 * desktop a left nav (app.css .tm-admin-*); the current section is
 * highlighted with colour + weight + underline, and 查看公开页 /
 * 退出登录 stay reachable from every admin page. Logout is wired by
 * admin.ts / editor.ts via #logout.
 */
export type AdminSection = "posts" | "write" | "settings" | "data";

const SECTIONS: { key: AdminSection; label: string; href: string }[] = [
  { key: "posts", label: "动态", href: "/admin" },
  { key: "write", label: "写作台", href: "/admin/new" },
  { key: "settings", label: "站点", href: "/admin/settings" },
  { key: "data", label: "数据", href: "/admin/data" },
];

export function AdminShell(props: {
  heading: string;
  section: AdminSection;
  actions?: Child;
  children: Child;
}) {
  return (
    <div class="tm-admin">
      <nav class="tm-admin-nav" aria-label="管理后台导航">
        <div class="tm-admin-tabs">
          {SECTIONS.map((item) => (
            <a
              href={item.href}
              class={`tm-admin-tab${item.key === props.section ? " is-active" : ""}`}
              aria-current={item.key === props.section ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </div>
        <div class="tm-admin-nav-actions">
          <a class="tm-admin-nav-link" href="/">
            查看公开页
          </a>
          <button type="button" class="tm-admin-nav-link" id="logout">
            退出登录
          </button>
        </div>
      </nav>
      <section class="tm-admin-main">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h1 class="text-[1.375rem] leading-snug font-bold">{props.heading}</h1>
          {props.actions ? (
            <div class="flex flex-wrap items-center gap-2">{props.actions}</div>
          ) : null}
        </div>
        <div class="mt-4">{props.children}</div>
      </section>
    </div>
  );
}
