import { canonicalizeUrl, hostOf } from "../domain/source";

export type DiscoveredPost = {
  title: string;
  url: string;
  sourceName: string;
  sourceSiteUrl: string;
  publishedAt: string;
};

const MONTHS = new Map(
  [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
  ].map((month, index) => [month, index] as const),
);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

const HEX_ENTITY = /&#x([0-9a-f]+);/gi;
const DEC_ENTITY = /&#([0-9]+);/g;
const NAMED_ENTITY = /&([a-z]+);/gi;
const MULTI_OR_NON_SPACE_WS = /\s{2}|[\t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const WHITESPACE_RUN = /\s+/g;
const ATTR_PATTERNS = new Map<string, RegExp>();
const TAG_PATTERNS = new Map<string, RegExp>();

export function decodeEntities(value: string): string {
  let out = value;
  if (out.includes("&")) {
    if (out.includes("&#")) {
      out = out
        .replace(HEX_ENTITY, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
        .replace(DEC_ENTITY, (_, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)));
    }
    if (out.includes("&")) {
      out = out.replace(NAMED_ENTITY, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);
    }
  }
  const trimmed = out.trim();
  return MULTI_OR_NON_SPACE_WS.test(trimmed) ? trimmed.replace(WHITESPACE_RUN, " ") : trimmed;
}

export function parseHeadingDate(value: string): string | null {
  const match = value
    .trim()
    .match(
      /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/,
    );
  if (!match) return null;
  const month = MONTHS.get((match[1] ?? "").toLowerCase());
  const day = Number.parseInt(match[2] ?? "", 10);
  const year = Number.parseInt(match[3] ?? "", 10);
  if (month === undefined || !Number.isFinite(day) || !Number.isFinite(year)) return null;
  const date = new Date(Date.UTC(year, month, day, 12, 0, 0));
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date.toISOString();
}

/**
 * engineeringblogs.xyz publishes a deliberately simple page: date headings
 * followed by div.entry blocks with a source link and a title link. Parse that
 * shape directly, but fail soft: one malformed entry must not hide the rest.
 */
export function parseDiscoveryHtml(html: string): DiscoveredPost[] {
  const posts: DiscoveredPost[] = [];
  const seen = new Set<string>();
  let currentDate: string | null = null;

  const token = /<h2[^>]*>([\s\S]*?)<\/h2>|<div\s+class=["']entry["'][^>]*>([\s\S]*?)<\/div>/gi;
  for (const match of html.matchAll(token)) {
    if (match[1] !== undefined) {
      currentDate = parseHeadingDate(decodeEntities(match[1].replace(/<[^>]+>/g, "")));
      continue;
    }

    const block = match[2] ?? "";
    const source = block.match(
      /<span\s+class=["']source["'][^>]*>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    const title = block.match(
      /<span\s+class=["']title["'][^>]*>\s*<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!source || !title) continue;

    let url: string;
    let sourceSiteUrl: string;
    try {
      url = canonicalizeUrl(decodeEntities(title[1] ?? ""));
      sourceSiteUrl = canonicalizeUrl(decodeEntities(source[1] ?? ""));
    } catch {
      continue;
    }

    if (seen.has(url)) continue;
    seen.add(url);

    const cleanTitle = decodeEntities((title[2] ?? "").replace(/<[^>]+>/g, ""));
    const cleanSource = decodeEntities((source[2] ?? "").replace(/<[^>]+>/g, ""));
    if (!cleanTitle || !cleanSource) continue;

    posts.push({
      title: cleanTitle,
      url,
      sourceName: cleanSource,
      sourceSiteUrl,
      publishedAt: currentDate ?? new Date().toISOString(),
    });
  }

  return posts;
}

export type FeedOutline = {
  name: string;
  siteUrl: string;
  feedUrl: string;
  host: string;
};

/**
 * OPML is optional: discovery itself is enough to learn the sources that have
 * recent posts. The outline feed is still useful for seeding the source table.
 */
export function parseOpml(xml: string): FeedOutline[] {
  const outlines: FeedOutline[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(/<outline\b([^>]*?)\/?>/gi)) {
    const attrs = match[1] ?? "";
    const feedUrl = attribute(attrs, "xmlUrl");
    const siteUrl = attribute(attrs, "htmlUrl") ?? feedUrl;
    const name = attribute(attrs, "title") ?? attribute(attrs, "text");
    if (!feedUrl || !siteUrl || !name) continue;
    if (!isHttpUrl(feedUrl) || !isHttpUrl(siteUrl)) continue;

    let host: string;
    try {
      host = hostOf(siteUrl);
    } catch {
      continue;
    }
    if (!host || seen.has(host)) continue;
    seen.add(host);
    outlines.push({ name, siteUrl, feedUrl, host });
  }
  return outlines;
}

function attribute(attrs: string, name: string): string | null {
  let pattern = ATTR_PATTERNS.get(name);
  if (!pattern) {
    pattern = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i");
    ATTR_PATTERNS.set(name, pattern);
  }
  const match = attrs.match(pattern);
  return match?.[1] ? decodeEntities(match[1]) : null;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export type FeedEntry = {
  title: string;
  url: string;
  publishedAt: string | null;
  content: string | null;
};

/**
 * Parse RSS 2.0 (<item>) and Atom 1.0 (<entry>) feeds for 403 source fallback.
 * Fails soft on malformed entries and preserves paragraph breaks in body text.
 */
export function parseFeedXml(xml: string, baseUrl?: string): FeedEntry[] {
  const entries: FeedEntry[] = [];
  const seen = new Set<string>();
  const itemPattern = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;

  for (const match of xml.matchAll(itemPattern)) {
    const kind = (match[1] ?? "").toLowerCase();
    const block = match[2] ?? "";
    const rawLink =
      kind === "entry"
        ? atomLink(block) ?? tagText(block, "link")
        : tagText(block, "link") ?? atomLink(block);
    if (!rawLink) continue;

    let url: string;
    try {
      url = canonicalizeUrl(decodeEntities(rawLink), baseUrl);
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);

    const rawTitle = tagText(block, "title");
    const title = rawTitle ? stripTagsToText(rawTitle) : "";
    if (!title) continue;

    const rawDate =
      tagText(block, "pubDate") ??
      tagText(block, "published") ??
      tagText(block, "updated") ??
      tagText(block, "dc:date");
    const publishedAt = parseFeedDate(rawDate);

    const rawBody =
      tagText(block, "content:encoded") ??
      tagText(block, "content") ??
      tagText(block, "description") ??
      tagText(block, "summary");
    const content = rawBody ? feedHtmlToParagraphs(rawBody) : null;

    entries.push({ title, url, publishedAt, content: content || null });
  }

  return entries;
}

function unwrapCdata(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function tagText(block: string, tag: string): string | null {
  let pattern = TAG_PATTERNS.get(tag);
  if (!pattern) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
    TAG_PATTERNS.set(tag, pattern);
  }
  const match = block.match(pattern);
  if (!match?.[1]) return null;
  const raw = match[1];
  const text = (raw.includes("<![CDATA[") ? unwrapCdata(raw) : raw).trim();
  return text.length > 0 ? text : null;
}

function atomLink(block: string): string | null {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)];
  let fallback: string | null = null;
  for (const link of links) {
    const attrs = link[1] ?? "";
    const href = attribute(attrs, "href");
    if (!href) continue;
    const rel = attribute(attrs, "rel")?.toLowerCase();
    if (!rel || rel === "alternate") return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function stripTagsToText(raw: string): string {
  return decodeEntities(unwrapCdata(raw).replace(/<[^>]+>/g, " "));
}

function feedHtmlToParagraphs(raw: string): string {
  const unescaped = unwrapCdata(raw)
    .replace(/<\/?(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n\n")
    .replace(/<\/(?:p|div|li|h[1-6]|pre|blockquote|tr|section|article)>/gi, "\n\n");
  const paragraphs = unescaped
    .replace(/<[^>]+>/g, " ")
    .split(/\n{2,}/)
    .map((chunk) => decodeEntities(chunk))
    .filter((chunk) => chunk.length > 0);
  return paragraphs.join("\n\n");
}

function parseFeedDate(raw: string | null): string | null {
  if (!raw) return null;
  const parsed = Date.parse(decodeEntities(unwrapCdata(raw)));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}
