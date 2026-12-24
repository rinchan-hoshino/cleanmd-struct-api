export const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "CleanMD & Struct API",
    version: "1.0.0",
    description:
      "Deterministic URL/HTML to Clean GFM Markdown + Full Structured Metadata (JSON-LD, OpenGraph, Tables, Headings TOC, Links) API & MCP. Flat 1 Request = 1 Call with zero 5x JSON multipliers.\n\n## Flat Pricing (RapidAPI Hub)\n- **Basic (Free)**: $0/mo — 300 req/mo (commercial evaluation allowed, no credit card, hard cap)\n- **Pro**: $9/mo — 10,000 req/mo ($0.90/1k, overage $0.001/req)\n- **Ultra**: $29/mo — 50,000 req/mo ($0.58/1k, overage $0.0006/req)\n- **Mega**: $79/mo — 200,000 req/mo ($0.395/1k, overage $0.0004/req)\n\n## Why 1 Request = 1 Call Matters\nEvery call returns clean GFM Markdown **plus** JSON-LD, OpenGraph, parsed tables, headings TOC, links, and token estimates in a single billed request — no 5x JSON extraction multiplier (vs. Firecrawl $19/mo) and no non-commercial free-tier restriction (vs. Jina Free).",
    license: {
      name: "MIT",
      url: "https://opensource.org/licenses/MIT",
    },
  },
  servers: [
    {
      url: "/",
      description: "Current server",
    },
  ],
  components: {
    securitySchemes: {
      RapidApiProxySecret: {
        type: "apiKey",
        in: "header",
        name: "X-RapidAPI-Proxy-Secret",
        description: "Shared proxy secret injected automatically by RapidAPI.",
      },
    },
    schemas: {
      ExtractRequest: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", format: "uri", example: "https://example.com" },
          mode: { type: "string", enum: ["article", "full"], default: "article" },
          max_tokens: { type: "integer", minimum: 1, example: 2000 },
          include_tables: { type: "boolean", default: true },
          include_links: { type: "boolean", default: true },
          include_jsonld: { type: "boolean", default: true },
        },
      },
      HtmlExtractRequest: {
        type: "object",
        required: ["html"],
        properties: {
          html: {
            type: "string",
            example: "<html><body><article><h1>Hello</h1><p>World</p></article></body></html>",
          },
          base_url: { type: "string", format: "uri", example: "https://example.com/post" },
          mode: { type: "string", enum: ["article", "full"], default: "article" },
          max_tokens: { type: "integer", minimum: 1 },
          include_tables: { type: "boolean", default: true },
          include_links: { type: "boolean", default: true },
          include_jsonld: { type: "boolean", default: true },
        },
      },
      BatchExtractRequest: {
        type: "object",
        required: ["urls"],
        properties: {
          urls: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            items: { type: "string", format: "uri" },
            example: ["https://example.com"],
          },
          mode: { type: "string", enum: ["article", "full"], default: "article" },
          max_tokens: { type: "integer", minimum: 1 },
          include_tables: { type: "boolean", default: true },
          include_links: { type: "boolean", default: true },
          include_jsonld: { type: "boolean", default: true },
        },
      },
      ExtractResponse: {
        type: "object",
        properties: {
          title: { type: ["string", "null"] },
          byline: { type: ["string", "null"] },
          published_time: { type: ["string", "null"] },
          canonical_url: { type: ["string", "null"] },
          lang: { type: ["string", "null"] },
          markdown: { type: "string" },
          token_estimate: { type: "integer" },
          truncated: { type: "boolean" },
          structured: {
            type: "object",
            properties: {
              json_ld: { type: "array", items: {} },
              opengraph: { type: "object", additionalProperties: { type: "string" } },
              tables: {
                type: "array",
                items: {
                  type: "array",
                  items: { type: "array", items: { type: "string" } },
                },
              },
              headings: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    level: { type: "integer" },
                    text: { type: "string" },
                    id: { type: "string" },
                  },
                  required: ["level", "text"],
                },
              },
              links: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    href: { type: "string" },
                  },
                  required: ["text", "href"],
                },
              },
            },
            required: ["json_ld", "opengraph", "tables", "headings", "links"],
          },
          fetch_ms: { type: "integer" },
        },
        required: [
          "title",
          "byline",
          "published_time",
          "canonical_url",
          "lang",
          "markdown",
          "token_estimate",
          "truncated",
          "structured",
          "fetch_ms",
        ],
      },
      BatchExtractResponse: {
        type: "object",
        properties: {
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                url: { type: "string" },
                ok: { type: "boolean" },
                data: { $ref: "#/components/schemas/ExtractResponse" },
                error: { $ref: "#/components/schemas/ErrorDetail" },
              },
              required: ["url", "ok"],
            },
          },
          total: { type: "integer" },
          succeeded: { type: "integer" },
          failed: { type: "integer" },
        },
        required: ["results", "total", "succeeded", "failed"],
      },
      ErrorDetail: {
        type: "object",
        properties: {
          code: { type: "string" },
          message: { type: "string" },
          details: { type: "object", additionalProperties: true },
        },
        required: ["code", "message"],
      },
      ErrorResponse: {
        type: "object",
        properties: {
          error: { $ref: "#/components/schemas/ErrorDetail" },
        },
        required: ["error"],
      },
    },
  },
  paths: {
    "/health": {
      get: {
        summary: "Health check",
        operationId: "getHealth",
        responses: {
          "200": {
            description: "Service is healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "ok" },
                    version: { type: "string", example: "1.0.0" },
                    engine: { type: "string", example: "cleanmd-v1" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/health": {
      get: {
        summary: "Versioned health check",
        operationId: "getV1Health",
        responses: {
          "200": {
            description: "Service is healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "ok" },
                    version: { type: "string", example: "1.0.0" },
                    engine: { type: "string", example: "cleanmd-v1" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/openapi.json": {
      get: {
        summary: "OpenAPI 3.1 specification",
        operationId: "getOpenApi",
        responses: {
          "200": {
            description: "OpenAPI JSON document",
          },
        },
      },
    },
    "/v1/extract": {
      get: {
        summary: "Extract URL to Clean Markdown + Structured JSON (GET)",
        operationId: "extractUrlGet",
        security: [{ RapidApiProxySecret: [] }],
        parameters: [
          { name: "url", in: "query", required: true, schema: { type: "string", format: "uri" } },
          {
            name: "mode",
            in: "query",
            schema: { type: "string", enum: ["article", "full"], default: "article" },
          },
          { name: "max_tokens", in: "query", schema: { type: "integer", minimum: 1 } },
          { name: "include_tables", in: "query", schema: { type: "boolean", default: true } },
          { name: "include_links", in: "query", schema: { type: "boolean", default: true } },
          { name: "include_jsonld", in: "query", schema: { type: "boolean", default: true } },
        ],
        responses: {
          "200": {
            description: "Extracted markdown and structured metadata",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExtractResponse" },
              },
            },
          },
          "400": {
            description: "Invalid input",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "403": {
            description: "Blocked by SSRF protection",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "413": {
            description: "Upstream response exceeded 5 MB limit",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "502": {
            description: "Upstream error or blocked by anti-bot/CAPTCHA",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
        },
      },
      post: {
        summary: "Extract URL to Clean Markdown + Structured JSON (POST)",
        operationId: "extractUrlPost",
        security: [{ RapidApiProxySecret: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ExtractRequest" },
            },
          },
        },
        responses: {
          "200": {
            description: "Extracted markdown and structured metadata",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExtractResponse" },
              },
            },
          },
          "400": {
            description: "Invalid input",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "403": {
            description: "Blocked by SSRF protection",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "502": {
            description: "Upstream error or UPSTREAM_BLOCKED",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
        },
      },
    },
    "/v1/html": {
      post: {
        summary: "Convert raw HTML to Clean Markdown + Structured JSON",
        operationId: "extractHtmlPost",
        security: [{ RapidApiProxySecret: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/HtmlExtractRequest" },
            },
          },
        },
        responses: {
          "200": {
            description: "Extracted markdown and structured metadata",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExtractResponse" },
              },
            },
          },
          "400": {
            description: "Invalid input",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
          "413": {
            description: "HTML payload exceeded 5 MB limit",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
        },
      },
    },
    "/v1/batch": {
      post: {
        summary: "Batch extract 1 to 5 URLs with per-item failure isolation",
        operationId: "extractBatchPost",
        security: [{ RapidApiProxySecret: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/BatchExtractRequest" },
            },
          },
        },
        responses: {
          "200": {
            description: "Batch extraction results with per-URL status",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BatchExtractResponse" },
              },
            },
          },
          "400": {
            description: "Invalid input",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
          },
        },
      },
    },
    "/mcp": {
      post: {
        summary: "MCP Streamable HTTP JSON-RPC 2.0 endpoint",
        operationId: "mcpJsonRpc",
        security: [{ RapidApiProxySecret: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  jsonrpc: { type: "string", enum: ["2.0"] },
                  id: { type: ["string", "integer", "null"] },
                  method: { type: "string", example: "tools/list" },
                  params: { type: "object" },
                },
                required: ["jsonrpc", "method"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "JSON-RPC 2.0 response",
          },
          "202": {
            description: "Notification accepted",
          },
        },
      },
    },
  },
} as const;
