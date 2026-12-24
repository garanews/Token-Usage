import { describe, expect, it } from "vitest";
import { mergeTurns } from "../../src/central/central-turns.js";
import { toDatabaseJson } from "../../src/central/database.js";
import type { NormalizedTurn } from "../../src/domain/types.js";

const turn = (id: string, timestamp: string, extra: Partial<NormalizedTurn> = {}): NormalizedTurn => ({
  id, source: "claude", sourceSessionId: "s", sourceTurnId: id, executionScope: "main", timestamp,
  model: null, provider: null, project: null, prompt: "", response: "", toolEventCount: 0,
  metrics: [], fingerprint: id, ...extra
});

describe("mergeTurns", () => {
  it("combines machines without counting a shared turn twice", () => {
    const merged = mergeTurns(
      [turn("a", "2026-12-24T10:00:00Z", { prompt: "local" }), turn("new", "2026-12-24T12:00:00Z")],
      [
        turn("a", "2026-12-24T10:00:00Z", { machine: "laptop", prompt: "old" }),
        turn("b", "2026-12-24T11:00:00Z", { machine: "workstation" })
      ],
      "laptop"
    );
    expect(merged.map(({ id, machine, prompt }) => [id, machine, prompt])).toEqual([
      ["new", "laptop", ""], ["b", "workstation", ""], ["a", "laptop", "local"]
    ]);
  });
});

describe("toDatabaseJson", () => {
  it("replaces characters PostgreSQL cannot store and keeps valid emoji", () => {
    expect(JSON.parse(toDatabaseJson({ a: "x\0y", b: "\ud800!", c: "😀" })))
      .toEqual({ a: "x\uFFFDy", b: "\uFFFD!", c: "😀" });
  });
});
