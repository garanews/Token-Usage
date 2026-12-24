// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NormalizedTurn } from "../../src/domain/types.js";
import type {
  DashboardSnapshot,
  PeriodComparison,
  PeriodInsights,
  UsageGranularity,
  UsageMeasure
} from "../../src/shared/dashboard.js";
import { App } from "./App.js";

function emptyInsights(startDate: string, endDate: string): PeriodInsights {
  return {
    startDate,
    endDate,
    total: 0,
    partial: false,
    contributors: { sources: [], projects: [], models: [] },
    heavyTurns: [],
    hasComparableHistory: false
  };
}

function comparison(
  current: number,
  previous: number,
  currentStartDate: string,
  previousStartDate: string
): PeriodComparison {
  const delta = current - previous;
  return {
    currentStartDate,
    currentThrough: "2026-07-09T04:00:00.000Z",
    previousStartDate,
    previousThrough: "2026-07-08T04:00:00.000Z",
    current: { tokens: current, quality: "exact" },
    previous: { tokens: previous, quality: "exact" },
    delta,
    deltaPercent: previous > 0 ? (delta / previous) * 100 : null,
    quality: "exact",
    kind: previous === 0 && current > 0
      ? "new"
      : delta > 0
        ? "increase"
        : delta < 0
          ? "decrease"
          : "unchanged",
    movers: {
      sources: {
        increases: [{
          key: "codex",
          label: "Codex",
          current: { tokens: current, quality: "exact" },
          previous: { tokens: previous, quality: "exact" },
          delta,
          deltaPercent: previous > 0 ? (delta / previous) * 100 : null,
          quality: "exact",
          kind: previous === 0 ? "new" : "increase"
        }],
        decreases: [],
        omittedCount: 0
      },
      projects: { increases: [], decreases: [], omittedCount: 0 },
      models: { increases: [], decreases: [], omittedCount: 0 }
    }
  };
}

function fixtureTurn(
  id: string,
  source: NormalizedTurn["source"],
  prompt: string,
  total: number
): NormalizedTurn {
  const antigravityFamily = source === "antigravity" || source === "antigravity-cli";
  const recordedQuality = source === "antigravity" ? "partial" : "exact";
  return {
    id,
    source,
    sourceSessionId: `${source}-session`,
    sourceTurnId: id,
    executionScope: source === "claude" && id.includes("subagent") ? "subagent" : "main",
    timestamp: "2026-07-09T03:00:00.000Z",
    model: source === "claude"
      ? "claude-sonnet-4"
      : antigravityFamily
        ? "gemini-3-pro"
        : "gpt-5",
    provider: source === "claude" ? "anthropic" : antigravityFamily ? "google" : "openai",
    project: source === "claude" || source === "opencode" ? "/project/api" : "/project/web",
    prompt,
    response: `Response for ${prompt}`,
    toolEventCount: 2,
    fingerprint: id,
    metrics: [
      { kind: "typed_input", value: 12, quality: "estimated", basis: "fixture" },
      { kind: "request_input", value: total - 20, quality: recordedQuality, basis: "fixture" },
      { kind: "output", value: 20, quality: recordedQuality, basis: "fixture" },
      { kind: "total", value: total, quality: recordedQuality, basis: "fixture" }
    ]
  };
}

const snapshot: DashboardSnapshot = {
  generatedAt: "2026-07-09T04:00:00.000Z",
  summaries: {
    today: { total: 1_050, exact: 800, estimated: 200, partial: 50 },
    sevenDays: { total: 5_250, exact: 4_000, estimated: 1_000, partial: 250 },
    allTime: { total: 21_000, exact: 16_000, estimated: 4_000, partial: 1_000 }
  },
  trends: {
    daily: [
      { startDate: "2026-07-08", endDate: "2026-07-08", inProgress: false, codex: 200, claude: null, opencode: 100, antigravity: null, "antigravity-cli": 30 },
      { startDate: "2026-07-09", endDate: "2026-07-09", inProgress: true, codex: 600, claude: null, opencode: 200, antigravity: 50, "antigravity-cli": 90, partialSources: ["antigravity"] }
    ],
    weekly: [
      { startDate: "2026-07-06", endDate: "2026-07-12", inProgress: false, codex: 200, claude: null, opencode: 100, antigravity: 50, "antigravity-cli": 210, partialSources: ["antigravity"] },
      { startDate: "2026-07-13", endDate: "2026-07-19", inProgress: true, codex: 600, claude: null, opencode: 200, antigravity: 50, "antigravity-cli": 630 }
    ],
    monthly: [
      { startDate: "2026-07-01", endDate: "2026-07-31", inProgress: false, codex: 200, claude: null, opencode: 100, antigravity: 50, "antigravity-cli": 900, partialSources: ["antigravity"] },
      { startDate: "2026-08-01", endDate: "2026-08-31", inProgress: true, codex: 600, claude: null, opencode: 200, antigravity: 50, "antigravity-cli": 1_800 }
    ]
  },
  uncachedTrends: {
    daily: [
      { startDate: "2026-07-08", endDate: "2026-07-08", inProgress: false, codex: 80, claude: null, opencode: 100, antigravity: null, "antigravity-cli": 10, partialSources: ["opencode"] },
      { startDate: "2026-07-09", endDate: "2026-07-09", inProgress: true, codex: 150, claude: null, opencode: 200, ollama: 40, antigravity: 20, "antigravity-cli": 30, partialSources: ["opencode", "ollama", "antigravity"] }
    ],
    weekly: [
      { startDate: "2026-07-13", endDate: "2026-07-19", inProgress: true, codex: 150, claude: null, opencode: 200, antigravity: 20, "antigravity-cli": 30, partialSources: ["opencode", "antigravity"] }
    ],
    monthly: [
      { startDate: "2026-08-01", endDate: "2026-08-31", inProgress: true, codex: 150, claude: null, opencode: 200, antigravity: 20, "antigravity-cli": 30, partialSources: ["opencode", "antigravity"] }
    ]
  },
  budgets: { daily: 100, weekly: 250, monthly: 2_000 },
  forecasts: {
    daily: {
      projectedTotal: 20,
      projectedBudgetPercent: 20,
      remainingBudget: 90,
      recommendedAllowance: 4,
      allowanceUnit: "hour",
      confidence: "low",
      quality: "exact",
      status: "on_pace",
      elapsedRatio: 0.5
    },
    weekly: {
      projectedTotal: 300,
      projectedBudgetPercent: 120,
      remainingBudget: 50,
      recommendedAllowance: 25,
      allowanceUnit: "day",
      confidence: "medium",
      quality: "estimated",
      status: "likely_to_exceed",
      elapsedRatio: 0.5
    },
    monthly: {
      projectedTotal: 3_500,
      projectedBudgetPercent: 175,
      remainingBudget: 0,
      recommendedAllowance: 0,
      allowanceUnit: "day",
      confidence: "medium",
      quality: "partial",
      status: "budget_exceeded",
      elapsedRatio: 0.75
    }
  },
  insights: {
    daily: { ...emptyInsights("2026-07-09", "2026-07-09"), total: 10 },
    weekly: { ...emptyInsights("2026-07-13", "2026-07-19"), total: 200 },
    monthly: { ...emptyInsights("2026-08-01", "2026-08-31"), total: 3_000 }
  },
  comparisons: {
    daily: comparison(1_050, 700, "2026-07-09", "2026-07-08"),
    weekly: comparison(5_250, 4_200, "2026-07-06", "2026-06-29"),
    monthly: comparison(21_000, 18_000, "2026-07-01", "2026-06-01")
  },
  turns: [
    fixtureTurn("codex-turn", "codex", "Refactor the authentication parser", 600),
    fixtureTurn("claude-subagent-turn", "claude", "Inspect the parser tests", 200),
    fixtureTurn("open-turn", "opencode", "Write the database migration", 400),
    fixtureTurn("antigravity-turn", "antigravity", "Inspect IDE context usage", 50),
    fixtureTurn("antigravity-cli-turn", "antigravity-cli", "Review CLI token totals", 90)
  ],
  health: [
    {
      source: "codex",
      complete: true,
      completedAt: "2026-07-09T04:00:00.000Z",
      sessionCount: 1,
      turnCount: 1,
      issues: []
    },
    {
      source: "claude",
      complete: true,
      completedAt: "2026-07-09T04:00:00.000Z",
      sessionCount: 1,
      turnCount: 1,
      issues: []
    },
    {
      source: "opencode",
      complete: true,
      completedAt: "2026-07-09T04:00:00.000Z",
      sessionCount: 1,
      turnCount: 1,
      issues: []
    },
    {
      source: "antigravity",
      complete: false,
      completedAt: "2026-07-09T04:00:00.000Z",
      sessionCount: 1,
      turnCount: 1,
      issues: []
    },
    {
      source: "antigravity-cli",
      complete: true,
      completedAt: "2026-07-09T04:00:00.000Z",
      sessionCount: 1,
      turnCount: 1,
      issues: []
    }
  ]
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderApp(
  initialGranularity: UsageGranularity = "daily",
  currentSnapshot: DashboardSnapshot = snapshot
) {
  function Harness() {
    const [usageGranularity, setUsageGranularity] = useState(initialGranularity);
    const [usageMeasure, setUsageMeasure] = useState<UsageMeasure>("total");
    return (
      <App
        snapshot={currentSnapshot}
        loading={false}
        onRefresh={() => undefined}
        usageGranularity={usageGranularity}
        onUsageGranularityChange={setUsageGranularity}
        usageMeasure={usageMeasure}
        onUsageMeasureChange={setUsageMeasure}
        budgetSaveState="idle"
        budgetSaveError={null}
        onSaveBudgets={() => undefined}
        onBudgetSaveSettled={() => undefined}
      />
    );
  }

  return render(<Harness />);
}

describe("App", () => {
  it("shows only enabled sources and their import health", () => {
    const activeSources: DashboardSnapshot["enabledSources"] = [
      "codex", "claude", "ollama", "antigravity"
    ];
    const ollamaTurn = {
      ...fixtureTurn("ollama-turn", "ollama", "", 50),
      model: "gemma3:1b",
      provider: "ollama:workstation"
    };
    renderApp("daily", {
      ...snapshot,
      enabledSources: activeSources,
      turns: [...snapshot.turns.filter((turn) => activeSources.includes(turn.source)), ollamaTurn],
      health: [
        ...snapshot.health.filter((health) => activeSources.includes(health.source)),
        { source: "ollama", complete: true, completedAt: "2026-07-09T04:00:00.000Z", sessionCount: 1, turnCount: 1, issues: [] }
      ]
    });

    const health = screen.getByRole("heading", { name: "Import Health" }).closest("section")!;
    expect(within(health).getByText("Local LLM")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Source")).getByText("Local LLM")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Token usage by turn" })).getByText("Local LLM"))
      .toBeInTheDocument();
    expect(screen.queryByText("Ollama")).toBeNull();
    expect(within(health).queryByText("OpenCode")).toBeNull();
    expect(within(health).queryByText("Antigravity CLI")).toBeNull();
    expect(within(screen.getByLabelText("Chart legend")).queryByText("OpenCode")).toBeNull();
    expect(within(screen.getByLabelText("Source")).queryByText("OpenCode")).toBeNull();
    expect(screen.getByText("workstation")).toBeInTheDocument();
  });

  it("renders the accepted overview, trend, health, and turn-table structure", () => {
    renderApp();

    expect(screen.getByRole("heading", { name: "Token Usage" })).toBeInTheDocument();
    const todayCard = screen.getByText("Today").closest("section");
    expect(within(todayCard!).getByText(/≥1[.,]050/u)).toBeInTheDocument();
    expect(within(todayCard!).getByText(/Lower bound:/u)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Usage Over Time" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Import Health" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Period Comparison" })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Token usage by turn" })).toBeInTheDocument();
  });

  it("shows successful Claude imports as healthy with expandable warnings", () => {
    renderApp("daily", {
      ...snapshot,
      health: snapshot.health.map((health) =>
        health.source === "claude"
          ? {
              ...health,
              complete: false,
              turnCount: 520,
              issues: [{
                sourcePath: "C:\\Users\\dev\\.claude\\projects\\session.jsonl",
                severity: "warning",
                message: "1 malformed Claude Code JSONL line was ignored"
              }]
            }
          : health
      )
    });

    const summary = screen.getByText("Healthy · 1 warning").closest("summary")!;
    expect(summary).toBeInTheDocument();
    expect(summary.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(summary);
    expect(summary.closest("details")).toHaveAttribute("open");
    expect(screen.getByText(/1 malformed Claude Code JSONL line was ignored/u))
      .toBeInTheDocument();
    expect(screen.getByText(/C:\\Users\\dev/u)).toBeInTheDocument();
  });

  it("filters rows by prompt search and source", () => {
    renderApp();

    fireEvent.change(screen.getByPlaceholderText("Search prompts"), {
      target: { value: "migration" }
    });
    const table = screen.getByRole("table", { name: "Token usage by turn" });
    expect(within(table).getByText("Write the database migration")).toBeInTheDocument();
    expect(within(table).queryByText("Refactor the authentication parser")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Source"), {
      target: { value: "codex" }
    });
    expect(screen.getByText("No turns match the current filters.")).toBeInTheDocument();
  });

  it("filters rows to exact Antigravity CLI and partial IDE usage", () => {
    renderApp();

    fireEvent.change(screen.getByLabelText("Source"), {
      target: { value: "antigravity-cli" }
    });

    const table = screen.getByRole("table", { name: "Token usage by turn" });
    expect(within(table).getByText("Review CLI token totals")).toBeInTheDocument();
    expect(within(table).getByText("Antigravity CLI")).toBeInTheDocument();
    expect(within(table).getByText("exact")).toBeInTheDocument();
    expect(within(table).queryByText("Refactor the authentication parser")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Source"), {
      target: { value: "antigravity" }
    });
    expect(within(table).getByText("Inspect IDE context usage")).toBeInTheDocument();
    expect(within(table).getByText("partial")).toBeInTheDocument();
  });

  it("keeps Antigravity IDE and CLI import health independent", () => {
    renderApp();

    const health = within(screen.getByRole("heading", { name: "Import Health" }).closest("section")!);
    const ideRow = health.getByText("Antigravity IDE").closest<HTMLElement>(".health-row")!;
    const cliRow = health.getByText("Antigravity CLI").closest<HTMLElement>(".health-row")!;
    expect(within(ideRow).getByText("Needs attention")).toBeInTheDocument();
    expect(within(cliRow).getByText("Healthy")).toBeInTheDocument();
  });

  it("opens full prompt and visible response details for the selected row", () => {
    renderApp();

    const table = screen.getByRole("table", { name: "Token usage by turn" });
    fireEvent.click(within(table).getByText("Write the database migration"));

    const details = screen.getByRole("complementary", { name: "Turn details" });
    expect(within(details).getByText("Write the database migration")).toBeInTheDocument();
    expect(within(details).getByText("Response for Write the database migration")).toBeInTheDocument();
    expect(within(details).getByText("Request input")).toBeInTheDocument();
  });

  it("shows Claude Code subagent usage with badges in the table and details", () => {
    renderApp();

    const table = screen.getByRole("table", { name: "Token usage by turn" });
    fireEvent.click(within(table).getByText("Inspect the parser tests"));

    expect(within(table).getByText("Claude Code")).toBeInTheDocument();
    expect(within(table).getByText("Subagent")).toBeInTheDocument();
    const details = screen.getByRole("complementary", { name: "Turn details" });
    expect(within(details).getAllByText("Claude Code")).toHaveLength(2);
    expect(within(details).getAllByText("Subagent")).toHaveLength(2);
  });

  it("closes the detail panel and reopens it when another row is selected", () => {
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: "Close turn details" }));
    expect(screen.queryByRole("complementary", { name: "Turn details" })).not.toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Token usage by turn" });
    fireEvent.click(within(table).getByText("Write the database migration"));
    expect(screen.getByRole("complementary", { name: "Turn details" })).toBeInTheDocument();
  });

  it("switches chart series and guardrail values across Daily, Weekly, and Monthly", () => {
    renderApp();

    expect(screen.getByRole("radio", { name: "Daily" })).toBeChecked();
    expect(screen.getByRole("img", { name: "Daily token usage by source" })).toBeInTheDocument();
    expect(screen.getByText("Jul 9")).toBeInTheDocument();
    const guardrails = screen.getByRole("heading", { name: "Usage Guardrails" }).closest("section")!;
    expect(within(guardrails).getByText("Daily period ending 2026-07-09")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Used").parentElement!).getByText("10")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Limit").parentElement!).getByText("100")).toBeInTheDocument();
    expect(within(guardrails).getByText("On track")).toBeInTheDocument();
    expect(within(guardrails).getByText("On pace")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Projected total").parentElement!).getByText("20")).toBeInTheDocument();
    expect(within(guardrails).getByText("Recommended per remaining hour")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Weekly" }));
    expect(screen.getByRole("radio", { name: "Weekly" })).toBeChecked();
    expect(screen.getByRole("img", { name: "Weekly token usage by source" })).toBeInTheDocument();
    expect(screen.getByText("Jul 6–12")).toBeInTheDocument();
    expect(within(guardrails).getByText("Weekly period ending 2026-07-19")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Used").parentElement!).getByText("200")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Limit").parentElement!).getByText("250")).toBeInTheDocument();
    expect(within(guardrails).getByText("Approaching limit")).toBeInTheDocument();
    expect(within(guardrails).getByText("Likely to exceed")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Projected total").parentElement!).getByText("≈300")).toBeInTheDocument();
    expect(within(guardrails).getByText("Recommended per remaining day")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Monthly" }));
    expect(screen.getByRole("img", { name: "Monthly token usage by source" })).toBeInTheDocument();
    expect(screen.getByText("Jul 2026")).toBeInTheDocument();
    expect(within(guardrails).getByText("Monthly period ending 2026-08-31")).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Used").parentElement!).getByText(/3[.,]000/u)).toBeInTheDocument();
    expect(within(within(guardrails).getByText("Limit").parentElement!).getByText(/2[.,]000/u)).toBeInTheDocument();
    expect(within(guardrails).getAllByText("Budget exceeded")).toHaveLength(2);
    expect(within(within(guardrails).getByText("Projected total").parentElement!).getByText(/≥3[.,]500/u)).toBeInTheDocument();
  });

  it("rescales a small source when its chart legend button is selected", () => {
    const daily = [
      {
        ...snapshot.trends.daily[0],
        codex: 932_588_287,
        ollama: null
      },
      {
        ...snapshot.trends.daily[1],
        codex: 4_029_572,
        ollama: 186_743
      }
    ];
    const { container } = renderApp("daily", {
      ...snapshot,
      enabledSources: ["codex", "ollama"],
      trends: { ...snapshot.trends, daily }
    });
    const legend = screen.getByRole("group", { name: "Chart legend" });
    const tinySegment = container.querySelector<HTMLElement>(
      ".chart-column.in-progress .source-ollama"
    );
    expect(tinySegment).not.toBeNull();
    expect(Number.parseFloat(tinySegment!.style.height)).toBeLessThan(1);

    fireEvent.click(within(legend).getByRole("button", { name: "Local LLM" }));

    expect(within(legend).getByRole("button", { name: "Local LLM" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img", { name: "Daily Local LLM token usage" })).toBeInTheDocument();
    expect(container.querySelector(".chart-column.in-progress .source-ollama"))
      .toHaveStyle({ height: "100%" });
    expect(container.querySelector(".chart-column.in-progress .source-codex")).toBeNull();
    expect(screen.getByText(/Local LLM shown on its own linear scale/u)).toBeInTheDocument();

    fireEvent.click(within(legend).getByRole("button", { name: "All" }));
    expect(screen.getByRole("img", { name: "Daily token usage by source" }))
      .toBeInTheDocument();
  });

  it("filters turns by machine and shows central history errors", () => {
    renderApp("daily", {
      ...snapshot,
      central: { state: "error", detail: "connection refused" },
      turns: snapshot.turns.map((turn, index) => ({
        ...turn, machine: index === 0 ? "laptop" : "workstation"
      }))
    });
    expect(screen.getByRole("status")).toHaveTextContent("Central history error: connection refused");
    fireEvent.change(screen.getByLabelText("Machine"), { target: { value: "laptop" } });
    const table = screen.getByRole("table", { name: "Token usage by turn" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("Refactor the authentication parser")).toBeInTheDocument();
  });

  it("hides the machine filter and status when central history is off", () => {
    renderApp();
    expect(screen.queryByLabelText("Machine")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("switches bars, axis, tooltip, and accessible name to usage without cache", () => {
    const { container } = renderApp();
    const currentColumn = () => container.querySelector<HTMLElement>(".chart-column.in-progress")!;
    const axisMaximum = () => container.querySelector(".y-axis span")!.textContent;

    expect(screen.getByRole("radio", { name: "Total" })).toBeChecked();
    expect(axisMaximum()).toBe("940");
    expect(currentColumn().title).toContain("\nTotal: 940\n");
    expect(currentColumn().title).not.toContain("≥");

    fireEvent.click(screen.getByRole("radio", { name: "Without cache" }));

    expect(screen.getByRole("img", { name: "Daily token usage without cache by source" }))
      .toBeInTheDocument();
    expect(axisMaximum()).toBe("440");
    expect(currentColumn().title).toBe(
      "July 9, 2026\nWithout cache: ≥440\nCodex: 150\nClaude Code: Unavailable\nOpenCode: ≥200\nLocal LLM: ≥40\nAntigravity IDE: ≥20\nAntigravity CLI: 30\nIn progress"
    );
    expect(currentColumn().querySelector(".source-ollama")).toHaveClass("bar-partial");
    expect(currentColumn().querySelector(".source-codex")).not.toHaveClass("bar-partial");

    fireEvent.click(screen.getByRole("radio", { name: "Total" }));
    expect(axisMaximum()).toBe("940");
  });

  it("keeps the focused source when the measure changes and leaves other panels on totals", () => {
    const { container } = renderApp();
    const guardrails = screen.getByRole("heading", { name: "Usage Guardrails" }).closest("section")!;
    const comparisonPanel = screen.getByRole("heading", { name: "Period Comparison" }).closest("section")!;
    const summaries = container.querySelector(".summary-grid")!;
    const before = [guardrails, comparisonPanel, summaries].map((panel) => panel.textContent);
    const legend = screen.getByRole("group", { name: "Chart legend" });

    fireEvent.click(within(legend).getByRole("button", { name: "Codex" }));
    fireEvent.click(screen.getByRole("radio", { name: "Without cache" }));

    expect(within(legend).getByRole("button", { name: "Codex" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("img", { name: "Daily Codex token usage without cache" }))
      .toBeInTheDocument();
    expect(container.querySelector<HTMLElement>(".chart-column.in-progress")!.title)
      .toBe("July 9, 2026\nWithout cache: 150\nCodex: 150\nIn progress");
    expect([guardrails, comparisonPanel, summaries].map((panel) => panel.textContent))
      .toEqual(before);
  });

  it("marks the current bucket in progress and retains partial-source styling", () => {
    const { container } = renderApp("weekly");

    expect(screen.getByTitle(/In progress/u)).toBeInTheDocument();
    expect(container.querySelector(".chart-column.in-progress .bar-track")).not.toBeNull();
    expect(container.querySelector(".bar-partial.source-antigravity")).not.toBeNull();
  });

  it("renders a non-zero Antigravity CLI chart segment with the required source color", () => {
    const currentDaily = snapshot.trends.daily.at(-1)!;
    const { container } = renderApp("daily", {
      ...snapshot,
      trends: {
        ...snapshot.trends,
        daily: [
          ...snapshot.trends.daily.slice(0, -1),
          { ...currentDaily, "antigravity-cli": 90 }
        ]
      }
    });

    const cliSegment = container.querySelector<HTMLElement>(
      ".chart-column.in-progress .bar-segment.source-antigravity-cli"
    )!;
    expect(Number.parseFloat(cliSegment.style.height)).toBeGreaterThan(0);
    const styles = getComputedStyle(cliSegment);
    expect(styles.background).toBe("var(--source-color)");
    const sourceColor = styles.getPropertyValue("--source-color").trim();
    expect(sourceColor).toBe("#a78bfa");

    const colorSwatch = document.createElement("div");
    colorSwatch.style.backgroundColor = sourceColor;
    document.body.append(colorSwatch);
    expect(getComputedStyle(colorSwatch).backgroundColor).toBe("rgb(167, 139, 250)");
    colorSwatch.remove();
  });

  it("uses English axis labels when the device default locale is non-English", async () => {
    const nativeDateTimeFormat = Intl.DateTimeFormat;
    vi.resetModules();
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
      return new nativeDateTimeFormat(locales ?? "id-ID", options);
    } as typeof Intl.DateTimeFormat);

    const { App: LocaleApp } = await import("./App.js");
    for (const [usageGranularity, label] of [
      ["daily", "Jul 9"],
      ["weekly", "Jul 6–12"],
      ["monthly", "Jul 2026"]
    ] as const) {
      render(
        <LocaleApp
          snapshot={snapshot}
          loading={false}
          onRefresh={() => undefined}
          usageGranularity={usageGranularity}
          onUsageGranularityChange={() => undefined}
          usageMeasure="total"
          onUsageMeasureChange={() => undefined}
          budgetSaveState="idle"
          budgetSaveError={null}
          onSaveBudgets={() => undefined}
          onBudgetSaveSettled={() => undefined}
        />
      );

      expect(screen.getByText(label)).toBeInTheDocument();
      cleanup();
    }
  });

  it("renders deterministic English weekly labels and tooltips across month and year boundaries", async () => {
    const nativeDateTimeFormat = Intl.DateTimeFormat;
    vi.resetModules();
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
      return new nativeDateTimeFormat(locales ?? "id-ID", options);
    } as typeof Intl.DateTimeFormat);

    const { App: LocaleApp } = await import("./App.js");
    const boundarySnapshot: DashboardSnapshot = {
      ...snapshot,
      trends: {
        ...snapshot.trends,
        weekly: [
          {
            startDate: "2026-07-27",
            endDate: "2026-08-02",
            inProgress: false,
            codex: 200,
            claude: null,
            opencode: 100,
            antigravity: 50,
            "antigravity-cli": null
          },
          {
            startDate: "2026-12-28",
            endDate: "2027-01-03",
            inProgress: false,
            codex: 600,
            claude: null,
            opencode: 200,
            antigravity: 50,
            "antigravity-cli": null
          }
        ]
      }
    };

    render(
      <LocaleApp
        snapshot={boundarySnapshot}
        loading={false}
        onRefresh={() => undefined}
        usageGranularity="weekly"
        onUsageGranularityChange={() => undefined}
        usageMeasure="total"
        onUsageMeasureChange={() => undefined}
        budgetSaveState="idle"
        budgetSaveError={null}
        onSaveBudgets={() => undefined}
        onBudgetSaveSettled={() => undefined}
      />
    );

    expect(screen.getByText("Jul 27–Aug 2").closest(".chart-column")).toHaveAttribute(
      "title",
      "July 27, 2026–August 2, 2026\nTotal: 350\nCodex: 200\nClaude Code: Unavailable\nOpenCode: 100\nLocal LLM: Unavailable\nAntigravity IDE: 50\nAntigravity CLI: Unavailable"
    );
    expect(screen.getByText("Dec 28–Jan 3").closest(".chart-column")).toHaveAttribute(
      "title",
      "December 28, 2026–January 3, 2027\nTotal: 850\nCodex: 600\nClaude Code: Unavailable\nOpenCode: 200\nLocal LLM: Unavailable\nAntigravity IDE: 50\nAntigravity CLI: Unavailable"
    );
  });

  it("disambiguates folders with identical basenames in the Project filter dropdown", () => {
    const collidingSnapshot: DashboardSnapshot = {
      ...snapshot,
      turns: [
        {
          ...fixtureTurn("tradfi-docs", "codex", "Main TradFi prompt", 300),
          project: "/Users/dev/Documents/TradFi"
        },
        {
          ...fixtureTurn("tradfi-exp", "codex", "Experiment TradFi prompt", 200),
          project: "/Users/dev/Experiment/TradFi"
        },
        {
          ...fixtureTurn("unique-proj", "codex", "Unique project prompt", 100),
          project: "/Users/dev/Documents/Benchmark"
        }
      ]
    };

    renderApp("daily", collidingSnapshot);

    const projectSelect = screen.getByLabelText("Project");
    const optionLabels = within(projectSelect)
      .getAllByRole("option")
      .map((option) => option.textContent);

    expect(optionLabels).toEqual([
      "All projects",
      "Benchmark",
      "Documents/TradFi",
      "Experiment/TradFi"
    ]);

    fireEvent.change(projectSelect, {
      target: { value: "/Users/dev/Experiment/TradFi" }
    });
    const turnTable = screen.getByRole("table", { name: "Token usage by turn" });
    expect(within(turnTable).getByText("Experiment TradFi prompt")).toBeInTheDocument();
    expect(within(turnTable).queryByText("Main TradFi prompt")).not.toBeInTheDocument();
  });
});
