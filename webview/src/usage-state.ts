import type { UsageGranularity, UsageMeasure } from "../../src/shared/dashboard.js";

export interface UsageViewState {
  usageGranularity: UsageGranularity;
  usageMeasure: UsageMeasure;
}

interface UsageStateWriter {
  setState(state: UsageViewState): void;
}

export function readUsageGranularity(state: unknown): UsageGranularity {
  if (!state || typeof state !== "object" || !("usageGranularity" in state)) {
    return "daily";
  }
  const value = state.usageGranularity;
  return value === "daily" || value === "weekly" || value === "monthly"
    ? value
    : "daily";
}

export function readUsageMeasure(state: unknown): UsageMeasure {
  return state && typeof state === "object" && "usageMeasure" in state
    && state.usageMeasure === "uncached"
    ? "uncached"
    : "total";
}

export function writeUsageViewState(api: UsageStateWriter, state: UsageViewState): void {
  api.setState(state);
}
