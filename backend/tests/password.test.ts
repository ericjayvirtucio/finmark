import { beforeAll, describe, expect, it } from "vitest";

import { hashPassword, verifyPassword } from "../src/auth/password.js";

const validPassword = "correct horse battery staple";

let encodedHash: string;

beforeAll(async () => {
  encodedHash = await hashPassword(validPassword);
});

describe("password hashing", () => {
  it("creates an Argon2id PHC hash without exposing the password", () => {
    expect(encodedHash).toMatch(/^\$argon2id\$/);
    expect(encodedHash).not.toContain(validPassword);
  });

  it("uses a unique salt for every hash", async () => {
    const [firstHash, secondHash] = await Promise.all([
      hashPassword(validPassword),
      hashPassword(validPassword),
    ]);

    expect(firstHash).not.toBe(secondHash);
  });

  it("verifies the correct password", async () => {
    await expect(verifyPassword(encodedHash, validPassword)).resolves.toBe(
      true,
    );
  });

  it("rejects an incorrect password", async () => {
    await expect(
      verifyPassword(encodedHash, "incorrect password value"),
    ).resolves.toBe(false);
  });

  it("rejects a password shorter than 12 characters", async () => {
    await expect(hashPassword("too-short")).rejects.toThrow(
      "Password must contain at least 12 characters",
    );
  });

  it("rejects a password longer than 128 characters", async () => {
    await expect(hashPassword("a".repeat(129))).rejects.toThrow(
      "Password must contain at most 128 characters",
    );
  });

  it("returns false for an invalid candidate before hash verification", async () => {
    await expect(verifyPassword(encodedHash, "short")).resolves.toBe(false);
  });

  it("surfaces a corrupted stored hash as an operational error", async () => {
    await expect(
      verifyPassword("not-an-argon2-hash", validPassword),
    ).rejects.toThrow();
  });
});
