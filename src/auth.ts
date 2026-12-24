import type { MiddlewareHandler } from "@hono/hono";
import { ApiError } from "./errors.ts";
import { readEnv } from "./runtime.ts";

const PUBLIC_PATHS = new Set(["/health", "/v1/health", "/openapi.json"]);

/**
 * Constant-time string comparison over UTF-8 bytes to prevent timing side-channels.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);

  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export interface AuthMiddlewareOptions {
  /** Override secret for testing. When omitted, reads RAPIDAPI_PROXY_SECRET from env. */
  secret?: string;
  /** Suppress startup dev-mode warning in tests. */
  silent?: boolean;
}

export function createRapidApiAuthMiddleware(
  options: AuthMiddlewareOptions = {},
): MiddlewareHandler {
  const hasExplicitSecret = options.secret !== undefined;
  const initialSecret = hasExplicitSecret ? options.secret : readEnv("RAPIDAPI_PROXY_SECRET");

  if (!initialSecret && !options.silent) {
    console.warn(
      "[cleanmd-auth] RAPIDAPI_PROXY_SECRET is not configured; running in local development mode without proxy secret enforcement.",
    );
  }

  return async (c, next) => {
    if (PUBLIC_PATHS.has(c.req.path)) {
      return await next();
    }

    const secret = hasExplicitSecret
      ? (options.secret ?? "")
      : (readEnv("RAPIDAPI_PROXY_SECRET", c.env as Record<string, unknown> | undefined) ?? "");

    if (!secret) {
      return await next();
    }

    const provided = c.req.header("x-rapidapi-proxy-secret") ?? "";
    if (!provided || !constantTimeEqual(provided, secret)) {
      throw new ApiError(
        "UNAUTHORIZED",
        401,
        "Missing or invalid X-RapidAPI-Proxy-Secret header.",
      );
    }

    return await next();
  };
}
