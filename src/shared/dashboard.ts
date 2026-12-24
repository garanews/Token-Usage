import type { NormalizedTurn, Source } from "../domain/types.js";
import type { SourceHealth } from "../storage/tracker-store.js";

export interface UsageSummary {
  total: number;
  exact: number;
  estimated: number;
  partial: number;
}

export type UsageGranularity = "daily" | "weekly" | "monthly";

export type UsageMeasure = "total" | "uncached";

export interface UsageBudgets {
  daily: number;
  weekly: number;
  monthly: number;
}

export const ZERO_USAGE_BUDGETS: UsageBudgets = { daily: 0, weekly: 0, monthly: 0 };

export type ForecastConfidence = "low" | "medium" | "high";

export type ForecastStatus =
  | "on_pace"
  | "at_risk"
  | "likely_to_exceed"
  | "budget_exceeded"
  | "incomplete_data"
  | "no_budget"
  | "not_enough_elapsed_time";

export type ForecastQuality = "exact" | "estimated" | "partial";

export interface UsageForecast {
  projectedTotal: number | null;
  projectedBudgetPercent: number | null;
  remainingBudget: number | null;
  recommendedAllowance: number | null;
  allowanceUnit: "hour" | "day";
  confidence: ForecastConfidence | null;
  quality: ForecastQuality;
  status: ForecastStatus;
  elapsedRatio: number;
}

export interface RankedContributor {
  key: string;
  label: string;
  fullLabel?: string;
  tokens: number;
  share: number;
  partial: boolean;
}

export interface HeavyTurnInsight {
  turnId: string;
  prompt: string;
  source: Source;
  model: string;
  project: string;
  total: number;
  quality: "exact" | "estimated";
  baselineMedian: number;
  multiplier: number;
  baselineScope: "source-model" | "source";
}

export interface PeriodInsights {
  startDate: string;
  endDate: string;
  total: number;
  partial: boolean;
  contributors: {
    sources: RankedContributor[];
    projects: RankedContributor[];
    models: RankedContributor[];
  };
  heavyTurns: HeavyTurnInsight[];
  hasComparableHistory: boolean;
}

export type ComparisonQuality = "exact" | "estimated" | "partial" | "unavailable";

export interface ComparisonUsage {
  tokens: number | null;
  quality: ComparisonQuality;
}

export interface ComparisonMover {
  key: string;
  label: string;
  fullLabel?: string;
  current: ComparisonUsage;
  previous: ComparisonUsage;
  delta: number;
  deltaPercent: number | null;
  quality: "exact" | "estimated" | "partial";
  kind: "increase" | "decrease" | "new" | "stopped";
}

export interface ComparisonMovers {
  increases: ComparisonMover[];
  decreases: ComparisonMover[];
  omittedCount: number;
}

export type ComparisonDimension = "sources" | "projects" | "models";

export interface PeriodComparison {
  currentStartDate: string;
  currentThrough: string;
  previousStartDate: string;
  previousThrough: string;
  current: ComparisonUsage;
  previous: ComparisonUsage;
  delta: number | null;
  deltaPercent: number | null;
  quality: ComparisonQuality;
  kind: "increase" | "decrease" | "unchanged" | "new" | "unavailable";
  movers: Record<ComparisonDimension, ComparisonMovers>;
}

export interface TrendPoint {
  startDate: string;
  endDate: string;
  inProgress: boolean;
  codex: number | null;
  claude: number | null;
  opencode: number | null;
  ollama?: number | null;
  antigravity: number | null;
  "antigravity-cli": number | null;
  partialSources?: Source[];
}

export interface CentralStatus {
  state: "syncing" | "synced" | "error";
  detail: string;
}

export interface DashboardSnapshot {
  generatedAt: string;
  enabledSources?: Source[];
  central?: CentralStatus;
  summaries: {
    today: UsageSummary;
    sevenDays: UsageSummary;
    allTime: UsageSummary;
  };
  trends: Record<UsageGranularity, TrendPoint[]>;
  uncachedTrends: Record<UsageGranularity, TrendPoint[]>;
  budgets: UsageBudgets;
  forecasts: Record<UsageGranularity, UsageForecast>;
  insights: Record<UsageGranularity, PeriodInsights>;
  comparisons: Record<UsageGranularity, PeriodComparison>;
  turns: NormalizedTurn[];
  health: SourceHealth[];
}

export type WebviewMessage =
  | { type: "refresh" | "ready" | "deleteAll" | "rebuild" }
  | { type: "setBudgets"; requestId: string; budgets: UsageBudgets };

export type ExtensionMessage =
  | { type: "snapshot"; snapshot: DashboardSnapshot }
  | { type: "loading" }
  | { type: "error"; message: string }
  | { type: "budgetsSaved"; requestId: string }
  | { type: "budgetError"; requestId: string; message: string };

export type BudgetResponse = Extract<
  ExtensionMessage,
  { type: "budgetsSaved" | "budgetError" }
>;

export const SOURCES: Source[] = [
  "codex",
  "claude",
  "opencode",
  "ollama",
  "antigravity",
  "antigravity-cli"
];
