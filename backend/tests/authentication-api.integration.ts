import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { createPasswordAuthenticator } from "../src/auth/authenticate-password.js";
import { createAuthenticationRouter } from "../src/auth/authentication-router.js";
import { createPasswordCredentialRepository } from "../src/auth/password-credential-repository.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { createSessionCookieManager } from "../src/auth/session-cookie.js";
import { createSessionRepository } from "../src/auth/session-repository.js";
import { createSessionService } from "../src/auth/session-service.js";
import { hashSessionToken } from "../src/auth/session-token.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error("TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({
  connectionString: testDatabaseUrl,
  max: 5,
});

const userId = randomUUID();
const testRunId = randomUUID().slice(0, 8);
const email = `authentication-api-${testRunId}@example.com`;
const password = "correct-password-123";
const incorrectPassword = "incorrect-password-123";

let passwordHash: string;
let app: ReturnType<typeof createApp>;

function firstSetCookieHeader(headers: string | string[] | undefined): string {
  const header = Array.isArray(headers) ? headers[0] : headers;

  if (!header) {
    throw new Error("Expected a Set-Cookie response header");
  }

  return header;
}

function extractSessionToken(cookieHeader: string): string {
  const match = cookieHeader.match(/(?:^|;\s*)finmark_session=([^;]+)/);

  const token = match?.[1];

  if (!token) {
    throw new Error("Expected the session token in Set-Cookie");
  }

  return token;
}

describe("PostgreSQL authentication API", () => {
  beforeAll(async () => {
    passwordHash = await hashPassword(password);

    const dummyPasswordHash = await hashPassword("integration-dummy-password");

    await pool.query(
      `
        INSERT INTO app.users (
          id,
          email,
          display_name
        )
        VALUES ($1, $2, $3)
      `,
      [userId, email, "Authentication API Test User"],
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

    const credentialRepository = createPasswordCredentialRepository(pool);

    const sessionRepository = createSessionRepository(pool);

    const sessionService = createSessionService(sessionRepository);

    const authenticatePassword = createPasswordAuthenticator({
      dummyPasswordHash,
      verifyPassword,

      findCredentialByEmail: credentialRepository.findCredentialByEmail,

      recordFailedLogin: credentialRepository.recordFailedLogin,

      clearFailedLogins: credentialRepository.clearFailedLogins,

      now: () => new Date(),
    });

    const authenticationRouter = createAuthenticationRouter({
      authenticatePassword,
      issueSession: sessionService.issueSession,
      authenticateSession: sessionService.authenticateSession,
      revokeSession: sessionService.revokeSession,

      sessionCookie: createSessionCookieManager({
        name: "finmark_session",
        secure: false,
      }),
    });

    app = createApp({
      async checkDatabaseConnection() {
        await pool.query("SELECT 1");
      },

      authenticationRouter,
    });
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
          password_hash = $2,
          status = 'active',
          failed_login_attempts = 0,
          locked_until = NULL,
          password_changed_at = NOW(),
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

  it("signs in, resolves the session, and signs out", async () => {
    const agent = request.agent(app);

    const signInResponse = await agent.post("/api/v1/auth/sessions").send({
      email,
      password,
    });

    expect(signInResponse.status).toBe(201);
    expect(signInResponse.headers["cache-control"]).toBe("no-store");

    expect(signInResponse.body).toEqual({
      data: {
        user: {
          id: userId,
        },
        session: {
          expiresAt: expect.any(String),
        },
      },
    });

    expect(JSON.stringify(signInResponse.body)).not.toContain(
      "finmark_session",
    );

    const cookieHeader = firstSetCookieHeader(
      signInResponse.headers["set-cookie"],
    );

    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");

    const rawToken = extractSessionToken(cookieHeader);

    expect(JSON.stringify(signInResponse.body)).not.toContain(rawToken);

    const tokenHash = hashSessionToken(rawToken);

    expect(cookieHeader).not.toContain(tokenHash);

    const storedSession = await pool.query<{
      tokenHash: string;
      revokedAt: Date | null;
    }>(
      `
        SELECT
          token_hash AS "tokenHash",
          revoked_at AS "revokedAt"
        FROM app.user_sessions
        WHERE user_id = $1
      `,
      [userId],
    );

    expect(storedSession.rows).toEqual([
      {
        tokenHash,
        revokedAt: null,
      },
    ]);

    const currentSessionResponse = await agent.get(
      "/api/v1/auth/sessions/current",
    );

    expect(currentSessionResponse.status).toBe(200);

    expect(currentSessionResponse.body).toEqual({
      data: {
        user: {
          id: userId,
        },
        session: {
          id: expect.any(String),
          expiresAt: expect.any(String),
        },
      },
    });

    const signOutResponse = await agent.delete("/api/v1/auth/sessions/current");

    expect(signOutResponse.status).toBe(204);
    expect(signOutResponse.headers["set-cookie"]).toBeDefined();

    const revokedSession = await pool.query<{
      revokedAt: Date | null;
    }>(
      `
        SELECT
          revoked_at AS "revokedAt"
        FROM app.user_sessions
        WHERE token_hash = $1
      `,
      [tokenHash],
    );

    expect(revokedSession.rows[0]?.revokedAt).toBeInstanceOf(Date);

    const signedOutResponse = await agent.get("/api/v1/auth/sessions/current");

    expect(signedOutResponse.status).toBe(401);
    expect(signedOutResponse.body.error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("records a failed attempt without creating a session", async () => {
    const response = await request(app).post("/api/v1/auth/sessions").send({
      email,
      password: incorrectPassword,
    });

    expect(response.status).toBe(401);

    expect(response.body.error).toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_FAILED",
        message: "Email or password is invalid.",
      }),
    );

    const state = await pool.query<{
      failedLoginAttempts: number;
      sessionCount: number;
    }>(
      `
        SELECT
          authentication.failed_login_attempts
            AS "failedLoginAttempts",
          (
            SELECT COUNT(*)::integer
            FROM app.user_sessions AS sessions
            WHERE sessions.user_id =
              authentication.user_id
          ) AS "sessionCount"
        FROM app.user_authentication
          AS authentication
        WHERE authentication.user_id = $1
      `,
      [userId],
    );

    expect(state.rows[0]).toEqual({
      failedLoginAttempts: 1,
      sessionCount: 0,
    });
  });

  it("does not reveal that an account is suspended", async () => {
    await pool.query(
      `
        UPDATE app.user_authentication
        SET status = 'suspended'
        WHERE user_id = $1
      `,
      [userId],
    );

    const response = await request(app).post("/api/v1/auth/sessions").send({
      email,
      password,
    });

    expect(response.status).toBe(401);

    expect(response.body.error).toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_FAILED",
        message: "Email or password is invalid.",
      }),
    );

    const sessionCount = await pool.query<{
      count: number;
    }>(
      `
        SELECT COUNT(*)::integer AS count
        FROM app.user_sessions
        WHERE user_id = $1
      `,
      [userId],
    );

    expect(sessionCount.rows[0]?.count).toBe(0);
  });
});
