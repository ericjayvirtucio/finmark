import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSessionRepository } from "../src/auth/session-repository.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 5,
});

const repository = createSessionRepository(pool);

const userId = randomUUID();
const testRunId = randomUUID().slice(0, 8);
const email = `session-${testRunId}@example.com`;
const passwordHash = "session-integration-password-hash";

const passwordChangedAt = new Date("2026-07-27T10:00:00.000Z");
const sessionCreatedAt = new Date("2026-07-27T11:00:00.000Z");
const sessionExpiresAt = new Date("2026-07-27T12:00:00.000Z");
const activeCheckTime = new Date("2026-07-27T11:30:00.000Z");

function createTokenHash(character: string): string {
  return character.repeat(64);
}

async function createTestSession(
  tokenHash: string,
  createdAt = sessionCreatedAt,
  expiresAt = sessionExpiresAt,
) {
  return repository.createSession({
    userId,
    tokenHash,
    createdAt,
    expiresAt,
  });
}

describe("PostgreSQL session repository", () => {
  beforeAll(async () => {
    await pool.query(
      `
        INSERT INTO app.users (
          id,
          email,
          display_name
        )
        VALUES ($1, $2, $3)
      `,
      [userId, email, "Session Test User"],
    );

    await pool.query(
      `
        INSERT INTO app.user_authentication (
          user_id,
          password_hash,
          password_changed_at
        )
        VALUES ($1, $2, $3)
      `,
      [userId, passwordHash, passwordChangedAt],
    );
  });

  beforeEach(async () => {
    await pool.query(
      `
        DELETE FROM app.user_sessions
        WHERE user_id = $1
      `,
      [userId],
    );

    await pool.query(
      `
        UPDATE app.user_authentication
        SET
          status = 'active',
          password_changed_at = $2,
          updated_at = $2
        WHERE user_id = $1
      `,
      [userId, passwordChangedAt],
    );
  });

  afterAll(async () => {
    try {
      await pool.query("DELETE FROM app.users WHERE id = $1", [userId]);
    } finally {
      await pool.end();
    }
  });

  it("creates a session without storing the raw token", async () => {
    const tokenHash = createTokenHash("a");

    const created = await createTestSession(tokenHash);

    expect(created.sessionId).toEqual(expect.any(String));

    const result = await pool.query<{
      id: string;
      userId: string;
      tokenHash: string;
      createdAt: Date;
      lastSeenAt: Date;
      expiresAt: Date;
      revokedAt: Date | null;
    }>(
      `
        SELECT
          id,
          user_id AS "userId",
          token_hash AS "tokenHash",
          created_at AS "createdAt",
          last_seen_at AS "lastSeenAt",
          expires_at AS "expiresAt",
          revoked_at AS "revokedAt"
        FROM app.user_sessions
        WHERE id = $1
      `,
      [created.sessionId],
    );

    expect(result.rows[0]).toEqual({
      id: created.sessionId,
      userId,
      tokenHash,
      createdAt: sessionCreatedAt,
      lastSeenAt: sessionCreatedAt,
      expiresAt: sessionExpiresAt,
      revokedAt: null,
    });
  });

  it("finds an active session by token hash", async () => {
    const tokenHash = createTokenHash("b");
    const created = await createTestSession(tokenHash);

    const session = await repository.findActiveSessionByTokenHash(
      tokenHash,
      activeCheckTime,
    );

    expect(session).toEqual({
      sessionId: created.sessionId,
      userId,
      expiresAt: sessionExpiresAt,
    });
  });

  it("returns null for an unknown or expired session", async () => {
    const tokenHash = createTokenHash("c");

    await createTestSession(tokenHash);

    await expect(
      repository.findActiveSessionByTokenHash(
        createTokenHash("d"),
        activeCheckTime,
      ),
    ).resolves.toBeNull();

    await expect(
      repository.findActiveSessionByTokenHash(tokenHash, sessionExpiresAt),
    ).resolves.toBeNull();
  });

  it("does not authenticate a revoked session", async () => {
    const tokenHash = createTokenHash("e");

    await createTestSession(tokenHash);
    await repository.revokeSession(
      tokenHash,
      new Date("2026-07-27T11:15:00.000Z"),
    );

    await expect(
      repository.findActiveSessionByTokenHash(tokenHash, activeCheckTime),
    ).resolves.toBeNull();
  });

  it("does not authenticate a session for a suspended account", async () => {
    const tokenHash = createTokenHash("f");

    await createTestSession(tokenHash);

    await pool.query(
      `
        UPDATE app.user_authentication
        SET status = 'suspended'
        WHERE user_id = $1
      `,
      [userId],
    );

    await expect(
      repository.findActiveSessionByTokenHash(tokenHash, activeCheckTime),
    ).resolves.toBeNull();
  });

  it("invalidates sessions created before the latest password change", async () => {
    const tokenHash = createTokenHash("1");

    await createTestSession(tokenHash);

    await pool.query(
      `
        UPDATE app.user_authentication
        SET password_changed_at = $2
        WHERE user_id = $1
      `,
      [userId, new Date("2026-07-27T11:10:00.000Z")],
    );

    await expect(
      repository.findActiveSessionByTokenHash(tokenHash, activeCheckTime),
    ).resolves.toBeNull();
  });

  it("revokes one session idempotently", async () => {
    const tokenHash = createTokenHash("2");
    const revokedAt = new Date("2026-07-27T11:20:00.000Z");

    await createTestSession(tokenHash);

    await expect(repository.revokeSession(tokenHash, revokedAt)).resolves.toBe(
      true,
    );

    await expect(repository.revokeSession(tokenHash, revokedAt)).resolves.toBe(
      false,
    );

    await expect(
      repository.revokeSession(createTokenHash("3"), revokedAt),
    ).resolves.toBe(false);
  });

  it("revokes every active session belonging to a user", async () => {
    const firstTokenHash = createTokenHash("4");
    const secondTokenHash = createTokenHash("5");
    const revokedAt = new Date("2026-07-27T11:25:00.000Z");

    await createTestSession(firstTokenHash);
    await createTestSession(secondTokenHash);

    await expect(
      repository.revokeAllUserSessions(userId, revokedAt),
    ).resolves.toBe(2);

    await expect(
      repository.findActiveSessionByTokenHash(firstTokenHash, activeCheckTime),
    ).resolves.toBeNull();

    await expect(
      repository.findActiveSessionByTokenHash(secondTokenHash, activeCheckTime),
    ).resolves.toBeNull();

    await expect(
      repository.revokeAllUserSessions(userId, revokedAt),
    ).resolves.toBe(0);
  });
});
