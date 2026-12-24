import { Hono } from "@hono/hono";
import type { ContentfulStatusCode } from "@hono/hono/utils/http-status";
import { createRapidApiAuthMiddleware, type AuthMiddlewareOptions } from "./auth.ts";
import { ApiError } from "./errors.ts";
import { extractFromHtml, type ExtractMode, type ExtractOptions } from "./extractor.ts";
import { fetchHtmlSafely, MAX_BODY_BYTES, type FetchHtmlOptions } from "./fetcher.ts";
import { handleMcpJsonRpc } from "./mcp.ts";
import { OPENAPI_SPEC } from "./openapi.ts";

export const SERVICE_VERSION = "1.0.0";
export const ENGINE_ID = "cleanmd-v1";
const BATCH_MAX_URLS = 5;
const BATCH_CONCURRENCY = 3;

export interface CreateAppOptions {
  auth?: AuthMiddlewareOptions;
  fetch?: FetchHtmlOptions;
}

function parseBoolParam(raw: unknown, fallback: boolean, name: string): boolean {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  throw new ApiError("INVALID_INPUT", 400, `Parameter '${name}' must be a boolean.`);
}

function parseModeParam(raw: unknown): ExtractMode {
  if (raw === undefined || raw === null || raw === "") return "article";
  if (raw === "article" || raw === "full") return raw;
  throw new ApiError("INVALID_INPUT", 400, "Parameter 'mode' must be 'article' or 'full'.");
}

function parseMaxTokensParam(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new ApiError("INVALID_INPUT", 400, "Parameter 'max_tokens' must be a positive integer.");
  }
  return n;
}

function parseExtractOptions(src: Record<string, unknown>): Omit<ExtractOptions, "baseUrl"> {
  return {
    mode: parseModeParam(src.mode),
    maxTokens: parseMaxTokensParam(src.max_tokens),
    includeTables: parseBoolParam(src.include_tables, true, "include_tables"),
    includeLinks: parseBoolParam(src.include_links, true, "include_links"),
    includeJsonLd: parseBoolParam(src.include_jsonld, true, "include_jsonld"),
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function loop() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx]);
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => loop());
  await Promise.all(runners);
  return results;
}

export function createApp(options: CreateAppOptions = {}): Hono {
  const app = new Hono();
  const fetchOptions = options.fetch ?? {};

  app.use("*", createRapidApiAuthMiddleware(options.auth));

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json(err.toJSON(), err.status as ContentfulStatusCode);
    }
    const unexpected = new ApiError(
      "INTERNAL_ERROR",
      500,
      err instanceof Error ? err.message : "Internal server error",
    );
    return c.json(unexpected.toJSON(), 500);
  });

  const healthHandler = () => ({
    status: "ok",
    version: SERVICE_VERSION,
    engine: ENGINE_ID,
  });

  app.get("/health", (c) => c.json(healthHandler()));
  app.get("/v1/health", (c) => c.json(healthHandler()));

  app.get("/openapi.json", (c) => {
    return c.json(OPENAPI_SPEC);
  });

  app.get("/v1/extract", async (c) => {
    const query = c.req.query();
    const url = query.url?.trim();
    if (!url) {
      throw new ApiError("INVALID_INPUT", 400, "Query parameter 'url' is required.");
    }
    const extractOpts = parseExtractOptions(query);
    const fetched = await fetchHtmlSafely(url, fetchOptions);
    const result = extractFromHtml(
      fetched.html,
      { ...extractOpts, baseUrl: fetched.finalUrl },
      fetched.fetchMs,
    );
    return c.json(result);
  });

  app.post("/v1/extract", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be valid JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be a JSON object.");
    }
    if (typeof body.url !== "string" || !body.url.trim()) {
      throw new ApiError("INVALID_INPUT", 400, "Field 'url' must be a non-empty string.");
    }
    const extractOpts = parseExtractOptions(body);
    const fetched = await fetchHtmlSafely(body.url.trim(), fetchOptions);
    const result = extractFromHtml(
      fetched.html,
      { ...extractOpts, baseUrl: fetched.finalUrl },
      fetched.fetchMs,
    );
    return c.json(result);
  });

  app.post("/v1/html", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be valid JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be a JSON object.");
    }
    if (typeof body.html !== "string" || !body.html.trim()) {
      throw new ApiError("INVALID_INPUT", 400, "Field 'html' must be a non-empty string.");
    }
    const byteLength = new TextEncoder().encode(body.html).byteLength;
    if (byteLength > MAX_BODY_BYTES) {
      throw new ApiError(
        "RESPONSE_TOO_LARGE",
        413,
        `HTML payload (${byteLength} bytes) exceeds the ${MAX_BODY_BYTES} byte limit.`,
      );
    }

    let baseUrl: string | undefined;
    if (body.base_url !== undefined && body.base_url !== null && body.base_url !== "") {
      if (typeof body.base_url !== "string") {
        throw new ApiError("INVALID_INPUT", 400, "Field 'base_url' must be a string.");
      }
      try {
        const parsed = new URL(body.base_url.trim());
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("bad scheme");
        }
        baseUrl = parsed.toString();
      } catch {
        throw new ApiError(
          "INVALID_INPUT",
          400,
          "Field 'base_url' must be a valid http:// or https:// URL.",
        );
      }
    }

    const extractOpts = parseExtractOptions(body);
    const result = extractFromHtml(body.html, { ...extractOpts, baseUrl }, 0);
    return c.json(result);
  });

  app.post("/v1/batch", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be valid JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError("INVALID_INPUT", 400, "Request body must be a JSON object.");
    }
    if (!Array.isArray(body.urls) || body.urls.length < 1 || body.urls.length > BATCH_MAX_URLS) {
      throw new ApiError(
        "INVALID_INPUT",
        400,
        `Field 'urls' must be an array containing 1 to ${BATCH_MAX_URLS} URLs.`,
      );
    }

    const urls = body.urls.map((u, i) => {
      if (typeof u !== "string" || !u.trim()) {
        throw new ApiError("INVALID_INPUT", 400, `urls[${i}] must be a non-empty string.`);
      }
      return u.trim();
    });

    const extractOpts = parseExtractOptions(body);

    const results = await runWithConcurrency(urls, BATCH_CONCURRENCY, async (url) => {
      try {
        const fetched = await fetchHtmlSafely(url, fetchOptions);
        const data = extractFromHtml(
          fetched.html,
          { ...extractOpts, baseUrl: fetched.finalUrl },
          fetched.fetchMs,
        );
        return { url, ok: true as const, data };
      } catch (err) {
        const apiErr = err instanceof ApiError
          ? err
          : new ApiError("INTERNAL_ERROR", 500, err instanceof Error ? err.message : String(err));
        return {
          url,
          ok: false as const,
          error: {
            code: apiErr.code,
            message: apiErr.message,
            status: apiErr.status,
            ...(apiErr.details ? { details: apiErr.details } : {}),
          },
        };
      }
    });

    const succeeded = results.filter((r) => r.ok).length;
    return c.json({
      results,
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
    });
  });

  app.post("/mcp", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error: invalid JSON." },
        },
        400,
      );
    }

    const { status, payload } = await handleMcpJsonRpc(body, fetchOptions);
    if (payload === null) {
      return c.body(null, status as ContentfulStatusCode);
    }
    return c.json(payload, status as ContentfulStatusCode);
  });

  return app;
}
