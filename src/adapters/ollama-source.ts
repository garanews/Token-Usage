import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ImportResult, SourceAdapter, SourceAvailability } from "../domain/types.js";
import { walkFiles } from "./files.js";
import { parseOllamaRecord } from "./ollama.js";
import { importResult } from "./result.js";

export class OllamaAdapter implements SourceAdapter {
  readonly source = "ollama" as const;

  constructor(private readonly dataRoot: string) {}

  private async files(): Promise<string[]> {
    return (await walkFiles(join(this.dataRoot, "sessions")))
      .filter((path) => path.endsWith(".jsonl"));
  }

  async detect(): Promise<SourceAvailability> {
    const files = await this.files();
    return {
      available: files.length > 0,
      detail: files.length ? `${files.length} Ollama usage logs found` : "No Ollama proxy usage logs found",
      roots: [this.dataRoot]
    };
  }

  async scan(): Promise<ImportResult> {
    const sessions: ImportResult["sessions"] = [];
    const turns: ImportResult["turns"] = [];
    const issues: ImportResult["issues"] = [];
    const seen = new Set<string>();
    for (const path of await this.files()) {
      try {
        const content = await readFile(path, "utf8");
        for (const [index, line] of content.split(/\r?\n/u).entries()) {
          if (!line.trim()) continue;
          try {
            const parsed = parseOllamaRecord(JSON.parse(line), path);
            if (!parsed) throw new Error("invalid Local LLM usage record");
            if (seen.has(parsed.session.sourceSessionId)) continue;
            seen.add(parsed.session.sourceSessionId);
            sessions.push(parsed.session);
            turns.push(...parsed.turns);
          } catch (error) {
            issues.push({
              sourcePath: path,
              severity: "warning",
              message: `Line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`
            });
          }
        }
      } catch (error) {
        issues.push({ sourcePath: path, severity: "error", message: String(error) });
      }
    }
    return importResult("ollama", sessions, turns, issues, issues.length === 0);
  }
}
