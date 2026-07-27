import { describe, expect, it } from "vitest";

import {
  generateSessionToken,
  hashSessionToken,
} from "../src/auth/session-token.js";

describe("session tokens", () => {
  it("generates a URL-safe token and a separate database hash", () => {
    const result = generateSessionToken();

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect(result.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    expect(result.tokenHash).toBe(hashSessionToken(result.token));

    expect(result.tokenHash).not.toBe(result.token);
    expect(result.tokenHash).not.toContain(result.token);
  });

  it("generates unique tokens and hashes", () => {
    const first = generateSessionToken();
    const second = generateSessionToken();

    expect(first.token).not.toBe(second.token);
    expect(first.tokenHash).not.toBe(second.tokenHash);
  });

  it("produces the expected deterministic SHA-256 fingerprint", () => {
    const token = "a".repeat(43);

    expect(hashSessionToken(token)).toBe(
      "66d34fba71f8f450f7e45598853e53bfc23bbd129027cbb131a2f4ffd7878cd0",
    );
  });

  it.each([
    ["empty token", ""],
    ["short token", "a".repeat(42)],
    ["long token", "a".repeat(44)],
    ["non-base64url character", `${"a".repeat(42)}+`],
  ])("rejects an invalid %s", (_description, token) => {
    expect(() => hashSessionToken(token)).toThrow(
      "Session token has an invalid format",
    );
  });
});
