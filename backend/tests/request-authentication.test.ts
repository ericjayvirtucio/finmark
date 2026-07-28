import { randomUUID } from "node:crypto";

import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { logger } from "../src/lib/logger.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import {
  createRequestAuthenticationMiddleware,
  getRequestAuthentication,
  requireAuthentication,
  type RequestAuthenticationDependencies,
} from "../src/middleware/request-authentication.js";

function createDependencies(): RequestAuthenticationDependencies {
  return {
    sessionCookie: {
      read: vi.fn(),
      clear: vi.fn(),
    },

    authenticateSession: vi.fn(),
  };
}

function createTestApp(dependencies: RequestAuthenticationDependencies) {
  const app = express();

  app.use(
    pinoHttp({
      logger,

      genReqId(_request, response) {
        const requestId = "request-authentication-test";

        response.setHeader("x-request-id", requestId);

        return requestId;
      },
    }),
  );

  app.use(createRequestAuthenticationMiddleware(dependencies));

  app.get("/public", (incomingRequest, response) => {
    const authentication = incomingRequest.authentication;

    response.status(200).json({
      data: {
        authentication: authentication
          ? {
              userId: authentication.userId,
              sessionId: authentication.sessionId,
              expiresAt: authentication.expiresAt.toISOString(),
            }
          : null,
      },
    });
  });

  app.get("/protected", requireAuthentication, (incomingRequest, response) => {
    const authentication = getRequestAuthentication(incomingRequest);

    response.status(200).json({
      data: {
        authentication: {
          userId: authentication.userId,
          sessionId: authentication.sessionId,
          expiresAt: authentication.expiresAt.toISOString(),
        },
      },
    });
  });

  app.get("/identity", (incomingRequest, response) => {
    const authentication = getRequestAuthentication(incomingRequest);

    response.status(200).json({
      data: {
        userId: authentication.userId,
      },
    });
  });

  app.use(errorHandler);

  return app;
}

describe("request authentication middleware", () => {
  it("allows a public request to continue without a cookie", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(null);

    const response = await request(createTestApp(dependencies)).get("/public");

    expect(response.status).toBe(200);

    expect(response.body).toEqual({
      data: {
        authentication: null,
      },
    });

    expect(dependencies.authenticateSession).not.toHaveBeenCalled();

    expect(dependencies.sessionCookie.clear).not.toHaveBeenCalled();
  });

  it("attaches a valid session identity to the request", async () => {
    const dependencies = createDependencies();
    const userId = randomUUID();
    const sessionId = randomUUID();
    const expiresAt = new Date("2026-08-05T03:00:00.000Z");
    const token = "valid-session-token";

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(token);

    vi.mocked(dependencies.authenticateSession).mockResolvedValue({
      userId,
      sessionId,
      expiresAt,
    });

    const response = await request(createTestApp(dependencies)).get(
      "/protected",
    );

    expect(response.status).toBe(200);

    expect(response.body).toEqual({
      data: {
        authentication: {
          userId,
          sessionId,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    expect(dependencies.authenticateSession).toHaveBeenCalledWith(token);

    expect(JSON.stringify(response.body)).not.toContain(token);

    expect(dependencies.sessionCookie.clear).not.toHaveBeenCalled();
  });

  it("rejects a protected request without authentication", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(null);

    const response = await request(createTestApp(dependencies)).get(
      "/protected",
    );

    expect(response.status).toBe(401);

    expect(response.body).toEqual({
      error: {
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication is required.",
        requestId: "request-authentication-test",
      },
    });
  });

  it("clears an invalid session and rejects a protected request", async () => {
    const dependencies = createDependencies();
    const token = "invalid-session-token";

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(token);

    vi.mocked(dependencies.authenticateSession).mockResolvedValue(null);

    const response = await request(createTestApp(dependencies)).get(
      "/protected",
    );

    expect(response.status).toBe(401);

    expect(dependencies.authenticateSession).toHaveBeenCalledWith(token);

    expect(dependencies.sessionCookie.clear).toHaveBeenCalledOnce();
  });

  it("allows a public request after clearing an invalid session", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(
      "stale-session-token",
    );

    vi.mocked(dependencies.authenticateSession).mockResolvedValue(null);

    const response = await request(createTestApp(dependencies)).get("/public");

    expect(response.status).toBe(200);

    expect(response.body).toEqual({
      data: {
        authentication: null,
      },
    });

    expect(dependencies.sessionCookie.clear).toHaveBeenCalledOnce();
  });

  it("propagates session-service failures without clearing the cookie", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(
      "potentially-valid-session-token",
    );

    vi.mocked(dependencies.authenticateSession).mockRejectedValue(
      new Error("database=internal-host token=private-token"),
    );

    const response = await request(createTestApp(dependencies)).get(
      "/protected",
    );

    expect(response.status).toBe(500);

    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        requestId: "request-authentication-test",
      },
    });

    const serializedResponse = JSON.stringify(response.body);

    expect(serializedResponse).not.toContain("internal-host");
    expect(serializedResponse).not.toContain("private-token");

    expect(dependencies.sessionCookie.clear).not.toHaveBeenCalled();
  });

  it("makes the typed accessor fail safely when authentication is absent", async () => {
    const dependencies = createDependencies();

    vi.mocked(dependencies.sessionCookie.read).mockReturnValue(null);

    const response = await request(createTestApp(dependencies)).get(
      "/identity",
    );

    expect(response.status).toBe(401);

    expect(response.body.error).toEqual(
      expect.objectContaining({
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication is required.",
      }),
    );
  });
});
