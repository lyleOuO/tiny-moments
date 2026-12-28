import type { Child } from "hono/jsx";

/**
 * Minimal admin frame (PRD v1.1 section 5): a heading row with thumb-reachable
 * actions, no CMS dashboard / sidebar / stats.
 */
export function AdminShell(props: { heading: string; actions?: Child; children: Child }) {
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-[1.4rem] font-bold">{props.heading}</h1>
        {props.actions ? <div class="flex flex-wrap gap-2">{props.actions}</div> : null}
      </div>
      <div class="mt-4">{props.children}</div>
    </section>
  );
}
