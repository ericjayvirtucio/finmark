import type { Server } from "node:http";

import { createApp } from "./app.js";
import { createAuthenticationModule } from "./auth/authentication-module.js";
import { env } from "./config/env.js";
import { checkDatabaseConnection, closeDatabasePool } from "./database/pool.js";
import { logger } from "./lib/logger.js";

const authenticationRouter = await createAuthenticationModule();

const app = createApp({
  checkDatabaseConnection,
  authenticationRouter,
});

const server: Server = app.listen(env.PORT, () => {
  logger.info(
    {
      port: env.PORT,
    },
    "FinMark API started",
  );
});

let shutdownStarted = false;

function shutdown(signal: NodeJS.Signals) {
  if (shutdownStarted) {
    return;
  }

  shutdownStarted = true;

  logger.info(
    {
      signal,
    },
    "Graceful shutdown started",
  );

  const forcedShutdownTimer = setTimeout(() => {
    logger.error("Graceful shutdown timed out");
    process.exit(1);
  }, 10_000);

  forcedShutdownTimer.unref();

  server.close((serverError) => {
    void closeDatabasePool()
      .then(() => {
        if (serverError) {
          logger.error(
            {
              err: serverError,
            },
            "HTTP server failed to close",
          );

          process.exitCode = 1;
          return;
        }

        logger.info("HTTP server and PostgreSQL pool stopped");
      })
      .catch((databaseError: unknown) => {
        logger.error(
          {
            err: databaseError,
          },
          "PostgreSQL pool failed to close",
        );

        process.exitCode = 1;
      })
      .finally(() => {
        clearTimeout(forcedShutdownTimer);
      });
  });
}

process.once("SIGTERM", () => {
  shutdown("SIGTERM");
});

process.once("SIGINT", () => {
  shutdown("SIGINT");
});
