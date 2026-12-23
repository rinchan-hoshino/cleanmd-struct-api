# CleanMD & Struct API

**Zero-Multiplier URL/HTML to Clean GFM Markdown + Full Structured Metadata API & MCP — Flat `1 Request = 1 Call`, Built for AI Agents & RAG.**

Stop paying **5x credit multipliers** just to get JSON metadata alongside Markdown, or getting surprise bills from per-token pricing. CleanMD runs a 100% deterministic DOM extraction engine (`linkedom` + `@mozilla/readability` + `turndown-plugin-gfm`) on Deno 2 with sub-second latency and zero LLM overhead.

## Why CleanMD?

- **Flat `1 Request = 1 Call`**: Every `/v1/extract` or `/v1/html` call returns **everything** in one response — clean GFM Markdown, `JSON-LD`, `OpenGraph / Twitter Meta`, parsed HTML `tables[][][]`, `headings` TOC, `links`, and `token_estimate`. No 5x JSON multiplier.
- **LLM-Safe Semantic Truncation**: Pass `max_tokens` to cap output size at paragraph/heading boundaries without ever cutting a fenced code block in half.
- **Native MCP Endpoint (`/mcp`)**: Standard Streamable HTTP JSON-RPC 2.0 server exposing `extract_url_to_markdown` and `extract_html_to_markdown` for Claude, Cursor, LangGraph, and OpenAI Agents.
- **Hard Security by Default**: Strict SSRF protection (loopback, RFC1918, IPv6 ULA/link-local, cloud metadata, per-hop redirect validation, DNS rebinding check), 5 MB streaming body cap, 10s upstream timeout, and honest `UPSTREAM_BLOCKED` error reporting (zero anti-bot/CAPTCHA bypass).

## Endpoints

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/health` | `GET` | Service status, version, and engine ID |
| `/openapi.json` | `GET` | Complete OpenAPI 3.1.0 specification (RapidAPI Studio ready) |
| `/v1/extract` | `GET`, `POST` | Fetch a public URL and return Clean GFM Markdown + full structured JSON |
| `/v1/html` | `POST` | Run the exact same extraction pipeline on raw HTML (`html` + optional `base_url`) |
| `/v1/batch` | `POST` | Extract 1–5 URLs with controlled concurrency and per-URL error isolation |
| `/mcp` | `POST` | MCP Streamable HTTP JSON-RPC 2.0 endpoint |

## Quickstart

### 1. cURL

```bash
curl -s -X POST "http://localhost:8000/v1/extract" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://example.com",
    "mode": "article",
    "max_tokens": 2000
  }' | jq .
```

### 2. Python

```python
import requests

resp = requests.post(
    "http://localhost:8000/v1/extract",
    json={"url": "https://en.wikipedia.org/wiki/Markdown", "max_tokens": 1500},
    timeout=15,
)
resp.raise_for_status()
data = resp.json()
print(data["title"], data["token_estimate"], len(data["structured"]["tables"]))
print(data["markdown"][:500])
```

### 3. JavaScript / TypeScript

```ts
const res = await fetch("http://localhost:8000/v1/html", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    html: "<html><body><article><h1>Hello</h1><p>CleanMD</p></article></body></html>",
    base_url: "https://example.com",
  }),
});
const data = await res.json();
console.log(data.markdown, data.structured);
```

### 4. MCP (Streamable HTTP JSON-RPC 2.0)

```bash
curl -s -X POST "http://localhost:8000/mcp" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "extract_url_to_markdown",
      "arguments": { "url": "https://example.com" }
    }
  }' | jq .
```

## Authentication (RapidAPI Proxy)

Set `RAPIDAPI_PROXY_SECRET` in production. When set, every route except `/health` and `/openapi.json` requires a matching `X-RapidAPI-Proxy-Secret` header verified with constant-time comparison. When unset, the server runs in local development mode and logs a startup notice.

## Local Development & Testing

```bash
deno task dev        # Run locally on :8000
deno task check      # Type-check all source and test files
deno task test       # Unit & local HTTP server integration suite
deno task test:e2e   # Live public-web E2E extraction tests
```

## License

MIT
