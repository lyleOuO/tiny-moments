// @ts-expect-error node types not installed; vitest runs on Node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { siteAssetKey, validateSiteAsset } from "../src/lib/images";
import { buildExportJson } from "../src/lib/export-data";
import type { SiteSettings } from "../src/types";

const layout = readFileSync("src/components/layout.tsx", "utf8");
const pages = readFileSync("src/routes/pages.tsx", "utf8");
const api = readFileSync("src/routes/api.ts", "utf8");
const css = readFileSync("src/styles/app.css", "utf8");

function webpVp8x(width: number, height: number, padTo = 0): Uint8Array {
  const bytes = new Uint8Array(Math.max(30, padTo));
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode("WEBP"), 8);
  bytes.set(new TextEncoder().encode("VP8X"), 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

describe("background image removed (2026-12-29)", () => {
  it("cover/avatar validation remains; no background kind anywhere", () => {
    expect(
      validateSiteAsset({ bytes: webpVp8x(1600, 900) }, "cover", {
        width: 1600,
        height: 900,
      }).ok,
    ).toBe(true);
    expect(siteAssetKey("cover", "c1")).toBe("site/cover/c1.webp");
    expect(siteAssetKey("avatar", "a1")).toBe("site/avatar/a1.webp");
    const images = readFileSync("src/lib/images.ts", "utf8");
    expect(images).not.toContain("BACKGROUND_MAX");
    expect(images).not.toContain('"background"');
  });

  it("settings UI, endpoints and serve route are gone", () => {
    expect(pages).not.toContain('id="background-file"');
    expect(pages).not.toContain('id="background-remove"');
    expect(pages).not.toContain('"/site/background"');
    expect(api).not.toContain("/settings/background");
    expect(api).not.toContain("background_url");
    expect(api).not.toContain("background_bytes");
    expect(pages).not.toContain('id="appearance-veil"');
    expect(pages).not.toContain('id="appearance-panel"');
    expect(pages).not.toContain('id="appearance-blur"');
    expect(pages).toContain('id="appearance-primary-color"');
  });

  it("no bg layer / halo / frosted card; plain solid page + solid card", () => {
    expect(layout).not.toContain("tm-bg-layer");
    expect(layout).not.toContain("tm-has-bg");
    expect(css).not.toContain(".tm-bg-layer");
    expect(css).not.toContain("tm-has-bg");
    expect(css).not.toContain("--tm-veil");
    expect(css).not.toContain("--tm-panel");
    expect(css).not.toContain("--tm-bg-blur");
    expect(css).toMatch(/body \{[^}]*background-color: var\(--tm-bg\)/s);
    expect(css).toMatch(/\.tm-post \{[^}]*background: var\(--tm-surface\)/s);
  });

  it("export has no background; appearance is primary only", () => {
    const settings: SiteSettings = {
      site_name: "Tiny Moments",
      site_description: "",
      site_timezone: "Asia/Shanghai",
      appearance: { primary: "#0f766e" },
      cover: null,
      avatar: null,
    };
    const out = buildExportJson(settings, [], "https://example.com", 0);
    expect(out.site).not.toHaveProperty("background");
    expect(out.site.appearance).toEqual({ primary: "#0f766e" });
  });

  it("legacy background keys/object are swept by maintenance", () => {
    const store = readFileSync("src/services/store.ts", "utf8");
    expect(store).toContain("sweepLegacyBackground");
    expect(store).toContain('parsed.key.startsWith("site/background/")');
    expect(store).toContain("legacyBackgroundKeysRemoved");
    expect(store).not.toContain("'background_media', 'appearance_veil', 'appearance_panel', 'appearance_blur', 'appearance_primary'");
  });
});

import { applyMarkdownAction } from "../src/lib/editor-insert";

describe("mobile native editor cursor (2026-12-28)", () => {
  it("touch/narrow screens skip EasyMDE and build a native toolbar", () => {
    const editor = readFileSync("src/client/editor.ts", "utf8");
    expect(editor).toContain('matchMedia("(pointer: coarse)")');
    expect(editor).toContain("useNativeEditor");
    expect(editor).toContain("if (contentInput && !useNativeEditor)");
    expect(editor).toContain("tm-native-toolbar");
    expect(editor).toContain("setSelectionRange(result.selectionStart, result.selectionEnd)");
    // Toolbar taps must not steal focus/selection from the textarea.
    expect(editor).toContain('addEventListener("pointerdown"');
    expect(css).toContain(".tm-textarea.tm-native-editor");
    expect(css).toContain("caret-color");
  });

  it("simulated textarea: tap-place caret, insert syntax, selection restored", () => {
    // Minimal textarea stand-in executing the same calls the client makes.
    const ta = {
      value: "你好世界，今天不错",
      selectionStart: 0,
      selectionEnd: 0,
      focus() {},
      setSelectionRange(a: number, b: number) {
        this.selectionStart = a;
        this.selectionEnd = b;
      },
    };
    // Tap to place caret after 你好, select 世界, tap 加粗.
    ta.setSelectionRange(2, 4);
    const r = applyMarkdownAction("bold", ta.value, ta.selectionStart, ta.selectionEnd);
    ta.value = r.value;
    ta.focus();
    ta.setSelectionRange(r.selectionStart, r.selectionEnd);
    expect(ta.value).toBe("你好**世界**，今天不错");
    expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe("世界");
    // Move caret to end and type (native input path).
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.value += "！";
    expect(ta.value.endsWith("！")).toBe(true);
  });

  it("markdown actions keep selection sane", () => {
    expect(applyMarkdownAction("italic", "abc", 1, 2).value).toBe("a*b*c");
    expect(applyMarkdownAction("heading", "标题行", 0, 0).value).toBe("## 标题行");
    expect(applyMarkdownAction("quote", "一\n二", 0, 3).value).toBe("> 一\n> 二");
    expect(applyMarkdownAction("ordered-list", "一\n二", 0, 3).value).toBe("1. 一\n2. 二");
    const link = applyMarkdownAction("link", "点我", 0, 2);
    expect(link.value).toBe("[点我](https://)");
    expect(link.value.slice(link.selectionStart, link.selectionEnd)).toBe("https://");
    expect(applyMarkdownAction("horizontal-rule", "上文", 2, 2).value).toBe("上文\n\n---\n");
    // Empty selection inserts placeholder and selects it for overtyping.
    const empty = applyMarkdownAction("bold", "", 0, 0);
    expect(empty.value).toBe("**加粗文字**");
    expect(empty.value.slice(empty.selectionStart, empty.selectionEnd)).toBe("加粗文字");
  });
});

import { jpegHasExif, parseImageDimensions, stripJpegMetadataSegments } from "../src/lib/images";

describe("Scripting EXIF strip (2026-12-28)", () => {
  function segment(marker: number, payload: number[]): number[] {
    const len = payload.length + 2;
    return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload];
  }
  function jpegWithExif(): Uint8Array {
    const app0 = segment(0xe0, [...new TextEncoder().encode("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    const app1Exif = segment(0xe1, [
      ...new TextEncoder().encode("Exif\0\0"),
      0x49, 0x49, 0x2a, 0x00, 0x08, 0, 0, 0, // TIFF header stub
      0x01, 0x12, 0x03, 0x00, 0x01, 0, 0, 0, 0x06, 0, 0, 0, // orientation=6
    ]);
    const app1Xmp = segment(0xe1, [...new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0<x/>")]);
    const dqt = segment(0xdb, [0, ...new Array(64).fill(16)]);
    // SOF0: precision 8, height 1080, width 1920, 3 components
    const sof = segment(0xc0, [8, 0x04, 0x38, 0x07, 0x80, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    const sos = segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
    const scan = [0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]; // stuffed FF + EOI in scan data
    return new Uint8Array([0xff, 0xd8, ...app0, ...app1Exif, ...app1Xmp, ...dqt, ...sof, ...sos, ...scan]);
  }

  it("strips APP1 EXIF/XMP, keeps JFIF/DQT/SOF/scan, server check passes", () => {
    const original = jpegWithExif();
    expect(jpegHasExif(original)).toBe(true);
    const cleaned = stripJpegMetadataSegments(original);
    expect(jpegHasExif(cleaned)).toBe(false);
    expect(cleaned.length).toBeLessThan(original.length);
    // Still a structurally valid JPEG header: SOI, JFIF kept, dims parse.
    expect([cleaned[0], cleaned[1]]).toEqual([0xff, 0xd8]);
    expect(parseImageDimensions(cleaned, "jpeg")).toEqual({ width: 1920, height: 1080 });
    const text = new TextDecoder("latin1").decode(cleaned);
    expect(text).toContain("JFIF");
    expect(text).not.toContain("Exif");
    expect(text).not.toContain("xap");
    // Scan data (incl. stuffed 0xFF00 and trailing EOI) untouched.
    expect([...cleaned.slice(-7)]).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);
    // Idempotent.
    expect(stripJpegMetadataSegments(cleaned)).toEqual(cleaned);
  });

  it("client ships the same strip + orientation bake before upload", () => {
    const client = readFileSync("scripting/tiny-moments/images.ts", "utf8");
    expect(client).toContain("bakeOrientation");
    expect(client).toContain("imageOrientation");
    expect(client).toContain("stripJpegMetadataBytes");
    expect(client).toContain("toUint8Array()");
    expect(client).toContain("Data.fromUint8Array");
    expect(client).toContain("jpegDimensions(displayData");
    // Bake happens before encode, strip right after encode.
    expect(client.indexOf("bakeOrientation(image)")).toBeLessThan(
      client.indexOf("baked.toJPEGData"),
    );
    expect(client.indexOf("baked.toJPEGData")).toBeLessThan(
      client.indexOf("stripJpegMetadata(raw)"),
    );
  });
});

import { transformSync } from "esbuild";

describe("Scripting client strip function executed directly", () => {
  it("client stripJpegMetadataBytes + jpegDimensions behave on EXIF sample", () => {
    const src = readFileSync("scripting/tiny-moments/images.ts", "utf8");
    const snippet =
      src.slice(
        src.indexOf("export function stripJpegMetadataBytes"),
        src.indexOf("function stripJpegMetadata("),
      ) +
      src.slice(
        src.indexOf("export function jpegDimensions"),
        src.indexOf("// —— 缩略图"),
      );
    const js = transformSync(snippet, { loader: "ts" }).code.replace(/export\s+/g, "");
    const { stripJpegMetadataBytes, jpegDimensions } = new Function(
      `${js}; return { stripJpegMetadataBytes, jpegDimensions };`,
    )() as {
      stripJpegMetadataBytes: (b: Uint8Array) => Uint8Array;
      jpegDimensions: (b: Uint8Array) => { width: number; height: number } | null;
    };
    const seg = (m: number, p: number[]) => [
      0xff, m, ((p.length + 2) >> 8) & 0xff, (p.length + 2) & 0xff, ...p,
    ];
    const jpg = new Uint8Array([
      0xff, 0xd8,
      ...seg(0xe1, [...new TextEncoder().encode("Exif\0\0"), 1, 2, 3]),
      ...seg(0xc0, [8, 0x04, 0x38, 0x07, 0x80, 1, 1, 0x11, 0]),
      ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
      9, 0xff, 0xd9,
    ]);
    const out = stripJpegMetadataBytes(jpg);
    expect(jpegHasExif(out)).toBe(false);
    expect(jpegDimensions(out)).toEqual({ width: 1920, height: 1080 });
    expect(out.length).toBeLessThan(jpg.length);
  });
});
