import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import initSqlJs from "sql.js";
import type {
  ImportResult,
  SourceAdapter,
  SourceAvailability,
  SourceCheckpoint
} from "../domain/types.js";
import { parseAntigravityTranscript } from "./antigravity.js";
import { parseAntigravityCliConversation } from "./antigravity-cli.js";
import {
  readAntigravityConversation,
  readAntigravitySummaries,
  readAntigravityTranscriptModels,
  type ConversationSummary,
  type SqliteSnapshotReader
} from "./antigravity-cli-source.js";
import { walkFiles } from "./files.js";
import { importResult } from "./result.js";
import { readSqliteSnapshot } from "./sqlite-wal-snapshot.js";

export interface AntigravityLegacyBridge {
  fetchSteps(sessionId: string): Promise<unknown[] | null>;
}

export function parseLegacyAntigravitySteps(
  steps: unknown[],
  sessionId: string,
  sourcePath: string
) {
  const transcriptRows: unknown[] = [];
  for (const value of steps) {
    if (!value || typeof value !== "object") {
      continue;
    }
    const step = value as Record<string, unknown>;
    const metadata =
      step.metadata && typeof step.metadata === "object"
        ? (step.metadata as Record<string, unknown>)
        : {};
    if (step.type === "CORTEX_STEP_TYPE_USER_INPUT") {
      const userInput =
        step.userInput && typeof step.userInput === "object"
          ? (step.userInput as Record<string, unknown>)
          : {};
      if (typeof userInput.userResponse === "string") {
        transcriptRows.push({
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          status: "DONE",
          created_at: metadata.createdAt,
          step_index: transcriptRows.length,
          content: userInput.userResponse,
          model: metadata.generatorModel
        });
      }
      continue;
    }
    if (step.type === "CORTEX_STEP_TYPE_PLANNER_RESPONSE") {
      const planner =
        step.plannerResponse && typeof step.plannerResponse === "object"
          ? (step.plannerResponse as Record<string, unknown>)
          : {};
      const content =
        typeof planner.modifiedResponse === "string"
          ? planner.modifiedResponse
          : planner.response;
      transcriptRows.push({
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: metadata.createdAt,
        step_index: transcriptRows.length,
        content,
        model: metadata.generatorModel
      });
      continue;
    }
    transcriptRows.push({
      source: "MODEL",
      type: String(step.type ?? "TOOL"),
      status: "DONE",
      created_at: metadata.createdAt,
      step_index: transcriptRows.length,
      content: "",
      model: metadata.generatorModel
    });
  }
  return parseAntigravityTranscript(
    transcriptRows.map((row) => JSON.stringify(row)).join("\n"),
    sessionId,
    sourcePath
  );
}

function sessionIdFromTranscript(root: string, file: string): string {
  const brainRoot = join(root, "brain");
  return relative(brainRoot, file).split(/[\\/]/u)[0] || basename(dirname(file));
}

function uniqueRoots(currentRoot: string, legacyRoot: string): string[] {
  return currentRoot === legacyRoot ? [currentRoot] : [currentRoot, legacyRoot];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function safeStat(path: string): Promise<{ mtimeMs: number; size: number }> {
  try {
    const info = await stat(path);
    return { mtimeMs: info.mtimeMs, size: info.size };
  } catch {
    return { mtimeMs: 0, size: 0 };
  }
}

interface DbCandidate {
  id: string;
  path: string;
  mtimeMs: number;
  size: number;
  preferTieBreak: boolean;
}

interface TranscriptCandidate {
  id: string;
  path: string;
  isFull: boolean;
  mtimeMs: number;
}

async function discoverAntigravityFiles(currentRoot: string, legacyRoot: string): Promise<{
  roots: string[];
  databases: Map<string, DbCandidate>;
  transcripts: Map<string, TranscriptCandidate>;
  legacyPbs: Map<string, string>;
}> {
  const roots = uniqueRoots(currentRoot, legacyRoot);
  const databases = new Map<string, DbCandidate>();
  const transcripts = new Map<string, TranscriptCandidate>();
  const legacyPbs = new Map<string, string>();

  for (const root of roots) {
    const preferTieBreak = root === legacyRoot;
    try {
      const entries = await readdir(join(root, "conversations"), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const extension = extname(entry.name);
        const fullPath = join(root, "conversations", entry.name);
        if (extension === ".db") {
          const id = basename(entry.name, ".db");
          const info = await safeStat(fullPath);
          const previous = databases.get(id);
          const shouldReplace =
            !previous
            || info.mtimeMs > previous.mtimeMs
            || (info.mtimeMs === previous.mtimeMs && info.size > previous.size)
            || (info.mtimeMs === previous.mtimeMs && info.size === previous.size && preferTieBreak);
          if (shouldReplace) {
            databases.set(id, { id, path: fullPath, ...info, preferTieBreak });
          }
        } else if (extension === ".pb") {
          const id = basename(entry.name, ".pb");
          if (!legacyPbs.has(id) || preferTieBreak) {
            legacyPbs.set(id, fullPath);
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }

    const brainFiles = (await walkFiles(join(root, "brain"))).filter((file) =>
      /transcript(?:_full)?\.jsonl$/u.test(file)
    );
    for (const file of brainFiles) {
      const id = sessionIdFromTranscript(root, file);
      const isFull = basename(file) === "transcript_full.jsonl";
      const info = await safeStat(file);
      const previous = transcripts.get(id);
      const shouldReplace =
        !previous
        || (isFull && !previous.isFull)
        || (isFull === previous.isFull && info.mtimeMs >= previous.mtimeMs);
      if (shouldReplace) {
        transcripts.set(id, { id, path: file, isFull, mtimeMs: info.mtimeMs });
      }
    }
  }

  return { roots, databases, transcripts, legacyPbs };
}

export class AntigravityAdapter implements SourceAdapter {
  readonly source = "antigravity" as const;

  constructor(
    private readonly currentRoot: string,
    private readonly legacyRoot: string,
    private readonly legacyBridge: AntigravityLegacyBridge | null,
    private readonly wasmPath?: string,
    private readonly readSnapshot: SqliteSnapshotReader = readSqliteSnapshot
  ) {}

  async detect(): Promise<SourceAvailability> {
    const { roots, databases, transcripts, legacyPbs } = await discoverAntigravityFiles(
      this.currentRoot,
      this.legacyRoot
    );
    const total = databases.size + transcripts.size + legacyPbs.size;
    const detail = databases.size > 0
      ? `${databases.size} session databases, ${transcripts.size} transcripts, and ${legacyPbs.size} legacy sessions found`
      : `${transcripts.size} transcripts and ${legacyPbs.size} legacy sessions found`;
    return {
      available: total > 0,
      detail,
      roots
    };
  }

  async scan(_checkpoint?: SourceCheckpoint): Promise<ImportResult> {
    const sessions: ImportResult["sessions"] = [];
    const turns: ImportResult["turns"] = [];
    const issues: ImportResult["issues"] = [];
    const fullyObservedSessionIds: string[] = [];
    let complete = true;

    const { roots, databases, transcripts, legacyPbs } = await discoverAntigravityFiles(
      this.currentRoot,
      this.legacyRoot
    );
    const summaryCandidates: { path: string; mtimeMs: number }[] = [];
    for (const root of roots) {
      const summaryPath = join(root, "conversation_summaries.db");
      if (await pathExists(summaryPath)) {
        const info = await safeStat(summaryPath);
        summaryCandidates.push({ path: summaryPath, mtimeMs: info.mtimeMs });
      }
    }
    summaryCandidates.sort((left, right) => left.mtimeMs - right.mtimeMs);

    const summaries = new Map<string, ConversationSummary>();
    const SQL =
      databases.size > 0 || summaryCandidates.length > 0
        ? await initSqlJs({
            locateFile: (file) =>
              this.wasmPath ?? join(process.cwd(), "node_modules", "sql.js", "dist", file)
          })
        : null;

    if (SQL) {
      for (const candidate of summaryCandidates) {
        try {
          const database = new SQL.Database(await this.readSnapshot(candidate.path));
          try {
            for (const [id, summary] of readAntigravitySummaries(database)) {
              summaries.set(id, summary);
            }
          } finally {
            database.close();
          }
        } catch (error) {
          issues.push({
            sourcePath: candidate.path,
            severity: "warning" as const,
            message: `Antigravity summary metadata unavailable: ${
              error instanceof Error ? error.message : String(error)
            }`
          });
        }
      }
    }

    const handledSessionIds = new Set<string>();
    const transcriptRoots =
      this.legacyRoot === this.currentRoot
        ? [this.currentRoot]
        : [this.legacyRoot, this.currentRoot];

    if (SQL) {
      const sortedDatabases = [...databases.values()].sort((left, right) =>
        left.id.localeCompare(right.id)
      );
      for (const candidate of sortedDatabases) {
        handledSessionIds.add(candidate.id);
        try {
          const database = new SQL.Database(await this.readSnapshot(candidate.path));
          let conversation;
          try {
            conversation = readAntigravityConversation(database, candidate.path);
          } finally {
            database.close();
          }
          handledSessionIds.add(conversation.conversationId);
          const summary = summaries.get(conversation.conversationId);
          const transcriptModels = await readAntigravityTranscriptModels(
            transcriptRoots,
            conversation.conversationId
          );
          const parsed = parseAntigravityCliConversation({
            source: "antigravity",
            conversationId: conversation.conversationId,
            sourcePath: candidate.path,
            title: summary?.title ?? null,
            project: summary?.project ?? null,
            executionScope: summary?.executionScope ?? "main",
            rows: conversation.rows,
            transcriptModels
          });
          sessions.push(parsed.session);
          turns.push(...parsed.turns);
          if (parsed.issues.length > 0) {
            complete = false;
          } else {
            fullyObservedSessionIds.push(parsed.session.sourceSessionId);
          }
          issues.push(
            ...parsed.issues.map((issue) => ({
              sourcePath: candidate.path,
              severity: "error" as const,
              message: `Step ${issue.idx}: ${issue.message}`
            }))
          );
        } catch (error) {
          complete = false;
          issues.push({
            sourcePath: candidate.path,
            severity: "error" as const,
            message: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }

    for (const [id, candidate] of transcripts) {
      if (handledSessionIds.has(id)) {
        continue;
      }
      handledSessionIds.add(id);
      try {
        const parsed = parseAntigravityTranscript(
          await readFile(candidate.path, "utf8"),
          id,
          candidate.path,
          summaries.get(id)
        );
        sessions.push(parsed.session);
        turns.push(...parsed.turns);
        fullyObservedSessionIds.push(id);
      } catch (error) {
        complete = false;
        issues.push({
          sourcePath: candidate.path,
          severity: "error" as const,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }

    for (const [id, file] of legacyPbs) {
      if (handledSessionIds.has(id)) {
        continue;
      }
      const steps = this.legacyBridge ? await this.legacyBridge.fetchSteps(id) : null;
      if (!steps) {
        complete = false;
        issues.push({
          sourcePath: file,
          severity: "warning" as const,
          message: `Legacy session ${id} requires a running Antigravity language server`
        });
        continue;
      }
      const parsed = parseLegacyAntigravitySteps(steps, id, file);
      sessions.push(parsed.session);
      turns.push(...parsed.turns);
      fullyObservedSessionIds.push(id);
    }

    return {
      ...importResult("antigravity", sessions, turns, issues, complete),
      fullyObservedSessionIds
    };
  }
}

