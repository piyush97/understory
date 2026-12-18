import type { SourceBlock } from "./source";

export type SelectionInput = {
  title: string;
  url: string;
  blocks: SourceBlock[];
  wordCount: number;
};

export type SelectionDecision = {
  score: number;
  decision: "generate" | "skip";
  reasons: string[];
  signals: Record<string, number>;
};

export type UrlKind = "article" | "docs" | "archive" | "release" | "podcast";

export const SELECTION_MIN_SCORE = 45;
export const SELECTION_DUPLICATE_WINDOW_DAYS = 14;
export const LEAD_WINDOW_DAYS = 14;

export const MECHANISM_TERMS = [
  "design", "architecture", "internals", "implementation", "mechanism",
  "pipeline", "protocol", "scheduler", "cache", "index", "migration",
  "consensus", "sharding", "query planner", "runtime", "compiler",
  "storage engine", "consistency", "concurrency", "latency", "throughput",
  "failure", "retry", "backpressure", "partitioning", "replication",
  "coordination", "serialization", "garbage collection", "transaction",
  "lock", "queue",
] as const;

// Title-only mechanism words for the release-note exception. Keep "how" and
// similar words out of MECHANISM_TERMS so they do not count as body evidence.
export const TITLE_MECHANISM_TERMS: readonly string[] = [
  ...MECHANISM_TERMS, "how", "inside", "scaling", "debugging", "lessons",
];

export const PROMOTIONAL_PHRASES = [
  "we are excited", "best-in-class", "world-class", "industry-leading",
  "cutting-edge", "revolutionary", "game-changing", "seamless", "unlock",
  "empower", "trusted by",
] as const;

export const RELEASE_TITLE_PATTERN =
  /\b(release[sd]?|releasing|changelog|what'?s new|now available|general availability|ga|beta|preview|launch(?:ed|es)?|announc(?:e|ed|ing)|introduc(?:e|ed|ing)|unveil(?:ed)?|ships?|rolled out|podcast|episode|webinar|roundup|weekly|newsletter|forrester|gartner|award|recognized|strong performer)\b/i;

const METRIC_PATTERN =
  /(?:\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*(?:ms|milliseconds?|seconds?|secs?|minutes?|hours?|days?|kb|mb|gb|tb|pb|req\/s|rps|qps|million|billion)|\$\s?\d|€\s?\d)/gi;

const TITLE_STOPWORDS = new Set([
  "introducing", "announcing", "now", "available", "new", "update", "release",
  "general", "beta", "the", "a", "an", "on", "in", "for", "with", "via", "to",
  "of", "and", "is", "are", "we", "our", "how", "what", "why",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MECHANISM_TERM_PATTERNS = MECHANISM_TERMS.map(
  (term) => new RegExp(`\\b${escapeRegExp(term)}\\b`, "i"),
);
const MECHANISM_ANY_PATTERN = new RegExp(
  `\\b(?:${MECHANISM_TERMS.map(escapeRegExp).join("|")})\\b`,
  "i",
);
const TITLE_MECHANISM_ANY_PATTERN = new RegExp(
  `\\b(?:${TITLE_MECHANISM_TERMS.map(escapeRegExp).join("|")})\\b`,
  "i",
);
const PROMOTIONAL_PATTERNS = PROMOTIONAL_PHRASES.map(
  (phrase) => new RegExp(escapeRegExp(phrase), "gi"),
);
const TITLE_TOKEN = /[a-z0-9]+/g;
const VERSION_TOKEN = /^v?\d+(?:\.\d+)*$/;

function countPatternMatches(text: string, patterns: readonly RegExp[]): number {
  let count = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) count += 1;
  }
  return count;
}

function countOccurrences(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

export function classifyUrl(url: string): UrlKind {
  let pathname = url.toLowerCase();
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    // Keep the raw string for malformed URLs.
  }
  if (/\/(docs|documentation|reference|manual)(\/|$)/.test(pathname)) return "docs";
  if (/\/(tags?|categories?|archive)(\/|$)/.test(pathname)) return "archive";
  if (/\/(changelog|release-notes|releases|announcements)(\/|$)/.test(pathname)) return "release";
  if (/\/(podcast|podcasts|episodes?|webinars?)(\/|$)/.test(pathname)) return "podcast";
  return "article";
}

export function scoreSource(input: SelectionInput): SelectionDecision {
  const { title, url, blocks, wordCount } = input;

  let codeCount = 0;
  let headingCount = 0;
  const headingParts: string[] = [];
  const allParts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "code") codeCount += 1;
    else if (block.kind === "heading") {
      headingCount += 1;
      headingParts.push(block.text);
    }
    allParts.push(block.text);
  }
  const headingText = headingParts.join(" ");
  const allText = allParts.join(" ");

  const metricCount = allText.match(METRIC_PATTERN)?.length ?? 0;
  const mechanismHeadingCount = countPatternMatches(
    `${title} ${headingText}`,
    MECHANISM_TERM_PATTERNS,
  );
  const mechanismCountAll = countPatternMatches(`${title} ${allText}`, MECHANISM_TERM_PATTERNS);
  let promotionalCount = 0;
  for (const pattern of PROMOTIONAL_PATTERNS) {
    promotionalCount += countOccurrences(allText, pattern);
  }
  const promotionalDensity = (promotionalCount / Math.max(wordCount, 1)) * 1000;

  const urlKind = classifyUrl(url);
  const titleHasMechanism = MECHANISM_ANY_PATTERN.test(title);

  let score = 50;
  const reasons: string[] = [];

  // Negative signals, in rubric order.
  if (RELEASE_TITLE_PATTERN.test(title)) {
    const penalty = TITLE_MECHANISM_ANY_PATTERN.test(title) ? 15 : 30;
    score -= penalty;
    reasons.push(`release/announcement title (-${penalty})`);
  }

  if (urlKind === "docs") {
    score -= 30;
    reasons.push("docs/reference URL (-30)");
  } else if (urlKind === "archive") {
    score -= 25;
    reasons.push("archive/tag URL (-25)");
  } else if (urlKind === "release" || urlKind === "podcast") {
    score -= 20;
    reasons.push(`${urlKind} URL (-20)`);
  }

  if (promotionalDensity >= 3) {
    score -= 20;
    reasons.push("promotional language (-20)");
  }

  if (wordCount < 500) {
    score -= 15;
    reasons.push(`${wordCount} words (-15)`);
  }

  if (codeCount === 0 && metricCount === 0 && mechanismCountAll === 0) {
    score -= 15;
    reasons.push("no code, metrics, or mechanism terms (-15)");
  }

  // Positive signals.
  if (wordCount >= 1500) {
    score += 15;
    reasons.push(`${wordCount} words (+15)`);
  } else if (wordCount >= 800) {
    score += 10;
    reasons.push(`${wordCount} words (+10)`);
  }

  if (codeCount >= 3) {
    score += 15;
    reasons.push(`${codeCount} code blocks (+15)`);
  } else if (codeCount >= 1) {
    score += 10;
    reasons.push(`${codeCount} code block(s) (+10)`);
  }

  if (metricCount >= 3) {
    score += 10;
    reasons.push(`${metricCount} metrics (+10)`);
  }

  if (mechanismHeadingCount >= 2) {
    score += 10;
    reasons.push(`${mechanismHeadingCount} mechanism terms (+10)`);
  }

  if (headingCount >= 3) {
    score += 5;
    reasons.push(`${headingCount} headings (+5)`);
  }

  if (blocks.length >= 10) {
    score += 5;
    reasons.push(`${blocks.length} blocks (+5)`);
  }

  const clamped = Math.min(100, Math.max(0, score));

  const forcedSkip = (urlKind === "docs" || urlKind === "archive") && !titleHasMechanism;
  if (forcedSkip) {
    reasons.unshift(urlKind === "docs" ? "docs/reference URL" : "archive/tag URL");
  }

  return {
    score: clamped,
    decision: forcedSkip || clamped < SELECTION_MIN_SCORE ? "skip" : "generate",
    reasons,
    signals: {
      wordCount,
      codeCount,
      headingCount,
      metricCount,
      mechanismHeadingCount,
      mechanismCountAll,
      promotionalCount,
      promotionalDensity,
      forcedSkip: forcedSkip ? 1 : 0,
    },
  };
}

export function normalizeTitle(title: string): string[] {
  const lower = title.toLowerCase();
  const tokens: string[] = [];
  TITLE_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TITLE_TOKEN.exec(lower)) !== null) {
    const token = match[0];
    if (!TITLE_STOPWORDS.has(token) && !VERSION_TOKEN.test(token)) {
      tokens.push(token);
    }
  }
  return tokens;
}

function normalizeTitleSet(title: string): Set<string> {
  const lower = title.toLowerCase();
  const tokens = new Set<string>();
  TITLE_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TITLE_TOKEN.exec(lower)) !== null) {
    const token = match[0];
    if (!TITLE_STOPWORDS.has(token) && !VERSION_TOKEN.test(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

const INSTALMENT_PATTERN =
  /\b(part|episode|chapter|lesson|installment|instalment|pt|volume|vol)\b[\s.:#-]*(\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi;

function instalmentMarkers(title: string): string[] {
  return [...title.matchAll(INSTALMENT_PATTERN)]
    .map((match) => `${(match[1] ?? "").toLowerCase()}:${(match[2] ?? "").toLowerCase()}`)
    .sort();
}

function hasDistinctInstalments(a: string, b: string): boolean {
  const left = instalmentMarkers(a);
  const right = instalmentMarkers(b);
  return left.length > 0 && right.length > 0 && left.join("|") !== right.join("|");
}

function capitalizedTitleTokens(title: string): Set<string> {
  const tokens = title.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [];
  return new Set(
    tokens
      .filter((token) => token.charAt(0) === token.charAt(0).toUpperCase())
      .map((token) => token.toLowerCase()),
  );
}

function hasDistinctQualifiers(
  left: Set<string>,
  right: Set<string>,
  leftTitle: string,
  rightTitle: string,
): boolean {
  const leftUnique = [...left].filter((token) => !right.has(token));
  const rightUnique = [...right].filter((token) => !left.has(token));
  if (leftUnique.length === 0 || rightUnique.length === 0) return false;

  const leftCapitalized = capitalizedTitleTokens(leftTitle);
  const rightCapitalized = capitalizedTitleTokens(rightTitle);
  return (
    leftUnique.some((token) => leftCapitalized.has(token)) &&
    rightUnique.some((token) => rightCapitalized.has(token))
  );
}

export function isNearDuplicate(a: string, b: string): boolean {
  const left = new Set(normalizeTitle(a));
  const right = new Set(normalizeTitle(b));
  if (left.size === 0 || right.size === 0) return false;

  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
  }

  const overlaps =
    (shared >= 3 && shared / Math.min(left.size, right.size) >= 0.8) ||
    (shared >= 4 && shared / (left.size + right.size - shared) >= 0.6);
  if (!overlaps) return false;
  if (hasDistinctInstalments(a, b)) return false;
  if (hasDistinctQualifiers(left, right, a, b)) return false;
  return true;
}

export type DuplicateCandidate = {
  id: string;
  originalTitle: string;
  slug: string;
  publishedAt: string;
};

export function findDuplicate(
  title: string,
  candidates: DuplicateCandidate[],
): DuplicateCandidate | null {
  const left = normalizeTitleSet(title);
  if (left.size < 3) return null;

  let leftInstalmentKey: string | null = null;
  let leftCapitalized: Set<string> | null = null;
  let best: DuplicateCandidate | null = null;
  let bestTime = Infinity;

  for (const candidate of candidates) {
    const right = normalizeTitleSet(candidate.originalTitle);
    if (right.size === 0) continue;

    let shared = 0;
    for (const token of left) {
      if (right.has(token)) shared += 1;
    }

    const overlaps =
      (shared >= 3 && shared / Math.min(left.size, right.size) >= 0.8) ||
      (shared >= 4 && shared / (left.size + right.size - shared) >= 0.6);
    if (!overlaps) continue;

    if (leftInstalmentKey === null) {
      leftInstalmentKey = instalmentMarkers(title).join("|");
    }
    if (leftInstalmentKey.length > 0) {
      const rightInstalmentKey = instalmentMarkers(candidate.originalTitle).join("|");
      if (rightInstalmentKey.length > 0 && leftInstalmentKey !== rightInstalmentKey) continue;
    }

    const leftUnique: string[] = [];
    for (const token of left) {
      if (!right.has(token)) leftUnique.push(token);
    }
    if (leftUnique.length > 0) {
      const rightUnique: string[] = [];
      for (const token of right) {
        if (!left.has(token)) rightUnique.push(token);
      }
      if (rightUnique.length > 0) {
        leftCapitalized ??= capitalizedTitleTokens(title);
        const rightCapitalized = capitalizedTitleTokens(candidate.originalTitle);
        if (
          leftUnique.some((token) => leftCapitalized!.has(token)) &&
          rightUnique.some((token) => rightCapitalized.has(token))
        ) {
          continue;
        }
      }
    }

    const parsed = Date.parse(candidate.publishedAt);
    const time = Number.isNaN(parsed) ? 0 : parsed;
    if (best === null || time < bestTime || (time === bestTime && candidate.id < best.id)) {
      best = candidate;
      bestTime = time;
    }
  }

  return best;
}

export function duplicateWindowStart(
  publishedAt: string,
  windowDays: number = SELECTION_DUPLICATE_WINDOW_DAYS,
): string {
  const parsed = Date.parse(publishedAt);
  const base = Number.isNaN(parsed) ? Date.now() : parsed;
  return new Date(base - windowDays * 86_400_000).toISOString();
}

export function preScoreCandidate(
  title: string,
  url: string,
): { score: number; forcedSkip: boolean } {
  const urlKind = classifyUrl(url);
  const titleHasMechanism = MECHANISM_ANY_PATTERN.test(title);
  let score = 50;

  if (RELEASE_TITLE_PATTERN.test(title)) {
    score -= TITLE_MECHANISM_ANY_PATTERN.test(title) ? 15 : 30;
  }
  if (urlKind === "docs") score -= 30;
  else if (urlKind === "archive") score -= 25;
  else if (urlKind === "release" || urlKind === "podcast") score -= 20;

  if (titleHasMechanism) score += 10;

  const clamped = Math.min(100, Math.max(0, score));
  const forcedSkip = (urlKind === "docs" || urlKind === "archive") && !titleHasMechanism;
  return { score: clamped, forcedSkip };
}

export function formatSelectionReason(reasons: string[]): string {
  return reasons.slice(0, 3).join("; ").slice(0, 500);
}
