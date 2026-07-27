import type { Pool } from "pg";

import type {
  PasswordAuthenticationDependencies,
  PasswordCredentialRecord,
} from "./authenticate-password.js";
import { databasePool } from "../database/pool.js";

const failedLoginLimit = 5;
const lockDurationMilliseconds = 15 * 60 * 1_000;

type PasswordCredentialRepository = Pick<
  PasswordAuthenticationDependencies,
  "findCredentialByEmail" | "recordFailedLogin" | "clearFailedLogins"
>;

type PasswordCredentialRow = {
  userId: string;
  passwordHash: string;
  status: "active" | "suspended";
  failedLoginAttempts: number;
  lockedUntil: Date | null;
};

function assertOneCredentialUpdated(
  rowCount: number | null,
  operation: string,
): void {
  if (rowCount !== 1) {
    throw new Error(
      `Authentication credential ${operation} did not update exactly one record`,
    );
  }
}

export function createPasswordCredentialRepository(
  pool: Pool = databasePool,
): PasswordCredentialRepository {
  return {
    async findCredentialByEmail(
      normalizedEmail,
    ): Promise<PasswordCredentialRecord | null> {
      const result = await pool.query<PasswordCredentialRow>(
        `
            SELECT
              authentication.user_id AS "userId",
              authentication.password_hash AS "passwordHash",
              authentication.status,
              authentication.failed_login_attempts AS "failedLoginAttempts",
              authentication.locked_until AS "lockedUntil"
            FROM app.users AS users
            INNER JOIN app.user_authentication AS authentication
              ON authentication.user_id = users.id
            WHERE users.email = $1
            LIMIT 1
          `,
        [normalizedEmail],
      );

      return result.rows[0] ?? null;
    },

    async recordFailedLogin(userId, attemptedAt): Promise<void> {
      const lockedUntil = new Date(
        attemptedAt.getTime() + lockDurationMilliseconds,
      );

      const result = await pool.query(
        `
          UPDATE app.user_authentication
          SET
            failed_login_attempts =
              failed_login_attempts + 1,
            locked_until = CASE
              WHEN failed_login_attempts + 1 >= $3
                THEN $4
              ELSE locked_until
            END,
            updated_at = $2
          WHERE user_id = $1
        `,
        [userId, attemptedAt, failedLoginLimit, lockedUntil],
      );

      assertOneCredentialUpdated(result.rowCount, "failure update");
    },

    async clearFailedLogins(userId, authenticatedAt): Promise<void> {
      const result = await pool.query(
        `
          UPDATE app.user_authentication
          SET
            failed_login_attempts = 0,
            locked_until = NULL,
            updated_at = $2
          WHERE user_id = $1
        `,
        [userId, authenticatedAt],
      );

      assertOneCredentialUpdated(result.rowCount, "success update");
    },
  };
}
