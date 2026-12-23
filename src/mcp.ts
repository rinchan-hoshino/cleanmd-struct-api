import { ApiError } from "./errors.ts";
import { extractFromHtml, type ExtractMode, type ExtractResult } from "./extractor.ts";
import { fetchHtmlSafely, MAX_BODY_BYTES, type FetchHtmlOptions } from "./fetcher.ts";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

const MCP_TOOLS = [
  {
    name: "extract_url_to_markdown",
    description:
      "Fetch a public web page and deterministically convert it to clean GFM Markdown plus full structured metadata (JSON-LD, OpenGraph, HTML tables as string[][][], headings TOC, links). Flat 1 request = 1 call with zero multipliers.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Public http:// or https:// URL to fetch and extract.",
        },
        mode: {
          type: "string",
          enum: ["article", "full"],
          default: "article",
          description:
            "'article' extracts main readable content via Readability; 'full' converts the full document body.",
        },
        max_tokens: {
          type: "integer",
          minimum: 1,
          description:
            "Optional token budget. Truncates cleanly on paragraph/heading boundaries without splitting fenced code blocks.",
        },
        include_tables: { type: "boolean", default: true },
        include_links: { type: "boolean", default: true },
        include_jsonld: { type: "boolean", default: true },
      },
      required: ["url"],
    },
  },
  {
    name: "extract_html_to_markdown",
    description:
      "Convert raw HTML string into clean GFM Markdown plus full structured metadata (JSON-LD, OpenGraph, tables[][][], headings, links) using the exact same deterministic pipeline.",
    inputSchema: {
      type: "object",
      properties: {
        html: {
          type: "string",
          description: "Raw HTML string to clean and convert (max 5 MB).",
        },
        base_url: {
          type: "string",
          description: "Optional base URL used to resolve relative links and images.",
        },
        mode: {
          type: "string",
          enum: ["article", "full"],
          default: "article",
        },
        max_tokens: {
          type: "integer",
          minimum: 1,
        },
        include_tables: { type: "boolean", default: true },
        include_links: { type: "boolean", default: true },
        include_jsonld: { type: "boolean", default: true },
      },
      required: ["html"],
    },
  },
];

function parseMode(val: unknown): ExtractMode {
  if (val === undefined || val === null) return "article";
  if (val === "article" || val === "full") return val;
  throw new ApiError("INVALID_INPUT", 400, "mode must be 'article' or 'full'.");
}

function parseOptionalMaxTokens(val: unknown): number | undefined {
  if (val === undefined || val === null) return undefined;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1) {
    throw new ApiError("INVALID_INPUT", 400, "max_tokens must be a positive integer.");
  }
  return n;
}

function parseBool(val: unknown, fallback: boolean): boolean {
  if (val === undefined || val === null) return fallback;
  if (typeof val === "boolean") return val;
  throw new ApiError("INVALID_INPUT", 400, "Boolean option expected.");
}

export async function handleMcpJsonRpc(
  body: unknown,
  fetchOptions: FetchHtmlOptions = {},
): Promise<{ status: number; payload: JsonRpcResponse | null }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      status: 400,
      payload: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request object." },
      },
    };
  }

  const req = body as JsonRpcRequest;
  const id = req.id !== undefined ? req.id : null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return {
      status: 400,
      payload: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
      },
    };
  }

  // Notifications have no id and expect 202 Accepted with empty body
  if (req.method === "notifications/initialized") {
    return { status: 202, payload: null };
  }

  if (req.method === "initialize") {
    return {
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "cleanmd-struct-api",
            version: "1.0.0",
          },
        },
      },
    };
  }

  if (req.method === "ping") {
    return {
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {},
      },
    };
  }

  if (req.method === "tools/list") {
    return {
      status: 200,
      payload: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      },
    };
  }

  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const toolName = params.name;
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    if (typeof toolName !== "string") {
      return {
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing tool name in tools/call params." },
        },
      };
    }

    try {
      let result: ExtractResult;
      if (toolName === "extract_url_to_markdown") {
        if (typeof args.url !== "string" || !args.url.trim()) {
          throw new ApiError("INVALID_INPUT", 400, "Argument 'url' must be a non-empty string.");
        }
        const fetched = await fetchHtmlSafely(args.url.trim(), fetchOptions);
        result = extractFromHtml(
          fetched.html,
          {
            baseUrl: fetched.finalUrl,
            mode: parseMode(args.mode),
            maxTokens: parseOptionalMaxTokens(args.max_tokens),
            includeTables: parseBool(args.include_tables, true),
            includeLinks: parseBool(args.include_links, true),
            includeJsonLd: parseBool(args.include_jsonld, true),
          },
          fetched.fetchMs,
        );
      } else if (toolName === "extract_html_to_markdown") {
        if (typeof args.html !== "string" || !args.html.trim()) {
          throw new ApiError("INVALID_INPUT", 400, "Argument 'html' must be a non-empty string.");
        }
        if (new TextEncoder().encode(args.html).byteLength > MAX_BODY_BYTES) {
          throw new ApiError(
            "RESPONSE_TOO_LARGE",
            413,
            `HTML input exceeds the ${MAX_BODY_BYTES} byte limit.`,
          );
        }
        result = extractFromHtml(
          args.html,
          {
            baseUrl: typeof args.base_url === "string" ? args.base_url.trim() : undefined,
            mode: parseMode(args.mode),
            maxTokens: parseOptionalMaxTokens(args.max_tokens),
            includeTables: parseBool(args.include_tables, true),
            includeLinks: parseBool(args.include_links, true),
            includeJsonLd: parseBool(args.include_jsonld, true),
          },
          0,
        );
      } else {
        return {
          status: 200,
          payload: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          },
        };
      }

      return {
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(result),
              },
            ],
            structuredContent: result,
            isError: false,
          },
        },
      };
    } catch (err) {
      const apiErr = err instanceof ApiError
        ? err
        : new ApiError("INTERNAL_ERROR", 500, err instanceof Error ? err.message : String(err));
      return {
        status: 200,
        payload: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(apiErr.toJSON()),
              },
            ],
            isError: true,
          },
        },
      };
    }
  }

  return {
    status: 200,
    payload: {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    },
  };
}
