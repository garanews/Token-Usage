import type { NormalizedTurn, TokenMetric } from "../domain/types.js";
import { calculateTotalMetric } from "../domain/token-metrics.js";
import { fingerprint, textPreview, toIso, type ParsedSession } from "./shared.js";

interface OllamaRecord {
  schema?: unknown;
  id?: unknown;
  timestamp?: unknown;
  host?: unknown;
  model?: unknown;
  endpoint?: unknown;
  client?: unknown;
  project?: unknown;
  prompt?: unknown;
  prompt_eval_count?: unknown;
  eval_count?: unknown;
  cached_input_count?: unknown;
  prompt_eval_duration?: unknown;
  eval_duration?: unknown;
}

function exactCount(kind: TokenMetric["kind"], value: unknown): TokenMetric {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? { kind, value, quality: "exact", basis: "Local LLM final response usage" }
    : { kind, value: null, quality: "unavailable", basis: "Local LLM usage not reported" };
}

function cachedInput(value: unknown): TokenMetric {
  const metric = exactCount("cached_input", value);
  return metric.value === null ? { ...metric, basis: "Not logged by proxy" } : metric;
}

export function parseOllamaRecord(value: unknown, sourcePath: string): ParsedSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as OllamaRecord;
  if (row.schema !== 1 || typeof row.id !== "string" || !row.id ||
      typeof row.model !== "string" || !row.model) return null;
  const timestamp = toIso(row.timestamp);
  if (!timestamp) return null;

  const project = typeof row.project === "string" && row.project ? row.project : null;
  const host = typeof row.host === "string" && row.host ? row.host : "default";
  const client = typeof row.client === "string" && row.client ? row.client : "Ollama client";
  const metrics: TokenMetric[] = [
    { kind: "typed_input", value: null, quality: "unavailable", basis: "Not reported by proxy" },
    exactCount("request_input", row.prompt_eval_count),
    cachedInput(row.cached_input_count),
    exactCount("output", row.eval_count),
    { kind: "reasoning_output", value: null, quality: "unavailable", basis: "Not separately reported" }
  ];
  metrics.push(calculateTotalMetric(metrics));
  const id = `ollama:${row.id}`;
  const turn: NormalizedTurn = {
    id,
    source: "ollama",
    sourceSessionId: id,
    sourceTurnId: row.id,
    executionScope: "main",
    timestamp,
    model: row.model,
    provider: `ollama:${host}`,
    project,
    prompt: typeof row.prompt === "string" ? row.prompt : "",
    response: "",
    toolEventCount: 0,
    metrics,
    fingerprint: ""
  };
  turn.fingerprint = fingerprint(turn);
  return {
    session: {
      source: "ollama",
      sourceSessionId: id,
      title: textPreview(client, `Ollama ${row.model}`),
      project,
      startedAt: timestamp,
      updatedAt: timestamp,
      sourcePath,
      fingerprint: fingerprint({ id, turn: turn.fingerprint })
    },
    turns: [turn]
  };
}
