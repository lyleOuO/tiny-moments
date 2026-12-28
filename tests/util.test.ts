import { describe, expect, it } from "vitest";
import {
  decodeCursor,
  encodeCursor,
  escapeHtml,
  newSessionToken,
  sha256Hex,
  timingSafeEqual,
} from "../src/lib/util";

describe("pagination cursor", () => {
  it("round-trips created_at + id", () => {
    const cursor = { c: 1798432056000, i: "post-id" };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });
  it("rejects garbage cursors", () => {
    expect(decodeCursor("not-a-cursor!!!")).toBeNull();
    expect(decodeCursor("")).toBeNull();
    expect(decodeCursor(null)).toBeNull();
  });
});

describe("session tokens", () => {
  it("are long, url-safe and unique; only the hash is stored", async () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 random bytes, base64url
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    const hash = await sha256Hex(a);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(a);
  });

  it("timingSafeEqual compares password candidates", async () => {
    expect(await timingSafeEqual("correct horse", "correct horse")).toBe(true);
    expect(await timingSafeEqual("correct horse", "wrong")).toBe(false);
    expect(await timingSafeEqual("", "x")).toBe(false);
  });
});

describe("escapeHtml", () => {
  it("escapes all HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });
});
