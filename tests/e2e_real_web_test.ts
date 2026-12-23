import { assert, assertEquals } from "@std/assert";
import { createApp } from "../src/app.ts";

const REAL_TARGETS = [
  {
    name: "example.com",
    url: "https://example.com/",
    expectTitleIncludes: "Example Domain",
  },
  {
    name: "Deno Docs (Introduction)",
    url: "https://docs.deno.com/runtime/",
    expectTitleIncludes: "Deno",
  },
  {
    name: "Wikipedia (Markdown)",
    url: "https://en.wikipedia.org/wiki/Markdown",
    expectTitleIncludes: "Markdown",
  },
];

Deno.test("Real public web E2E extraction (non-mock, production SSRF guard active)", async () => {
  const app = createApp({ auth: { silent: true } });

  for (const target of REAL_TARGETS) {
    const t0 = performance.now();
    const res = await app.request("/v1/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: target.url }),
    });
    const totalMs = Math.round(performance.now() - t0);

    assertEquals(res.status, 200, `Expected 200 for ${target.url}`);
    const data = await res.json();

    assert(
      data.title && data.title.toLowerCase().includes(target.expectTitleIncludes.toLowerCase()),
      `Expected title for ${target.name} to include "${target.expectTitleIncludes}", got: ${data.title}`,
    );
    assert(data.markdown.length > 50, `Expected non-trivial markdown for ${target.name}`);
    assert(data.token_estimate > 10, `Expected positive token_estimate for ${target.name}`);

    console.log(
      `[E2E] ${target.name} | fetch_ms=${data.fetch_ms}ms total_ms=${totalMs}ms | tokens=${data.token_estimate} | headings=${data.structured.headings.length} tables=${data.structured.tables.length} links=${data.structured.links.length} json_ld=${data.structured.json_ld.length} | title="${data.title}"`,
    );
  }
});
