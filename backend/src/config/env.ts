import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const environmentSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z.coerce.number().int().min(1).max(65535).default(3001),

  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),

  FRONTEND_ORIGIN: z.string().url().default("http://localhost:5173"),

  DATABASE_URL: z
    .string()
    .url()
    .default(
      "postgresql://finmark:replace-with-a-local-password@localhost:5432/finmark",
    ),

  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),

  SESSION_COOKIE_NAME: z
    .string()
    .min(1)
    .max(64)
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "Session cookie name may contain only letters, numbers, underscores, and hyphens",
    )
    .default("finmark_session"),

  SESSION_COOKIE_SECURE: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export function parseEnvironment(input: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(input);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const field = issue.path.join(".") || "environment";
        return `${field}: ${issue.message}`;
      })
      .join("; ");

    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const environment = {
    ...result.data,

    SESSION_COOKIE_SECURE:
      result.data.SESSION_COOKIE_SECURE ??
      result.data.NODE_ENV === "production",
  };

  if (
    environment.NODE_ENV === "production" &&
    !environment.SESSION_COOKIE_SECURE
  ) {
    throw new Error(
      "Invalid environment configuration: SESSION_COOKIE_SECURE must be true in production",
    );
  }

  return environment;
}

export const env = parseEnvironment(process.env);

export type Environment = typeof env;
