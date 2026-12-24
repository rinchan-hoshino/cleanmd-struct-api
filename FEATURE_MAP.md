# CleanMD & Struct API — Feature Map

| Module | File | Responsibility |
| :--- | :--- | :--- |
| **Entrypoint** | `main.ts` | Deno 2 / Deno Deploy HTTP entrypoint (`Deno.serve` + default `fetch` export). |
| **Supabase Adapter** | `supabase/functions/cleanmd/index.ts`, `supabase/config.toml` | Thin Supabase Edge Functions entrypoint (`verify_jwt = false`) stripping `/cleanmd` prefix. |
| **Runtime Helpers** | `src/runtime.ts` | Runtime-agnostic env reader (`Deno.env`, `process.env`, request bindings) & DNS resolver (`Deno.resolveDns` + DoH fallback). |
| **HTTP Router & Endpoints** | `src/app.ts` | Hono app wiring `/health`, `/v1/health`, `/openapi.json`, `GET\|POST /v1/extract`, `POST /v1/html`, `POST /v1/batch`, `POST /mcp`, and unified error serialization. |
| **Proxy Auth** | `src/auth.ts` | Constant-time `X-RapidAPI-Proxy-Secret` verification (exempts `/health`, `/v1/health`, and `/openapi.json`; local dev fallback with startup log when unset). |
| **SSRF Guard** | `src/ssrf.ts` | Enforces `http:`/`https:`, blocks `localhost`, loopback, RFC1918, link-local, cloud metadata, IPv6 ULA/link-local/mapped, and resolves DNS (`A`/`AAAA`) to block DNS rebinding. |
| **Safe Fetcher** | `src/fetcher.ts` | Manual redirect loop (max 5 hops with per-hop SSRF re-check), 10s timeout, 5 MB streaming body cap, and honest `UPSTREAM_BLOCKED` reporting for 403/429/CAPTCHA. |
| **Deterministic Extractor** | `src/extractor.ts` | `linkedom` + `@mozilla/readability` + `turndown` GFM + language-preserving fenced code blocks + JSON-LD, OpenGraph, `tables[][][]`, headings TOC, links, token estimator, and semantic `max_tokens` truncation. |
| **MCP Endpoint** | `src/mcp.ts` | Streamable HTTP JSON-RPC 2.0 handler (`initialize`, `ping`, `tools/list`, `tools/call`) exposing `extract_url_to_markdown` and `extract_html_to_markdown`. |
| **OpenAPI Spec** | `src/openapi.ts` | Complete OpenAPI 3.1.0 schema ready for RapidAPI Studio import. |
| **Error Model** | `src/errors.ts` | Typed `ApiError` and machine-readable error codes (`SSRF_BLOCKED`, `UPSTREAM_BLOCKED`, `RESPONSE_TOO_LARGE`, etc.). |
| **Tests** | `tests/unit_and_integration_test.ts`, `tests/e2e_real_web_test.ts` | Local real-HTTP integration suite (all security & extraction cases) and live public-web E2E verification. |
