import { Pool } from "pg";

import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";

export const databasePool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
});

databasePool.on("error", (error) => {
  logger.error(
    {
      error,
    },
    "Unexpected error from an idle PostgreSQL client",
  );
});

export async function checkDatabaseConnection(): Promise<void> {
  await databasePool.query("SELECT 1");
}

export async function closeDatabasePool(): Promise<void> {
  await databasePool.end();
}
