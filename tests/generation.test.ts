import { describe, expect, it } from "vitest";
import { FIXTURE_ARTICLES } from "../src/content/fixtures";
import type { Explanation } from "../src/domain/explanation";
import {
  checkEditorialRules,
  countWords,
  extractJsonObject,
  finalizeExplanation,
  attemptGeneration,
} from "../src/pipeline/generate";
import { validateExplanation } from "../src/domain/explanation";
import { dailyNeuronBudget } from "../src/shared/env";
import { buildGenerationMessages, type GenerationMaterial } from "../src/pipeline/prompt";

const published = FIXTURE_ARTICLES.filter((fixture) => fixture.article.status === "published");
const fixture = published[0];
const explanation = fixture?.explanation as Explanation;

const material: GenerationMaterial = {
  articleTitle: fixture?.article.originalTitle ?? "Example",
  articleUrl: fixture?.article.canonicalUrl ?? "https://example.com/post",
  articlePublishedAt: fixture?.article.publishedAt ?? "2026-10-19T00:00:00.000Z",
  sourceName: fixture?.source.name ?? "Example",
  snapshot: {
    articleId: fixture?.article.id ?? "art_example",
    title: fixture?.article.originalTitle ?? "Example",
    url: fixture?.article.canonicalUrl ?? "https://example.com/post",
    fetchedAt: "2026-10-19T00:00:00.000Z",
    extractorVersion: "test",
    wordCount: 100,
    blocks: fixture?.snapshot?.blocks ?? [
      {
        id: "b1",
        kind: "paragraph",
        text: "Example material.",
        sourceUrl: "https://example.com/post",
        headingPath: [],
      },
    ],
  },
  links: [
    { url: "https://example.com/docs", host: "example.com" },
    {
      url: "https://docs.claude.com/en/docs/build-with-claude/prompt-caching",
      host: "docs.claude.com",
    },
    { url: "https://blog.cloudflare.com/ai-code-review/", host: "blog.cloudflare.com" },
  ],
};

describe("model output handling", () => {
  it("parses a plain JSON object, fenced JSON, and leading commentary", () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Here you go:\n{"a":1}\nDone.')).toEqual({ a: 1 });
  });

  it("returns null for truncated or non-object output", () => {
    expect(extractJsonObject('{"a":')).toBeNull();
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject("[]")).toBeNull();
  });

  it("recomputes reading time from the final prose", () => {
    const finalized = finalizeExplanation({ ...explanation, readingMinutes: 40 });
    expect(finalized.readingMinutes).toBe(
      Math.max(2, Math.min(20, Math.round(countWords(explanation) / 230))),
    );
  });
});

describe("editorial checks", () => {
  it("accepts a reviewed explanation written for its source", () => {
    expect(checkEditorialRules(explanation, material)).toEqual([]);
  });

  it("rejects a source url the pipeline did not provide", () => {
    const broken = structuredClone(explanation);
    const source = broken.sources[0];
    if (!source) throw new Error("fixture shape changed");
    source.url = "https://invented.example/paper";
    const issues = checkEditorialRules(broken, material);
    expect(issues.some((issue) => issue.path.startsWith("sources.0"))).toBe(true);
  });

  it("requires s1 to be the original article", () => {
    const broken = structuredClone(explanation);
    const source = broken.sources[0];
    if (!source) throw new Error("fixture shape changed");
    source.url = material.links[0]?.url ?? "https://example.com/docs";
    const issues = checkEditorialRules(broken, material);
    expect(issues.some((issue) => issue.message.includes("original article"))).toBe(true);
  });

  it("rejects an unknown topic", () => {
    const issues = checkEditorialRules({ ...explanation, topic: "not-a-topic" }, material);
    expect(issues.some((issue) => issue.path === "topic")).toBe(true);
  });

  it("rejects invented evidence block ids", () => {
    const broken = structuredClone(explanation);
    const source = broken.sources[0];
    if (!source) throw new Error("fixture shape changed");
    source.evidenceIds = ["b999"];
    const issues = checkEditorialRules(broken, material);
    expect(issues.some((issue) => issue.path === "sources.0.evidenceIds")).toBe(true);
  });
});

describe("prompt construction", () => {
  it("includes source block ids, the canonical url, and the allowed topic list", () => {
    const messages = buildGenerationMessages(material);
    expect(messages).toHaveLength(2);
    const user = messages[1]?.content ?? "";
    expect(user).toContain(material.articleUrl);
    expect(user).toContain(`[${material.snapshot.blocks[0]?.id}]`);
    expect(user).toContain("ai-infrastructure");
    expect(user).toContain("Only use the allowed source urls");
  });

  it("lists the exact valid cite ids and warns that other ids are rejected", () => {
    const messages = buildGenerationMessages(material);
    const user = messages[1]?.content ?? "";
    expect(user).toContain("Valid cite ids: s1, s2, s3, s4");
    expect(user).toContain("Any other cite id, including a block id, is rejected");
    expect(user).toContain("Never use a block id such as b1 in cite");
  });
});

describe("model calls", () => {
  it("accepts a valid JSON response and reports token usage", async () => {
    const ai = {
      run: async () => ({
        response: JSON.stringify(explanation),
        usage: { prompt_tokens: 1200, completion_tokens: 800 },
      }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(true);
    expect(result.explanation?.contextHeadline).toBe(explanation.contextHeadline);
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 800 });
  });

  it("keeps the neurons count Workers AI reports and ignores invalid ones", async () => {
    const run = (neurons: unknown) => attemptGeneration({
      run: async () => ({ response: JSON.stringify(explanation), usage: { prompt_tokens: 1200, completion_tokens: 800, neurons } }),
    } as unknown as Ai, "test-model", material, null);
    expect((await run(41.5)).usage).toEqual({ inputTokens: 1200, outputTokens: 800, neurons: 41.5 });
    for (const invalid of [-1, Number.NaN, "41", null]) {
      expect((await run(invalid)).usage).toEqual({ inputTokens: 1200, outputTokens: 800 });
    }
  });

  it("requests a response that follows the explanation schema", async () => {
    let request: Record<string, unknown> | undefined;
    const ai = {
      run: async (_model: string, input: Record<string, unknown>) => {
        request = input;
        return {
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(explanation) },
            },
          ],
        };
      },
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(true);
    const format = request?.response_format as
      | { type?: string; json_schema?: { properties?: Record<string, unknown> } }
      | undefined;
    expect(format?.type).toBe("json_schema");
    expect(format?.json_schema?.properties?.sections).toBeTruthy();
    expect(request?.chat_template_kwargs).toEqual({ enable_thinking: false });
    // xgrammar (Workers AI error 8007) rejects format, pattern, and length limits on one string.
    const conflicts: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      const kinds = ["format", "pattern"].filter((k) => k in n).length + ("minLength" in n || "maxLength" in n ? 1 : 0);
      if (kinds > 1) conflicts.push(path);
      for (const [key, value] of Object.entries(n)) walk(value, `${path}/${key}`);
    };
    walk(format?.json_schema, "#");
    expect(conflicts).toEqual([]);
  });

  it("reads OpenAI-style chat completion choices", async () => {
    const ai = {
      run: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: JSON.stringify(explanation) },
          },
        ],
        usage: { prompt_tokens: 1200, completion_tokens: 800 },
      }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(true);
    expect(result.explanation?.contextHeadline).toBe(explanation.contextHeadline);
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 800 });
  });

  it("unwraps a chat completion nested under response without throwing", async () => {
    const ai = {
      run: async () => ({
        response: {
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(explanation) },
            },
          ],
          usage: { prompt_tokens: 900, completion_tokens: 700 },
        },
      }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(true);
    expect(result.explanation?.contextHeadline).toBe(explanation.contextHeadline);
    expect(result.usage).toEqual({ inputTokens: 900, outputTokens: 700 });
  });

  it("reports reasoning-only output without throwing", async () => {
    const ai = {
      run: async () => ({
        choices: [
          {
            finish_reason: "length",
            message: {
              role: "assistant",
              content: null,
              reasoning_content: "The source describes a cache hierarchy. I should explain",
            },
          },
        ],
      }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toMatch(/reasoning|output budget/i);
  });

  it("surfaces a token-limit truncation", async () => {
    const ai = {
      run: async () => ({
        choices: [
          {
            finish_reason: "length",
            message: {
              role: "assistant",
              content: '{"schemaVersion":"1","contextHeadline":"A partial answer"',
            },
          },
        ],
      }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => /token limit/i.test(issue.message))).toBe(true);
  });

  it("rejects malformed model output without throwing", async () => {
    const ai = {
      run: async () => ({ response: '{"contextHeadline": "short"' }),
    } as unknown as Ai;
    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toMatch(/parseable JSON/);
    expect(result.retryable).toBe(true);
  });

  it("marks token-limited failures as truncated", async () => {
    const ai = {
      run: async () => ({
        choices: [{ finish_reason: "length", message: { content: '{"contextHeadline": "cut' } }],
      }),
    } as unknown as Ai;
    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.truncated).toBe(true);
  });

  it.each(["schema", "editorial"])("allows a fresh retry after truncated output fails %s validation", async (failure) => {
    const broken = structuredClone(explanation);
    broken.sources[0]!.url = "https://invented.example/post";
    const ai = {
      run: async () => ({ choices: [{ finish_reason: "length", message: {
        content: failure === "schema" ? "{}" : JSON.stringify(broken),
      } }] }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);

    expect(result.ok).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.retryable).toBe(true);
  });

  it("leaves ordinary malformed output unmarked for repair", async () => {
    const ai = {
      run: async () => ({ response: '{"contextHeadline": "short"' }),
    } as unknown as Ai;
    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.truncated).toBeFalsy();
  });

  it("reserves zero as a valid budget kill switch", () => {
    expect(dailyNeuronBudget("0")).toBe(0);
    expect(dailyNeuronBudget("12000")).toBe(9000);
    expect(dailyNeuronBudget("not-a-number")).toBe(8000);
  });
});

describe("AI stub flag", () => {
  const calls: string[] = [];
  const spy = {
    run: async (model: string) => {
      calls.push(model);
      return { response: JSON.stringify(explanation) };
    },
  } as unknown as Ai;

  it("calls the real model when the flag is unset", async () => {
    calls.length = 0;
    const result = await attemptGeneration(spy, "test-model", material, null);
    expect(result.ok).toBe(true);
    expect(calls).toEqual(["test-model"]);
  });

  it("calls the real model when the flag is false", async () => {
    calls.length = 0;
    const result = await attemptGeneration(spy, "test-model", material, null, { AI_STUB: "false" });
    expect(result.ok).toBe(true);
    expect(calls).toEqual(["test-model"]);
  });

  it("skips the model and still returns validated output when the flag is true", async () => {
    let called = false;
    const ai = {
      run: async () => {
        called = true;
        throw new Error("AI must not be called when the stub is enabled");
      },
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null, { AI_STUB: "true" });

    expect(called).toBe(false);
    expect(result.ok).toBe(true);
    expect(result.explanation).not.toBeNull();
    expect(validateExplanation(result.explanation)).toMatchObject({ ok: true });
    expect(result.rawText).toContain(material.articleTitle);
    expect(result.explanation?.sources[0]?.evidenceIds?.length).toBeGreaterThan(0);
  });

  it("is deterministic across two calls with the same input", async () => {
    const ai = { run: async () => { throw new Error("unexpected model call"); } } as unknown as Ai;
    const first = await attemptGeneration(ai, "test-model", material, null, { AI_STUB: "true" });
    const second = await attemptGeneration(ai, "test-model", material, null, { AI_STUB: "true" });
    expect(second.rawText).toBe(first.rawText);
    expect(second.explanation).toEqual(first.explanation);
  });

  it("keeps the malformed-output error path when the flag is unset", async () => {
    const ai = {
      run: async () => ({ response: '{"contextHeadline": "short"' }),
    } as unknown as Ai;
    const result = await attemptGeneration(ai, "test-model", material, null, { AI_STUB: "false" });
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toMatch(/parseable JSON/);
    expect(result.retryable).toBe(true);
  });
});

describe("citation repair", () => {
  it("strips cite ids that are not defined sources when the rest still validates", async () => {
    const broken = structuredClone(explanation);
    const firstBlock = broken.sections[0]?.blocks[0];
    if (!firstBlock || firstBlock.type !== "p") throw new Error("fixture shape changed");
    firstBlock.runs[0]!.cite = "b999";
    broken.diagram.nodes[0]!.cite = "b96";
    const edge = broken.diagram.edges[0];
    if (edge) edge.cite = "b96";

    const ai = {
      run: async () => ({ response: JSON.stringify(broken) }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(true);
    const repairedBlock = result.explanation?.sections[0]?.blocks[0];
    if (!repairedBlock || repairedBlock.type !== "p") throw new Error("fixture shape changed");
    expect(repairedBlock.runs[0]?.cite).toBeUndefined();
    expect(result.explanation?.diagram.nodes[0]?.cite).toBeUndefined();
    expect(result.explanation?.diagram.edges[0]?.cite).toBeUndefined();
  });

  it("reports post-repair issues when the repaired result still fails validation", async () => {
    const broken = structuredClone(explanation);
    const firstBlock = broken.sections[0]?.blocks[0];
    if (!firstBlock || firstBlock.type !== "p") throw new Error("fixture shape changed");
    firstBlock.runs[0]!.cite = "b999";
    const firstSection = broken.sections[0];
    if (!firstSection) throw new Error("fixture shape changed");
    broken.sections.push(structuredClone(firstSection));

    const ai = {
      run: async () => ({ response: JSON.stringify(broken) }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Unknown citation b999"))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Duplicate section id"))).toBe(true);
  });

  it("keeps the real remaining issue visible even when 30 unknown bN citations are stripped", async () => {
    const broken = structuredClone(explanation);
    const section = broken.sections[0]!;
    while (section.blocks.length < 10) {
      section.blocks.push({ type: "p", runs: [{ text: "Paragraph.", cite: "b1" }] });
    }
    for (let i = 0; i < section.blocks.length; i++) {
      const b = section.blocks[i]!;
      if (b.type === "p") {
        b.runs = Array.from({ length: 4 }, (_, j) => ({ text: `Run ${j}.`, cite: `b${i * 4 + j + 1}` }));
      }
    }
    broken.sections.push(structuredClone(section));

    const ai = {
      run: async () => ({ response: JSON.stringify(broken) }),
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, null);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Duplicate section id"))).toBe(true);
    expect(result.issues.some((issue) => /Unknown citation b\d+/.test(issue.message))).toBe(false);
  });

  it("populates source.sectionPath from evidenceIds heading paths", () => {
    const mat: GenerationMaterial = {
      ...material,
      snapshot: {
        ...material.snapshot,
        blocks: [
          { id: "b1", kind: "paragraph", text: "One", sourceUrl: "https://example.com/post", headingPath: ["Architecture", "Control plane"] },
          { id: "b2", kind: "paragraph", text: "Two", sourceUrl: "https://example.com/post", headingPath: ["Benchmarks"] },
        ],
      },
    };
    const ex = structuredClone(explanation);
    ex.sources[0] = { id: "s1", label: "Original", url: mat.articleUrl, evidenceIds: ["b1", "b2"] };
    const finalized = finalizeExplanation(ex, mat);
    expect(finalized.sources[0]?.sectionPath).toBe("Architecture > Control plane · Benchmarks");
  });

  it("includes the valid cite ids in the repair message on the next attempt", async () => {
    let sent: Array<{ role: string; content: string }> = [];
    const ai = {
      run: async (_model: string, input: { messages: Array<{ role: string; content: string }> }) => {
        sent = input.messages;
        return { response: JSON.stringify(explanation) };
      },
    } as unknown as Ai;

    const result = await attemptGeneration(ai, "test-model", material, {
      rawText: "{}",
      issues: [{ path: "sections.0.blocks.0.runs.0.cite", message: "Unknown citation b59" }],
    });

    expect(result.ok).toBe(true);
    const repair = sent.at(-1)?.content ?? "";
    expect(repair).toContain("Valid cite ids: s1, s2, s3, s4");
    expect(repair).toContain("Any other cite id, including a block id, is rejected");
  });
});

import { neuronsFromUsage } from "../src/pipeline/generate";

describe("neuronsFromUsage", () => {
  it("prices tokens at gemma-4-26b-a4b-it rates", () => {
    expect(neuronsFromUsage({ inputTokens: 1_000_000, outputTokens: 0 })).toBe(9091);
    expect(neuronsFromUsage({ inputTokens: 0, outputTokens: 1_000_000 })).toBe(27273);
    expect(neuronsFromUsage({ inputTokens: 9_000, outputTokens: 4_000 })).toBe(191);
  });
  it("prices tokens at gemma-4-26b rates", () => {
    expect(neuronsFromUsage({ inputTokens: 4_633, outputTokens: 1_798 }, "@cf/google/gemma-4-26b-a4b-it")).toBe(92);
  });
  it("falls back to the estimate for models without known rates", () => {
    expect(neuronsFromUsage({ inputTokens: 1000, outputTokens: 1000 }, "@cf/meta/llama-unknown")).toBeNull();
    expect(neuronsFromUsage({ inputTokens: 1000, outputTokens: 1000 }, "@cf/qwen/qwen3-30b-a3b-fp8")).toBeNull();
    expect(neuronsFromUsage({ inputTokens: 1000, outputTokens: 1000 }, "@cf/google/gemma-4-26b-a4b-it")).toBe(37);
  });
  it("prefers the neurons count Workers AI reports over the rate table", () => {
    expect(neuronsFromUsage({ inputTokens: 9_000, outputTokens: 4_000, neurons: 120.2 })).toBe(121);
    expect(neuronsFromUsage({ inputTokens: null, outputTokens: null, neurons: 0 })).toBe(0);
    expect(neuronsFromUsage({ inputTokens: 1000, outputTokens: 1000, neurons: 7 }, "@cf/meta/llama-unknown")).toBe(7);
  });
  it("returns null without usable counts", () => {
    expect(neuronsFromUsage(null)).toBeNull();
    expect(neuronsFromUsage({ inputTokens: null, outputTokens: null })).toBeNull();
  });
});
