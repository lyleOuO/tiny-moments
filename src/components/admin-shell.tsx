import type { Child } from "hono/jsx";

/**
 * Admin frame (PRD v1.5 5.2): four sections — 动态 /admin, 写作台
 * /admin/new (edit highlights 写作台), 站点 /admin/settings, 数据
 * /admin/data. Mobile: fixed bottom icon nav (safe-area aware) + a slim
 * top bar with the current section title and 查看公开页/退出登录 icon
 * actions. Desktop (>=900px): left icon nav. Icons are inline SVG
 * line icons in currentColor (dark mode follows automatically).
 * Logout is wired by admin.ts / editor.ts via #logout.
 */
export type AdminSection = "posts" | "write" | "settings" | "data";

const ICONS: Record<string, string> = {
  posts:
    '<line x1="8" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="20" y2="12"/><line x1="8" y1="18" x2="20" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/>',
  write:
    '<path d="M17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5Z"/><path d="m15 5 4 4"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>',
  data: '<line x1="5" y1="20" x2="5" y2="12"/><line x1="12" y1="20" x2="12" y2="5"/><line x1="19" y1="20" x2="19" y2="9"/>',
  public:
    '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  logout:
    '<path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
};

function Icon(props: { name: string; class?: string }) {
  const cls = props.class ?? "tm-admin-icon";
  return (
    <span
      class="tm-admin-icon-wrap"
      aria-hidden="true"
      dangerouslySetInnerHTML={{
        __html: `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[props.name] ?? ""}</svg>`,
      }}
    />
  );
}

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
        {SECTIONS.map((item) => (
          <a
            href={item.href}
            class={`tm-admin-tab${item.key === props.section ? " is-active" : ""}`}
            aria-current={item.key === props.section ? "page" : undefined}
          >
            <Icon name={item.key} />
            <span>{item.label}</span>
          </a>
        ))}
      </nav>
      <section class="tm-admin-main">
        <div class="tm-admin-topbar">
          <h1 class="tm-admin-heading">{props.heading}</h1>
          <div class="tm-admin-topbar-actions">
            {props.actions}
            <a
              class="tm-admin-icon-btn"
              href="/"
              aria-label="查看公开页"
              title="查看公开页"
            >
              <Icon name="public" />
            </a>
            <button
              type="button"
              class="tm-admin-icon-btn"
              id="logout"
              aria-label="退出登录"
              title="退出登录"
            >
              <Icon name="logout" />
            </button>
          </div>
        </div>
        <div class="mt-4">{props.children}</div>
      </section>
    </div>
  );
}
