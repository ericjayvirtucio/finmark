import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createSessionCookieManager } from "../src/auth/session-cookie.js";

function firstSetCookieHeader(headers: string | string[] | undefined): string {
  const header = Array.isArray(headers) ? headers[0] : headers;

  if (!header) {
    throw new Error("Expected a Set-Cookie response header");
  }

  return header;
}

describe("session cookie policy", () => {
  it("sets a secure HTTP-only session cookie with an expiry", async () => {
    const cookieManager = createSessionCookieManager({
      name: "finmark_session",
      secure: true,
    });

    const expiresAt = new Date("2026-08-04T01:00:00.000Z");

    const app = express();

    app.post("/session", (_request, response) => {
      cookieManager.set(response, "session-token-value", expiresAt);

      response.sendStatus(204);
    });

    const response = await request(app).post("/session");

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain("finmark_session=session-token-value");
    expect(cookieHeader).toContain("Path=/");
    expect(cookieHeader).toContain("Expires=Tue, 04 Aug 2026 01:00:00 GMT");
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("Secure");
    expect(cookieHeader).toContain("SameSite=Lax");
  });

  it("supports local HTTP development without the Secure attribute", async () => {
    const cookieManager = createSessionCookieManager({
      name: "finmark_session",
      secure: false,
    });

    const app = express();

    app.post("/session", (_request, response) => {
      cookieManager.set(
        response,
        "local-session-token",
        new Date("2026-08-04T01:00:00.000Z"),
      );

      response.sendStatus(204);
    });

    const response = await request(app).post("/session");

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Lax");
    expect(cookieHeader).not.toContain("Secure");
  });

  it("reads the configured session cookie", async () => {
    const cookieManager = createSessionCookieManager({
      name: "custom_session",
      secure: false,
    });

    const app = express();

    app.use(cookieParser());

    app.get("/session", (incomingRequest, response) => {
      response.status(200).json({
        token: cookieManager.read(incomingRequest),
      });
    });

    const response = await request(app)
      .get("/session")
      .set("Cookie", "custom_session=received-token");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      token: "received-token",
    });
  });

  it("returns null when the session cookie is missing", async () => {
    const cookieManager = createSessionCookieManager({
      name: "finmark_session",
      secure: false,
    });

    const app = express();

    app.use(cookieParser());

    app.get("/session", (incomingRequest, response) => {
      response.status(200).json({
        token: cookieManager.read(incomingRequest),
      });
    });

    const response = await request(app).get("/session");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      token: null,
    });
  });

  it("clears the cookie using the same security policy", async () => {
    const cookieManager = createSessionCookieManager({
      name: "finmark_session",
      secure: true,
    });

    const app = express();

    app.delete("/session", (_request, response) => {
      cookieManager.clear(response);

      response.sendStatus(204);
    });

    const response = await request(app).delete("/session");

    const cookieHeader = firstSetCookieHeader(response.headers["set-cookie"]);

    expect(cookieHeader).toContain("finmark_session=");
    expect(cookieHeader).toContain("Path=/");
    expect(cookieHeader).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("Secure");
    expect(cookieHeader).toContain("SameSite=Lax");
    expect(cookieHeader).not.toContain("session-token-value");
  });
});
