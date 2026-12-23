import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { createApp } from "../src/app.ts";
import { isBlockedIPv4, isBlockedIPv6 } from "../src/ssrf.ts";
import { estimateTokens, truncateMarkdownSemantically } from "../src/extractor.ts";

const RICH_ARTICLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Zero-Multiplier Markdown Extraction Guide</title>
  <link rel="canonical" href="https://docs.example.test/guides/cleanmd" />
  <meta property="og:title" content="Zero-Multiplier Markdown Extraction Guide" />
  <meta property="og:description" content="Deterministic HTML to Markdown and structured JSON extraction." />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="author" content="Rin Hoshino" />
  <meta property="article:published_time" content="2026-12-23T08:00:00Z" />
  <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      "headline": "Zero-Multiplier Markdown Extraction Guide",
      "datePublished": "2026-12-23T08:00:00Z",
      "author": { "@type": "Person", "name": "Rin Hoshino" }
    }
  </script>
</head>
<body>
  <nav><a href="/home">Home</a><a href="/pricing">Pricing</a></nav>
  <main>
    <article>
      <h1 id="intro">Zero-Multiplier Markdown Extraction Guide</h1>
      <p>CleanMD turns any public web page into clean GitHub Flavored Markdown and structured metadata in a single flat request. Unlike credit-multiplier scrapers, you never pay 5x just to extract tables or JSON-LD.</p>
      <p>This second paragraph adds realistic article body length so Readability recognizes the main content cleanly and strips navigation chrome automatically.</p>

      <h2 id="pricing-comparison">Pricing Comparison</h2>
      <p>Below is a structured comparison table of flat versus multiplier pricing models for AI agent pipelines.</p>
      <table>
        <thead>
          <tr><th>Provider</th><th>Monthly Price</th><th>JSON Multiplier</th></tr>
        </thead>
        <tbody>
          <tr><td>CleanMD Pro</td><td>$9/mo</td><td>1x (Flat)</td></tr>
          <tr><td>Firecrawl Hobby</td><td>$19/mo</td><td>5x</td></tr>
        </tbody>
      </table>

      <h2 id="code-example">TypeScript Quickstart</h2>
      <p>Call the API using standard fetch with zero SDK dependencies:</p>
      <pre><code class="language-typescript">const res = await fetch("https://api.example.test/v1/extract", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ url: "https://example.com" }),
});
const data = await res.json();
console.log(data.markdown);</code></pre>

      <h2 id="references">Further Reading</h2>
      <p>Read the <a href="/docs/openapi">OpenAPI 3.1 Spec</a> or visit <a href="https://deno.com">Deno</a> for runtime details.</p>
    </article>
  </main>
  <footer>Copyright 2026</footer>
</body>
</html>`;

/** Starts a real local HTTP test server on an ephemeral 127.0.0.1 port. */
function startFixtureServer() {
  const controller = new AbortController();
  let port = 0;

  const server = Deno.serve(
    {
      hostname: "127.0.0.1",
      port: 0,
      signal: controller.signal,
      onListen: (addr) => {
        port = addr.port;
      },
    },
    (req) => {
      const url = new URL(req.url);

      if (url.pathname === "/article") {
        return new Response(RICH_ARTICLE_HTML, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (url.pathname === "/redirect-ok") {
        return new Response(null, {
          status: 302,
          headers: { Location: "/article" },
        });
      }

      if (url.pathname === "/redirect-ssrf-metadata") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data/" },
        });
      }

      if (url.pathname === "/redirect-ssrf-private") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://10.0.0.1/internal" },
        });
      }

      if (url.pathname === "/redirect-ssrf-loopback-other-port") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1:9/forbidden" },
        });
      }

      if (url.pathname === "/blocked-403") {
        return new Response("Access Denied", { status: 403 });
      }

      if (url.pathname === "/blocked-429") {
        return new Response("Too Many Requests", { status: 429 });
      }

      if (url.pathname === "/captcha-200") {
        return new Response(
          "<html><head><title>Just a moment...</title></head><body><div class='cf-turnstile'>Verify you are human</div></body></html>",
          { status: 200, headers: { "Content-Type": "text/html" } },
        );
      }

      if (url.pathname === "/huge-stream") {
        // Stream 6 MB without Content-Length to test streaming body cap
        const chunk = new Uint8Array(256 * 1024).fill(65); // 256 KB of 'A'
        let sent = 0;
        const stream = new ReadableStream({
          pull(ctrl) {
            if (sent >= 24) {
              ctrl.close();
              return;
            }
            sent++;
            ctrl.enqueue(chunk);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }

      return new Response("Not Found", { status: 404 });
    },
  );

  return {
    get baseUrl() {
      return `http://127.0.0.1:${port}`;
    },
    get host() {
      return `127.0.0.1:${port}`;
    },
    async close() {
      controller.abort();
      await server.finished;
    },
  };
}

Deno.test("SSRF IP classifiers block loopback, RFC1918, link-local, metadata, IPv6 private/mapped", () => {
  // Blocked IPv4
  assert(isBlockedIPv4("127.0.0.1"));
  assert(isBlockedIPv4("127.255.255.254"));
  assert(isBlockedIPv4("10.0.0.1"));
  assert(isBlockedIPv4("172.16.0.1"));
  assert(isBlockedIPv4("172.31.255.255"));
  assert(isBlockedIPv4("192.168.1.1"));
  assert(isBlockedIPv4("169.254.169.254"));
  assert(isBlockedIPv4("0.0.0.0"));
  assert(isBlockedIPv4("100.64.0.1"));

  // Public IPv4 allowed
  assert(!isBlockedIPv4("93.184.216.34"));
  assert(!isBlockedIPv4("1.1.1.1"));
  assert(!isBlockedIPv4("172.32.0.1"));

  // Blocked IPv6
  assert(isBlockedIPv6("::1"));
  assert(isBlockedIPv6("::"));
  assert(isBlockedIPv6("fc00::1"));
  assert(isBlockedIPv6("fd12:3456::1"));
  assert(isBlockedIPv6("fe80::1"));
  assert(isBlockedIPv6("::ffff:127.0.0.1"));
  assert(isBlockedIPv6("::ffff:169.254.169.254"));

  // Public IPv6 allowed
  assert(!isBlockedIPv6("2606:2800:220:1:248:1893:25c8:1946"));
});

Deno.test("Semantic max_tokens truncation preserves fenced code block integrity", () => {
  const md = [
    "# Title",
    "Short intro paragraph explaining the API clearly.",
    "```typescript\n" +
      "function compute(a: number, b: number): number {\n" +
      "  const sum = a + b;\n" +
      "  return sum * 2;\n" +
      "}\n" +
      "```",
    "Final paragraph that should be dropped when budget is tight.",
  ].join("\n\n");

  const trunc = truncateMarkdownSemantically(md, 25);
  assertEquals(trunc.truncated, true);
  assert(trunc.token_estimate <= 25);
  // Count ``` occurrences: must always be even (never an unclosed fence)
  const fenceCount = (trunc.markdown.match(/```/g) ?? []).length;
  assertEquals(fenceCount % 2, 0);
  assert(estimateTokens(trunc.markdown) <= 25);
});

Deno.test("Full integration suite against real local HTTP server", async (t) => {
  const fixture = startFixtureServer();
  const allowedTestOrigins = new Set([fixture.host]);

  const app = createApp({
    auth: { silent: true },
    fetch: { allowedTestOrigins },
  });

  // Production-strict app with zero test origin overrides for direct SSRF checks
  const strictApp = createApp({ auth: { silent: true } });

  try {
    await t.step("GET /health and GET /openapi.json", async () => {
      const hRes = await app.request("/health");
      assertEquals(hRes.status, 200);
      const hBody = await hRes.json();
      assertEquals(hBody.status, "ok");
      assertEquals(hBody.engine, "cleanmd-v1");

      const oRes = await app.request("/openapi.json");
      assertEquals(oRes.status, 200);
      const oBody = await oRes.json();
      assertEquals(oBody.openapi, "3.1.0");
      assert(oBody.paths["/v1/extract"]);
      assert(oBody.paths["/v1/html"]);
      assert(oBody.paths["/v1/batch"]);
      assert(oBody.paths["/mcp"]);
    });

    await t.step("POST /v1/extract extracts GFM tables, fenced code with language, JSON-LD, OpenGraph, TOC, links", async () => {
      const res = await app.request("/v1/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: `${fixture.baseUrl}/article` }),
      });
      assertEquals(res.status, 200);
      const data = await res.json();

      assertEquals(data.title, "Zero-Multiplier Markdown Extraction Guide");
      assertEquals(data.lang, "en");
      assertEquals(data.published_time, "2026-12-23T08:00:00Z");
      assertEquals(data.canonical_url, "https://docs.example.test/guides/cleanmd");
      assertEquals(data.truncated, false);
      assert(data.token_estimate > 20);
      assert(typeof data.fetch_ms === "number" && data.fetch_ms >= 0);

      // GFM table preserved in markdown
      assertStringIncludes(data.markdown, "| Provider | Monthly Price | JSON Multiplier |");
      assertStringIncludes(data.markdown, "| CleanMD Pro | $9/mo | 1x (Flat) |");

      // Fenced code block with language identifier preserved
      assertStringIncludes(data.markdown, "```typescript\n");
      assertStringIncludes(data.markdown, "console.log(data.markdown);");

      // Structured JSON-LD, OpenGraph, tables[][][], headings, links
      assertEquals(data.structured.json_ld.length, 1);
      assertEquals(data.structured.json_ld[0]["@type"], "TechArticle");
      assertEquals(data.structured.opengraph["og:title"], "Zero-Multiplier Markdown Extraction Guide");
      assertEquals(data.structured.opengraph["twitter:card"], "summary_large_image");

      assertEquals(data.structured.tables.length, 1);
      assertEquals(data.structured.tables[0][0], ["Provider", "Monthly Price", "JSON Multiplier"]);
      assertEquals(data.structured.tables[0][1], ["CleanMD Pro", "$9/mo", "1x (Flat)"]);

      assert(data.structured.headings.some((h: { text: string }) => h.text === "Pricing Comparison"));
      assert(
        data.structured.links.some((l: { href: string }) =>
          l.href === `${fixture.baseUrl}/docs/openapi`
        ),
      );
      assert(
        data.structured.links.some((l: { href: string }) => l.href === "https://deno.com/"),
      );
    });

    await t.step("GET /v1/extract with max_tokens and include_* flags", async () => {
      const qs = new URLSearchParams({
        url: `${fixture.baseUrl}/redirect-ok`,
        max_tokens: "40",
        include_tables: "false",
        include_links: "false",
        include_jsonld: "false",
      });
      const res = await app.request(`/v1/extract?${qs.toString()}`);
      assertEquals(res.status, 200);
      const data = await res.json();

      assertEquals(data.truncated, true);
      assert(data.token_estimate <= 40);
      assertEquals(data.structured.tables, []);
      assertEquals(data.structured.links, []);
      assertEquals(data.structured.json_ld, []);
    });

    await t.step("POST /v1/html runs identical extraction pipeline", async () => {
      const res = await app.request("/v1/html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          html: RICH_ARTICLE_HTML,
          base_url: "https://docs.example.test/",
          mode: "article",
        }),
      });
      assertEquals(res.status, 200);
      const data = await res.json();
      assertEquals(data.title, "Zero-Multiplier Markdown Extraction Guide");
      assertEquals(data.structured.tables.length, 1);
      assertStringIncludes(data.markdown, "```typescript");
      assert(
        data.structured.links.some((l: { href: string }) =>
          l.href === "https://docs.example.test/docs/openapi"
        ),
      );
    });

    await t.step("SSRF direct & 302 redirect to internal/metadata IPs are blocked", async () => {
      // Direct blocks on strictApp
      for (const badUrl of [
        "file:///etc/passwd",
        "http://localhost:8000/",
        "http://127.0.0.1:8000/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/admin",
        "http://[::1]:8000/",
      ]) {
        const res = await strictApp.request("/v1/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: badUrl }),
        });
        assertEquals(res.status, 403, `Expected 403 for ${badUrl}`);
        const body = await res.json();
        assertEquals(body.error.code, "SSRF_BLOCKED");
      }

      // 302 redirect hops to internal targets blocked even when initial host is allowed
      for (const path of [
        "/redirect-ssrf-metadata",
        "/redirect-ssrf-private",
        "/redirect-ssrf-loopback-other-port",
      ]) {
        const res = await app.request("/v1/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: `${fixture.baseUrl}${path}` }),
        });
        assertEquals(res.status, 403, `Expected 403 for redirect ${path}`);
        const body = await res.json();
        assertEquals(body.error.code, "SSRF_BLOCKED");
      }
    });

    await t.step("Streaming >5 MB upstream body is rejected with 413 RESPONSE_TOO_LARGE", async () => {
      const res = await app.request("/v1/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: `${fixture.baseUrl}/huge-stream` }),
      });
      assertEquals(res.status, 413);
      const body = await res.json();
      assertEquals(body.error.code, "RESPONSE_TOO_LARGE");
    });

    await t.step("Upstream 403, 429, and CAPTCHA interstitial honestly return UPSTREAM_BLOCKED", async () => {
      for (const path of ["/blocked-403", "/blocked-429", "/captcha-200"]) {
        const res = await app.request("/v1/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: `${fixture.baseUrl}${path}` }),
        });
        assertEquals(res.status, 502, `Expected 502 for ${path}`);
        const body = await res.json();
        assertEquals(body.error.code, "UPSTREAM_BLOCKED");
      }
    });

    await t.step("POST /v1/batch isolates per-URL failures without failing the batch", async () => {
      const res = await app.request("/v1/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          urls: [
            `${fixture.baseUrl}/article`,
            `${fixture.baseUrl}/blocked-403`,
            "http://169.254.169.254/latest/meta-data/",
          ],
        }),
      });
      assertEquals(res.status, 200);
      const data = await res.json();
      assertEquals(data.total, 3);
      assertEquals(data.succeeded, 1);
      assertEquals(data.failed, 2);
      assertEquals(data.results[0].ok, true);
      assertEquals(data.results[0].data.title, "Zero-Multiplier Markdown Extraction Guide");
      assertEquals(data.results[1].ok, false);
      assertEquals(data.results[1].error.code, "UPSTREAM_BLOCKED");
      assertEquals(data.results[2].ok, false);
      assertEquals(data.results[2].error.code, "SSRF_BLOCKED");
    });

    await t.step("POST /mcp handles initialize, tools/list, and tools/call JSON-RPC 2.0", async () => {
      // initialize
      const initRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      assertEquals(initRes.status, 200);
      const initJson = await initRes.json();
      assertEquals(initJson.id, 1);
      assertEquals(initJson.result.serverInfo.name, "cleanmd-struct-api");

      // tools/list
      const listRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      assertEquals(listRes.status, 200);
      const listJson = await listRes.json();
      const toolNames = listJson.result.tools.map((tool: { name: string }) => tool.name);
      assertEquals(toolNames, ["extract_url_to_markdown", "extract_html_to_markdown"]);

      // tools/call extract_url_to_markdown
      const callUrlRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "extract_url_to_markdown",
            arguments: { url: `${fixture.baseUrl}/article` },
          },
        }),
      });
      assertEquals(callUrlRes.status, 200);
      const callUrlJson = await callUrlRes.json();
      assertEquals(callUrlJson.result.isError, false);
      assertEquals(
        callUrlJson.result.structuredContent.title,
        "Zero-Multiplier Markdown Extraction Guide",
      );

      // tools/call extract_html_to_markdown
      const callHtmlRes = await app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "extract_html_to_markdown",
            arguments: { html: "<html><body><h1>Hi</h1><p>Test</p></body></html>" },
          },
        }),
      });
      assertEquals(callHtmlRes.status, 200);
      const callHtmlJson = await callHtmlRes.json();
      assertEquals(callHtmlJson.result.isError, false);
      assertMatch(callHtmlJson.result.structuredContent.markdown, /Hi/);
    });

    await t.step("X-RapidAPI-Proxy-Secret enforces auth on protected routes while leaving /health and /openapi.json open", async () => {
      const secretApp = createApp({
        auth: { secret: "super-secret-proxy-token-123" },
        fetch: { allowedTestOrigins },
      });

      // Public routes still open
      assertEquals((await secretApp.request("/health")).status, 200);
      assertEquals((await secretApp.request("/openapi.json")).status, 200);

      // Missing header -> 401
      const noHeader = await secretApp.request("/v1/html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ html: "<p>test</p>" }),
      });
      assertEquals(noHeader.status, 401);
      assertEquals((await noHeader.json()).error.code, "UNAUTHORIZED");

      // Wrong header -> 401
      const wrongHeader = await secretApp.request("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RapidAPI-Proxy-Secret": "wrong-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assertEquals(wrongHeader.status, 401);

      // Correct header -> 200
      const okRes = await secretApp.request("/v1/html", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-RapidAPI-Proxy-Secret": "super-secret-proxy-token-123",
        },
        body: JSON.stringify({ html: "<html><body><h1>Authorized</h1><p>Body</p></body></html>" }),
      });
      assertEquals(okRes.status, 200);
    });
  } finally {
    await fixture.close();
  }
});
