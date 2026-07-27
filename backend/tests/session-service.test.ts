import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { SessionRepository } from "../src/auth/session-repository.js";
import { createSessionService } from "../src/auth/session-service.js";
import {
  generateSessionToken,
  hashSessionToken,
} from "../src/auth/session-token.js";

function createRepository(): SessionRepository {
  return {
    createSession: vi.fn(),
    findActiveSessionByTokenHash: vi.fn(),
    revokeSession: vi.fn(),
    revokeAllUserSessions: vi.fn(),
  };
}

describe("session lifecycle service", () => {
  it("issues a session with a hashed token and configured expiry", async () => {
    const repository = createRepository();
    const userId = randomUUID();
    const sessionId = randomUUID();
    const createdAt = new Date("2026-07-27T14:00:00.000Z");
    const sessionDurationMs = 60 * 60 * 1_000;
    const expiresAt = new Date("2026-07-27T15:00:00.000Z");

    vi.mocked(repository.createSession).mockResolvedValue({
      sessionId,
    });

    const service = createSessionService(repository, {
      now: () => createdAt,
      sessionDurationMs,
    });

    const session = await service.issueSession(userId);

    expect(session).toEqual({
      sessionId,
      userId,
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt,
    });

    expect(repository.createSession).toHaveBeenCalledWith({
      userId,
      tokenHash: hashSessionToken(session.token),
      createdAt,
      expiresAt,
    });

    expect(repository.createSession).not.toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: session.token,
      }),
    );
  });

  it("uses a seven-day expiry by default", async () => {
    const repository = createRepository();
    const userId = randomUUID();
    const sessionId = randomUUID();
    const createdAt = new Date("2026-07-27T14:00:00.000Z");
    const expiresAt = new Date("2026-08-03T14:00:00.000Z");

    vi.mocked(repository.createSession).mockResolvedValue({
      sessionId,
    });

    const service = createSessionService(repository, {
      now: () => createdAt,
    });

    await service.issueSession(userId);

    expect(repository.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        userId,
        createdAt,
        expiresAt,
      }),
    );
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects an invalid session duration of %s",
    (sessionDurationMs) => {
      const repository = createRepository();

      expect(() =>
        createSessionService(repository, {
          sessionDurationMs,
        }),
      ).toThrow("Session duration must be a positive safe integer");
    },
  );

  it("authenticates a valid session token through its hash", async () => {
    const repository = createRepository();
    const checkedAt = new Date("2026-07-27T14:30:00.000Z");
    const generatedToken = generateSessionToken();

    const activeSession = {
      sessionId: randomUUID(),
      userId: randomUUID(),
      expiresAt: new Date("2026-07-27T15:00:00.000Z"),
    };

    vi.mocked(repository.findActiveSessionByTokenHash).mockResolvedValue(
      activeSession,
    );

    const service = createSessionService(repository, {
      now: () => checkedAt,
    });

    await expect(
      service.authenticateSession(generatedToken.token),
    ).resolves.toEqual(activeSession);

    expect(repository.findActiveSessionByTokenHash).toHaveBeenCalledWith(
      generatedToken.tokenHash,
      checkedAt,
    );
  });

  it("rejects a malformed session token without querying PostgreSQL", async () => {
    const repository = createRepository();

    const service = createSessionService(repository);

    await expect(
      service.authenticateSession("malformed-token"),
    ).resolves.toBeNull();

    expect(repository.findActiveSessionByTokenHash).not.toHaveBeenCalled();
  });

  it("revokes a valid session using its token hash", async () => {
    const repository = createRepository();
    const revokedAt = new Date("2026-07-27T14:45:00.000Z");
    const generatedToken = generateSessionToken();

    vi.mocked(repository.revokeSession).mockResolvedValue(true);

    const service = createSessionService(repository, {
      now: () => revokedAt,
    });

    await expect(service.revokeSession(generatedToken.token)).resolves.toBe(
      true,
    );

    expect(repository.revokeSession).toHaveBeenCalledWith(
      generatedToken.tokenHash,
      revokedAt,
    );
  });

  it("rejects malformed tokens without attempting revocation", async () => {
    const repository = createRepository();

    const service = createSessionService(repository);

    await expect(service.revokeSession("malformed-token")).resolves.toBe(false);

    expect(repository.revokeSession).not.toHaveBeenCalled();
  });

  it("revokes all sessions using the current time", async () => {
    const repository = createRepository();
    const userId = randomUUID();
    const revokedAt = new Date("2026-07-27T15:00:00.000Z");

    vi.mocked(repository.revokeAllUserSessions).mockResolvedValue(3);

    const service = createSessionService(repository, {
      now: () => revokedAt,
    });

    await expect(service.revokeAllUserSessions(userId)).resolves.toBe(3);

    expect(repository.revokeAllUserSessions).toHaveBeenCalledWith(
      userId,
      revokedAt,
    );
  });

  it("propagates repository failures", async () => {
    const repository = createRepository();
    const generatedToken = generateSessionToken();
    const databaseError = new Error("Database unavailable");

    vi.mocked(repository.findActiveSessionByTokenHash).mockRejectedValue(
      databaseError,
    );

    const service = createSessionService(repository);

    await expect(
      service.authenticateSession(generatedToken.token),
    ).rejects.toBe(databaseError);
  });
});
