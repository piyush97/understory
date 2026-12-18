import { validateExplanation, type Explanation } from "../../domain/explanation";

export type Provenance = {
  origin?: string;
  modelId?: string;
  promptVersion?: string;
  schemaVersion?: string;
  generatedAt?: string;
  reviewedBy?: string;
  sourceSnapshotId?: string;
  attempts?: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    neurons?: number;
  };
};

const MAX_CACHE_ENTRIES = 64;
const MAX_CACHED_JSON_LENGTH = 65_536;
const EXPLANATION_CACHE = new Map<string, Explanation>();

export function parseExplanation(value: string): Explanation | null {
  const cached = EXPLANATION_CACHE.get(value);
  if (cached) return cached;

  try {
    const parsed: unknown = JSON.parse(value);
    const result = validateExplanation(parsed);
    if (!result.ok) return null;
    if (value.length <= MAX_CACHED_JSON_LENGTH) {
      if (EXPLANATION_CACHE.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = EXPLANATION_CACHE.keys().next().value;
        if (oldestKey !== undefined) EXPLANATION_CACHE.delete(oldestKey);
      }
      EXPLANATION_CACHE.set(value, result.value);
    }
    return result.value;
  } catch {
    return null;
  }
}

export function parseProvenance(value: string | null | undefined): Provenance {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Provenance) : {};
  } catch {
    return {};
  }
}
