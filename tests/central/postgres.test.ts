// Needs an empty throwaway PostgreSQL: TOKEN_USAGE_TEST_PG=postgres://postgres:test@127.0.0.1:55432/postgres
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { downloadTurns, uploadTurns } from "../../src/central/central-turns.js";
import { syncHistoryFiles, type HistoryFile } from "../../src/central/history-files.js";
import type { NormalizedTurn } from "../../src/domain/types.js";

const url = process.env.TOKEN_USAGE_TEST_PG;

const turn = (id: string, output: number, prompt = "hi\0"): NormalizedTurn => ({
  id, source: "claude", sourceSessionId: "s", sourceTurnId: id, executionScope: "main",
  timestamp: "2026-12-24T10:00:00.000Z", model: "m", provider: "p", project: "/x", prompt, response: "r",
  toolEventCount: 1, fingerprint: `${id}:${output}`,
  metrics: [
    { kind: "request_input", value: 100, quality: "exact", basis: "t" },
    { kind: "cached_input", value: 90, quality: "exact", basis: "t" },
    { kind: "output", value: output, quality: "exact", basis: "t" },
    { kind: "total", value: 100 + output, quality: "exact", basis: "t" }
  ]
});
const claudeLine = (id: string, output: number) =>
  `${JSON.stringify({ type: "assistant", message: { id, usage: { output_tokens: output } } })}\n`;

describe.skipIf(!url)("central PostgreSQL history", () => {
  const admin = new Client({ connectionString: url });
  const connectPlugin = async () => {
    const target = new URL(url!);
    target.username = "token_usage_plugin";
    target.password = "plugin";
    const client = new Client({ connectionString: target.toString() });
    await client.connect();
    return client;
  };
  let plugin: Client;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`
      DROP SCHEMA IF EXISTS token_usage CASCADE;
      CREATE SCHEMA token_usage;
      CREATE TABLE token_usage.turn_counts (source text NOT NULL, id text NOT NULL,
        observed_at timestamptz NOT NULL, counts jsonb NOT NULL, PRIMARY KEY (source, id));
      INSERT INTO token_usage.turn_counts VALUES ('codex', 'codex:old', now(),
        '{"id":"codex:old","source":"codex","timestamp":"2026-12-18T15:06:25.000Z","model":"g","metrics":[]}');`);
    const schema = await readFile("sql/central-history.sql", "utf8");
    await admin.query(schema);
    await admin.query(schema);
    await admin.query("ALTER ROLE token_usage_plugin PASSWORD 'plugin'");
    plugin = await connectPlugin();
  });
  afterAll(async () => {
    await plugin?.end();
    await admin.end();
  });

  it("appends to rows that existed before the schema was extended", async () => {
    expect(await uploadTurns(plugin, "laptop", [turn("a", 5), turn("b", 6)])).toBe(2);
    expect(await uploadTurns(plugin, "laptop", [turn("a", 5), turn("b", 6)])).toBe(0);
    expect(await uploadTurns(plugin, "other", [turn("a", 9, "")])).toBe(1);
    const turns = await downloadTurns(plugin);
    expect(turns.map((item) => [item.id, item.machine]).toSorted()).toEqual([
      ["a", "laptop"], ["b", "laptop"], ["codex:old", "unknown"]
    ]);
    expect(turns.find((item) => item.id === "a")).toMatchObject({ prompt: "hi\uFFFD", project: "/x" });
    const { rows } = await plugin.query(
      "SELECT total, without_cache FROM token_usage.daily_usage WHERE machine = 'laptop'"
    );
    expect(rows).toEqual([{ total: "215", without_cache: "35" }]);
  });

  it("collects appended lines once, restarts rewritten files, and tolerates two windows", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "central-")), "s.jsonl");
    const files: HistoryFile[] = [{ source: "claude", path }];
    await writeFile(path, claudeLine("m1", 1) + claudeLine("m1", 2));
    const second = await connectPlugin();
    try {
      await Promise.all([
        syncHistoryFiles(plugin, "laptop", files, true), syncHistoryFiles(second, "laptop", files, true)
      ]);
    } finally {
      await second.end();
    }
    await appendFile(path, claudeLine("m2", 3));
    expect(await syncHistoryFiles(plugin, "laptop", files, true)).toMatchObject({ lines: 1, failures: [] });
    expect(await syncHistoryFiles(plugin, "laptop", files, true)).toMatchObject({ lines: 0, files: 0 });
    const original = await readFile(path, "utf8");
    const stored = await plugin.query<{ line: string }>("SELECT line FROM token_usage.raw_lines ORDER BY byte_offset");
    expect(stored.rows.map((row) => `${row.line}\n`).join("")).toBe(original);
    const events = await plugin.query(
      "SELECT event_id, usage->>'output_tokens' AS output FROM token_usage.usage_events ORDER BY 1"
    );
    expect(events.rows).toEqual([{ event_id: "m1", output: "2" }, { event_id: "m2", output: "3" }]);

    await writeFile(path, claudeLine("m9", 4));
    expect(await syncHistoryFiles(plugin, "laptop", files, true)).toMatchObject({ lines: 1 });
    const generations = await plugin.query("SELECT generation FROM token_usage.raw_files ORDER BY 1");
    expect(generations.rows).toEqual([{ generation: 1 }, { generation: 2 }]);
  });

  it("archives from the start when archiving is turned on later", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "central-")), "late.jsonl");
    const files: HistoryFile[] = [{ source: "claude", path }];
    await writeFile(path, claudeLine("late", 1));
    const count = async () => (await plugin.query(
      "SELECT count(*)::int AS n FROM token_usage.raw_lines JOIN token_usage.raw_files f ON f.id = file_id WHERE path = $1",
      [path]
    )).rows[0].n;
    await syncHistoryFiles(plugin, "laptop", files, false);
    expect(await count()).toBe(0);
    await syncHistoryFiles(plugin, "laptop", files, true);
    expect(await count()).toBe(1);
  });

  it("does not let the extension delete history", async () => {
    for (const table of ["turn_counts", "usage_events", "raw_files", "raw_lines"]) {
      await expect(plugin.query(`DELETE FROM token_usage.${table}`)).rejects.toThrow(/permission denied/u);
    }
  });
});
