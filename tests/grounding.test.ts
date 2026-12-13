import { describe, expect, it } from "vitest";
import { FIXTURE_ARTICLES } from "../src/content/fixtures";
import type { Block, Explanation } from "../src/domain/explanation";
import type { SourceBlock } from "../src/domain/source";
import { attemptGeneration, checkEditorialRules } from "../src/pipeline/generate";
import {
  buildSourceIndex,
  checkGrounding,
  normalizeForMatch,
  quoteIsGrounded,
  ungroundedQuantities,
} from "../src/pipeline/grounding";
import { buildUserPrompt, PROMPT_VERSION, type GenerationMaterial } from "../src/pipeline/prompt";

function sourceOf(...texts: string[]) {
  const blocks: SourceBlock[] = texts.map((text, index) => ({
    id: `b${index + 1}`,
    kind: "paragraph",
    text,
    sourceUrl: "https://example.com/post",
    headingPath: [],
  }));
  return buildSourceIndex("Example post", blocks);
}

describe("normalizeForMatch", () => {
  it("folds typographic quotes, dashes, thousands separators, case, and whitespace", () => {
    expect(normalizeForMatch("“Cache  HITS” — rose to 1,500,000\nrequests"))
      .toBe('"cache hits" - rose to 1500000 requests');
  });
});

describe("ungroundedQuantities", () => {
  const source = sourceOf(
    "p99 latency fell from 710 ms to 150 ms after the change, and cache hits rose by 40 percent.",
    "Throughput doubled while the fleet served 1,500 requests per second on HTTP/2 with SHA-256 checks.",
  );

  it("accepts figures the source states, in any common spelling", () => {
    expect(ungroundedQuantities("Latency fell from 710 milliseconds to 150 ms.", source)).toEqual([]);
    expect(ungroundedQuantities("Cache hits rose 40%.", source)).toEqual([]);
    expect(ungroundedQuantities("Throughput rose 2x.", source)).toEqual([]);
    expect(ungroundedQuantities("The fleet served 1.5k requests per second.", source)).toEqual([]);
  });

  it("flags measured figures the source never states", () => {
    expect(ungroundedQuantities("Cache hits rose 93.7% and p50 fell to 12 ms.", source))
      .toEqual(["93.7%", "12 ms"]);
    expect(ungroundedQuantities("It handled 37000 jobs.", source)).toEqual(["37000"]);
  });

  it("ignores identifiers, calendar years, and counts without a unit", () => {
    expect(
      ungroundedQuantities("HTTP/2, SHA-256, S3, p99, and IPv6 shipped in 2024 across 3 regions.", source),
    ).toEqual([]);
  });
});

describe("quoteIsGrounded", () => {
  const source = sourceOf("We kept the connection pool warm, and the tail latency stopped spiking at night.");

  it("accepts an exact quote with typographic quotes and different spacing", () => {
    expect(quoteIsGrounded("“We kept the  connection pool warm, and the tail latency stopped spiking”", source)).toBe(true);
  });

  it("accepts a quote with an elision when every fragment is in the source", () => {
    expect(quoteIsGrounded("We kept the connection pool warm ... stopped spiking at night", source)).toBe(true);
  });

  it("rejects a quote the source does not contain", () => {
    expect(quoteIsGrounded("We rewrote the connection pool in Rust and latency vanished.", source)).toBe(false);
  });
});

const clean = FIXTURE_ARTICLES.find((item) => item.article.slug === "magicroute-routing-without-physical-routers");
if (!clean?.explanation || !clean.snapshot) throw new Error("grounding tests need the MagicRoute fixture");
const cleanExplanation: Explanation = clean.explanation;
const material: GenerationMaterial = {
  articleTitle: clean.article.originalTitle,
  articleUrl: clean.article.canonicalUrl,
  articlePublishedAt: clean.article.publishedAt,
  sourceName: clean.source.name,
  snapshot: {
    articleId: clean.article.id,
    title: clean.article.originalTitle,
    url: clean.article.canonicalUrl,
    fetchedAt: "2026-10-19T00:00:00.000Z",
    extractorVersion: "test",
    wordCount: 300,
    blocks: clean.snapshot.blocks,
  },
  links: cleanExplanation.sources
    .filter((source) => source.url !== clean.article.canonicalUrl)
    .map((source) => ({ url: source.url, host: new URL(source.url).host })),
};

function withBlock(block: Block): Explanation {
  const copy = structuredClone(cleanExplanation);
  copy.sections[0]!.blocks.push(block);
  return copy;
}

function modelReturning(explanation: Explanation): Ai {
  return { run: async () => ({ response: JSON.stringify(explanation) }) } as unknown as Ai;
}

describe("checkGrounding on a reviewed fixture", () => {
  it("finds nothing to flag in an explainer written from its source", () => {
    expect(checkGrounding(cleanExplanation, material.snapshot)).toEqual({ quotes: [], figures: [] });
    expect(checkEditorialRules(cleanExplanation, material, { enforceFigures: true })).toEqual([]);
  });

  it("ignores illustrative numbers in the ELI5 and figures inside code", () => {
    const copy = withBlock({ type: "p", runs: [{ text: "Set timeout to 250 ms", code: true }] });
    copy.eli5.body = [{ type: "p", runs: [{ text: "Picture 40% of the cashiers going home." }] }];
    expect(checkGrounding(copy, material.snapshot).figures).toEqual([]);
  });

  it("locates an invented figure and an invented quote", () => {
    const copy = withBlock({ type: "p", runs: [{ text: "Routing cost fell 93.7% in the first month." }] });
    copy.sections[1]!.blocks.push({ type: "quote", runs: [{ text: "This saved us millions of dollars overnight." }] });
    const report = checkGrounding(copy, material.snapshot);
    const added = copy.sections[0]!.blocks.length - 1;
    expect(report.figures).toEqual([
      expect.objectContaining({ path: `sections.0.blocks.${added}`, message: expect.stringContaining('"93.7%"') }),
    ]);
    expect(report.quotes).toEqual([
      expect.objectContaining({ path: `sections.1.blocks.${copy.sections[1]!.blocks.length - 1}` }),
    ]);
  });
});

describe("grounding in the generation gate", () => {
  it("rejects a quote block that is not in the source", async () => {
    const result = await attemptGeneration(
      modelReturning(withBlock({ type: "quote", runs: [{ text: "We never had a single outage after the migration." }] })),
      "test-model", material, null,
    );
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toContain("Quote does not appear in the source excerpt");
  });

  it("records an unsupported figure as a warning by default", async () => {
    const result = await attemptGeneration(
      modelReturning(withBlock({ type: "p", runs: [{ text: "Routing cost fell 93.7% in the first month." }] })),
      "test-model", material, null,
    );
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([expect.objectContaining({ message: expect.stringContaining('"93.7%"') })]);
  });

  it("rejects an unsupported figure when figure enforcement is on", async () => {
    const result = await attemptGeneration(
      modelReturning(withBlock({ type: "p", runs: [{ text: "Routing cost fell 93.7% in the first month." }] })),
      "test-model", material, null, { GROUNDING_ENFORCE_FIGURES: "true" },
    );
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toContain("Use only figures the source states");
  });

  it("tells the model the quote and figure rules under a new prompt version", () => {
    expect(PROMPT_VERSION).toBe("explain-2");
    const prompt = buildUserPrompt(material);
    expect(prompt).toContain("A quote block copies the source excerpt word for word");
    expect(prompt).toContain("must appear in the source excerpt");
  });
});
