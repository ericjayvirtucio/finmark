import {
  argon2id,
  hash as createArgon2Hash,
  verify as verifyArgon2Hash,
} from "argon2";
import { z } from "zod";

const passwordSchema = z
  .string()
  .min(12, "Password must contain at least 12 characters")
  .max(128, "Password must contain at most 128 characters");

export async function hashPassword(password: string): Promise<string> {
  const validatedPassword = passwordSchema.parse(password);

  return createArgon2Hash(validatedPassword, {
    type: argon2id,
  });
}

export async function verifyPassword(
  encodedHash: string,
  password: string,
): Promise<boolean> {
  const result = passwordSchema.safeParse(password);

  if (!result.success) {
    return false;
  }

  return verifyArgon2Hash(encodedHash, result.data);
}
