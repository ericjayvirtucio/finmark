import { Router } from "express";
import { z } from "zod";

import { ApiError, apiErrorCodes } from "../errors/api-error.js";
import type { AuthenticatedIdentity } from "./authenticate-password.js";
import type { SessionCookieManager } from "./session-cookie.js";
import type { ActiveSession } from "./session-repository.js";
import type { IssuedSession } from "./session-service.js";

const signInInputSchema = z.object({
  email: z.string(),
  password: z.string(),
});

export type AuthenticationRouterDependencies = {
  authenticatePassword(input: {
    email: string;
    password: string;
  }): Promise<AuthenticatedIdentity | null>;

  issueSession(userId: string): Promise<IssuedSession>;

  authenticateSession(token: string): Promise<ActiveSession | null>;

  revokeSession(token: string): Promise<boolean>;

  sessionCookie: SessionCookieManager;
};

function authenticationRequiredError(): ApiError {
  return new ApiError({
    code: apiErrorCodes.authenticationRequired,
    message: "Authentication is required.",
    statusCode: 401,
  });
}

export function createAuthenticationRouter(
  dependencies: AuthenticationRouterDependencies,
) {
  const router = Router();

  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");

    next();
  });

  router.post("/sessions", async (request, response) => {
    const parsedInput = signInInputSchema.safeParse(request.body);

    if (!parsedInput.success) {
      throw new ApiError({
        code: apiErrorCodes.invalidRequest,
        message: "Request body is invalid.",
        statusCode: 400,
      });
    }

    const identity = await dependencies.authenticatePassword(parsedInput.data);

    if (!identity) {
      throw new ApiError({
        code: apiErrorCodes.authenticationFailed,
        message: "Email or password is invalid.",
        statusCode: 401,
      });
    }

    const session = await dependencies.issueSession(identity.userId);

    dependencies.sessionCookie.set(response, session.token, session.expiresAt);

    response.status(201).json({
      data: {
        user: {
          id: session.userId,
        },
        session: {
          expiresAt: session.expiresAt.toISOString(),
        },
      },
    });
  });

  router.get("/sessions/current", async (request, response) => {
    const token = dependencies.sessionCookie.read(request);

    if (!token) {
      throw authenticationRequiredError();
    }

    const session = await dependencies.authenticateSession(token);

    if (!session) {
      dependencies.sessionCookie.clear(response);

      throw authenticationRequiredError();
    }

    response.status(200).json({
      data: {
        user: {
          id: session.userId,
        },
        session: {
          id: session.sessionId,
          expiresAt: session.expiresAt.toISOString(),
        },
      },
    });
  });

  router.delete("/sessions/current", async (request, response) => {
    const token = dependencies.sessionCookie.read(request);

    try {
      if (token) {
        await dependencies.revokeSession(token);
      }
    } finally {
      dependencies.sessionCookie.clear(response);
    }

    response.sendStatus(204);
  });

  return router;
}
