import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listHistoryFiles, readLineBatches } from "../../src/central/history-files.js";

async function read(path: string, start = 0) {
  const lines: Array<[number, string]> = [];
  let end = start;
  for await (const batch of readLineBatches(path, start)) {
    lines.push(...batch.lines.map((line): [number, string] => [line.offset, line.text]));
    end = batch.end;
  }
  return { lines, end };
}

describe("history files", () => {
  it("reads complete lines by byte offset and leaves an unfinished line for later", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "history-")), "a.jsonl");
    await writeFile(path, "è1\n\nsecond\nunfinished");
    expect(await read(path)).toEqual({ lines: [[0, "è1"], [5, "second"]], end: 12 });
    await writeFile(path, "è1\n\nsecond\nunfinished no more\n");
    expect(await read(path, 12)).toEqual({ lines: [[12, "unfinished no more"]], end: 31 });
  });

  it("keeps lines longer than one read intact", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "history-")), "a.jsonl");
    const long = "x".repeat(2_500_000);
    await writeFile(path, `${long}\nshort\n`);
    const { lines } = await read(path);
    expect(lines.map(([offset, text]) => [offset, text.length])).toEqual([[0, 2_500_000], [2_500_001, 5]]);
  });

  it("never lists credential files", async () => {
    const root = await mkdtemp(join(tmpdir(), "history-"));
    await mkdir(join(root, "tmp"));
    await writeFile(join(root, "oauth_creds.json"), "{}");
    await writeFile(join(root, "tmp", "session.jsonl"), "{}\n");
    expect((await listHistoryFiles({ gemini: root })).map((file) => file.path))
      .toEqual([join(root, "tmp", "session.jsonl")]);
  });
});
