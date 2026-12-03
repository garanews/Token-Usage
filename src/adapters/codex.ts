import type {
  ExecutionScope,
  NormalizedTurn,
  TokenMetric
} from "../domain/types.js";
import { estimateTypedInput } from "../domain/token-metrics.js";
import {
  fingerprint,
  parseJsonLines,
  textPreview,
  toIso,
  type ParsedSession
} from "./shared.js";

interface JsonObject {
  [key: string]: unknown;
}

interface UsageTotals {
  seen: boolean;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
}

interface PendingTurn {
  turnId: string | null;
  timestamp: string | null;
  model: string | null;
  project: string | null;
  prompt: string;
  promptFromUserEvent: boolean;
  hasUserPrompt: boolean;
  replies: string[];
  toolEventCount: number;
  usage: UsageTotals;
}

const INJECTED_CODEX_USER_TAG_PATTERNS: readonly RegExp[] = [
  /<environment_context\b[^>]*>[\s\S]*?<\/environment_context>/giu,
  /<recommended_plugins\b[^>]*>[\s\S]*?<\/recommended_plugins>/giu,
  /<subagent_notification\b[^>]*>[\s\S]*?<\/subagent_notification>/giu,
  /<turn_aborted\b[^>]*>[\s\S]*?<\/turn_aborted>/giu,
  /<codex_internal_context\b[^>]*>[\s\S]*?<\/codex_internal_context>/giu,
  /<permissions(?:\s+instructions)?\b[^>]*>[\s\S]*?<\/permissions(?:\s+instructions)?>/giu,
  /<collaboration_mode\b[^>]*>[\s\S]*?<\/collaboration_mode>/giu,
  /<skills_instructions\b[^>]*>[\s\S]*?<\/skills_instructions>/giu,
  /<apps_instructions\b[^>]*>[\s\S]*?<\/apps_instructions>/giu,
  /<plugins_instructions\b[^>]*>[\s\S]*?<\/plugins_instructions>/giu,
  /<multi_agent_mode\b[^>]*>[\s\S]*?<\/multi_agent_mode>/giu,
  /<skill\b[^>]*>[\s\S]*?<\/skill>/giu,
  /<image\b[^>]*>[\s\S]*?<\/image>/giu,
  /<image\b[^>]*\/>/giu
];

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" ? (value as JsonObject) : {};
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function emptyUsage(): UsageTotals {
  return {
    seen: false,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null
  };
}

function addNullableMetric(current: number | null, incoming: number | null): number | null {
  if (incoming == null) {
    return current;
  }
  return (current ?? 0) + incoming;
}

function hasNumericUsage(usage: JsonObject): boolean {
  return (
    numberOrNull(usage.input_tokens) != null
    || numberOrNull(usage.cached_input_tokens) != null
    || numberOrNull(usage.output_tokens) != null
    || numberOrNull(usage.reasoning_output_tokens) != null
    || numberOrNull(usage.total_tokens) != null
  );
}

function usageSignature(usage: JsonObject): string | null {
  if (!hasNumericUsage(usage)) {
    return null;
  }
  return [
    numberOrNull(usage.input_tokens) ?? "",
    numberOrNull(usage.cached_input_tokens) ?? "",
    numberOrNull(usage.output_tokens) ?? "",
    numberOrNull(usage.reasoning_output_tokens) ?? "",
    numberOrNull(usage.total_tokens) ?? ""
  ].join(":");
}

function accumulateUsage(target: UsageTotals, lastUsage: JsonObject): void {
  target.seen = true;
  target.inputTokens = addNullableMetric(
    target.inputTokens,
    numberOrNull(lastUsage.input_tokens)
  );
  target.cachedInputTokens = addNullableMetric(
    target.cachedInputTokens,
    numberOrNull(lastUsage.cached_input_tokens)
  );
  target.outputTokens = addNullableMetric(
    target.outputTokens,
    numberOrNull(lastUsage.output_tokens)
  );
  target.reasoningOutputTokens = addNullableMetric(
    target.reasoningOutputTokens,
    numberOrNull(lastUsage.reasoning_output_tokens)
  );
  target.totalTokens = addNullableMetric(
    target.totalTokens,
    numberOrNull(lastUsage.total_tokens)
  );
}

const UUID_V7_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function isUuidV7(value: string | null): value is string {
  return value !== null && UUID_V7_PATTERN.test(value);
}

function isOwnForkedTurn(
  turnId: string | null,
  sessionId: string,
  sessionTimestamp: string | null,
  turnTimestamp: string | null,
  startedAtSeconds: number | null
): boolean {
  if (isUuidV7(sessionId) && isUuidV7(turnId)) {
    return turnId.toLowerCase() >= sessionId.toLowerCase();
  }
  if (sessionTimestamp !== null) {
    const sessionMs = Date.parse(sessionTimestamp);
    if (!Number.isNaN(sessionMs)) {
      if (startedAtSeconds !== null) {
        return startedAtSeconds >= Math.floor(sessionMs / 1000);
      }
      if (turnTimestamp !== null) {
        const turnMs = Date.parse(turnTimestamp);
        if (!Number.isNaN(turnMs)) {
          return turnMs >= sessionMs;
        }
      }
    }
  }
  return false;
}

function isSubagentSource(source: unknown): boolean {
  if (source === "subagent") {
    return true;
  }
  return Boolean(source && typeof source === "object" && "subagent" in source);
}

function stripInjectedCodexTags(text: string): string {
  let cleaned = text;
  for (const pattern of INJECTED_CODEX_USER_TAG_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  return cleaned.trim();
}

function extractUserContentText(content: unknown): string {
  if (typeof content === "string") {
    return stripInjectedCodexTags(content);
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const rawPart of content) {
    const part = asObject(rawPart);
    if (
      (part.type === "input_text" || part.type === "text")
      && typeof part.text === "string"
    ) {
      const cleaned = stripInjectedCodexTags(part.text);
      if (cleaned) {
        parts.push(cleaned);
      }
    }
  }
  return parts.join("\n\n").trim();
}

function extractAssistantContentText(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const rawPart of content) {
    const part = asObject(rawPart);
    if (
      (part.type === "output_text" || part.type === "text")
      && typeof part.text === "string"
      && part.text.trim()
    ) {
      parts.push(part.text.trim());
    }
  }
  return parts.join("\n\n").trim();
}

function hasTurnActivity(pending: PendingTurn): boolean {
  return (
    pending.hasUserPrompt
    || pending.replies.length > 0
    || pending.toolEventCount > 0
    || pending.usage.seen
  );
}

function hasAssistantOrUsageActivity(pending: PendingTurn): boolean {
  return pending.replies.length > 0 || pending.toolEventCount > 0 || pending.usage.seen;
}

function appendDistinctReply(replies: string[], text: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    return;
  }
  if (replies.at(-1)?.trim() !== trimmed) {
    replies.push(text);
  }
}

function usageMetric(
  kind: TokenMetric["kind"],
  value: number | null,
  field: string
): TokenMetric {
  return value == null
    ? { kind, value: null, quality: "unavailable", basis: `${field} not reported by Codex` }
    : { kind, value, quality: "exact", basis: `Codex ${field}` };
}

export function parseCodexSession(content: string, sourcePath: string): ParsedSession {
  const rows = parseJsonLines(content).map(asObject);
  let sessionId = fingerprint(sourcePath).slice(0, 24);
  let sessionTimestamp: string | null = null;
  let provider: string | null = null;
  let defaultProject: string | null = null;
  let sessionScope: ExecutionScope = "main";
  let contextTurnId: string | null = null;
  let contextModel: string | null = null;
  let contextProject: string | null = null;
  let lastSeenTotalSignature: string | null = null;
  let hasPrimarySessionMeta = false;
  let skippingForkedHistory = false;
  let fallbackTurnCounter = 0;
  const usedTurnIds = new Set<string>();
  let pending: PendingTurn | null = null;
  const turns: NormalizedTurn[] = [];

  const allocateTurnId = (preferred: string | null): string => {
    if (preferred && !usedTurnIds.has(preferred)) {
      usedTurnIds.add(preferred);
      return preferred;
    }
    fallbackTurnCounter += 1;
    let candidate = preferred
      ? `${preferred}-${fallbackTurnCounter}`
      : `turn-${fallbackTurnCounter}`;
    while (usedTurnIds.has(candidate)) {
      fallbackTurnCounter += 1;
      candidate = `turn-${fallbackTurnCounter}`;
    }
    usedTurnIds.add(candidate);
    return candidate;
  };

  const openPendingTurn = (
    turnId: string | null,
    timestamp: string | null,
    prompt = "",
    hasUserPrompt = false,
    promptFromUserEvent = false
  ): PendingTurn => ({
    turnId,
    timestamp,
    model: contextModel,
    project: contextProject ?? defaultProject,
    prompt,
    promptFromUserEvent,
    hasUserPrompt,
    replies: [],
    toolEventCount: 0,
    usage: emptyUsage()
  });

  const finalize = (): void => {
    if (!pending || !hasTurnActivity(pending)) {
      pending = null;
      return;
    }

    const turnId = allocateTurnId(pending.turnId ?? contextTurnId);
    const timestamp = pending.timestamp ?? sessionTimestamp ?? new Date(0).toISOString();
    const project = pending.project ?? contextProject ?? defaultProject;
    const requestInput = pending.usage.inputTokens;
    const cachedInput = pending.usage.cachedInputTokens;
    const output = pending.usage.outputTokens;
    const reasoning = pending.usage.reasoningOutputTokens;
    const total =
      pending.usage.totalTokens
      ?? (requestInput != null && output != null ? requestInput + output : null);
    const metrics: TokenMetric[] = [
      estimateTypedInput(pending.prompt, pending.model),
      usageMetric("request_input", requestInput, "input_tokens"),
      usageMetric("cached_input", cachedInput, "cached_input_tokens"),
      usageMetric("output", output, "output_tokens"),
      usageMetric("reasoning_output", reasoning, "reasoning_output_tokens"),
      usageMetric("total", total, "total_tokens")
    ];
    const turnIdentity = `${sessionId}:${turnId}`;
    const response = pending.replies.join("\n\n");
    turns.push({
      id: `codex:${turnIdentity}`,
      source: "codex",
      sourceSessionId: sessionId,
      sourceTurnId: turnId,
      executionScope: sessionScope,
      timestamp,
      model: pending.model,
      provider,
      project,
      prompt: pending.prompt,
      response,
      toolEventCount: pending.toolEventCount,
      metrics,
      fingerprint: fingerprint({
        turnId,
        timestamp,
        model: pending.model,
        project,
        prompt: pending.prompt,
        response,
        toolEventCount: pending.toolEventCount,
        metrics
      })
    });
    pending = null;
  };

  for (const row of rows) {
    const payload = asObject(row.payload);
    if (row.type === "session_meta") {
      if (!hasPrimarySessionMeta) {
        hasPrimarySessionMeta = true;
        sessionId = nonEmptyString(payload.id) ?? sessionId;
        sessionTimestamp = toIso(payload.timestamp ?? row.timestamp) ?? sessionTimestamp;
        provider = nonEmptyString(payload.model_provider) ?? provider;
        defaultProject = nonEmptyString(payload.cwd) ?? defaultProject;
        if (isSubagentSource(payload.source)) {
          sessionScope = "subagent";
        }
        if (nonEmptyString(payload.forked_from_id)) {
          skippingForkedHistory = true;
        }
      } else {
        const embeddedId = nonEmptyString(payload.id);
        if (embeddedId && embeddedId !== sessionId) {
          skippingForkedHistory = true;
          pending = null;
        }
        provider ??= nonEmptyString(payload.model_provider);
        defaultProject ??= nonEmptyString(payload.cwd);
      }
      continue;
    }

    if (row.type === "turn_context") {
      const turnId = nonEmptyString(payload.turn_id);
      const model = nonEmptyString(payload.model);
      const project = nonEmptyString(payload.cwd);
      if (model) {
        contextModel = model;
      }
      if (project) {
        contextProject = project;
      }
      if (skippingForkedHistory) {
        if (isOwnForkedTurn(turnId, sessionId, sessionTimestamp, toIso(row.timestamp), null)) {
          skippingForkedHistory = false;
        } else {
          continue;
        }
      }
      if (turnId) {
        contextTurnId = turnId;
      }
      if (pending) {
        if (turnId && pending.turnId && turnId !== pending.turnId && hasAssistantOrUsageActivity(pending)) {
          finalize();
        } else {
          if (turnId && (!pending.turnId || !hasAssistantOrUsageActivity(pending))) {
            pending.turnId = turnId;
          }
          if (model) {
            pending.model = model;
          }
          if (project) {
            pending.project = project;
          }
          pending.timestamp ??= toIso(row.timestamp);
        }
      }
      continue;
    }

    if (row.type === "response_item") {
      if (skippingForkedHistory) {
        continue;
      }
      const itemType = payload.type;
      const rowTimestamp = toIso(row.timestamp);

      if (itemType === "message" && payload.role === "user") {
        const userText = extractUserContentText(payload.content);
        if (!userText) {
          continue;
        }
        if (pending) {
          if (!hasAssistantOrUsageActivity(pending)) {
            if (!pending.promptFromUserEvent) {
              pending.prompt =
                pending.hasUserPrompt && pending.prompt
                  ? `${pending.prompt}\n\n${userText}`
                  : userText;
              pending.hasUserPrompt = true;
              pending.timestamp ??= rowTimestamp;
            }
            continue;
          }
          finalize();
        }
        pending = openPendingTurn(contextTurnId, rowTimestamp, userText, true, false);
        continue;
      }

      if (itemType === "agent_message") {
        const delegatedPrompt = extractUserContentText(payload.content);
        if (!delegatedPrompt) {
          continue;
        }
        if (pending) {
          if (!hasAssistantOrUsageActivity(pending) && !pending.hasUserPrompt) {
            pending.prompt = delegatedPrompt;
            pending.hasUserPrompt = true;
            pending.timestamp ??= rowTimestamp;
          }
          continue;
        }
        pending = openPendingTurn(contextTurnId, rowTimestamp, delegatedPrompt, true, false);
        continue;
      }

      if (itemType === "message" && payload.role === "assistant") {
        const replyText = extractAssistantContentText(payload.content);
        if (!replyText) {
          continue;
        }
        pending ??= openPendingTurn(contextTurnId, rowTimestamp);
        appendDistinctReply(pending.replies, replyText);
        pending.timestamp ??= rowTimestamp;
        continue;
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        if (pending) {
          pending.toolEventCount += 1;
          pending.timestamp ??= rowTimestamp;
        }
      }
      continue;
    }

    if (row.type !== "event_msg") {
      continue;
    }

    if (payload.type === "task_started") {
      const startedTurnId = nonEmptyString(payload.turn_id);
      const startedAtSeconds = numberOrNull(payload.started_at);
      if (skippingForkedHistory) {
        if (
          isOwnForkedTurn(
            startedTurnId,
            sessionId,
            sessionTimestamp,
            toIso(row.timestamp),
            startedAtSeconds
          )
        ) {
          skippingForkedHistory = false;
        } else {
          continue;
        }
      }
      const startedTimestamp = toIso(
        startedAtSeconds === null ? payload.started_at ?? row.timestamp : startedAtSeconds * 1000
      ) ?? toIso(row.timestamp);
      if (pending && !hasAssistantOrUsageActivity(pending)) {
        if (startedTurnId) {
          pending.turnId = startedTurnId;
        }
        pending.timestamp ??= startedTimestamp;
        continue;
      }
      finalize();
      pending = openPendingTurn(startedTurnId, startedTimestamp);
      continue;
    }

    if (payload.type === "user_message" && typeof payload.message === "string") {
      if (skippingForkedHistory) {
        continue;
      }
      const messageTimestamp = toIso(row.timestamp);
      if (pending && !hasAssistantOrUsageActivity(pending) && !pending.promptFromUserEvent) {
        pending.prompt = payload.message;
        pending.hasUserPrompt = true;
        pending.promptFromUserEvent = true;
        pending.turnId ??= contextTurnId;
        pending.timestamp = messageTimestamp ?? pending.timestamp;
        pending.model ??= contextModel;
        pending.project ??= contextProject ?? defaultProject;
        continue;
      }
      finalize();
      pending = openPendingTurn(contextTurnId, messageTimestamp, payload.message, true, true);
      continue;
    }

    if (payload.type === "agent_message" && typeof payload.message === "string") {
      if (skippingForkedHistory) {
        continue;
      }
      if (pending && payload.message.trim()) {
        appendDistinctReply(pending.replies, payload.message);
      }
      continue;
    }

    if (payload.type === "token_count") {
      const info = asObject(payload.info);
      const lastUsage = asObject(info.last_token_usage);
      const totalUsage = asObject(info.total_token_usage);
      const totalSignature = usageSignature(totalUsage);
      if (totalSignature !== null) {
        if (totalSignature === lastSeenTotalSignature) {
          continue;
        }
        lastSeenTotalSignature = totalSignature;
      }
      if (skippingForkedHistory) {
        continue;
      }
      if (hasNumericUsage(lastUsage)) {
        pending ??= openPendingTurn(contextTurnId, toIso(row.timestamp));
        accumulateUsage(pending.usage, lastUsage);
        pending.timestamp ??= toIso(row.timestamp);
      }
    }
  }
  finalize();

  const resolvedProject =
    defaultProject ?? turns.find((turn) => turn.project)?.project ?? contextProject ?? null;
  const firstTimestamp = turns[0]?.timestamp ?? sessionTimestamp;
  const lastTimestamp = turns.at(-1)?.timestamp ?? sessionTimestamp;
  return {
    session: {
      source: "codex",
      sourceSessionId: sessionId,
      title: textPreview(
        turns[0]?.prompt ?? "",
        sessionScope === "subagent" ? "Codex subagent" : "Codex session"
      ),
      project: resolvedProject,
      startedAt: firstTimestamp,
      updatedAt: lastTimestamp,
      sourcePath,
      fingerprint: fingerprint({
        sessionId,
        resolvedProject,
        turns: turns.map((turn) => turn.fingerprint)
      })
    },
    turns
  };
}
