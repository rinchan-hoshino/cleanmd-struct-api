import { createApp } from "../../../src/app.ts";

const FUNCTION_PREFIX = "/cleanmd";
const app = createApp();

/**
 * Supabase Edge Functions routes requests under `/<function-name>/*`.
 * Strip the leading `/cleanmd` prefix so all CleanMD routes (`/health`,
 * `/v1/health`, `/v1/extract`, `/v1/html`, `/v1/batch`, `/mcp`) match identically.
 */
function stripFunctionPrefix(req: Request): Request {
  const url = new URL(req.url);
  if (url.pathname === FUNCTION_PREFIX) {
    url.pathname = "/health";
    return new Request(url, req);
  }
  if (url.pathname.startsWith(`${FUNCTION_PREFIX}/`)) {
    url.pathname = url.pathname.slice(FUNCTION_PREFIX.length);
    return new Request(url, req);
  }
  return req;
}

export default {
  fetch: (req: Request) => app.fetch(stripFunctionPrefix(req)),
};

if (import.meta.main) {
  Deno.serve((req: Request) => app.fetch(stripFunctionPrefix(req)));
}
