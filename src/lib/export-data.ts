import { extractEmbeds } from "./embeds";
import { resolveVersions } from "./images";
import { moodOption } from "./post-meta";
import { formatDateTime } from "./util";
import type { PostWithMedia } from "../services/store";
import type { SiteAsset, SiteSettings } from "../types";

/**
 * Admin data export (JSON / Markdown backup). Pure builders so tests can
 * verify content completeness and that no secret ever leaks: only site
 * settings, visible posts and their ready media are serialized — never
 * passwords, sessions or any Secret. Image binaries are NOT packed; both
 * formats reference the live absolute URLs (plus R2 keys in JSON).
 */

export const EXPORT_VERSION = 1;

function assetExport(
  asset: (SiteAsset & { url: string }) | null,
  origin: string,
) {
  if (!asset) return null;
  return {
    url: `${origin}${asset.url}`,
    r2_key: asset.key,
    width: asset.width,
    height: asset.height,
    size: asset.size,
  };
}

export function buildExportJson(
  settings: SiteSettings,
  posts: PostWithMedia[],
  origin: string,
  exportedAt: number,
) {
  return {
    version: EXPORT_VERSION,
    exported_at: new Date(exportedAt).toISOString(),
    site: {
      name: settings.site_name,
      description: settings.site_description,
      timezone: settings.site_timezone,
      cover: assetExport(settings.cover, origin),
      avatar: assetExport(settings.avatar, origin),
      appearance: settings.appearance,
    },
    posts: posts.map((post) => ({
      id: post.id,
      title: post.title,
      content: post.content,
      visibility: post.visibility ?? "public",
      pinned: post.pinned_at !== null && post.pinned_at !== undefined,
      pinned_at:
        post.pinned_at !== null && post.pinned_at !== undefined
          ? new Date(post.pinned_at).toISOString()
          : null,
      // Mood/city + parsed embeds (21.13/21.14/21.19/21.20); city
      // name only — coordinates exist nowhere to export.
      mood: post.mood ?? null,
      city: post.city ?? null,
      embeds: extractEmbeds(post.content).map((e) => ({
        type: e.type,
        id: e.id,
        ...(e.page ? { page: e.page } : {}),
        url: e.url,
      })),
      url: `${origin}/post/${post.id}`,
      created_at: new Date(post.created_at).toISOString(),
      updated_at: new Date(post.updated_at).toISOString(),
      images: post.media.map((m) => {
        const resolved = resolveVersions(m);
        const thumbPath = resolved.legacy ? `/media/${m.id}` : `/media/${m.id}/thumb`;
        const displayPath = resolved.legacy ? `/media/${m.id}` : `/media/${m.id}/display`;
        return {
          id: m.id,
          sort_order: m.sort_order,
          format: resolved.format,
          mime_type: m.mime_type,
          width: resolved.width,
          height: resolved.height,
          thumb_width: resolved.thumbWidth,
          thumb_height: resolved.thumbHeight,
          display_size: resolved.displaySize,
          thumb_size: resolved.thumbSize,
          thumb_url: `${origin}${thumbPath}`,
          display_url: `${origin}${displayPath}`,
          thumb_key: resolved.thumbKey,
          display_key: resolved.displayKey,
          legacy: resolved.legacy,
          placeholder: m.placeholder ?? null,
        };
      }),
    })),
  };
}

export function buildExportMarkdown(
  settings: SiteSettings,
  posts: PostWithMedia[],
  origin: string,
  exportedAt: number,
): string {
  const lines: string[] = [
    `# ${settings.site_name} 数据导出`,
    "",
    `- 导出时间：${new Date(exportedAt).toISOString()}`,
    `- 站点：${origin}/`,
    ...(settings.site_description ? [`- 简介：${settings.site_description}`] : []),
    `- 动态总数：${posts.length}`,
    `- 外观：主色 ${settings.appearance.primary}`,
    "",
    "> 说明：本文件只包含动态文字与图片链接，图片本体未打包，仍存放在站点的 R2 存储中；",
    "> 下方图片为线上绝对链接，站点下线后链接将失效，完整备份请同时备份 R2 对象。",
    "",
  ];
  for (const post of posts) {
    lines.push("---", "");
    lines.push(`## ${post.title?.trim() || formatDateTime(post.created_at)}`, "");
    lines.push(`- 日期：${formatDateTime(post.created_at)}（${new Date(post.created_at).toISOString()}）`);
    if (post.visibility === "private") lines.push("- 可见性：仅自己可见（private）");
    if (post.pinned_at !== null && post.pinned_at !== undefined)
      lines.push(`- 置顶：是（pinned_at ${new Date(post.pinned_at).toISOString()}）`);
    const mood = moodOption(post.mood);
    if (mood) lines.push(`- 心情/天气：${mood.icon} ${mood.label}（${mood.value}）`);
    if (post.city) lines.push(`- 地点：${post.city}`);
    lines.push(`- 链接：${origin}/post/${post.id}`, "");
    if (post.content.trim()) lines.push(post.content.trim(), "");
    post.media.forEach((m, index) => {
      const resolved = resolveVersions(m);
      const displayPath = resolved.legacy ? `/media/${m.id}` : `/media/${m.id}/display`;
      lines.push(`![图片 ${index + 1}](${origin}${displayPath})`, "");
    });
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** tiny-moments-export-YYYYMMDD.<ext> in the site timezone. */
export function exportFilename(dayKeyValue: string, ext: "json" | "md"): string {
  return `tiny-moments-export-${dayKeyValue.replace(/-/g, "")}.${ext}`;
}
