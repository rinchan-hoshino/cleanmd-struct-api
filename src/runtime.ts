/**
 * Runtime-agnostic helpers so CleanMD runs cleanly on Deno 2, Deno Deploy,
 * Supabase Edge Functions, and Web Standard / Workers-compatible runtimes.
 */

interface DenoLike {
  env?: {
    get?(key: string): string | undefined;
  };
  resolveDns?(
    query: string,
    recordType: "A" | "AAAA",
  ): Promise<string[]>;
}

interface ProcessLike {
  env?: Record<string, string | undefined>;
}

function getDenoLike(): DenoLike | undefined {
  return (globalThis as { Deno?: DenoLike }).Deno;
}

function getProcessLike(): ProcessLike | undefined {
  return (globalThis as { process?: ProcessLike }).process;
}

/**
 * Read an environment variable from Deno.env, Node process.env, or an optional
 * request-scoped bindings object (e.g. Hono `c.env` on Cloudflare Workers).
 */
export function readEnv(
  key: string,
  bindings?: Record<string, unknown>,
): string | undefined {
  const fromBindings = bindings?.[key];
  if (typeof fromBindings === "string") return fromBindings;

  const fromDeno = getDenoLike()?.env?.get?.(key);
  if (typeof fromDeno === "string") return fromDeno;

  const fromProcess = getProcessLike()?.env?.[key];
  if (typeof fromProcess === "string") return fromProcess;

  return undefined;
}

interface DohAnswer {
  type?: number;
  data?: string;
}

interface DohResponse {
  Answer?: DohAnswer[];
}

/**
 * Resolve A or AAAA records using native Deno.resolveDns when available,
 * falling back to Cloudflare DNS-over-HTTPS (RFC 8484 JSON API) on runtimes
 * without raw DNS socket APIs.
 */
export async function resolveDnsIps(
  hostname: string,
  recordType: "A" | "AAAA",
): Promise<string[]> {
  const nativeResolve = getDenoLike()?.resolveDns;
  if (typeof nativeResolve === "function") {
    return await nativeResolve(hostname, recordType);
  }

  const expectedType = recordType === "A" ? 1 : 28;
  const endpoint =
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${recordType}`;
  const res = await fetch(endpoint, {
    headers: { Accept: "application/dns-json" },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`DoH query failed with HTTP ${res.status}`);
  }
  const json = await res.json() as DohResponse;
  return (json.Answer ?? [])
    .filter((ans) => ans.type === expectedType && typeof ans.data === "string")
    .map((ans) => ans.data as string);
}
