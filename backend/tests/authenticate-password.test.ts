import { describe, expect, it, vi } from "vitest";

import {
  createPasswordAuthenticator,
  type PasswordAuthenticationDependencies,
  type PasswordCredentialRecord,
} from "../src/auth/authenticate-password.js";

const attemptedAt = new Date("2026-07-27T13:00:00.000Z");

const activeCredential: PasswordCredentialRecord = {
  userId: "5cb050b8-d97a-40d9-b829-f7aaed22c325",
  passwordHash: "stored-password-hash",
  status: "active",
  failedLoginAttempts: 0,
  lockedUntil: null,
};

function createHarness(
  credential: PasswordCredentialRecord | null = activeCredential,
) {
  const findCredentialByEmail = vi.fn(
    async (): Promise<PasswordCredentialRecord | null> => credential,
  );

  const verifyPassword = vi.fn(async (): Promise<boolean> => true);

  const recordFailedLogin = vi.fn(async (): Promise<void> => undefined);

  const clearFailedLogins = vi.fn(async (): Promise<void> => undefined);

  const now = vi.fn(() => attemptedAt);

  const dependencies: PasswordAuthenticationDependencies = {
    dummyPasswordHash: "dummy-password-hash",
    findCredentialByEmail,
    verifyPassword,
    recordFailedLogin,
    clearFailedLogins,
    now,
  };

  return {
    authenticatePassword: createPasswordAuthenticator(dependencies),
    findCredentialByEmail,
    verifyPassword,
    recordFailedLogin,
    clearFailedLogins,
    now,
  };
}

describe("password authentication", () => {
  it("normalizes email and authenticates an active account", async () => {
    const {
      authenticatePassword,
      findCredentialByEmail,
      verifyPassword,
      recordFailedLogin,
      clearFailedLogins,
    } = createHarness();

    const result = await authenticatePassword({
      email: "  USER@Example.COM  ",
      password: "correct password value",
    });

    expect(result).toEqual({
      userId: activeCredential.userId,
    });

    expect(findCredentialByEmail).toHaveBeenCalledWith("user@example.com");

    expect(verifyPassword).toHaveBeenCalledWith(
      activeCredential.passwordHash,
      "correct password value",
    );

    expect(recordFailedLogin).not.toHaveBeenCalled();

    expect(clearFailedLogins).toHaveBeenCalledWith(
      activeCredential.userId,
      attemptedAt,
    );
  });

  it("uses the dummy hash for an unknown account", async () => {
    const {
      authenticatePassword,
      verifyPassword,
      recordFailedLogin,
      clearFailedLogins,
    } = createHarness(null);

    const result = await authenticatePassword({
      email: "missing@example.com",
      password: "candidate password value",
    });

    expect(result).toBeNull();

    expect(verifyPassword).toHaveBeenCalledWith(
      "dummy-password-hash",
      "candidate password value",
    );

    expect(recordFailedLogin).not.toHaveBeenCalled();
    expect(clearFailedLogins).not.toHaveBeenCalled();
  });

  it("uses the dummy hash without lookup for an invalid email", async () => {
    const { authenticatePassword, findCredentialByEmail, verifyPassword } =
      createHarness();

    const result = await authenticatePassword({
      email: "not-an-email",
      password: "candidate password value",
    });

    expect(result).toBeNull();
    expect(findCredentialByEmail).not.toHaveBeenCalled();

    expect(verifyPassword).toHaveBeenCalledWith(
      "dummy-password-hash",
      "candidate password value",
    );
  });

  it("records a failed login for an active account", async () => {
    const {
      authenticatePassword,
      verifyPassword,
      recordFailedLogin,
      clearFailedLogins,
    } = createHarness();

    verifyPassword.mockResolvedValue(false);

    const result = await authenticatePassword({
      email: "user@example.com",
      password: "incorrect password value",
    });

    expect(result).toBeNull();

    expect(recordFailedLogin).toHaveBeenCalledWith(
      activeCredential.userId,
      attemptedAt,
    );

    expect(clearFailedLogins).not.toHaveBeenCalled();
  });

  it("rejects a suspended account after password verification", async () => {
    const suspendedCredential: PasswordCredentialRecord = {
      ...activeCredential,
      status: "suspended",
    };

    const {
      authenticatePassword,
      verifyPassword,
      recordFailedLogin,
      clearFailedLogins,
    } = createHarness(suspendedCredential);

    const result = await authenticatePassword({
      email: "user@example.com",
      password: "correct password value",
    });

    expect(result).toBeNull();
    expect(verifyPassword).toHaveBeenCalledOnce();
    expect(recordFailedLogin).not.toHaveBeenCalled();
    expect(clearFailedLogins).not.toHaveBeenCalled();
  });

  it("rejects an account with an active lock", async () => {
    const lockedCredential: PasswordCredentialRecord = {
      ...activeCredential,
      lockedUntil: new Date("2026-07-27T13:15:00.000Z"),
    };

    const { authenticatePassword, recordFailedLogin, clearFailedLogins } =
      createHarness(lockedCredential);

    const result = await authenticatePassword({
      email: "user@example.com",
      password: "correct password value",
    });

    expect(result).toBeNull();
    expect(recordFailedLogin).not.toHaveBeenCalled();
    expect(clearFailedLogins).not.toHaveBeenCalled();
  });

  it("does not extend an active lock after another wrong password", async () => {
    const lockedCredential: PasswordCredentialRecord = {
      ...activeCredential,
      lockedUntil: new Date("2026-07-27T13:15:00.000Z"),
    };

    const { authenticatePassword, verifyPassword, recordFailedLogin } =
      createHarness(lockedCredential);

    verifyPassword.mockResolvedValue(false);

    const result = await authenticatePassword({
      email: "user@example.com",
      password: "incorrect password value",
    });

    expect(result).toBeNull();
    expect(recordFailedLogin).not.toHaveBeenCalled();
  });

  it("allows a correct password after a lock expires", async () => {
    const previouslyLockedCredential: PasswordCredentialRecord = {
      ...activeCredential,
      failedLoginAttempts: 5,
      lockedUntil: new Date("2026-07-27T12:59:59.000Z"),
    };

    const { authenticatePassword, clearFailedLogins } = createHarness(
      previouslyLockedCredential,
    );

    const result = await authenticatePassword({
      email: "user@example.com",
      password: "correct password value",
    });

    expect(result).toEqual({
      userId: activeCredential.userId,
    });

    expect(clearFailedLogins).toHaveBeenCalledWith(
      activeCredential.userId,
      attemptedAt,
    );
  });

  it("surfaces password-verification failures", async () => {
    const verificationError = new Error("Stored password hash is corrupted");

    const {
      authenticatePassword,
      verifyPassword,
      recordFailedLogin,
      clearFailedLogins,
    } = createHarness();

    verifyPassword.mockRejectedValue(verificationError);

    await expect(
      authenticatePassword({
        email: "user@example.com",
        password: "candidate password value",
      }),
    ).rejects.toBe(verificationError);

    expect(recordFailedLogin).not.toHaveBeenCalled();
    expect(clearFailedLogins).not.toHaveBeenCalled();
  });
});
