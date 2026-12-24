import { beforeEach, describe, expect, it, vi } from "vitest";
import { CentralSync, type CentralSyncDependencies } from "../../src/central/central-sync.js";
import type { NormalizedTurn } from "../../src/domain/types.js";

const database = vi.hoisted(() => ({
  statements: [] as string[],
  rows: [] as unknown[],
  connect: async (): Promise<void> => undefined
}));

vi.mock("pg", () => ({
  Client: class {
    on(): void {}
    connect(): Promise<void> { return database.connect(); }
    async end(): Promise<void> {}
    async query(text: string): Promise<{ rows: unknown[]; rowCount: number }> {
      database.statements.push(text);
      const rows = /SELECT counts, machine/.test(text) ? database.rows : [];
      return { rows, rowCount: rows.length };
    }
  }
}));

const turn = (id: string): NormalizedTurn => ({
  id, source: "claude", sourceSessionId: "s", sourceTurnId: id, executionScope: "main",
  timestamp: "2026-12-24T10:00:00Z", model: null, provider: null, project: null, prompt: "",
  response: "", toolEventCount: 0, metrics: [], fingerprint: id
});

const create = (localTurns: CentralSyncDependencies["localTurns"]) => {
  const details: string[] = [];
  const sync: CentralSync = new CentralSync({
    settings: async () => ({
      host: "db", port: 5432, database: "d", user: "u", password: "p", machine: "laptop",
      archiveTranscripts: false
    }),
    localTurns,
    roots: () => ({}),
    changed: async () => { details.push(`${sync.status?.state}:${sync.turns.length}`); },
    log: () => undefined
  });
  return { sync, details };
};

const inserts = () => database.statements.filter((text) => text.includes("INSERT INTO")).length;

describe("CentralSync", () => {
  beforeEach(() => {
    database.statements = [];
    database.rows = [{ counts: turn("remote"), machine: "workstation", fingerprint: "remote" }];
    database.connect = async () => undefined;
  });

  it("shows every machine's stored turns before reading local history", async () => {
    const localTurns = vi.fn(async () => [turn("local")]);
    const { sync, details } = create(localTurns);

    await sync.load();

    expect(sync.turns.map((item) => item.machine)).toEqual(["workstation"]);
    expect(details.at(-1)).toBe("syncing:1");
    expect(localTurns).not.toHaveBeenCalled();
    expect(inserts()).toBe(0);
  });

  it("runs once more for turns found while a sync is under way", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let started = (): void => undefined;
    const underWay = new Promise<void>((resolve) => { started = resolve; });
    const localTurns = vi.fn(async () => {
      if (localTurns.mock.calls.length === 1) {
        started();
        await held;
      }
      return [turn("local")];
    });
    const { sync } = create(localTurns);

    const first = sync.run();
    await underWay;
    const second = sync.run();
    const third = sync.run();
    release();
    await Promise.all([first, second, third]);

    expect(localTurns).toHaveBeenCalledTimes(2);
    expect(inserts()).toBe(2);
  });

  it("recovers at the next run when the database was unreachable at startup", async () => {
    database.connect = async () => { throw new Error("connect ECONNREFUSED"); };
    const { sync } = create(async () => [turn("local")]);
    await sync.load();
    expect(sync.status).toEqual({ state: "error", detail: "connect ECONNREFUSED" });

    database.connect = async () => undefined;
    await sync.run();
    expect(sync.status?.state).toBe("synced");
    expect(sync.turns).toHaveLength(1);
  });
});
