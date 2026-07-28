import { randomUUID } from "node:crypto";

import cookieParser from "cookie-parser";
import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import {
  createAuthenticationRouter,
  type AuthenticationRouterDependencies,
} from "../src/auth/authentication-router.js";
import { createSessionCookieManager } from "../src/auth/session-cookie.js";
import { logger } from "../src/lib/logger.js";
import { errorHandler } from "../src/middleware/error-handler.js";

type TestDependencies = Omit<AuthenticationRouterDependencies, "sessionCookie">;

function createDependencies(): TestDependencies {
  return {
    authenticatePassword: vi.fn(),
    issueSession: vi.fn(),
    authenticateSession: vi.fn(),
    revokeSession: vi.fn(),
  };
}

function createTestApp(dependencies: TestDependencies) {
  const app = express();

  app.use(
    pinoHttp({
      logger,

      genReqId(_request, response) {
        const requestId = "authentication-router-test";

        response.setHeader("x-request-id", requestId);

        return requestId;
      },
    }),
  );

  app.use(express.json());
  app.use(cookieParser());

  app.use(
    "/api/v1/auth",
    createAuthenticationRouter({
      ...dependencies,

      sessionCookie: createSessionCookieManager({
        name: "finmark_session",
        secure: false,
      }),
    }),
  );

  app.use(errorHandler);

  return app;
}

function firstSetCookieHeader(headers: string | string[] | undefined): string {
  const header = Array.isArray(headers) ? headers[0] : headers;

  if (!header) {
    throw new Error("Expected a Set-Cookie response header");
  }

  return header;
}

describe("authentication session routes", () => {
  it("rejects an invalid sign-in request", async () => {
    const dependencies = createDependencies();

    const response = await request(createTestApp(dependencies))
      .post("/api/v1/auth/sessions")
      .send({
        email: "user@example.com",
      });

    expect(response.status).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(response.body).toEqual({
      error: {
        code: "INVALID_REQUEST",
        message: "Request body is invalid.",
        requestId: "authentication-router-test",
      },
    });

    expect(dependencies.authenticatePassword).not.toHaveBeenCalled();

    expect(dependencies.issueSession).not.toHaveBeenCalled();
  });

  it("returns a generic response for invalid credentials", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.authenticatePassword).mockResolvedValue(null);

    const response = await request(createTestApp(dependencies))
      .post("/api/v1/auth/sessions")
      .send({
        email: "unknown@example.com",
        password: "incorrect-password",
      });

    expect(response.status).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(response.body).toEqual({
      error: {
        code: "AUTHENTICATION_FAILED",
        message: "Email or password is invalid.",
        requestId: "authentication-router-test",
      },
    });

    expect(dependencies.authenticatePassword).toHaveBeenCalledWith({
      email: "unknown@example.com",
      password: "incorrect-password",
    });

    expect(dependencies.issueSession).not.toHaveBeenCalled();
  });

  it("creates a session and returns its token only through the cookie", async () => {
    const dependencies = createDependencies();
    const userId = randomUUID();
    const sessionId = randomUUID();
    const expiresAt = new Date("2026-08-04T02:00:00.000Z");
    const token = "raw-session-token";

    vi.mocked(dependencies.authenticatePassword).mockResolvedValue({
      userId,
    });

    vi.mocked(dependencies.issueSession).mockResolvedValue({
      sessionId,
      userId,
      token,
      expiresAt,
    });

    const response = await request(createTestApp(dependencies))
      .post("/api/v1/auth/sessions")
      .send({
        email: "user@example.com",
        password: "valid-password",
      });

    expect(response.status).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(response.body).toEqual({
      data: {
        user: {
          id: userId,
        },
        session: {
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    expect(JSON.stringify(response.body)).not.toContain(token);

    expect(dependencies.issueSession).toHaveBeenCalledWith(userId);

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain(`finmark_session=${token}`);
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");
  });

  it("requires a cookie for the current session", async () => {
    const dependencies = createDependencies();

    const response = await request(createTestApp(dependencies)).get(
      "/api/v1/auth/sessions/current",
    );

    expect(response.status).toBe(401);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(response.body).toEqual({
      error: {
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication is required.",
        requestId: "authentication-router-test",
      },
    });

    expect(dependencies.authenticateSession).not.toHaveBeenCalled();
  });

  it("returns the current authenticated session", async () => {
    const dependencies = createDependencies();
    const sessionId = randomUUID();
    const userId = randomUUID();
    const expiresAt = new Date("2026-08-04T02:00:00.000Z");

    vi.mocked(dependencies.authenticateSession).mockResolvedValue({
      sessionId,
      userId,
      expiresAt,
    });

    const response = await request(createTestApp(dependencies))
      .get("/api/v1/auth/sessions/current")
      .set("Cookie", "finmark_session=active-session-token");

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(response.body).toEqual({
      data: {
        user: {
          id: userId,
        },
        session: {
          id: sessionId,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    expect(dependencies.authenticateSession).toHaveBeenCalledWith(
      "active-session-token",
    );
  });

  it("clears a stale cookie when its session is invalid", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.authenticateSession).mockResolvedValue(null);

    const response = await request(createTestApp(dependencies))
      .get("/api/v1/auth/sessions/current")
      .set("Cookie", "finmark_session=stale-session-token");

    expect(response.status).toBe(401);

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain("finmark_session=");
    expect(cookieHeader).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(cookieHeader).not.toContain("stale-session-token");
  });

  it("revokes the current session and clears its cookie", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.revokeSession).mockResolvedValue(true);

    const response = await request(createTestApp(dependencies))
      .delete("/api/v1/auth/sessions/current")
      .set("Cookie", "finmark_session=session-to-revoke");

    expect(response.status).toBe(204);
    expect(response.headers["cache-control"]).toBe("no-store");

    expect(dependencies.revokeSession).toHaveBeenCalledWith(
      "session-to-revoke",
    );

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain("finmark_session=");
    expect(cookieHeader).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  });

  it("makes sign-out idempotent when no cookie exists", async () => {
    const dependencies = createDependencies();

    const response = await request(createTestApp(dependencies)).delete(
      "/api/v1/auth/sessions/current",
    );

    expect(response.status).toBe(204);

    expect(dependencies.revokeSession).not.toHaveBeenCalled();

    expect(response.headers["set-cookie"]).toBeDefined();
  });

  it("clears the cookie and returns a safe error when revocation fails", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.revokeSession).mockRejectedValue(
      new Error("token=private-session-token database=internal-host"),
    );

    const response = await request(createTestApp(dependencies))
      .delete("/api/v1/auth/sessions/current")
      .set("Cookie", "finmark_session=session-to-revoke");

    expect(response.status).toBe(500);

    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        requestId: "authentication-router-test",
      },
    });

    const serializedResponse = JSON.stringify(response.body);

    expect(serializedResponse).not.toContain("private-session-token");
    expect(serializedResponse).not.toContain("internal-host");

    expect(response.headers["set-cookie"]).toBeDefined();
  });
});
