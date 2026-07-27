import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createPasswordCredentialRepository } from "../src/auth/password-credential-repository.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 5,
});

const repository = createPasswordCredentialRepository(pool);

const userId = randomUUID();
const missingUserId = randomUUID();
const testRunId = randomUUID().slice(0, 8);
const email = `authentication-${testRunId}@example.com`;
const passwordHash = "integration-password-hash";

type AuthenticationStateRow = {
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  updatedAt: Date;
};

async function readAuthenticationState(): Promise<AuthenticationStateRow> {
  const result = await pool.query<AuthenticationStateRow>(
    `
        SELECT
          failed_login_attempts AS "failedLoginAttempts",
          locked_until AS "lockedUntil",
          updated_at AS "updatedAt"
        FROM app.user_authentication
        WHERE user_id = $1
      `,
    [userId],
  );

  const row = result.rows[0];

  if (!row) {
    throw new Error("Authentication integration fixture is missing");
  }

  return row;
}

describe("PostgreSQL password credential repository", () => {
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
      [userId, email, "Authentication Test User"],
    );

    await pool.query(
      `
        INSERT INTO app.user_authentication (
          user_id,
          password_hash
        )
        VALUES ($1, $2)
      `,
      [userId, passwordHash],
    );
  });

  beforeEach(async () => {
    await pool.query(
      `
        UPDATE app.user_authentication
        SET
          password_hash = $2,
          status = 'active',
          failed_login_attempts = 0,
          locked_until = NULL,
          updated_at = NOW()
        WHERE user_id = $1
      `,
      [userId, passwordHash],
    );
  });

  afterAll(async () => {
    try {
      await pool.query("DELETE FROM app.users WHERE id = $1", [userId]);
    } finally {
      await pool.end();
    }
  });

  it("finds a credential by normalized email", async () => {
    const credential = await repository.findCredentialByEmail(email);

    expect(credential).toEqual({
      userId,
      passwordHash,
      status: "active",
      failedLoginAttempts: 0,
      lockedUntil: null,
    });
  });

  it("returns null when the credential does not exist", async () => {
    const credential = await repository.findCredentialByEmail(
      `missing-${testRunId}@example.com`,
    );

    expect(credential).toBeNull();
  });

  it("increments a failed-login attempt without locking early", async () => {
    const attemptedAt = new Date("2026-07-27T14:00:00.000Z");

    await repository.recordFailedLogin(userId, attemptedAt);

    const state = await readAuthenticationState();

    expect(state).toEqual({
      failedLoginAttempts: 1,
      lockedUntil: null,
      updatedAt: attemptedAt,
    });
  });

  it("atomically locks the account on five concurrent failures", async () => {
    const attemptedAt = new Date("2026-07-27T14:05:00.000Z");

    await Promise.all(
      Array.from(
        {
          length: 5,
        },
        () => repository.recordFailedLogin(userId, attemptedAt),
      ),
    );

    const state = await readAuthenticationState();

    expect(state).toEqual({
      failedLoginAttempts: 5,
      lockedUntil: new Date("2026-07-27T14:20:00.000Z"),
      updatedAt: attemptedAt,
    });
  });

  it("clears failure state after successful authentication", async () => {
    const failedAt = new Date("2026-07-27T14:10:00.000Z");

    const authenticatedAt = new Date("2026-07-27T14:30:00.000Z");

    await pool.query(
      `
        UPDATE app.user_authentication
        SET
          failed_login_attempts = 5,
          locked_until = $2,
          updated_at = $3
        WHERE user_id = $1
      `,
      [userId, new Date("2026-07-27T14:25:00.000Z"), failedAt],
    );

    await repository.clearFailedLogins(userId, authenticatedAt);

    const state = await readAuthenticationState();

    expect(state).toEqual({
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: authenticatedAt,
    });
  });

  it("rejects updates when the credential disappears", async () => {
    await expect(
      repository.recordFailedLogin(
        missingUserId,
        new Date("2026-07-27T14:00:00.000Z"),
      ),
    ).rejects.toThrow(
      "Authentication credential failure update did not update exactly one record",
    );

    await expect(
      repository.clearFailedLogins(
        missingUserId,
        new Date("2026-07-27T14:30:00.000Z"),
      ),
    ).rejects.toThrow(
      "Authentication credential success update did not update exactly one record",
    );
  });
});
