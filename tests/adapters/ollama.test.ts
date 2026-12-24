import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OllamaAdapter } from "../../src/adapters/ollama-source.js";

describe("OllamaAdapter", () => {
  it("imports exact native and OpenAI counts by model and host", async () => {
    const root = await mkdtemp(join(tmpdir(), "ollama-adapter-test-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions);
    const record = (id: string, host: string, input: number, output: number) => ({
      schema: 1,
      id,
      timestamp: "2026-12-03T11:00:00Z",
      host,
      model: "qwen:7b",
      client: "analysis.py",
      project: "C:\\work\\project",
      prompt_eval_count: input,
      eval_count: output
    });
    await writeFile(join(sessions, "2026-12-03.jsonl"), [
      record("one", "workstation", 12, 4),
      record("two", "colab", 20, 6),
      record("one", "workstation", 12, 4)
    ].map((row) => JSON.stringify(row)).join("\n"));
    const result = await new OllamaAdapter(root).scan();
    expect(result.complete).toBe(true);
    expect(result.turns).toHaveLength(2);
    expect(result.turns.map((turn) => turn.provider)).toEqual(["ollama:workstation", "ollama:colab"]);
    expect(result.turns[0]).toMatchObject({ model: "qwen:7b", project: "C:\\work\\project" });
    expect(result.turns[0].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "request_input", value: 12, quality: "exact" }),
      expect.objectContaining({ kind: "output", value: 4, quality: "exact" }),
      expect.objectContaining({ kind: "total", value: 16, quality: "exact" })
    ]));
  });

  it("preserves available records and reports malformed lines", async () => {
    const root = await mkdtemp(join(tmpdir(), "ollama-adapter-test-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions);
    await writeFile(join(sessions, "day.jsonl"), `${JSON.stringify({
      schema: 1, id: "valid", timestamp: "2026-12-03T11:00:00Z", model: "gemma",
      prompt_eval_count: 0, eval_count: null
    })}\nnot-json\n`);
    const result = await new OllamaAdapter(root).scan();
    expect(result.complete).toBe(false);
    expect(result.turns).toHaveLength(1);
    expect(result.issues).toHaveLength(1);
    expect(result.turns[0].metrics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "request_input", value: 0, quality: "exact" }),
      expect.objectContaining({ kind: "output", value: null, quality: "unavailable" }),
      expect.objectContaining({ kind: "total", value: null, quality: "unavailable" })
    ]));
  });

  it("imports saved prompt text while keeping older count-only records usable", async () => {
    const root = await mkdtemp(join(tmpdir(), "ollama-adapter-test-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions);
    const base = {
      schema: 1, timestamp: "2026-12-03T11:00:00Z", model: "qwen:7b",
      prompt_eval_count: 12, eval_count: 4
    };
    await writeFile(join(sessions, "day.jsonl"), [
      { ...base, id: "with-prompt", prompt: "Ciao Ollama" },
      { ...base, id: "count-only" }
    ].map((row) => JSON.stringify(row)).join("\n"));
    const result = await new OllamaAdapter(root).scan();
    expect(result.turns.map((turn) => turn.prompt)).toEqual(["Ciao Ollama", ""]);
    expect(result.turns.map((turn) => turn.metrics.find((metric) => metric.kind === "total")?.value)).toEqual([16, 16]);
  });

  it("shows cached input separately without changing the total", async () => {
    const root = await mkdtemp(join(tmpdir(), "ollama-adapter-test-"));
    const sessions = join(root, "sessions");
    await mkdir(sessions);
    const base = {
      schema: 1, timestamp: "2026-12-03T11:00:00Z", model: "mistral-5-nano",
      prompt_eval_count: 100, eval_count: 4
    };
    await writeFile(join(sessions, "day.jsonl"), [
      { ...base, id: "cached", cached_input_count: 90 },
      { ...base, id: "cold", cached_input_count: 0 },
      { ...base, id: "not-logged" },
      { ...base, id: "invalid", cached_input_count: -1 }
    ].map((row) => JSON.stringify(row)).join("\n"));
    const result = await new OllamaAdapter(root).scan();
    const metrics = (kind: string) =>
      result.turns.map((turn) => turn.metrics.find((metric) => metric.kind === kind));
    expect(metrics("cached_input").map((metric) => [metric?.value, metric?.quality])).toEqual([
      [90, "exact"], [0, "exact"], [null, "unavailable"], [null, "unavailable"]
    ]);
    expect(metrics("total").map((metric) => metric?.value)).toEqual([104, 104, 104, 104]);
  });
});
