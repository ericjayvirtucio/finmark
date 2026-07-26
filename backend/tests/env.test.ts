import { describe, expect, it } from "vitest";

import { parseEnvironment } from "../src/config/env.js";

describe("environment configuration", () => {
  it("applies development defaults", () => {
    const environment = parseEnvironment({});

    expect(environment).toEqual({
      NODE_ENV: "development",
      PORT: 3001,
      LOG_LEVEL: "info",
      FRONTEND_ORIGIN: "http://localhost:5173",
      DATABASE_URL:
        "postgresql://finmark:replace-with-a-local-password@localhost:5432/finmark",
      DATABASE_POOL_MAX: 10,
    });
  });

  it("rejects an invalid database URL", () => {
    expect(() =>
      parseEnvironment({
        DATABASE_URL: "not-a-database-url",
      }),
    ).toThrowError(/DATABASE_URL/);
  });

  it("rejects an unsafe database pool size", () => {
    expect(() =>
      parseEnvironment({
        DATABASE_POOL_MAX: "51",
      }),
    ).toThrowError(/DATABASE_POOL_MAX/);
  });

  it("coerces a valid port string to a number", () => {
    const environment = parseEnvironment({
      PORT: "4000",
    });

    expect(environment.PORT).toBe(4000);
  });

  it("rejects an invalid port", () => {
    expect(() =>
      parseEnvironment({
        PORT: "invalid",
      }),
    ).toThrowError(/PORT/);
  });

  it("rejects an invalid frontend origin", () => {
    expect(() =>
      parseEnvironment({
        FRONTEND_ORIGIN: "not-a-url",
      }),
    ).toThrowError(/FRONTEND_ORIGIN/);
  });

  it("coerces the database pool size into a number", () => {
    const environment = parseEnvironment({
      DATABASE_POOL_MAX: "20",
    });

    expect(environment.DATABASE_POOL_MAX).toBe(20);
  });
});
