import { randomUUID } from "node:crypto";

import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Router } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";

import { env } from "./config/env.js";
import { checkDatabaseConnection } from "./database/pool.js";
import { logger } from "./lib/logger.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";

type AppDependencies = {
  checkDatabaseConnection: () => Promise<void>;
  authenticationRouter?: Router;
};

const defaultDependencies: AppDependencies = {
  checkDatabaseConnection,
};

export function createApp(dependencies: AppDependencies = defaultDependencies) {
  const app = express();

  app.disable("x-powered-by");

  app.use(
    pinoHttp({
      logger,

      genReqId(request, response) {
        const suppliedRequestId = request.headers["x-request-id"];

        const requestId =
          typeof suppliedRequestId === "string" &&
          suppliedRequestId.length > 0 &&
          suppliedRequestId.length <= 128
            ? suppliedRequestId
            : randomUUID();

        response.setHeader("x-request-id", requestId);

        return requestId;
      },
    }),
  );

  app.use(helmet());

  app.use(
    cors({
      origin: env.FRONTEND_ORIGIN,
      credentials: true,
    }),
  );

  app.use(cookieParser());

  app.use(
    express.json({
      limit: "1mb",
    }),
  );

  if (dependencies.authenticationRouter) {
    app.use("/api/v1/auth", dependencies.authenticationRouter);
  }

  app.get("/health", (_request, response) => {
    response.status(200).json({
      status: "ok",
      service: "finmark-api",
    });
  });

  app.get("/ready", async (request, response) => {
    try {
      await dependencies.checkDatabaseConnection();

      response.status(200).json({
        status: "ready",
        service: "finmark-api",
        dependencies: {
          database: "ready",
        },
      });
    } catch (error: unknown) {
      request.log.warn(
        {
          err: error,
        },
        "PostgreSQL readiness check failed",
      );

      response.status(503).json({
        status: "unavailable",
        service: "finmark-api",
        dependencies: {
          database: "unavailable",
        },
      });
    }
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
