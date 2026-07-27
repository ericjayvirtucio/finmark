import { ZodError } from "zod";

import type { ActiveSession, SessionRepository } from "./session-repository.js";
import { generateSessionToken, hashSessionToken } from "./session-token.js";

const defaultSessionDurationMs = 7 * 24 * 60 * 60 * 1_000;

export type IssuedSession = {
  sessionId: string;
  userId: string;
  token: string;
  expiresAt: Date;
};

export type SessionServiceOptions = {
  now?: () => Date;
  sessionDurationMs?: number;
};

export type SessionService = {
  issueSession(userId: string): Promise<IssuedSession>;

  authenticateSession(token: string): Promise<ActiveSession | null>;

  revokeSession(token: string): Promise<boolean>;

  revokeAllUserSessions(userId: string): Promise<number>;
};

export function createSessionService(
  repository: SessionRepository,
  options: SessionServiceOptions = {},
): SessionService {
  const now = options.now ?? (() => new Date());

  const sessionDurationMs =
    options.sessionDurationMs ?? defaultSessionDurationMs;

  if (!Number.isSafeInteger(sessionDurationMs) || sessionDurationMs <= 0) {
    throw new Error("Session duration must be a positive safe integer");
  }

  function safelyHashToken(token: string): string | null {
    try {
      return hashSessionToken(token);
    } catch (error) {
      if (error instanceof ZodError) {
        return null;
      }

      throw error;
    }
  }

  return {
    async issueSession(userId) {
      const createdAt = now();

      const expiresAt = new Date(createdAt.getTime() + sessionDurationMs);

      const generatedToken = generateSessionToken();

      const createdSession = await repository.createSession({
        userId,
        tokenHash: generatedToken.tokenHash,
        createdAt,
        expiresAt,
      });

      return {
        sessionId: createdSession.sessionId,
        userId,
        token: generatedToken.token,
        expiresAt,
      };
    },

    async authenticateSession(token) {
      const tokenHash = safelyHashToken(token);

      if (!tokenHash) {
        return null;
      }

      return repository.findActiveSessionByTokenHash(tokenHash, now());
    },

    async revokeSession(token) {
      const tokenHash = safelyHashToken(token);

      if (!tokenHash) {
        return false;
      }

      return repository.revokeSession(tokenHash, now());
    },

    async revokeAllUserSessions(userId) {
      return repository.revokeAllUserSessions(userId, now());
    },
  };
}
