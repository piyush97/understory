import { TOPIC_IDS } from "../content/topics";
import {
  explanationSchema,
  validateExplanation,
  type Block,
  type Explanation,
  type ValidationIssue,
} from "../domain/explanation";
import { buildGenerationMessages, VALID_CITE_IDS_TEXT, type GenerationMaterial } from "./prompt";
import { checkGrounding } from "./grounding";
import { bool } from "../shared/env";

const EXPLANATION_JSON_SCHEMA = toGrammarSchema(explanationSchema.toJSONSchema());

/**
 * Workers AI compiles json_schema with xgrammar, which rejects a string that
 * combines format, pattern, and length limits (error 8007). Keep the most
 * specific constraint for decoding; validateExplanation still enforces the
 * full Zod schema on the output.
 */
export function toGrammarSchema(node: unknown): any {
  if (Array.isArray(node)) return node.map(toGrammarSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) out[key] = toGrammarSchema(value);
  if (typeof out.format === "string") delete out.pattern;
  if (typeof out.format === "string" || typeof out.pattern === "string") {
    delete out.minLength;
    delete out.maxLength;
  }
  return out;
}

/** neurons is the model's own billed count, present only when Workers AI reports it. */
type TokenUsage = { inputTokens: number | null; outputTokens: number | null; neurons?: number };

export type GenerationAttempt = {
  ok: boolean;
  explanation: Explanation | null;
  issues: ValidationIssue[];
  rawText: string;
  usage: TokenUsage | null;
  /** Malformed or empty output is sampling noise; a later fresh attempt can succeed. */
  retryable?: boolean;
  /** The output hit the token limit: re-prompting with the same max_tokens cannot fix it. */
  truncated?: boolean;
  /** Figures the source never states, recorded but not rejected unless GROUNDING_ENFORCE_FIGURES is on. */
  warnings?: ValidationIssue[];
};

export async function attemptGeneration(
  ai: Ai,
  model: string,
  material: GenerationMaterial,
  previous: { rawText: string; issues: ValidationIssue[] } | null,
  env?: { AI_STUB?: string; GROUNDING_ENFORCE_FIGURES?: string },
): Promise<GenerationAttempt> {
  const enforceFigures = bool(env?.GROUNDING_ENFORCE_FIGURES);
  const messages = buildGenerationMessages(material);
  if (previous) {
    messages.push({
      role: "user",
      content: `The previous attempt was rejected by the editor. Fix every issue and return the corrected JSON object only. Do not add commentary.

Valid cite ids: ${VALID_CITE_IDS_TEXT}. Any other cite id, including a block id, is rejected.

Issues:\n${previous.issues
        .slice(0, 24)
        .map((issue) => `- ${issue.path}: ${issue.message}`)
        .join("\n")}\n\nPrevious output:\n${previous.rawText.slice(0, 8_000)}`,
    });
  }

  // Dev-only: AI_STUB="true" fabricates a deterministic model response so the
  // pipeline can run locally without Workers AI. Unset (or "false") keeps the
  // real call byte-for-byte unchanged.
  const response = bool(env?.AI_STUB)
    ? { response: JSON.stringify(buildStubExplanation(material)) }
    : ((await ai.run(model, {
        messages,
        max_tokens: 8_192,
        temperature: 0.35,
        response_format: { type: "json_schema", json_schema: EXPLANATION_JSON_SCHEMA },
        // Reasoning models (gemma-4) otherwise spend the whole output budget thinking.
        chat_template_kwargs: { enable_thinking: false },
      })) as unknown);

  const output = readModelOutput(response);
  const rawText = output.text;
  const truncated = output.finishReason === "length";
  if (rawText.trim().length === 0) {
    return {
      ok: false,
      explanation: null,
      issues: [{ path: "(root)", message: emptyOutputMessage(output) }],
      rawText,
      usage: toTokenUsage(output.usage),
      retryable: true,
      truncated,
    };
  }

  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    return {
      ok: false,
      explanation: null,
      issues: withFinishIssue(
        [{ path: "(root)", message: "Model did not return a parseable JSON object" }],
        output.finishReason,
      ),
      rawText,
      usage: toTokenUsage(output.usage),
      retryable: true,
      truncated,
    };
  }

  const validation = validateExplanation(parsed);
  if (!validation.ok) {
    const repaired = stripUnknownCites(parsed);
    const repairedValidation = validateExplanation(repaired);
    if (repairedValidation.ok) {
      const review = reviewExplanation(repairedValidation.value, material, enforceFigures);
      const semanticIssues = review.issues;
      if (semanticIssues.length > 0) {
        return {
          ok: false,
          explanation: null,
          issues: semanticIssues,
          rawText,
          usage: toTokenUsage(output.usage),
          truncated,
          retryable: truncated,
        };
      }

      return {
        ok: true,
        explanation: finalizeExplanation(repairedValidation.value, material),
        issues: [],
        rawText,
        usage: toTokenUsage(output.usage),
        warnings: review.warnings,
      };
    }

    return {
      ok: false,
      explanation: null,
      issues: withFinishIssue(repairedValidation.issues, output.finishReason),
      rawText,
      usage: toTokenUsage(output.usage),
      truncated,
      retryable: truncated,
    };
  }

  const review = reviewExplanation(validation.value, material, enforceFigures);
  const semanticIssues = review.issues;
  if (semanticIssues.length > 0) {
    return {
      ok: false,
      explanation: null,
      issues: semanticIssues,
      rawText,
      usage: toTokenUsage(output.usage),
      truncated,
      retryable: truncated,
    };
  }

  return {
    ok: true,
    explanation: finalizeExplanation(validation.value, material),
    issues: [],
    rawText,
    usage: toTokenUsage(output.usage),
    warnings: review.warnings,
  };
}

/**
 * Deterministic stand-in for a model response. It reads only the material the
 * prompt would have carried, so the same input always produces the same JSON.
 */
export function buildStubExplanation(material: GenerationMaterial): Explanation {
  const title = (
    material.articleTitle.trim() ||
    material.snapshot.title.trim() ||
    "the source article"
  ).slice(0, 80);
  const blockIds = material.snapshot.blocks.map((block) => block.id).slice(0, 4);
  const evidence = blockIds.length > 0 ? blockIds.join(", ") : "none";

  return {
    schemaVersion: "1",
    contextHeadline: `Stub explainer for ${title}`.slice(0, 90),
    dek: "Deterministic stub prose stands in for a model response during local development.",
    oneSentence: "This placeholder lets local workers exercise the generation path without Workers AI.",
    tldr: [
      "The stub returns fixed JSON so local generation runs stay reproducible.",
      "Every cited block id below comes from the supplied source snapshot.",
      "Production stays on the real model because the stub flag is unset.",
    ],
    sections: [
      {
        id: "stub-context",
        title: "Context",
        blocks: [{ type: "p", runs: [{ text: `${title} is explained here with deterministic stub text.`, cite: "s1" }] }],
      },
      {
        id: "stub-mechanism",
        title: "Mechanism",
        blocks: [{ type: "p", runs: [{ text: `Source blocks ${evidence} back the claims in this stub.`, cite: "s1" }] }],
      },
      {
        id: "stub-limits",
        title: "Limits",
        blocks: [
          {
            type: "note",
            tone: "warning",
            title: "Placeholder",
            runs: [{ text: "This content exists only for local development and is never published.", cite: "s1" }],
          },
        ],
      },
    ],
    diagram: {
      kind: "flow",
      title: "Stub generation flow",
      description: "A deterministic local stub stands in for the model response.",
      conceptual: true,
      nodes: [
        { id: "source", label: "Source article", cite: "s1" },
        { id: "explainer", label: "Stub explainer", cite: "s1" },
      ],
      edges: [{ from: "source", to: "explainer", cite: "s1" }],
    },
    eli5: {
      body: [
        {
          type: "p",
          runs: [{ text: "The stub pretends to be the model so the rest of the pipeline can run." }],
        },
      ],
      limit: "This only runs locally and says nothing about real model quality.",
    },
    tradeoffs: [
      {
        title: "Determinism",
        body: "Fixed output makes local runs reproducible but unrepresentative of a real model.",
      },
    ],
    whenUseful: ["Exercising the generation path during local development."],
    caveats: [`Stub output cites source blocks: ${evidence}.`],
    sources: [
      {
        id: "s1",
        label: title,
        url: material.articleUrl,
        ...(blockIds.length > 0 ? { evidenceIds: blockIds } : {}),
      },
    ],
    readingMinutes: 2,
    topic: TOPIC_IDS[0] ?? "ai-infrastructure",
  };
}

export function stripUnknownCites(input: unknown): unknown {
  const record = asRecord(input);
  if (!record) return input;

  const allowed = new Set<string>();
  for (const source of asArray(record.sources)) {
    const sourceRecord = asRecord(source);
    if (sourceRecord && typeof sourceRecord.id === "string") allowed.add(sourceRecord.id);
  }
  if (allowed.size === 0) return input;

  const repaired = structuredClone(record);
  for (const section of asArray(repaired.sections)) {
    const sectionRecord = asRecord(section);
    if (!sectionRecord) continue;
    for (const block of asArray(sectionRecord.blocks)) stripBlockCites(block, allowed);
  }

  const eli5 = asRecord(repaired.eli5);
  if (eli5) {
    for (const block of asArray(eli5.body)) stripBlockCites(block, allowed);
  }

  const diagram = asRecord(repaired.diagram);
  if (diagram) {
    for (const node of asArray(diagram.nodes)) stripCite(asRecord(node), allowed);
    for (const edge of asArray(diagram.edges)) stripCite(asRecord(edge), allowed);
  }

  return repaired;
}

function stripBlockCites(value: unknown, allowed: Set<string>): void {
  const block = asRecord(value);
  if (!block) return;

  if (block.type === "list") {
    for (const item of asArray(block.items)) {
      for (const run of asArray(item)) stripCite(asRecord(run), allowed);
    }
    return;
  }

  if (block.type === "p" || block.type === "quote" || block.type === "note") {
    for (const run of asArray(block.runs)) stripCite(asRecord(run), allowed);
  }
}

function stripCite(holder: Record<string, unknown> | null, allowed: Set<string>): void {
  if (holder && typeof holder.cite === "string" && !allowed.has(holder.cite)) {
    delete holder.cite;
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Editorial rules plus source grounding. A quote block that is not in the
 * source is always an issue. Figures the source never states are issues only
 * when enforceFigures is set; otherwise they come back as warnings so they can
 * be recorded in provenance and measured before enforcement.
 */
export function reviewExplanation(
  explanation: Explanation,
  material: GenerationMaterial,
  enforceFigures = false,
): { issues: ValidationIssue[]; warnings: ValidationIssue[] } {
  const grounding = checkGrounding(explanation, material.snapshot);
  const issues = [...structuralIssues(explanation, material), ...grounding.quotes];
  if (enforceFigures) return { issues: [...issues, ...grounding.figures], warnings: [] };
  return { issues, warnings: grounding.figures };
}

export function checkEditorialRules(
  explanation: Explanation,
  material: GenerationMaterial,
  options: { enforceFigures?: boolean } = {},
): ValidationIssue[] {
  return reviewExplanation(explanation, material, options.enforceFigures).issues;
}

function structuralIssues(
  explanation: Explanation,
  material: GenerationMaterial,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const allowedUrls = new Set([material.articleUrl, ...material.links.map((link) => link.url)]);
  const topicIds = new Set(TOPIC_IDS);

  const firstSource = explanation.sources[0];
  if (!firstSource || firstSource.url !== material.articleUrl) {
    issues.push({
      path: "sources.0.url",
      message: "s1 must be the original article URL",
    });
  }
  if (firstSource && firstSource.id !== "s1") {
    issues.push({ path: "sources.0.id", message: "The original article must use source id s1" });
  }

  const blockIds = new Set(material.snapshot.blocks.map((block) => block.id));
  for (const [index, source] of explanation.sources.entries()) {
    for (const evidenceId of source.evidenceIds ?? []) {
      if (!blockIds.has(evidenceId)) {
        issues.push({
          path: `sources.${index}.evidenceIds`,
          message: `Evidence id ${evidenceId} was not in the source excerpt`,
        });
      }
    }
  }

  for (const [index, source] of explanation.sources.entries()) {
    if (!allowedUrls.has(source.url)) {
      issues.push({
        path: `sources.${index}.url`,
        message: `Source URL was not in the provided material: ${source.url}`,
      });
    }
  }

  if (!topicIds.has(explanation.topic)) {
    issues.push({ path: "topic", message: `Topic ${explanation.topic} is not in the allowed list` });
  }

  if (explanation.sections.length < 3) {
    issues.push({ path: "sections", message: "Use at least three sections" });
  }

  if (explanation.tldr.length < 3) {
    issues.push({ path: "tldr", message: "Use at least three TL;DR bullets" });
  }

  return issues;
}

export function finalizeExplanation(
  explanation: Explanation,
  material?: GenerationMaterial,
): Explanation {
  const words = countWords(explanation);
  const readingMinutes = Math.max(2, Math.min(20, Math.round(words / 230)));
  if (!material) return { ...explanation, readingMinutes };

  const blocksById = new Map(material.snapshot.blocks.map((block) => [block.id, block]));
  const sources = explanation.sources.map((source) => {
    if (source.sectionPath || !source.evidenceIds?.length) return source;
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const id of source.evidenceIds) {
      const block = blocksById.get(id);
      const joined = block?.headingPath.map((part) => part.trim()).filter(Boolean).join(" > ");
      if (joined && !seen.has(joined)) {
        seen.add(joined);
        paths.push(joined);
        if (paths.length >= 2) break;
      }
    }
    if (paths.length === 0) return source;
    return { ...source, sectionPath: paths.join(" · ").slice(0, 180) };
  });

  return { ...explanation, sources, readingMinutes };
}

export function countWords(explanation: Explanation): number {
  const chunks: string[] = [];
  for (const section of explanation.sections) {
    for (const block of section.blocks) collectBlockText(block, chunks);
  }
  for (const block of explanation.eli5.body) collectBlockText(block, chunks);
  chunks.push(explanation.dek, explanation.oneSentence, ...explanation.tldr);
  return Math.max(
    1,
    chunks
      .join(" ")
      .split(/\s+/)
      .filter(Boolean).length,
  );
}

function collectBlockText(block: Block, chunks: string[]): void {
  switch (block.type) {
    case "p":
    case "quote":
      chunks.push(block.runs.map((run) => run.text).join(" "));
      break;
    case "list":
      for (const item of block.items) chunks.push(item.map((run) => run.text).join(" "));
      break;
    case "code":
      chunks.push(block.code);
      break;
    case "note":
      chunks.push(block.runs.map((run) => run.text).join(" "));
      break;
  }
}

export function extractJsonObject(raw: string): unknown {
  const withoutFences = raw
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/, "")
    .trim();
  const start = withoutFences.indexOf("{");
  const end = withoutFences.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(withoutFences.slice(start, end + 1));
  } catch {
    return null;
  }
}

type ModelUsage = { prompt_tokens?: number; completion_tokens?: number; neurons?: number };

type ModelOutput = {
  text: string;
  reasoning: string;
  finishReason: string | null;
  usage: ModelUsage | null;
};

function emptyModelOutput(): ModelOutput {
  return { text: "", reasoning: "", finishReason: null, usage: null };
}

function readModelOutput(value: unknown, depth = 0): ModelOutput {
  if (typeof value === "string") {
    return { text: value, reasoning: "", finishReason: null, usage: null };
  }
  if (depth > 6) return emptyModelOutput();

  const record = asRecord(value);
  if (!record) return emptyModelOutput();

  const usage = readUsage(record.usage);
  const finishReason = firstString(record.finish_reason, record.stop_reason);

  if (typeof record.response === "string") {
    return { text: record.response, reasoning: "", finishReason, usage };
  }

  if (Array.isArray(record.choices)) {
    let reasoning = "";
    let choiceFinishReason = finishReason;
    for (const choice of record.choices) {
      const choiceRecord = asRecord(choice);
      if (!choiceRecord) continue;
      choiceFinishReason = firstString(choiceRecord.finish_reason, choiceFinishReason);

      const message = asRecord(choiceRecord.message);
      if (message) {
        const reasoningText = firstString(message.reasoning_content, message.reasoning);
        if (reasoningText) reasoning = reasoningText;
        const text = contentText(message.content);
        if (text.trim()) {
          return { text, reasoning, finishReason: choiceFinishReason, usage };
        }
      }

      const completionText = contentText(choiceRecord.text);
      if (completionText.trim()) {
        return { text: completionText, reasoning, finishReason: choiceFinishReason, usage };
      }
    }
    return { text: "", reasoning, finishReason: choiceFinishReason, usage };
  }

  const nestedMessage = asRecord(record.message);
  if (nestedMessage) {
    const reasoning = firstString(nestedMessage.reasoning_content, nestedMessage.reasoning);
    const text = contentText(nestedMessage.content);
    if (text.trim()) {
      return { text, reasoning, finishReason, usage };
    }
    return { text: "", reasoning, finishReason, usage };
  }

  if (isRecord(record.response)) {
    const nested = readModelOutput(record.response, depth + 1);
    const mergedUsage = usage ?? nested.usage;
    if (nested.text.trim() || nested.reasoning) {
      return { ...nested, usage: mergedUsage };
    }
    if (!looksLikeEnvelope(record.response)) {
      return {
        text: JSON.stringify(record.response),
        reasoning: "",
        finishReason,
        usage: mergedUsage,
      };
    }
    return { text: "", reasoning: nested.reasoning, finishReason: nested.finishReason, usage: mergedUsage };
  }

  if (typeof record.text === "string") {
    return { text: record.text, reasoning: "", finishReason, usage };
  }

  return { text: "", reasoning: "", finishReason, usage };
}

function looksLikeEnvelope(value: Record<string, unknown>): boolean {
  return "choices" in value || "message" in value || "response" in value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return asRecord(value) !== null;
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        const partRecord = asRecord(part);
        return partRecord && typeof partRecord.text === "string" ? partRecord.text : "";
      })
      .join("");
  }
  const record = asRecord(value);
  return record && typeof record.text === "string" ? record.text : "";
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return "";
}

function readUsage(value: unknown): ModelUsage | null {
  const record = asRecord(value);
  if (!record) return null;
  const promptTokens = typeof record.prompt_tokens === "number" ? record.prompt_tokens : undefined;
  const completionTokens =
    typeof record.completion_tokens === "number" ? record.completion_tokens : undefined;
  const neurons =
    typeof record.neurons === "number" && Number.isFinite(record.neurons) && record.neurons >= 0
      ? record.neurons
      : undefined;
  if (promptTokens === undefined && completionTokens === undefined && neurons === undefined) return null;
  return { prompt_tokens: promptTokens, completion_tokens: completionTokens, neurons };
}

function withFinishIssue(issues: ValidationIssue[], finishReason: string | null): ValidationIssue[] {
  if (finishReason !== "length") return issues;
  return [
    {
      path: "(root)",
      message: "Model output hit the token limit before the JSON was complete; retry with a larger max_tokens.",
    },
    ...issues,
  ];
}

function emptyOutputMessage(output: ModelOutput): string {
  if (output.reasoning.trim().length > 0) {
    return "Model spent its output budget on reasoning before returning JSON; increase max_tokens or disable reasoning.";
  }
  if (output.finishReason === "length") {
    return "Model output was truncated before returning JSON; increase max_tokens.";
  }
  return "Model did not return any text.";
}

function toTokenUsage(usage: ModelUsage | null): TokenUsage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.prompt_tokens ?? null,
    outputTokens: usage.completion_tokens ?? null,
    ...(usage.neurons === undefined ? {} : { neurons: usage.neurons }),
  };
}

// @cf/qwen/qwen3-30b-a3b-fp8 was deprecated on 2026-11-20 (Workers AI error 5028).
// Gemma 4 supports response_format json_schema and is not deprecated:
// https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
export const DEFAULT_AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";

// Neurons per million tokens, from Workers AI pricing:
// https://developers.cloudflare.com/workers-ai/platform/pricing/
// A neurons count reported by Workers AI wins over the rate table. Unknown
// models without one fall back to the caller's conservative estimate.
const NEURON_RATES: Record<string, { input: number; output: number }> = {
  "@cf/google/gemma-4-26b-a4b-it": { input: 9091, output: 27273 },
};

export function neuronsFromUsage(
  usage: GenerationAttempt["usage"],
  model = DEFAULT_AI_MODEL,
): number | null {
  if (usage?.neurons !== undefined) return Math.ceil(usage.neurons);
  const rate = NEURON_RATES[model];
  if (!rate || !usage || (usage.inputTokens === null && usage.outputTokens === null)) return null;
  return Math.ceil(((usage.inputTokens ?? 0) * rate.input + (usage.outputTokens ?? 0) * rate.output) / 1_000_000);
}
