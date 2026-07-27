import type { Pool } from "pg";

import { databasePool } from "../database/pool.js";

export type CreateSessionInput = {
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
};

export type CreatedSession = {
  sessionId: string;
};

export type ActiveSession = {
  sessionId: string;
  userId: string;
  expiresAt: Date;
};

export type SessionRepository = {
  createSession(input: CreateSessionInput): Promise<CreatedSession>;

  findActiveSessionByTokenHash(
    tokenHash: string,
    checkedAt: Date,
  ): Promise<ActiveSession | null>;

  revokeSession(tokenHash: string, revokedAt: Date): Promise<boolean>;

  revokeAllUserSessions(userId: string, revokedAt: Date): Promise<number>;
};

type CreatedSessionRow = {
  sessionId: string;
};

type ActiveSessionRow = ActiveSession;

export function createSessionRepository(
  pool: Pool = databasePool,
): SessionRepository {
  return {
    async createSession(input) {
      const result = await pool.query<CreatedSessionRow>(
        `
          INSERT INTO app.user_sessions (
            user_id,
            token_hash,
            created_at,
            last_seen_at,
            expires_at
          )
          VALUES ($1, $2, $3, $3, $4)
          RETURNING id AS "sessionId"
        `,
        [input.userId, input.tokenHash, input.createdAt, input.expiresAt],
      );

      const session = result.rows[0];

      if (!session) {
        throw new Error("Session creation did not return a record");
      }

      return session;
    },

    async findActiveSessionByTokenHash(tokenHash, checkedAt) {
      const result = await pool.query<ActiveSessionRow>(
        `
          SELECT
            sessions.id AS "sessionId",
            sessions.user_id AS "userId",
            sessions.expires_at AS "expiresAt"
          FROM app.user_sessions AS sessions
          INNER JOIN app.user_authentication AS authentication
            ON authentication.user_id = sessions.user_id
          WHERE sessions.token_hash = $1
            AND sessions.revoked_at IS NULL
            AND sessions.expires_at > $2
            AND authentication.status = 'active'
            AND sessions.created_at >= authentication.password_changed_at
          LIMIT 1
        `,
        [tokenHash, checkedAt],
      );

      return result.rows[0] ?? null;
    },

    async revokeSession(tokenHash, revokedAt) {
      const result = await pool.query(
        `
          UPDATE app.user_sessions
          SET revoked_at = $2
          WHERE token_hash = $1
            AND revoked_at IS NULL
        `,
        [tokenHash, revokedAt],
      );

      return result.rowCount === 1;
    },

    async revokeAllUserSessions(userId, revokedAt) {
      const result = await pool.query(
        `
          UPDATE app.user_sessions
          SET revoked_at = $2
          WHERE user_id = $1
            AND revoked_at IS NULL
        `,
        [userId, revokedAt],
      );

      return result.rowCount ?? 0;
    },
  };
}
