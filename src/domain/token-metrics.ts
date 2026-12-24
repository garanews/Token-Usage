import { encodingForModel, getEncoding, type Tiktoken } from "js-tiktoken";
import type { Source, TokenMetric } from "./types.js";

const encoders = new Map<string, Tiktoken>();
const OPENAI_MODEL_PATTERN = /(?:^|[-_/])(gpt|o[134]|codex)(?:[-_/]|$)/i;

function getOpenAiEncoder(model: string): Tiktoken {
  const cached = encoders.get(model);
  if (cached) {
    return cached;
  }

  let encoder: Tiktoken;
  try {
    encoder = encodingForModel(model as Parameters<typeof encodingForModel>[0]);
  } catch {
    encoder = getEncoding("cl100k_base");
  }
  encoders.set(model, encoder);
  return encoder;
}

export function estimateTypedInput(text: string, model?: string | null): TokenMetric {
  if (model && OPENAI_MODEL_PATTERN.test(model)) {
    return {
      kind: "typed_input",
      value: getOpenAiEncoder(model).encode(text).length,
      quality: "estimated",
      basis: "offline OpenAI tokenizer; typed text only"
    };
  }

  const bytes = new TextEncoder().encode(text).length;
  return {
    kind: "typed_input",
    value: bytes === 0 ? 0 : Math.ceil(bytes / 4),
    quality: "estimated",
    basis: "UTF-8 bytes ÷ 4 heuristic"
  };
}

export function calculateTotalMetric(metrics: TokenMetric[]): TokenMetric {
  const requestInput = metrics.find((metric) => metric.kind === "request_input");
  const output = metrics.find((metric) => metric.kind === "output");

  if (requestInput?.value == null || output?.value == null) {
    return {
      kind: "total",
      value: null,
      quality: "unavailable",
      basis: "requires request input and output"
    };
  }

  return {
    kind: "total",
    value: requestInput.value + output.value,
    quality:
      requestInput.quality === "partial" || output.quality === "partial"
        ? "partial"
        : requestInput.quality === "exact" && output.quality === "exact"
          ? "exact"
          : "estimated",
    basis: "request input + output"
  };
}

// OpenCode's tokens.input already leaves out cache reads and cache writes, so
// subtracting cached_input again would count the cache twice.
const SOURCES_WITH_UNCACHED_REQUEST_INPUT: ReadonlySet<Source> = new Set<Source>(["opencode"]);

/**
 * Tokens actually processed for a turn: request input - cached input + output.
 * Whatever cannot be established is left out and the result is marked partial,
 * so the value is always a lower bound rather than a guess.
 */
export function calculateUncachedUsage(
  source: Source,
  metrics: TokenMetric[]
): Pick<TokenMetric, "value" | "quality"> {
  const requestInput = metrics.find((metric) => metric.kind === "request_input");
  const cachedInput = metrics.find((metric) => metric.kind === "cached_input");
  const output = metrics.find((metric) => metric.kind === "output");

  if (output?.value == null) {
    return { value: null, quality: "partial" };
  }
  if (requestInput?.value == null) {
    return { value: output.value, quality: "partial" };
  }
  if (SOURCES_WITH_UNCACHED_REQUEST_INPUT.has(source)) {
    // Cache writes are processed tokens too, but they are not imported.
    return { value: requestInput.value + output.value, quality: "partial" };
  }
  if (cachedInput?.value == null || cachedInput.value > requestInput.value) {
    return { value: output.value, quality: "partial" };
  }

  const qualities = [requestInput.quality, cachedInput.quality, output.quality];
  return {
    value: requestInput.value - cachedInput.value + output.value,
    quality: qualities.includes("partial")
      ? "partial"
      : qualities.every((quality) => quality === "exact")
        ? "exact"
        : "estimated"
  };
}
