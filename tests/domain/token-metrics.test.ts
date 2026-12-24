import { describe, expect, it } from "vitest";
import {
  calculateTotalMetric,
  calculateUncachedUsage,
  estimateTypedInput
} from "../../src/domain/token-metrics.js";
import type { TokenMetric } from "../../src/domain/types.js";

function metric(
  kind: TokenMetric["kind"],
  value: number | null,
  quality: TokenMetric["quality"]
): TokenMetric {
  return { kind, value, quality, basis: "fixture" };
}

describe("calculateTotalMetric", () => {
  it("adds request input and output without double-counting cached or reasoning tokens", () => {
    const result = calculateTotalMetric([
      metric("typed_input", 42, "estimated"),
      metric("request_input", 1_000, "exact"),
      metric("cached_input", 600, "exact"),
      metric("output", 250, "exact"),
      metric("reasoning_output", 90, "exact")
    ]);

    expect(result).toEqual({
      kind: "total",
      value: 1_250,
      quality: "exact",
      basis: "request input + output"
    });
  });

  it("marks the total estimated when either compatible component is estimated", () => {
    const result = calculateTotalMetric([
      metric("request_input", 800, "exact"),
      metric("output", 200, "estimated")
    ]);

    expect(result.value).toBe(1_000);
    expect(result.quality).toBe("estimated");
  });

  it("preserves lower-bound quality when either component is partial", () => {
    const result = calculateTotalMetric([
      metric("request_input", 800, "partial"),
      metric("output", 200, "estimated")
    ]);

    expect(result.value).toBe(1_000);
    expect(result.quality).toBe("partial");
  });

  it("leaves total unavailable when full request input is unavailable", () => {
    const result = calculateTotalMetric([
      metric("typed_input", 50, "estimated"),
      metric("output", 100, "exact")
    ]);

    expect(result.value).toBeNull();
    expect(result.quality).toBe("unavailable");
  });
});

describe("estimateTypedInput", () => {
  it("uses a byte-based estimate for unknown model families", () => {
    expect(estimateTypedInput("hello", "gemini-3-pro")).toEqual({
      kind: "typed_input",
      value: 2,
      quality: "estimated",
      basis: "UTF-8 bytes ÷ 4 heuristic"
    });
  });

  it("uses an offline OpenAI tokenizer for recognized model names", () => {
    const result = estimateTypedInput("Refactor this function.", "gpt-4o");

    expect(result.value).toBeGreaterThan(0);
    expect(result.quality).toBe("estimated");
    expect(result.basis).toContain("offline OpenAI tokenizer");
  });
});

describe("calculateUncachedUsage", () => {
  const exact = (requestInput: number | null, cachedInput: number | null, output: number | null) => [
    metric("request_input", requestInput, requestInput == null ? "unavailable" : "exact"),
    metric("cached_input", cachedInput, cachedInput == null ? "unavailable" : "exact"),
    metric("output", output, output == null ? "unavailable" : "exact")
  ];

  it("subtracts known cached input from the processed tokens", () => {
    expect(calculateUncachedUsage("claude", exact(1_000, 900, 50)))
      .toEqual({ value: 150, quality: "exact" });
    expect(calculateUncachedUsage("codex", exact(1_000, 1_000, 50)))
      .toEqual({ value: 50, quality: "exact" });
  });

  it("matches the total when the cache was reported as zero", () => {
    expect(calculateUncachedUsage("ollama", exact(1_000, 0, 50)))
      .toEqual({ value: 1_050, quality: "exact" });
  });

  it("counts only output as a lower bound when cached input is unavailable", () => {
    expect(calculateUncachedUsage("ollama", exact(1_000, null, 50)))
      .toEqual({ value: 50, quality: "partial" });
    expect(calculateUncachedUsage("ollama", [
      metric("request_input", 1_000, "exact"),
      metric("output", 50, "exact")
    ])).toEqual({ value: 50, quality: "partial" });
  });

  it("counts only output as a lower bound when cached input exceeds request input", () => {
    expect(calculateUncachedUsage("ollama", exact(100, 101, 50)))
      .toEqual({ value: 50, quality: "partial" });
  });

  it("cannot calculate a turn without output but still reports it as partial", () => {
    expect(calculateUncachedUsage("codex", exact(1_000, 900, null)))
      .toEqual({ value: null, quality: "partial" });
  });

  it("does not subtract cache from OpenCode input, which already excludes it", () => {
    expect(calculateUncachedUsage("opencode", exact(2_941, 8_732, 1_102)))
      .toEqual({ value: 4_043, quality: "partial" });
    expect(calculateUncachedUsage("opencode", exact(2_941, 100, 1_102)))
      .toEqual({ value: 4_043, quality: "partial" });
  });

  it("keeps partial and estimated measurements distinct from exact ones", () => {
    expect(calculateUncachedUsage("claude", [
      metric("request_input", 100, "partial"),
      metric("cached_input", 40, "exact"),
      metric("output", 10, "exact")
    ])).toEqual({ value: 70, quality: "partial" });
    expect(calculateUncachedUsage("antigravity", [
      metric("request_input", 100, "exact"),
      metric("cached_input", 40, "exact"),
      metric("output", 10, "estimated")
    ])).toEqual({ value: 70, quality: "estimated" });
  });
});
