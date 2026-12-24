import { homedir, hostname } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { LocalAntigravityBridge } from "./adapters/antigravity-bridge.js";
import { AntigravityCliAdapter } from "./adapters/antigravity-cli-source.js";
import { AntigravityAdapter } from "./adapters/antigravity-source.js";
import { ClaudeAdapter } from "./adapters/claude-source.js";
import { CodexAdapter } from "./adapters/codex-source.js";
import { OpenCodeAdapter } from "./adapters/opencode-source.js";
import { OllamaAdapter } from "./adapters/ollama-source.js";
import { resolveSourcePaths } from "./adapters/paths.js";
import { CentralSync, type CentralSettings } from "./central/central-sync.js";
import { mergeTurns } from "./central/central-turns.js";
import type { Source, SourceAdapter } from "./domain/types.js";
import { SOURCES } from "./shared/dashboard.js";
import type {
  BudgetResponse,
  DashboardSnapshot,
  UsageBudgets,
  WebviewMessage
} from "./shared/dashboard.js";
import { buildDashboardSnapshot } from "./services/dashboard.js";
import { DashboardPublicationCoordinator } from "./services/dashboard-publication.js";
import {
  ImportCoordinator,
  type PromptRetention
} from "./services/import-coordinator.js";
import { startRefreshScheduler } from "./services/refresh-scheduler.js";
import { readUsageBudgets } from "./services/usage-budgets.js";
import { TrackerStore } from "./storage/tracker-store.js";
import { DashboardWebviewProvider } from "./webview/provider.js";

function configuredPath(
  configuration: vscode.WorkspaceConfiguration,
  key: string,
  fallback: string
): string {
  const value = configuration.get<string>(key, "").trim();
  return value || fallback;
}

function formatStatusTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K`;
  }
  return String(value);
}

const CENTRAL_PASSWORD_KEY = "tokenUsage.central.password";

function centralMachineName(): string {
  return vscode.workspace.getConfiguration("tokenUsage").get<string>("central.machineName", "").trim()
    || hostname();
}

async function centralSettings(secrets: vscode.SecretStorage): Promise<CentralSettings | null> {
  const current = vscode.workspace.getConfiguration("tokenUsage.central");
  if (!current.get<boolean>("enabled", false)) return null;
  const host = current.get<string>("host", "").trim();
  if (!host) throw new Error("Set tokenUsage.central.host to use central history");
  const password = await secrets.get(CENTRAL_PASSWORD_KEY);
  if (!password) throw new Error("Run Token Usage: Set Central Database Password");
  return {
    host,
    port: current.get<number>("port", 5432),
    database: current.get<string>("database", "token_usage"),
    user: current.get<string>("user", "token_usage_plugin"),
    password,
    machine: centralMachineName(),
    archiveTranscripts: current.get<boolean>("archiveTranscripts", false)
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("tokenUsage");
  const defaults = resolveSourcePaths(homedir());
  const codexRoot = configuredPath(configuration, "paths.codex", defaults.codex);
  const claudeRoot = configuredPath(configuration, "paths.claude", defaults.claude);
  const openCodeRoot = configuredPath(configuration, "paths.opencode", defaults.opencode);
  const ollamaRoot = configuredPath(configuration, "paths.ollama", defaults.ollama);
  const antigravityCliRoot = configuredPath(
    configuration,
    "paths.antigravityCli",
    defaults.antigravityCli
  );
  const antigravityRoot = configuredPath(
    configuration,
    "paths.antigravity",
    defaults.antigravityCurrent
  );
  const storagePath = configuredPath(
    configuration,
    "storagePath",
    join(homedir(), ".token-usage-tracker", "usage.sqlite")
  );
  const wasmPath = context.asAbsolutePath(join("dist", "sql-wasm.wasm"));
  const store = await TrackerStore.open({ databasePath: storagePath, wasmPath });
  const allAdapters: SourceAdapter[] = [
    new CodexAdapter(codexRoot),
    new ClaudeAdapter(claudeRoot),
    new OpenCodeAdapter(openCodeRoot, undefined, wasmPath),
    new OllamaAdapter(ollamaRoot),
    new AntigravityCliAdapter(antigravityCliRoot, wasmPath),
    new AntigravityAdapter(
      antigravityRoot,
      defaults.antigravityLegacy,
      new LocalAntigravityBridge(),
      wasmPath
    )
  ];
  const sourceSetting = (source: Source): string =>
    source === "antigravity-cli" ? "antigravityCli" : source;
  const enabledAdapters = (): SourceAdapter[] => {
    const current = vscode.workspace.getConfiguration("tokenUsage");
    return allAdapters.filter((adapter) => current.get<boolean>(
      `sources.${sourceSetting(adapter.source)}.enabled`,
      adapter.source !== "ollama"
    ));
  };
  const enabledSources = (): Source[] => {
    const active = new Set(enabledAdapters().map((adapter) => adapter.source));
    return SOURCES.filter((source) => active.has(source));
  };
  const output = vscode.window.createOutputChannel("Token Usage Tracker");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  status.command = "tokenUsage.openDashboard";
  status.name = "Token Usage";
  status.text = "$(pulse) Tokens —";
  status.tooltip = "Open Token Usage dashboard";
  status.show();

  let refreshPromise: Promise<void> | null = null;
  let provider: DashboardWebviewProvider;

  const central = new CentralSync({
    settings: () => centralSettings(context.secrets),
    localTurns: async () => {
      const active = new Set(enabledSources());
      return (await store.getTurns()).filter((turn) => active.has(turn.source));
    },
    roots: () => {
      const active = new Set(enabledSources());
      return {
        ...(active.has("claude") ? { claude: claudeRoot } : {}),
        ...(active.has("codex") ? { codex: codexRoot } : {}),
        ...(active.has("ollama") ? { ollama: ollamaRoot } : {}),
        ...(active.has("antigravity") || active.has("antigravity-cli")
          ? { gemini: join(homedir(), ".gemini") }
          : {})
      };
    },
    changed: () => publications.publishSnapshot(),
    log: (message) => output.appendLine(`[${new Date().toISOString()}] ${message}`)
  });

  const buildSnapshotFromStore = async (budgets: UsageBudgets): Promise<DashboardSnapshot> => {
    const activeSources = enabledSources();
    const active = new Set(activeSources);
    const localTurns = (await store.getTurns()).filter((turn) => active.has(turn.source));
    const turns = central.status
      ? mergeTurns(localTurns, central.turns, centralMachineName())
      : localTurns;
    const centralSources = new Set(central.turns.map((turn) => turn.source));
    return {
      ...buildDashboardSnapshot(
        turns,
        (await store.getHealth()).filter((health) => active.has(health.source)),
        new Date(),
        budgets
      ),
      enabledSources: SOURCES.filter((source) => active.has(source) || centralSources.has(source)),
      ...(central.status ? { central: central.status } : {})
    };
  };

  const publishDashboardSnapshot = async (snapshot: DashboardSnapshot): Promise<void> => {
    await provider.update(snapshot);
    const prefix =
      snapshot.summaries.today.partial > 0
        ? "≥"
        : snapshot.summaries.today.estimated > 0
          ? "≈"
          : "";
    status.text = `$(pulse) Tokens ${prefix}${formatStatusTokens(snapshot.summaries.today.total)}`;
    status.tooltip = `${snapshot.summaries.today.total.toLocaleString()} tracked tokens today`;
  };

  const publications = new DashboardPublicationCoordinator({
    readBudgets: () => readUsageBudgets(configuration),
    updateBudget: async (key, value) => {
      await configuration.update(key, value, vscode.ConfigurationTarget.Global);
    },
    buildSnapshotFromStore,
    publishSnapshot: publishDashboardSnapshot,
    publishError: async (message) => provider.setError(message)
  });

  const publishSnapshot = (): Promise<void> => publications.publishSnapshot();

  const refresh = (): Promise<void> => {
    if (refreshPromise) {
      return refreshPromise;
    }
    refreshPromise = (async () => {
      provider.setLoading();
      try {
        const currentConfiguration = vscode.workspace.getConfiguration("tokenUsage");
        const retention = currentConfiguration.get<PromptRetention>("promptRetention", "full");
        const projectOverrides = currentConfiguration.get<Record<string, string>>(
          "projectOverrides",
          {}
        );
        const activeAdapters = enabledAdapters();
        const ollama = activeAdapters.find((adapter) => adapter.source === "ollama");
        const results = ollama
          ? await new ImportCoordinator([ollama], store, projectOverrides).refresh(retention)
          : [];
        if (ollama) await publishSnapshot();
        results.push(...await new ImportCoordinator(
          activeAdapters.filter((adapter) => adapter.source !== "ollama"),
          store,
          projectOverrides
        ).refresh(retention));
        output.appendLine(`[${new Date().toISOString()}] Import completed`);
        for (const result of results) {
          output.appendLine(
            `${result.source}: ${result.sessions.length} sessions, ${result.turns.length} turns, ` +
              `${result.issues.length} issues, complete=${result.complete}`
          );
          for (const issue of result.issues) {
            output.appendLine(`  ${issue.severity}: ${issue.sourcePath}: ${issue.message}`);
          }
          for (const diagnostic of result.diagnostics ?? []) {
            output.appendLine(`  info: ${diagnostic}`);
          }
        }
        await publishSnapshot();
        // Not awaited: the first upload can take minutes and must not block the dashboard.
        void central.run();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(`[${new Date().toISOString()}] Import failed: ${message}`);
        await publications.publishError(message);
        status.text = "$(error) Tokens";
        status.tooltip = message;
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  };

  const handleWebviewAction = async (
    message: WebviewMessage,
    respond: (message: BudgetResponse) => Promise<void>
  ): Promise<void> => {
    if (message.type === "ready") {
      await publishSnapshot();
    } else if (message.type === "refresh") {
      await refresh();
    } else if (message.type === "rebuild") {
      await store.clear();
      await refresh();
    } else if (message.type === "deleteAll") {
      await store.clear();
      await publishSnapshot();
    } else if (message.type === "setBudgets") {
      try {
        await publications.saveBudgets(message.budgets);
        await respond({ type: "budgetsSaved", requestId: message.requestId });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        output.appendLine(`[${new Date().toISOString()}] Budget save failed: ${errorMessage}`);
        await respond({
          type: "budgetError", requestId: message.requestId, message: errorMessage
        });
      }
    }
  };

  provider = new DashboardWebviewProvider(context.extensionUri, handleWebviewAction);
  context.subscriptions.push(
    output,
    status,
    vscode.window.registerWebviewViewProvider(
      DashboardWebviewProvider.viewType,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.commands.registerCommand("tokenUsage.openDashboard", async () => {
      provider.openPanel();
      await publishSnapshot();
    }),
    vscode.commands.registerCommand("tokenUsage.refresh", refresh),
    vscode.commands.registerCommand("tokenUsage.setCentralPassword", async () => {
      const password = await vscode.window.showInputBox({
        title: "Token Usage: Central Database Password",
        prompt: "Stored in VS Code secret storage. Leave empty to forget it.",
        password: true,
        ignoreFocusOut: true
      });
      if (password === undefined) return;
      if (password) {
        await context.secrets.store(CENTRAL_PASSWORD_KEY, password);
        await central.run();
      } else {
        await context.secrets.delete(CENTRAL_PASSWORD_KEY);
      }
    }),
    central,
    vscode.commands.registerCommand("tokenUsage.rebuildIndex", async () => {
      const answer = await vscode.window.showWarningMessage(
        "Rebuild the local Token Usage index from source history?",
        { modal: true },
        "Rebuild"
      );
      if (answer === "Rebuild") {
        await store.clear();
        await refresh();
      }
    }),
    vscode.commands.registerCommand("tokenUsage.showDiagnostics", async () => {
      const health = await store.getHealth();
      output.appendLine(`[${new Date().toISOString()}] Current import health`);
      for (const source of health) {
        output.appendLine(
          `${source.source}: complete=${source.complete}, sessions=${source.sessionCount}, ` +
            `turns=${source.turnCount}, issues=${source.issues.length}`
        );
      }
      output.show(true);
    }),
    vscode.commands.registerCommand("tokenUsage.deleteAllData", async () => {
      const answer = await vscode.window.showWarningMessage(
        "Permanently delete the local Token Usage Tracker database? Source-tool history and central history are not changed.",
        { modal: true },
        "Delete Tracker Data"
      );
      if (answer === "Delete Tracker Data") {
        await store.clear();
        await publishSnapshot();
        void vscode.window.showInformationMessage("Token Usage Tracker data deleted.");
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      const budgetChanged = [
        "tokenUsage.budgets.daily",
        "tokenUsage.budgets.weekly",
        "tokenUsage.budgets.monthly"
      ].some((key) => event.affectsConfiguration(key));
      if (budgetChanged) void publications.onBudgetConfigurationChanged();
      if (event.affectsConfiguration("tokenUsage.central")) void central.run();
      const sourceChanged = SOURCES.some((source) =>
        event.affectsConfiguration(`tokenUsage.sources.${sourceSetting(source)}.enabled`)
      );
      const projectOverridesChanged = event.affectsConfiguration("tokenUsage.projectOverrides");
      if (sourceChanged || projectOverridesChanged) {
        void publishSnapshot();
        const activeRefresh = refreshPromise;
        if (activeRefresh) {
          void activeRefresh.then(() => refresh());
        } else {
          void refresh();
        }
      }
    }),
  );

  const backgroundRefreshEnabled = configuration.get<boolean>(
    "backgroundRefresh.enabled",
    false
  );
  const refreshScheduler = startRefreshScheduler(
    () => void refresh(),
    {
      enabled: backgroundRefreshEnabled,
      intervalMinutes: configuration.get<number>("refreshIntervalMinutes", 30)
    }
  );
  context.subscriptions.push(refreshScheduler);

  // The database answers in about a second; reading large local histories can take minutes.
  const shown = central.load().catch(() => undefined);
  if (backgroundRefreshEnabled) {
    void shown.then(refresh);
  } else {
    void central.run();
    output.appendLine(
      "Background imports are disabled to conserve battery. Use Refresh Now to import source history."
    );
  }
}

export function deactivate(): void {
  // VS Code disposes all registered resources through the extension context.
}
