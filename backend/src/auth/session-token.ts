import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

const sessionTokenBytes = 32;

const sessionTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "Session token has an invalid format");

export type GeneratedSessionToken = {
  token: string;
  tokenHash: string;
};

export function hashSessionToken(token: string): string {
  const validatedToken = sessionTokenSchema.parse(token);

  return createHash("sha256").update(validatedToken, "utf8").digest("hex");
}

export function generateSessionToken(): GeneratedSessionToken {
  const token = randomBytes(sessionTokenBytes).toString("base64url");

  return {
    token,
    tokenHash: hashSessionToken(token),
  };
}
