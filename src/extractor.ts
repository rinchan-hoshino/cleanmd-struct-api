import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
// @ts-ignore: turndown-plugin-gfm ships CJS without .d.ts
import { gfm } from "turndown-plugin-gfm";

export type ExtractMode = "article" | "full";

export interface ExtractOptions {
  baseUrl?: string;
  mode?: ExtractMode;
  maxTokens?: number;
  includeTables?: boolean;
  includeLinks?: boolean;
  includeJsonLd?: boolean;
}

export interface HeadingItem {
  level: number;
  text: string;
  id?: string;
}

export interface LinkItem {
  text: string;
  href: string;
}

export interface StructuredData {
  json_ld: unknown[];
  opengraph: Record<string, string>;
  tables: string[][][];
  headings: HeadingItem[];
  links: LinkItem[];
}

export interface ExtractResult {
  title: string | null;
  byline: string | null;
  published_time: string | null;
  canonical_url: string | null;
  lang: string | null;
  markdown: string;
  token_estimate: number;
  truncated: boolean;
  structured: StructuredData;
  fetch_ms: number;
}

// deno-lint-ignore no-explicit-any
type DomElement = any;
// deno-lint-ignore no-explicit-any
type DomDocument = any;

function parseDocument(html: string): DomDocument {
  return (parseHTML(html) as unknown as { document: DomDocument }).document;
}

function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function resolveUrlSafe(href: string | null | undefined, baseUrl?: string): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("javascript:") || trimmed.startsWith("mailto:") || trimmed.startsWith("data:")) {
    return null;
  }
  try {
    const resolved = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Deterministic token estimator (~4 chars/token for Latin, ~1.5 tokens/char for CJK).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount++;
    }
  }
  const nonCjkCount = text.length - cjkCount;
  return Math.ceil(nonCjkCount / 4 + cjkCount * 1.5);
}

interface MarkdownBlock {
  text: string;
  isFencedCode: boolean;
}

/**
 * Splits markdown into semantic blocks (fenced code blocks are kept atomic and
 * never split mid-fence; headings, tables, and paragraphs are split on blank lines).
 */
function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split("\n");
  const blocks: MarkdownBlock[] = [];
  let current: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  const flushParagraph = () => {
    if (current.length > 0) {
      const text = current.join("\n").trim();
      if (text) blocks.push({ text, isFencedCode: false });
      current = [];
    }
  };

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!inFence) {
      if (fenceMatch) {
        flushParagraph();
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        current = [line];
      } else if (line.trim() === "") {
        flushParagraph();
      } else {
        current.push(line);
      }
    } else {
      current.push(line);
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        blocks.push({ text: current.join("\n"), isFencedCode: true });
        current = [];
        inFence = false;
      }
    }
  }

  if (current.length > 0) {
    if (inFence) {
      // Close unclosed fence defensively
      current.push(fenceChar.repeat(fenceLen));
      blocks.push({ text: current.join("\n"), isFencedCode: true });
    } else {
      flushParagraph();
    }
  }

  return blocks;
}

/**
 * Truncates markdown semantically at block/paragraph/heading boundaries without
 * ever splitting a fenced code block in half.
 */
export function truncateMarkdownSemantically(
  markdown: string,
  maxTokens: number,
): { markdown: string; token_estimate: number; truncated: boolean } {
  const fullEstimate = estimateTokens(markdown);
  if (fullEstimate <= maxTokens) {
    return { markdown, token_estimate: fullEstimate, truncated: false };
  }

  const blocks = splitMarkdownBlocks(markdown);
  const kept: string[] = [];

  for (const block of blocks) {
    const candidate = kept.length > 0 ? `${kept.join("\n\n")}\n\n${block.text}` : block.text;
    const est = estimateTokens(candidate);
    if (est <= maxTokens) {
      kept.push(block.text);
      continue;
    }

    // If nothing has been kept yet and this first block is NOT a fenced code block,
    // truncate cleanly at a word/sentence boundary.
    if (kept.length === 0 && !block.isFencedCode) {
      const words = block.text.split(/(\s+)/);
      let partial = "";
      for (const w of words) {
        const next = partial + w;
        if (estimateTokens(next) > maxTokens) break;
        partial = next;
      }
      const trimmed = partial.trim();
      if (trimmed) kept.push(trimmed);
    }
    break;
  }

  // Drop trailing orphan heading if truncation cut off its body
  while (kept.length > 1 && /^#{1,6}\s+/.test(kept[kept.length - 1])) {
    kept.pop();
  }

  const result = kept.join("\n\n").trim();
  return {
    markdown: result,
    token_estimate: estimateTokens(result),
    truncated: true,
  };
}

function extractJsonLd(document: DomDocument): unknown[] {
  const results: unknown[] = [];
  const scripts = document.querySelectorAll('script[type="application/ld+json"]');
  for (const script of scripts) {
    const raw = (script.textContent ?? "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        results.push(...parsed);
      } else {
        results.push(parsed);
      }
    } catch {
      // Ignore malformed JSON-LD blocks rather than failing the request
    }
  }
  return results;
}

function extractOpenGraphAndMeta(document: DomDocument): Record<string, string> {
  const meta: Record<string, string> = {};
  const tags = document.querySelectorAll("meta");
  for (const tag of tags) {
    const prop = tag.getAttribute("property")?.trim();
    const name = tag.getAttribute("name")?.trim();
    const content = tag.getAttribute("content")?.trim();
    if (!content) continue;

    if (prop && (prop.startsWith("og:") || prop.startsWith("article:"))) {
      meta[prop] = content;
    } else if (
      name &&
      (name.startsWith("twitter:") ||
        name === "description" ||
        name === "author" ||
        name === "keywords" ||
        name === "date")
    ) {
      meta[name] = content;
    }
  }
  return meta;
}

function findDatePublishedInJsonLd(items: unknown[]): string | null {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.datePublished === "string" && obj.datePublished.trim()) {
      return obj.datePublished.trim();
    }
    if (Array.isArray(obj["@graph"])) {
      const nested = findDatePublishedInJsonLd(obj["@graph"]);
      if (nested) return nested;
    }
  }
  return null;
}

function extractPublishedTime(
  document: DomDocument,
  meta: Record<string, string>,
  jsonLd: unknown[],
): string | null {
  if (meta["article:published_time"]) return meta["article:published_time"];
  if (meta["og:published_time"]) return meta["og:published_time"];
  if (meta["date"]) return meta["date"];

  const fromLd = findDatePublishedInJsonLd(jsonLd);
  if (fromLd) return fromLd;

  const timeEl = document.querySelector("time[datetime]");
  const dt = timeEl?.getAttribute("datetime")?.trim();
  if (dt) return dt;

  return null;
}

function extractTables(root: DomElement): string[][][] {
  const tables: string[][][] = [];
  const tableEls = root.querySelectorAll("table");
  for (const table of tableEls) {
    const rows: string[][] = [];
    const trEls = table.querySelectorAll("tr");
    for (const tr of trEls) {
      const cells: string[] = [];
      const cellEls = tr.querySelectorAll("th, td");
      for (const cell of cellEls) {
        cells.push(normalizeWhitespace(cell.textContent ?? ""));
      }
      if (cells.length > 0 && cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }
    if (rows.length > 0) {
      tables.push(rows);
    }
  }
  return tables;
}

function extractHeadings(root: DomElement): HeadingItem[] {
  const headings: HeadingItem[] = [];
  const els = root.querySelectorAll("h1, h2, h3, h4, h5, h6");
  for (const el of els) {
    const text = normalizeWhitespace(el.textContent ?? "");
    if (!text) continue;
    const level = Number(el.tagName.slice(1));
    const id = el.getAttribute("id")?.trim();
    headings.push(id ? { level, text, id } : { level, text });
  }
  return headings;
}

function extractLinks(root: DomElement, baseUrl?: string): LinkItem[] {
  const links: LinkItem[] = [];
  const seen = new Set<string>();
  const anchors = root.querySelectorAll("a[href]");
  for (const a of anchors) {
    const resolved = resolveUrlSafe(a.getAttribute("href"), baseUrl);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    const text = normalizeWhitespace(a.textContent ?? "");
    links.push({ text: text || resolved, href: resolved });
  }
  return links;
}

function absolutizeUrls(root: DomElement, baseUrl?: string): void {
  if (!baseUrl) return;
  for (const a of root.querySelectorAll("a[href]")) {
    const resolved = resolveUrlSafe(a.getAttribute("href"), baseUrl);
    if (resolved) a.setAttribute("href", resolved);
  }
  for (const img of root.querySelectorAll("img[src]")) {
    const resolved = resolveUrlSafe(img.getAttribute("src"), baseUrl);
    if (resolved) img.setAttribute("src", resolved);
  }
}

function stripNoiseElements(root: DomElement, fullMode: boolean): void {
  const selectors = fullMode
    ? ["script", "style", "noscript", "iframe", "template"]
    : ["script", "style", "noscript", "iframe", "template", "nav", "footer", "aside"];
  for (const sel of selectors) {
    for (const el of root.querySelectorAll(sel)) {
      el.remove();
    }
  }
}

function detectCodeLanguage(preNode: DomElement, codeNode: DomElement): string {
  const candidates = [
    codeNode.getAttribute?.("data-lang"),
    codeNode.getAttribute?.("data-language"),
    preNode.getAttribute?.("data-lang"),
    preNode.getAttribute?.("data-language"),
    codeNode.getAttribute?.("class"),
    preNode.getAttribute?.("class"),
  ];

  for (const cand of candidates) {
    if (!cand) continue;
    const match = /(?:^|\s)(?:language-|lang-|highlight-source-)([a-zA-Z0-9_+#.-]+)/i.exec(cand);
    if (match) return match[1].toLowerCase();
    // Direct data-lang="python"
    if (/^[a-zA-Z0-9_+#.-]+$/.test(cand.trim()) && cand !== preNode.getAttribute?.("class") && cand !== codeNode.getAttribute?.("class")) {
      return cand.trim().toLowerCase();
    }
  }
  return "";
}

function createTurndownService(): TurndownService {
  const service = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    fence: "```",
    emDelimiter: "*",
  });

  service.use(gfm);

  // Preserve fenced code blocks with language identifiers cleanly
  service.addRule("fencedCodeBlockWithLanguage", {
    filter(node: DomElement) {
      if (node.nodeName !== "PRE") return false;
      const children = Array.from(node.childNodes ?? []) as DomElement[];
      return children.some((c) => c.nodeName === "CODE");
    },
    replacement(_content: string, node: DomElement) {
      const children = Array.from(node.childNodes ?? []) as DomElement[];
      const codeNode = children.find((c) => c.nodeName === "CODE");
      if (!codeNode) return "";

      const lang = detectCodeLanguage(node, codeNode);
      const rawCode = (codeNode.textContent ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "");

      let fence = "```";
      while (rawCode.includes(fence)) {
        fence += "`";
      }

      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    },
  });

  return service;
}

const turndownService = createTurndownService();

export function extractFromHtml(
  html: string,
  options: ExtractOptions = {},
  fetchMs = 0,
): ExtractResult {
  const mode: ExtractMode = options.mode ?? "article";
  const includeTables = options.includeTables ?? true;
  const includeLinks = options.includeLinks ?? true;
  const includeJsonLd = options.includeJsonLd ?? true;
  const baseUrl = options.baseUrl;

  const document = parseDocument(html);

  // Extract document-level metadata before any DOM mutation
  const allJsonLd = extractJsonLd(document);
  const opengraph = extractOpenGraphAndMeta(document);

  const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute("href");
  const canonicalUrl = resolveUrlSafe(canonicalHref, baseUrl) ?? baseUrl ?? null;

  const lang =
    document.documentElement?.getAttribute("lang")?.trim() ||
    document.querySelector('meta[http-equiv="content-language"]')?.getAttribute("content")?.trim() ||
    null;

  const docTitle = normalizeWhitespace(document.querySelector("title")?.textContent ?? "") || null;
  const publishedTime = extractPublishedTime(document, opengraph, allJsonLd);

  let title: string | null = opengraph["og:title"] || docTitle;
  let byline: string | null = opengraph["author"] || null;
  let contentHtml = "";

  if (mode === "article") {
    // Parse a fresh DOM for Readability since it mutates nodes in place
    const readabilityDoc = parseDocument(html);
    if (baseUrl) {
      absolutizeUrls(readabilityDoc, baseUrl);
    }
    const reader = new Readability(
      readabilityDoc as ConstructorParameters<typeof Readability>[0],
      { keepClasses: true },
    );
    const article = reader.parse();

    if (article && article.content && normalizeWhitespace(article.textContent ?? "").length > 0) {
      title = normalizeWhitespace(article.title ?? "") || title;
      byline = normalizeWhitespace(article.byline ?? "") || byline;
      contentHtml = article.content;
    } else {
      // Graceful fallback for short or non-article pages (e.g. example.com, pure tables)
      const fallbackRoot = document.body ?? document.documentElement;
      if (fallbackRoot) {
        stripNoiseElements(fallbackRoot, false);
        absolutizeUrls(fallbackRoot, baseUrl);
        contentHtml = fallbackRoot.innerHTML ?? "";
      }
    }
  } else {
    const fullRoot = document.body ?? document.documentElement;
    if (fullRoot) {
      stripNoiseElements(fullRoot, true);
      absolutizeUrls(fullRoot, baseUrl);
      contentHtml = fullRoot.innerHTML ?? "";
    }
  }

  // Parse the selected content HTML for structured extraction (headings, tables, links)
  const contentDoc = parseDocument(`<!DOCTYPE html><html><body>${contentHtml}</body></html>`);
  const contentRoot = contentDoc.body;
  if (baseUrl && contentRoot) {
    absolutizeUrls(contentRoot, baseUrl);
  }

  const headings = contentRoot ? extractHeadings(contentRoot) : [];
  const tables = includeTables && contentRoot ? extractTables(contentRoot) : [];
  const links = includeLinks && contentRoot ? extractLinks(contentRoot, baseUrl) : [];

  let markdown = turndownService
    .turndown(contentRoot ? contentRoot.innerHTML : contentHtml)
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  let tokenEstimate = estimateTokens(markdown);
  let truncated = false;

  if (options.maxTokens !== undefined && options.maxTokens > 0) {
    const truncRes = truncateMarkdownSemantically(markdown, options.maxTokens);
    markdown = truncRes.markdown;
    tokenEstimate = truncRes.token_estimate;
    truncated = truncRes.truncated;
  }

  return {
    title,
    byline,
    published_time: publishedTime,
    canonical_url: canonicalUrl,
    lang,
    markdown,
    token_estimate: tokenEstimate,
    truncated,
    structured: {
      json_ld: includeJsonLd ? allJsonLd : [],
      opengraph,
      tables,
      headings,
      links,
    },
    fetch_ms: fetchMs,
  };
}
