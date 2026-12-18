import type { Block, Explanation, Inline, ValidationIssue } from "../domain/explanation";
import type { SourceBlock } from "../domain/source";

/**
 * Deterministic grounding checks for generated explainers. The prompt forbids
 * invented quotes and numbers; these checks enforce the two cases that can be
 * verified without a model: a quote block must appear in the source text, and
 * a measured quantity (a percentage, multiplier, duration, size, rate, or
 * scale) must use a number the source states. Background prose without
 * quantities is not checked, and ELI5 analogies may use illustrative numbers.
 */

const MAX_GROUNDING_ISSUES = 8;
const MIN_QUOTE_FRAGMENT = 12;

const UNIT =
  "%|percent\\b|per cent\\b|percentage points?\\b|x\\b|×|times\\b|" +
  "ns\\b|nanoseconds?\\b|µs\\b|us\\b|microseconds?\\b|ms\\b|milliseconds?\\b|s\\b|secs?\\b|seconds?\\b|" +
  "mins?\\b|minutes?\\b|hrs?\\b|hours?\\b|days?\\b|weeks?\\b|months?\\b|" +
  "[kmgtp]i?b\\b|bytes?\\b|[kmgtp]bps\\b|[kmgtp]b/s\\b|" +
  "k\\b|m\\b|bn\\b|thousand\\b|million\\b|billion\\b|trillion\\b|" +
  "rps\\b|qps\\b|tps\\b|req/s\\b|ops/s\\b|requests per second\\b|queries per second\\b";

// A number that stands alone (not part of an identifier such as HTTP/2,
// SHA-256, S3, or p99) followed by a unit, or a large bare number.
const QUANTITY = new RegExp(
  `(?<![\\p{L}\\p{N}_./:#-])(\\d+(?:\\.\\d+)?)\\s?(${UNIT})|(?<![\\p{L}\\p{N}_./:#-])(\\d{5,}|\\d{4}(?:\\.\\d+)?)(?![\\p{L}\\p{N}_./:-])`,
  "giu",
);

const NUMBER = /\d+(?:\.\d+)?/g;

const WORD_NUMBERS: Record<string, string[]> = {
  "2": ["two", "twice", "double", "doubled", "doubles", "doubling"],
  "3": ["three", "triple", "tripled", "triples"],
  "4": ["four", "quadruple"],
  "5": ["five"], "6": ["six"], "7": ["seven"], "8": ["eight"], "9": ["nine"], "10": ["ten"],
  "50": ["half"],
  "100": ["hundred"],
  "1000": ["thousand"],
  "1000000": ["million"],
  "1000000000": ["billion"],
};

const WORD_NUMBER_PATTERNS: Record<string, RegExp> = Object.fromEntries(
  Object.entries(WORD_NUMBERS).map(([num, words]) => [
    num,
    new RegExp(`(?<![\\p{L}])(?:${words.join("|")})(?![\\p{L}])`, "u"),
  ]),
);

const SCALE: Record<string, number> = {
  k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9, trillion: 1e12,
};

const NON_ASCII = /[^\x00-\x7F]/;
const SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B\u2032`]/g;
const DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F\u2033]/g;
const DASHES = /[\u2010-\u2015\u2212]/g;
const THOUSANDS_COMMA = /(\d),(?=\d{3}(?!\d))/g;
const MULTI_OR_NON_SPACE_WS = /\s{2}|[\t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;
const WHITESPACE_RUN = /\s+/g;
const DIGIT_OR_NON_ASCII = /\d|[^\x00-\x7F]/;

/** Case, typographic quotes and dashes, thousands separators, and whitespace. */
export function normalizeForMatch(text: string): string {
  const hasNonAscii = NON_ASCII.test(text);
  let out = hasNonAscii
    ? text
        .normalize("NFKC")
        .toLowerCase()
        .replace(SINGLE_QUOTES, "'")
        .replace(DOUBLE_QUOTES, '"')
        .replace(DASHES, "-")
    : text.toLowerCase();

  if (!hasNonAscii && out.includes("`")) {
    out = out.replace(/`/g, "'");
  }
  if (out.includes(",")) {
    out = out.replace(THOUSANDS_COMMA, "$1");
  }
  out = out.trim();
  return MULTI_OR_NON_SPACE_WS.test(out) ? out.replace(WHITESPACE_RUN, " ") : out;
}

type SourceIndex = { text: string; numbers: Set<string> };

export function buildSourceIndex(title: string, blocks: SourceBlock[]): SourceIndex {
  const text = normalizeForMatch([title, ...blocks.map((block) => block.text)].join("\n"));
  const numbers = new Set<string>();
  for (const match of text.matchAll(NUMBER)) numbers.add(canonicalNumber(match[0]));
  return { text, numbers };
}

function canonicalNumber(raw: string): string {
  const value = Number(raw);
  return Number.isFinite(value) ? String(value) : raw;
}

function numberIsGrounded(raw: string, unit: string | undefined, source: SourceIndex): boolean {
  const canonical = canonicalNumber(raw);
  if (source.numbers.has(canonical)) return true;
  const scale = unit ? SCALE[unit.toLowerCase()] : undefined;
  if (scale && source.numbers.has(String(Number(raw) * scale))) return true;
  return WORD_NUMBER_PATTERNS[canonical]?.test(source.text) ?? false;
}

/** Quantities in a piece of prose that the source never states. */
export function ungroundedQuantities(prose: string, source: SourceIndex): string[] {
  if (!DIGIT_OR_NON_ASCII.test(prose)) return [];
  const missing: string[] = [];
  for (const match of normalizeForMatch(prose).matchAll(QUANTITY)) {
    const raw = match[1] ?? match[3];
    if (!raw) continue;
    if (match[3] && /^(19|20)\d{2}$/.test(raw)) continue; // calendar years
    if (!numberIsGrounded(raw, match[2], source)) missing.push(match[0].trim());
  }
  return missing.length <= 1 ? missing : [...new Set(missing)];
}

/** True when every substantial fragment of the quote appears in the source. */
export function quoteIsGrounded(quote: string, source: SourceIndex): boolean {
  const fragments = normalizeForMatch(quote)
    .split(/\.\.\.|…|\[[^\]]*\]/)
    .map((fragment) => fragment.replace(/^[\s"'.,;:!?()-]+|[\s"'.,;:!?()-]+$/g, ""))
    .filter((fragment) => fragment.length >= MIN_QUOTE_FRAGMENT);
  return fragments.every((fragment) => source.text.includes(fragment));
}

function runsText(runs: Inline[], options: { skipCode: boolean }): string {
  return runs
    .filter((run) => !(options.skipCode && run.code))
    .map((run) => run.text)
    .join("");
}

type Prose = { path: string; text: string };

function blockProse(block: Block, path: string): Prose[] {
  switch (block.type) {
    case "p":
      return [{ path, text: runsText(block.runs, { skipCode: true }) }];
    case "list":
      return block.items.map((item, index) => ({
        path: `${path}.items.${index}`,
        text: runsText(item, { skipCode: true }),
      }));
    case "quote":
      return [];
    case "note":
      return [{ path, text: `${block.title}. ${runsText(block.runs, { skipCode: true })}` }];
    case "code":
      return block.caption ? [{ path: `${path}.caption`, text: block.caption }] : [];
  }
}

function explanationProse(explanation: Explanation): Prose[] {
  const prose: Prose[] = [
    { path: "contextHeadline", text: explanation.contextHeadline },
    { path: "dek", text: explanation.dek },
    { path: "oneSentence", text: explanation.oneSentence },
    ...explanation.tldr.map((text, index) => ({ path: `tldr.${index}`, text })),
  ];
  explanation.sections.forEach((section, sectionIndex) => {
    prose.push({ path: `sections.${sectionIndex}.title`, text: section.title });
    section.blocks.forEach((block, blockIndex) => {
      prose.push(...blockProse(block, `sections.${sectionIndex}.blocks.${blockIndex}`));
    });
  });
  const { diagram } = explanation;
  diagram.nodes.forEach((node, index) => {
    prose.push({ path: `diagram.nodes.${index}`, text: [node.label, node.detail].filter(Boolean).join(". ") });
  });
  diagram.edges.forEach((edge, index) => {
    if (edge.label) prose.push({ path: `diagram.edges.${index}`, text: edge.label });
  });
  explanation.tradeoffs.forEach((tradeoff, index) => {
    prose.push({ path: `tradeoffs.${index}`, text: `${tradeoff.title}. ${tradeoff.body}` });
  });
  explanation.whenUseful.forEach((text, index) => prose.push({ path: `whenUseful.${index}`, text }));
  explanation.caveats.forEach((text, index) => prose.push({ path: `caveats.${index}`, text }));
  return prose;
}

function quoteBlocks(explanation: Explanation): Array<{ path: string; text: string }> {
  const quotes: Array<{ path: string; text: string }> = [];
  const visit = (blocks: Block[], prefix: string) => {
    blocks.forEach((block, index) => {
      if (block.type === "quote") {
        quotes.push({ path: `${prefix}.${index}`, text: runsText(block.runs, { skipCode: false }) });
      }
    });
  };
  explanation.sections.forEach((section, index) => visit(section.blocks, `sections.${index}.blocks`));
  visit(explanation.eli5.body, "eli5.body");
  return quotes;
}

export type GroundingReport = {
  /** Quote blocks whose text is not in the source. Always rejected. */
  quotes: ValidationIssue[];
  /** Quantities the source never states. Rejected only when enforced. */
  figures: ValidationIssue[];
};

export function checkGrounding(
  explanation: Explanation,
  snapshot: { title: string; blocks: SourceBlock[] },
): GroundingReport {
  const source = buildSourceIndex(snapshot.title, snapshot.blocks);
  const quotes: ValidationIssue[] = [];
  const figures: ValidationIssue[] = [];

  for (const quote of quoteBlocks(explanation)) {
    if (!quoteIsGrounded(quote.text, source)) {
      quotes.push({
        path: quote.path,
        message: "Quote does not appear in the source excerpt. Quote the source word for word or paraphrase without a quote block.",
      });
    }
  }

  for (const prose of explanationProse(explanation)) {
    const missing = ungroundedQuantities(prose.text, source);
    if (missing.length > 0) {
      figures.push({
        path: prose.path,
        message: `Figure not in the source excerpt: ${missing.map((value) => `"${value}"`).join(", ")}. Use only figures the source states; do not compute or estimate new ones.`,
      });
    }
  }

  return {
    quotes: quotes.slice(0, MAX_GROUNDING_ISSUES),
    figures: figures.slice(0, MAX_GROUNDING_ISSUES),
  };
}
