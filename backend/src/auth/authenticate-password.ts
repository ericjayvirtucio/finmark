import { z } from "zod";

export type PasswordCredentialRecord = {
  userId: string;
  passwordHash: string;
  status: "active" | "suspended";
  failedLoginAttempts: number;
  lockedUntil: Date | null;
};

export type PasswordAuthenticationDependencies = {
  dummyPasswordHash: string;

  findCredentialByEmail: (
    normalizedEmail: string,
  ) => Promise<PasswordCredentialRecord | null>;

  verifyPassword: (encodedHash: string, password: string) => Promise<boolean>;

  recordFailedLogin: (userId: string, attemptedAt: Date) => Promise<void>;

  clearFailedLogins: (userId: string, authenticatedAt: Date) => Promise<void>;

  now: () => Date;
};

export type AuthenticatedIdentity = {
  userId: string;
};

const authenticationInputSchema = z.object({
  email: z.string().trim().toLowerCase().email(),

  password: z.string(),
});

export function createPasswordAuthenticator(
  dependencies: PasswordAuthenticationDependencies,
) {
  return async function authenticatePassword(input: {
    email: string;
    password: string;
  }): Promise<AuthenticatedIdentity | null> {
    const parsedInput = authenticationInputSchema.safeParse(input);

    if (!parsedInput.success) {
      await dependencies.verifyPassword(
        dependencies.dummyPasswordHash,
        input.password,
      );

      return null;
    }

    const credential = await dependencies.findCredentialByEmail(
      parsedInput.data.email,
    );

    const encodedHash =
      credential?.passwordHash ?? dependencies.dummyPasswordHash;

    const passwordMatches = await dependencies.verifyPassword(
      encodedHash,
      parsedInput.data.password,
    );

    if (!credential) {
      return null;
    }

    const attemptedAt = dependencies.now();

    const accountIsLocked =
      credential.lockedUntil !== null &&
      credential.lockedUntil.getTime() > attemptedAt.getTime();

    if (!passwordMatches) {
      if (credential.status === "active" && !accountIsLocked) {
        await dependencies.recordFailedLogin(credential.userId, attemptedAt);
      }

      return null;
    }

    if (credential.status !== "active" || accountIsLocked) {
      return null;
    }

    await dependencies.clearFailedLogins(credential.userId, attemptedAt);

    return {
      userId: credential.userId,
    };
  };
}
