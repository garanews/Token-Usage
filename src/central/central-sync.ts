import { Client } from "pg";
import type { NormalizedTurn } from "../domain/types.js";
import type { CentralStatus } from "../shared/dashboard.js";
import { downloadTurns, uploadTurns } from "./central-turns.js";
import { listHistoryFiles, syncHistoryFiles, type HistoryRoots } from "./history-files.js";

export interface CentralSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  machine: string;
  archiveTranscripts: boolean;
}

export interface CentralSyncDependencies {
  /** Returns null when central history is turned off. Throws when it is misconfigured. */
  settings(): Promise<CentralSettings | null>;
  localTurns(): Promise<NormalizedTurn[]>;
  roots(): HistoryRoots;
  changed(): Promise<void>;
  log(message: string): void;
}

/** Sends this machine's history to PostgreSQL and keeps the turns of every machine for display. */
export class CentralSync {
  turns: NormalizedTurn[] = [];
  status: CentralStatus | undefined;
  private queue: Promise<void> = Promise.resolve();
  private waiting: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly dependencies: CentralSyncDependencies) {}

  /** Shows the stored turns of every machine without reading or sending local history. */
  load(): Promise<void> {
    return this.enqueue(() => this.connect(async (client) => {
      this.turns = await downloadTurns(client);
      this.dependencies.log(`Central history: ${this.turns.length} turns loaded`);
      await this.publish({ state: "syncing", detail: "Central history loaded; checking this machine for new turns" });
    }));
  }

  /** Calls made while a sync is under way share one more sync, so turns found meanwhile are sent. */
  run(): Promise<void> {
    this.waiting ??= this.enqueue(() => {
      this.waiting = null;
      return this.connect((client, settings) => this.sync(client, settings));
    });
    return this.waiting;
  }

  dispose(): void {
    this.disposed = true;
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const result = this.queue.then(job);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async connect(
    work: (client: Client, settings: CentralSettings) => Promise<void>
  ): Promise<void> {
    if (this.disposed) return;
    let client: Client | null = null;
    try {
      const settings = await this.dependencies.settings();
      if (!settings) {
        const wasOn = this.status !== undefined;
        this.turns = [];
        this.status = undefined;
        if (wasOn) await this.dependencies.changed();
        return;
      }
      await this.publish({ state: "syncing", detail: "Syncing central history" });
      client = new Client({
        host: settings.host,
        port: settings.port,
        database: settings.database,
        user: settings.user,
        password: settings.password,
        application_name: "token-usage-tracker",
        connectionTimeoutMillis: 10_000,
        query_timeout: 120_000,
        keepAlive: true
      });
      // Without a listener a dropped connection would crash the extension host.
      client.on("error", (error) => this.dependencies.log(`Central connection: ${error.message}`));
      await client.connect();
      await work(client, settings);
    } catch (error) {
      const detail = error instanceof Error ? error.message || error.name : String(error);
      this.dependencies.log(`Central history failed: ${detail}`);
      await this.publish({ state: "error", detail });
    } finally {
      await client?.end().catch(() => undefined);
    }
  }

  private async sync(client: Client, settings: CentralSettings): Promise<void> {
    const uploaded = await uploadTurns(client, settings.machine, await this.dependencies.localTurns());
    this.turns = await downloadTurns(client);
    this.dependencies.log(`Central history: ${uploaded} turns sent, ${this.turns.length} available`);
    await this.publish({ state: "syncing", detail: "Turns synced; collecting history files" });

    const files = await listHistoryFiles(this.dependencies.roots());
    const history = await syncHistoryFiles(
      client, settings.machine, files, settings.archiveTranscripts, () => this.disposed
    );
    this.dependencies.log(
      `Central history: ${history.lines} lines read from ${history.files} changed files, `
        + `${(history.bytes / 1_000_000).toFixed(1)} MB, ${history.failures.length} failures`
    );
    for (const failure of history.failures) this.dependencies.log(`  ${failure}`);
    await this.publish(history.failures.length > 0
      ? { state: "error", detail: `${history.failures.length} history files could not be synced; see the output log` }
      : { state: "synced", detail: `Central history synced at ${new Date().toLocaleTimeString()}` });
  }

  private async publish(status: CentralStatus): Promise<void> {
    this.status = status;
    if (!this.disposed) await this.dependencies.changed();
  }
}
