import { escapeXml, excerptFromMarkdown } from "./util";

/** RSS 2.0 feed builder (PRD v1.3 section 11): latest 20 visible posts,
 * summary + detail link + first-image thumb, fully XML-escaped, no admin
 * information and no unsanitized HTML. */
export interface RssItem {
  id: string;
  title: string | null;
  content: string;
  created_at: number;
  thumbUrl: string | null;
}

export function buildRssFeed(opts: {
  siteName: string;
  siteDescription: string;
  origin: string;
  items: RssItem[];
  now?: number;
}): string {
  const { siteName, siteDescription, origin, items } = opts;
  const lastBuild = new Date(opts.now ?? Date.now()).toUTCString();
  const entries = items
    .map((item) => {
      const link = `${origin}/post/${item.id}`;
      const summary = excerptFromMarkdown(item.content, 200);
      const title = item.title?.trim() || summary || "图片动态";
      const enclosure = item.thumbUrl
        ? `\n      <enclosure url="${escapeXml(origin + item.thumbUrl)}" type="image/webp" length="0" />`
        : "";
      return `    <item>
      <title>${escapeXml(title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(item.created_at).toUTCString()}</pubDate>
      <description>${escapeXml(summary)}</description>${enclosure}
    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(siteName)}</title>
    <link>${escapeXml(origin)}/</link>
    <description>${escapeXml(siteDescription || siteName)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${lastBuild}</lastBuildDate>
${entries}
  </channel>
</rss>
`;
}
