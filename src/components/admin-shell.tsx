import type { Child } from "hono/jsx";

/**
 * Minimal admin frame (PRD v1.3 section 5): a heading row with thumb-reachable
 * actions, no CMS dashboard / sidebar / stats. Sits inside Layout's wide
 * shell; daisyUI basics are allowed here (admin only), sized by the tm-
 * tokens via app.css.
 */
export function AdminShell(props: { heading: string; actions?: Child; children: Child }) {
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-[1.375rem] leading-snug font-bold">{props.heading}</h1>
        {props.actions ? (
          <div class="flex flex-wrap items-center gap-2">{props.actions}</div>
        ) : null}
      </div>
      <div class="mt-4">{props.children}</div>
    </section>
  );
}
