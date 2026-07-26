import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";

describe("GET /ready", () => {
  it("returns ready when PostgreSQL is available", async () => {
    const checkDatabaseConnection = vi.fn().mockResolvedValue(undefined);

    const response = await request(
      createApp({
        checkDatabaseConnection,
      }),
    ).get("/ready");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ready",
      service: "finmark-api",
      dependencies: {
        database: "ready",
      },
    });

    expect(checkDatabaseConnection).toHaveBeenCalledOnce();
  });

  it("returns unavailable without exposing the failure", async () => {
    const checkDatabaseConnection = vi
      .fn()
      .mockRejectedValue(new Error("password=secret-value"));

    const response = await request(
      createApp({
        checkDatabaseConnection,
      }),
    ).get("/ready");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "unavailable",
      service: "finmark-api",
      dependencies: {
        database: "unavailable",
      },
    });

    expect(JSON.stringify(response.body)).not.toContain("secret-value");
    expect(checkDatabaseConnection).toHaveBeenCalledOnce();
  });
});
