import { ApiError } from "./errors.ts";
import { assertSafeUrl, type SsrfOptions } from "./ssrf.ts";

export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_TIMEOUT_MS = 10_000; // 10 seconds

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_STATUSES = new Set([403, 429, 451]);

const CHALLENGE_MARKERS = [
  "cf-turnstile",
  "challenges.cloudflare.com",
  "challenge-platform",
  "just a moment...",
  "attention required! | cloudflare",
  "verify you are human",
  "g-recaptcha",
  "h-captcha",
  "px-captcha",
  "datadome",
];

export interface FetchHtmlOptions extends SsrfOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

export interface FetchHtmlResult {
  html: string;
  finalUrl: string;
  status: number;
  contentType: string;
  fetchMs: number;
}

function detectCharset(contentType: string): string {
  const match = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType);
  return match ? match[1].toLowerCase() : "utf-8";
}

function decodeHtmlBytes(bytes: Uint8Array, contentType: string): string {
  const charset = detectCharset(contentType);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function looksLikeBotChallenge(html: string): string | null {
  // Only inspect relatively compact interstitial pages (< 150 KB) to avoid false positives on articles discussing CAPTCHAs
  if (html.length > 150_000) return null;
  const lower = html.toLowerCase();
  const hasTitleChallenge =
    /<title[^>]*>\s*(just a moment\.\.\.|attention required|access denied|robot or human|verify you are human)/i
      .test(html);
  if (hasTitleChallenge) {
    return "Upstream returned an anti-bot or human-verification interstitial page.";
  }
  const matched = CHALLENGE_MARKERS.filter((m) => lower.includes(m));
  if (matched.length >= 2) {
    return `Upstream returned a bot-protection/CAPTCHA challenge (${matched[0]}).`;
  }
  return null;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new ApiError(
        "RESPONSE_TOO_LARGE",
        413,
        `Upstream response Content-Length (${declared} bytes) exceeds the ${maxBytes} byte limit.`,
        { content_length: declared, max_bytes: maxBytes },
      );
    }
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ApiError(
            "RESPONSE_TOO_LARGE",
            413,
            `Upstream response body exceeded the ${maxBytes} byte limit.`,
            { max_bytes: maxBytes },
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function fetchHtmlSafely(
  rawUrl: string,
  options: FetchHtmlOptions = {},
): Promise<FetchHtmlResult> {
  const startMs = performance.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  const deadline = startMs + timeoutMs;

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validated = await assertSafeUrl(currentUrl, options);
    const remainingMs = Math.max(1, Math.floor(deadline - performance.now()));
    if (remainingMs <= 1) {
      throw new ApiError(
        "UPSTREAM_TIMEOUT",
        504,
        `Upstream fetch timed out after ${timeoutMs}ms.`,
      );
    }

    let response: Response;
    try {
      response = await fetch(validated.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(remainingMs),
        headers: {
          "User-Agent":
            "CleanMD-Struct-API/1.0 (+https://github.com/rinchan-hoshino/cleanmd-struct-api)",
          "Accept":
            "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "TimeoutError") {
        throw new ApiError(
          "UPSTREAM_TIMEOUT",
          504,
          `Upstream fetch timed out after ${timeoutMs}ms.`,
        );
      }
      if (err instanceof Error && err.name === "AbortError") {
        throw new ApiError(
          "UPSTREAM_TIMEOUT",
          504,
          `Upstream fetch timed out after ${timeoutMs}ms.`,
        );
      }
      throw new ApiError(
        "UPSTREAM_ERROR",
        502,
        `Failed to fetch upstream URL: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) {
        throw new ApiError(
          "UPSTREAM_ERROR",
          502,
          `Upstream returned redirect status ${response.status} without a Location header.`,
          { upstream_status: response.status },
        );
      }
      if (hop === MAX_REDIRECTS) {
        throw new ApiError(
          "TOO_MANY_REDIRECTS",
          422,
          `Upstream exceeded maximum redirect hops (${MAX_REDIRECTS}).`,
          { max_redirects: MAX_REDIRECTS },
        );
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    if (BLOCKED_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      throw new ApiError(
        "UPSTREAM_BLOCKED",
        502,
        `Upstream blocked the request with HTTP ${response.status}. CleanMD does not bypass anti-bot protections or CAPTCHAs.`,
        { upstream_status: response.status, url: validated.toString() },
      );
    }

    const contentType = response.headers.get("content-type") ?? "text/html; charset=utf-8";

    if (response.status === 503) {
      const snippetBytes = await readBodyWithLimit(response, Math.min(maxBytes, 150_000)).catch(
        () => new Uint8Array(0),
      );
      const snippet = decodeHtmlBytes(snippetBytes, contentType);
      const challengeReason = looksLikeBotChallenge(snippet);
      if (challengeReason) {
        throw new ApiError("UPSTREAM_BLOCKED", 502, challengeReason, {
          upstream_status: 503,
          url: validated.toString(),
        });
      }
      throw new ApiError(
        "UPSTREAM_ERROR",
        502,
        "Upstream returned HTTP 503 Service Unavailable.",
        { upstream_status: 503, url: validated.toString() },
      );
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ApiError(
        "UPSTREAM_ERROR",
        502,
        `Upstream returned HTTP ${response.status}.`,
        { upstream_status: response.status, url: validated.toString() },
      );
    }

    const bytes = await readBodyWithLimit(response, maxBytes);
    const html = decodeHtmlBytes(bytes, contentType);

    const challengeReason = looksLikeBotChallenge(html);
    if (challengeReason) {
      throw new ApiError("UPSTREAM_BLOCKED", 502, challengeReason, {
        upstream_status: response.status,
        url: validated.toString(),
      });
    }

    return {
      html,
      finalUrl: validated.toString(),
      status: response.status,
      contentType,
      fetchMs: Math.round(performance.now() - startMs),
    };
  }

  throw new ApiError(
    "TOO_MANY_REDIRECTS",
    422,
    `Upstream exceeded maximum redirect hops (${MAX_REDIRECTS}).`,
  );
}
