import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { logger } from "../src/lib/logger.js";
import { errorHandler } from "../src/middleware/error-handler.js";

describe("API error handling", () => {
  it("returns a stable not-found error with the request ID", async () => {
    const response = await request(createApp())
      .get("/endpoint-that-does-not-exist")
      .set("x-request-id", "error-contract-001");

    expect(response.status).toBe(404);
    expect(response.headers["x-request-id"]).toBe("error-contract-001");

    expect(response.body).toEqual({
      error: {
        code: "ROUTE_NOT_FOUND",
        message: "The requested endpoint does not exist.",
        requestId: "error-contract-001",
      },
    });
  });

  it("returns a safe response for an unexpected error", async () => {
    const app = express();

    app.use(
      pinoHttp({
        logger,

        genReqId(_request, response) {
          const requestId = "unexpected-error-001";

          response.setHeader("x-request-id", requestId);

          return requestId;
        },
      }),
    );

    app.get("/failure", () => {
      throw new Error("password=secret-value host=private-database");
    });

    app.use(errorHandler);

    const response = await request(app).get("/failure");

    expect(response.status).toBe(500);
    expect(response.headers["x-request-id"]).toBe("unexpected-error-001");

    expect(response.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        requestId: "unexpected-error-001",
      },
    });

    const serializedBody = JSON.stringify(response.body);

    expect(serializedBody).not.toContain("secret-value");
    expect(serializedBody).not.toContain("private-database");
  });
});
