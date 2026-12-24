export type HistorySource = "claude" | "codex" | "ollama" | "gemini";

export interface UsageEvent {
  source: HistorySource;
  eventId: string;
  sessionId: string | null;
  occurredAt: string | null;
  model: string | null;
  usage: Record<string, unknown>;
  details: Record<string, unknown>;
}

export interface ExtractedLine {
  event: UsageEvent | null;
  model: string | null;
}

const CLAUDE_DETAILS = [
  "requestId", "requestedModel", "effort", "perTurnEffort", "advisorModel", "version", "entrypoint",
  "cwd", "gitBranch", "isSidechain", "agentId", "attributionAgent", "attributionSkill",
  "attributionMcpServer", "thinkingDurationMs", "quotaLimits", "isApiErrorMessage", "apiErrorStatus"
];
const PROXY_USAGE = [
  "prompt_eval_count", "eval_count", "cached_input_count", "prompt_eval_duration", "eval_duration"
];
const PROXY_DETAILS = ["host", "endpoint", "client", "project"];
const SESSION_ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu;
const USAGE_HINT = /"(?:usage|token_count|turn_context|tokens|prompt_eval_count)"/u;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function isoTime(value: unknown): string | null {
  const date = typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.valueOf()) ? date.toISOString() : null;
}

function pick(row: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => row[key] != null).map((key) => [key, row[key]]));
}

/** Reads the usage a tool reported on one history line. Never returns conversation text. */
export function extractUsageEvent(
  source: HistorySource,
  line: string,
  fileName: string,
  byteOffset: number,
  currentModel: string | null
): ExtractedLine {
  const nothing = { event: null, model: currentModel };
  if (!USAGE_HINT.test(line)) return nothing;
  let row: Record<string, unknown> | null;
  try {
    row = record(JSON.parse(line));
  } catch {
    return nothing;
  }
  if (!row) return nothing;
  const occurredAt = isoTime(row.timestamp);
  const fileSession = SESSION_ID.exec(fileName)?.[0] ?? null;

  if (source === "claude") {
    const message = record(row.message);
    const usage = record(message?.usage);
    const eventId = text(message?.id);
    if (row.type !== "assistant" || !usage || !eventId) return nothing;
    return {
      model: currentModel,
      event: {
        source, eventId, sessionId: text(row.sessionId) ?? fileSession, occurredAt,
        model: text(message?.model), usage,
        details: { ...pick(row, CLAUDE_DETAILS), ...pick(message!, ["stop_reason"]) }
      }
    };
  }

  if (source === "codex") {
    const payload = record(row.payload);
    if (row.type === "turn_context") {
      return { event: null, model: text(payload?.model) ?? currentModel };
    }
    if (payload?.type !== "token_count") return nothing;
    const info = record(payload.info);
    const usage = record(info?.last_token_usage);
    const limits = record(payload.rate_limits);
    if (!usage && !limits) return nothing;
    return {
      model: currentModel,
      event: {
        source, eventId: `${fileName}:${byteOffset}`, sessionId: fileSession, occurredAt,
        model: currentModel, usage: usage ?? {},
        details: {
          ...(limits ? { rate_limits: limits } : {}),
          ...(info ? pick(info, ["total_token_usage", "model_context_window"]) : {})
        }
      }
    };
  }

  if (source === "ollama") {
    const eventId = text(row.id);
    if (row.schema !== 1 || !eventId) return nothing;
    return {
      model: currentModel,
      event: {
        source, eventId, sessionId: null, occurredAt, model: text(row.model),
        usage: pick(row, PROXY_USAGE), details: pick(row, PROXY_DETAILS)
      }
    };
  }

  const tokens = record(row.tokens);
  const messageId = text(row.id);
  if (!tokens || !messageId) return nothing;
  return {
    model: currentModel,
    event: {
      source, eventId: `${fileName}:${messageId}`, sessionId: fileSession, occurredAt,
      model: text(row.model), usage: tokens, details: {}
    }
  };
}
