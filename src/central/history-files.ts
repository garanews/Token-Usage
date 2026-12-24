import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { walkFiles } from "../adapters/files.js";
import { toDatabaseJson, type DatabaseClient } from "./database.js";
import { extractUsageEvent, type HistorySource, type UsageEvent } from "./usage-events.js";

export interface HistoryFile {
  source: HistorySource;
  path: string;
}

export interface HistoryRoots {
  claude?: string;
  codex?: string;
  ollama?: string;
  gemini?: string;
}

export interface HistorySyncResult {
  files: number;
  lines: number;
  bytes: number;
  failures: string[];
}

interface FileProgress {
  id: string;
  source: string;
  path: string;
  generation: number;
  archived: boolean;
  head_bytes: number;
  head_hash: string;
  synced_bytes: string;
  current_model: string | null;
}

interface HistoryLine {
  offset: number;
  text: string;
}

const HEAD_BYTES = 4_096;
const READ_BYTES = 1_048_576;
const BATCH_LINES = 1_000;
const BATCH_BYTES = 4_194_304;

/** Only .jsonl histories are listed, so credential files are never opened. */
export async function listHistoryFiles(roots: HistoryRoots): Promise<HistoryFile[]> {
  const directories: Array<[HistorySource, string]> = [];
  if (roots.claude) directories.push(["claude", roots.claude]);
  if (roots.codex) {
    directories.push(["codex", roots.codex]);
    if (basename(roots.codex) === "sessions") {
      directories.push(["codex", join(dirname(roots.codex), "archived_sessions")]);
    }
  }
  if (roots.ollama) directories.push(["ollama", join(roots.ollama, "sessions")]);
  if (roots.gemini) directories.push(["gemini", roots.gemini]);
  const files: HistoryFile[] = [];
  for (const [source, directory] of directories) {
    for (const path of await walkFiles(directory)) {
      if (path.endsWith(".jsonl")) files.push({ source, path });
    }
  }
  return files;
}

async function headHash(path: string, length: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return createHash("sha256").update(buffer.subarray(0, bytesRead)).digest("hex");
  } finally {
    await handle.close();
  }
}

/** Yields complete lines only; an unfinished last line waits for the next sync. */
export async function* readLineBatches(
  path: string,
  start: number
): AsyncGenerator<{ lines: HistoryLine[]; end: number }> {
  const handle = await open(path, "r");
  try {
    let position = start;
    let lineStart = start;
    let pending: Buffer[] = [];
    let lines: HistoryLine[] = [];
    let batchStart = start;
    while (true) {
      const buffer = Buffer.alloc(READ_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, position);
      if (bytesRead === 0) break;
      let from = 0;
      const chunk = buffer.subarray(0, bytesRead);
      while (true) {
        const newline = chunk.indexOf(10, from);
        if (newline < 0) break;
        const content = Buffer.concat([...pending, chunk.subarray(from, newline)]);
        pending = [];
        if (content.length > 0) lines.push({ offset: lineStart, text: content.toString("utf8") });
        from = newline + 1;
        lineStart = position + from;
        if (lines.length >= BATCH_LINES || lineStart - batchStart >= BATCH_BYTES) {
          yield { lines, end: lineStart };
          lines = [];
          batchStart = lineStart;
        }
      }
      if (from < bytesRead) pending.push(chunk.subarray(from));
      position += bytesRead;
    }
    if (lineStart > batchStart) yield { lines, end: lineStart };
  } finally {
    await handle.close();
  }
}

async function writeEvents(client: DatabaseClient, machine: string, events: UsageEvent[]): Promise<void> {
  // A streamed message is logged several times; its last line has the final usage.
  const latest = new Map(events.map((event) => [event.eventId, event]));
  if (latest.size === 0) return;
  await client.query(
    `INSERT INTO token_usage.usage_events
       (source, event_id, machine, session_id, occurred_at, model, usage, details)
     SELECT source, "eventId", $1, "sessionId", "occurredAt", model, usage, details
     FROM jsonb_to_recordset($2::jsonb) AS e(source text, "eventId" text, "sessionId" text,
       "occurredAt" timestamptz, model text, usage jsonb, details jsonb)
     ON CONFLICT (source, event_id) DO UPDATE SET
       occurred_at = excluded.occurred_at, model = coalesce(excluded.model, usage_events.model),
       usage = excluded.usage, details = excluded.details`,
    [machine, toDatabaseJson([...latest.values()])]
  );
}

async function syncFile(
  client: DatabaseClient,
  machine: string,
  file: HistoryFile,
  previous: FileProgress | undefined,
  archive: boolean,
  isCancelled: () => boolean
): Promise<{ lines: number; bytes: number }> {
  const { size } = await stat(file.path);
  let progress = previous;
  if (progress) {
    if (size === Number(progress.synced_bytes) && (progress.archived || !archive)) {
      return { lines: 0, bytes: 0 };
    }
    const rewritten = size < Number(progress.synced_bytes)
      || await headHash(file.path, progress.head_bytes) !== progress.head_hash;
    if (rewritten || (archive && !progress.archived)) progress = undefined;
  }
  if (size === 0) return { lines: 0, bytes: 0 };
  if (!progress) {
    const headBytes = Math.min(HEAD_BYTES, size);
    const created = await client.query<FileProgress>(
      `INSERT INTO token_usage.raw_files
         (machine, source, path, generation, archived, head_bytes, head_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT DO NOTHING RETURNING *`,
      [machine, file.source, file.path, (previous?.generation ?? 0) + 1, archive, headBytes,
        await headHash(file.path, headBytes)]
    );
    progress = created.rows[0];
    // Another window on this machine has just started the same file.
    if (!progress) return { lines: 0, bytes: 0 };
  }

  const name = basename(file.path);
  let synced = Number(progress.synced_bytes);
  let model = progress.current_model;
  const total = { lines: 0, bytes: 0 };
  for await (const batch of readLineBatches(file.path, synced)) {
    if (isCancelled()) break;
    const events: UsageEvent[] = [];
    for (const line of batch.lines) {
      const extracted = extractUsageEvent(file.source, line.text, name, line.offset, model);
      model = extracted.model;
      if (extracted.event) events.push(extracted.event);
    }
    await client.query("BEGIN");
    try {
      const advanced = await client.query(
        `UPDATE token_usage.raw_files SET synced_bytes = $3, current_model = $4, updated_at = now()
         WHERE id = $1 AND synced_bytes = $2`,
        [progress.id, synced, batch.end, model]
      );
      if (advanced.rowCount !== 1) {
        await client.query("ROLLBACK");
        break;
      }
      if (progress.archived && batch.lines.length > 0) {
        await client.query(
          `INSERT INTO token_usage.raw_lines (file_id, byte_offset, line)
           SELECT $1, * FROM unnest($2::bigint[], $3::text[]) ON CONFLICT DO NOTHING`,
          [progress.id, batch.lines.map((line) => line.offset),
            batch.lines.map((line) => line.text.replaceAll("\0", "\uFFFD"))]
        );
      }
      await writeEvents(client, machine, events);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
    total.lines += batch.lines.length;
    total.bytes += batch.end - synced;
    synced = batch.end;
  }
  return total;
}

export async function syncHistoryFiles(
  client: DatabaseClient,
  machine: string,
  files: HistoryFile[],
  archive: boolean,
  isCancelled: () => boolean = () => false
): Promise<HistorySyncResult> {
  const { rows } = await client.query<FileProgress>(
    `SELECT DISTINCT ON (source, path) * FROM token_usage.raw_files
     WHERE machine = $1 ORDER BY source, path, generation DESC`,
    [machine]
  );
  const known = new Map(rows.map((row) => [`${row.source}\n${row.path}`, row]));
  const result: HistorySyncResult = { files: 0, lines: 0, bytes: 0, failures: [] };
  for (const file of files) {
    if (isCancelled()) break;
    try {
      const synced = await syncFile(
        client, machine, file, known.get(`${file.source}\n${file.path}`), archive, isCancelled
      );
      if (synced.bytes > 0) result.files += 1;
      result.lines += synced.lines;
      result.bytes += synced.bytes;
    } catch (error) {
      result.failures.push(`${file.path}: ${error instanceof Error ? error.message : String(error)}`);
      // A lost connection would fail every remaining file as well.
      await client.query("SELECT 1");
    }
  }
  return result;
}
