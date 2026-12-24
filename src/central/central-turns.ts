import type { NormalizedTurn } from "../domain/types.js";
import { toDatabaseJson, type DatabaseClient } from "./database.js";

const BATCH_TURNS = 250;

interface TurnRow {
  counts: Pick<NormalizedTurn, "id" | "source" | "sourceSessionId" | "sourceTurnId"
    | "executionScope" | "timestamp" | "model" | "toolEventCount" | "metrics">;
  machine: string | null;
  provider: string | null;
  project: string | null;
  prompt: string | null;
  response: string | null;
  fingerprint: string | null;
}

const key = (turn: { source: string; id: string }) => `${turn.source}\n${turn.id}`;

/** Appends new turns and updates changed ones. Central history is never deleted. */
export async function uploadTurns(
  client: DatabaseClient,
  machine: string,
  turns: NormalizedTurn[]
): Promise<number> {
  const { rows } = await client.query<{ source: string; id: string; fingerprint: string | null }>(
    "SELECT source, id, fingerprint FROM token_usage.turn_counts"
  );
  const stored = new Map(rows.map((row) => [key(row), row.fingerprint]));
  const changed = turns.filter((turn) => stored.get(key(turn)) !== turn.fingerprint);
  for (let start = 0; start < changed.length; start += BATCH_TURNS) {
    const batch = changed.slice(start, start + BATCH_TURNS).map((turn) => ({
      source: turn.source,
      id: turn.id,
      turn_at: turn.timestamp,
      model: turn.model,
      provider: turn.provider,
      project: turn.project,
      prompt: turn.prompt || null,
      response: turn.response || null,
      fingerprint: turn.fingerprint,
      counts: {
        id: turn.id,
        source: turn.source,
        sourceSessionId: turn.sourceSessionId,
        sourceTurnId: turn.sourceTurnId,
        executionScope: turn.executionScope,
        timestamp: turn.timestamp,
        model: turn.model,
        toolEventCount: turn.toolEventCount,
        metrics: turn.metrics
      }
    }));
    await client.query(
      `INSERT INTO token_usage.turn_counts AS t
         (source, id, observed_at, counts, machine, turn_at, model, provider, project, prompt, response, fingerprint)
       SELECT source, id, now(), counts, $1, turn_at, model, provider, project, prompt, response, fingerprint
       FROM jsonb_to_recordset($2::jsonb) AS r(source text, id text, counts jsonb, turn_at timestamptz,
         model text, provider text, project text, prompt text, response text, fingerprint text)
       ON CONFLICT (source, id) DO UPDATE SET
         observed_at = excluded.observed_at, counts = excluded.counts,
         machine = coalesce(t.machine, excluded.machine), turn_at = excluded.turn_at,
         model = excluded.model, provider = excluded.provider, project = excluded.project,
         prompt = coalesce(excluded.prompt, t.prompt), response = coalesce(excluded.response, t.response),
         fingerprint = excluded.fingerprint`,
      [machine, toDatabaseJson(batch)]
    );
  }
  return changed.length;
}

export async function downloadTurns(client: DatabaseClient): Promise<NormalizedTurn[]> {
  const { rows } = await client.query<TurnRow>(
    `SELECT counts, machine, provider, project, prompt, response, fingerprint
     FROM token_usage.turn_counts`
  );
  return rows.map((row) => ({
    ...row.counts,
    machine: row.machine ?? "unknown",
    provider: row.provider,
    project: row.project,
    prompt: row.prompt ?? "",
    response: row.response ?? "",
    fingerprint: row.fingerprint ?? ""
  }));
}

/** Local turns win because they are at least as recent as their central copy. */
export function mergeTurns(
  local: NormalizedTurn[],
  central: NormalizedTurn[],
  machine: string
): NormalizedTurn[] {
  const centralMachines = new Map(central.map((turn) => [key(turn), turn.machine]));
  const localKeys = new Set(local.map(key));
  return [
    ...local.map((turn) => ({ ...turn, machine: centralMachines.get(key(turn)) ?? machine })),
    ...central.filter((turn) => !localKeys.has(key(turn)))
  ].toSorted((left, right) =>
    right.timestamp.localeCompare(left.timestamp) || left.id.localeCompare(right.id)
  );
}
