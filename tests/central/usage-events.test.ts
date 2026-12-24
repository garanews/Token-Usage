import { describe, expect, it } from "vitest";
import { extractUsageEvent } from "../../src/central/usage-events.js";

const session = "01a289b0-a24e-7aa1-89d0-c1466a615dea";

describe("extractUsageEvent", () => {
  it("keeps every Claude usage field and useful metadata without conversation text", () => {
    const { event } = extractUsageEvent("claude", JSON.stringify({
      type: "assistant", timestamp: "2026-12-24T10:00:00Z", sessionId: session, effort: "high", gitBranch: "main",
      message: {
        id: "msg_1", model: "claude-opus-5-6", content: [{ type: "text", text: "secret reply" }],
        usage: { input_tokens: 1, cache_creation: { ephemeral_1h_input_tokens: 7 }, service_tier: "standard" }
      }
    }), "a.jsonl", 0, null);
    expect(event).toMatchObject({
      eventId: "msg_1", sessionId: session, model: "claude-opus-5-6",
      usage: { input_tokens: 1, cache_creation: { ephemeral_1h_input_tokens: 7 }, service_tier: "standard" },
      details: { effort: "high", gitBranch: "main" }
    });
    expect(JSON.stringify(event)).not.toContain("secret reply");
  });

  it("carries the Codex model forward and keeps cache writes and rate limits", () => {
    const file = `rollout-2026-12-24-${session}.jsonl`;
    const context = extractUsageEvent("codex", JSON.stringify({
      type: "turn_context", payload: { model: "gpt-6.2-sol" }
    }), file, 0, null);
    expect(context).toEqual({ event: null, model: "gpt-6.2-sol" });
    expect(extractUsageEvent("codex", JSON.stringify({
      type: "event_msg", timestamp: "2026-12-24T10:00:00Z",
      payload: {
        type: "token_count", rate_limits: { primary: { used_percent: 40 } },
        info: { last_token_usage: { input_tokens: 9, cache_write_input_tokens: 3 } }
      }
    }), file, 50, context.model).event).toMatchObject({
      eventId: `${file}:50`, sessionId: session, model: "gpt-6.2-sol",
      usage: { cache_write_input_tokens: 3 }, details: { rate_limits: { primary: { used_percent: 40 } } }
    });
  });

  it("leaves the proxied prompt out of usage events", () => {
    const { event } = extractUsageEvent("ollama", JSON.stringify({
      schema: 1, id: "p1", timestamp: "2026-12-24T10:00:00Z", host: "gpu", model: "m",
      prompt: "secret prompt", prompt_eval_count: 10, eval_count: 2, cached_input_count: 8
    }), "2026-12-24.jsonl", 0, null);
    expect(event).toMatchObject({
      eventId: "p1", details: { host: "gpu" },
      usage: { prompt_eval_count: 10, eval_count: 2, cached_input_count: 8 }
    });
    expect(JSON.stringify(event)).not.toContain("secret prompt");
  });

  it("ignores malformed and unrelated lines", () => {
    expect(extractUsageEvent("claude", '{"usage":', "a", 0, "m")).toEqual({ event: null, model: "m" });
    expect(extractUsageEvent("codex", "[]", "a", 0, null).event).toBeNull();
  });
});
