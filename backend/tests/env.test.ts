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
      SESSION_COOKIE_NAME: "finmark_session",
      SESSION_COOKIE_SECURE: false,
    });
  });

  it("enables secure session cookies by default in production", () => {
    const environment = parseEnvironment({
      NODE_ENV: "production",
    });

    expect(environment.SESSION_COOKIE_SECURE).toBe(true);
  });

  it("allows secure session cookies during local development", () => {
    const environment = parseEnvironment({
      SESSION_COOKIE_SECURE: "true",
    });

    expect(environment.SESSION_COOKIE_SECURE).toBe(true);
  });

  it("rejects insecure session cookies in production", () => {
    expect(() =>
      parseEnvironment({
        NODE_ENV: "production",
        SESSION_COOKIE_SECURE: "false",
      }),
    ).toThrowError(/SESSION_COOKIE_SECURE/);
  });

  it("rejects an invalid session-cookie boolean", () => {
    expect(() =>
      parseEnvironment({
        SESSION_COOKIE_SECURE: "yes",
      }),
    ).toThrowError(/SESSION_COOKIE_SECURE/);
  });

  it("rejects an invalid session-cookie name", () => {
    expect(() =>
      parseEnvironment({
        SESSION_COOKIE_NAME: "invalid cookie name",
      }),
    ).toThrowError(/SESSION_COOKIE_NAME/);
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
