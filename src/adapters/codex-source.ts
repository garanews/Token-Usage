import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  ImportResult,
  SourceAdapter,
  SourceAvailability,
  SourceCheckpoint
} from "../domain/types.js";
import { parseCodexSession } from "./codex.js";
import { walkFiles } from "./files.js";
import { importResult } from "./result.js";

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function resolveSessionRoots(configuredRoot: string): Promise<string[]> {
  const nestedSessions = join(configuredRoot, "sessions");
  if (await isDirectory(nestedSessions)) {
    const roots = [nestedSessions];
    const nestedArchived = join(configuredRoot, "archived_sessions");
    if (await isDirectory(nestedArchived)) {
      roots.push(nestedArchived);
    }
    return roots;
  }

  const roots = [configuredRoot];
  if (basename(configuredRoot) === "sessions") {
    const siblingArchived = join(dirname(configuredRoot), "archived_sessions");
    if (await isDirectory(siblingArchived)) {
      roots.push(siblingArchived);
    }
  }
  return roots;
}

async function listCodexRolloutFiles(configuredRoot: string): Promise<{
  files: string[];
  roots: string[];
}> {
  const roots = await resolveSessionRoots(configuredRoot);
  const discovered = new Set<string>();
  for (const root of roots) {
    for (const file of await walkFiles(root)) {
      if (file.endsWith(".jsonl")) {
        discovered.add(file);
      }
    }
  }
  return {
    files: [...discovered].toSorted(),
    roots
  };
}

export class CodexAdapter implements SourceAdapter {
  readonly source = "codex" as const;

  constructor(private readonly sessionsRoot: string) {}

  async detect(): Promise<SourceAvailability> {
    const { files, roots } = await listCodexRolloutFiles(this.sessionsRoot);
    return {
      available: files.length > 0,
      detail: files.length > 0 ? `${files.length} session files found` : "No Codex sessions found",
      roots
    };
  }

  async scan(_checkpoint?: SourceCheckpoint): Promise<ImportResult> {
    const { files } = await listCodexRolloutFiles(this.sessionsRoot);
    const sessions = [];
    const turns = [];
    const issues = [];

    for (const file of files) {
      try {
        const parsed = parseCodexSession(await readFile(file, "utf8"), file);
        sessions.push(parsed.session);
        turns.push(...parsed.turns);
      } catch (error) {
        issues.push({
          sourcePath: file,
          severity: "error" as const,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }

    return importResult("codex", sessions, turns, issues, issues.length === 0);
  }
}
