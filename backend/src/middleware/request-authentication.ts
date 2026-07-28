import type { Request, RequestHandler } from "express";

import type { SessionCookieManager } from "../auth/session-cookie.js";
import type { SessionService } from "../auth/session-service.js";
import { ApiError, apiErrorCodes } from "../errors/api-error.js";

export type RequestAuthentication = {
  userId: string;
  sessionId: string;
  expiresAt: Date;
};

declare module "express-serve-static-core" {
  interface Request {
    authentication?: RequestAuthentication;
  }
}

export type RequestAuthenticationDependencies = {
  sessionCookie: Pick<SessionCookieManager, "read" | "clear">;

  authenticateSession: SessionService["authenticateSession"];
};

function authenticationRequiredError(): ApiError {
  return new ApiError({
    code: apiErrorCodes.authenticationRequired,
    message: "Authentication is required.",
    statusCode: 401,
  });
}

export function createRequestAuthenticationMiddleware(
  dependencies: RequestAuthenticationDependencies,
): RequestHandler {
  return async function requestAuthentication(request, response, next) {
    try {
      const token = dependencies.sessionCookie.read(request);

      if (!token) {
        next();
        return;
      }

      const session = await dependencies.authenticateSession(token);

      if (!session) {
        dependencies.sessionCookie.clear(response);

        next();
        return;
      }

      request.authentication = {
        userId: session.userId,
        sessionId: session.sessionId,
        expiresAt: session.expiresAt,
      };

      next();
    } catch (error: unknown) {
      next(error);
    }
  };
}

export const requireAuthentication: RequestHandler = (
  request,
  _response,
  next,
) => {
  if (!request.authentication) {
    next(authenticationRequiredError());
    return;
  }

  next();
};

export function getRequestAuthentication(
  request: Request,
): RequestAuthentication {
  const authentication = request.authentication;

  if (!authentication) {
    throw authenticationRequiredError();
  }

  return authentication;
}
