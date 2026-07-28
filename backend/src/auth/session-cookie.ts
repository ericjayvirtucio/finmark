import type { CookieOptions, Request, Response } from "express";

import { env } from "../config/env.js";

export type SessionCookieConfiguration = {
  name: string;
  secure: boolean;
};

export type SessionCookieManager = {
  read(request: Request): string | null;

  set(response: Response, token: string, expiresAt: Date): void;

  clear(response: Response): void;
};

const defaultConfiguration: SessionCookieConfiguration = {
  name: env.SESSION_COOKIE_NAME,
  secure: env.SESSION_COOKIE_SECURE,
};

export function createSessionCookieManager(
  configuration: SessionCookieConfiguration = defaultConfiguration,
): SessionCookieManager {
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: configuration.secure,
    sameSite: "lax",
    path: "/",
  };

  return {
    read(request) {
      const cookies: unknown = request.cookies;

      if (typeof cookies !== "object" || cookies === null) {
        return null;
      }

      const token = (cookies as Record<string, unknown>)[configuration.name];

      return typeof token === "string" ? token : null;
    },

    set(response, token, expiresAt) {
      response.cookie(configuration.name, token, {
        ...cookieOptions,
        expires: expiresAt,
      });
    },

    clear(response) {
      response.clearCookie(configuration.name, cookieOptions);
    },
  };
}
