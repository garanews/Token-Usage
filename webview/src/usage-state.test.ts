import { describe, expect, it, vi } from "vitest";
import {
  readUsageGranularity,
  readUsageMeasure,
  writeUsageViewState
} from "./usage-state.js";

describe("usage aggregation webview state", () => {
  it("defaults missing and malformed values to daily", () => {
    expect(readUsageGranularity(undefined)).toBe("daily");
    expect(readUsageGranularity({})).toBe("daily");
    expect(readUsageGranularity({ usageGranularity: "yearly" })).toBe("daily");
    expect(readUsageGranularity({ usageGranularity: 12 })).toBe("daily");
  });

  it("restores every supported value", () => {
    expect(readUsageGranularity({ usageGranularity: "daily" })).toBe("daily");
    expect(readUsageGranularity({ usageGranularity: "weekly" })).toBe("weekly");
    expect(readUsageGranularity({ usageGranularity: "monthly" })).toBe("monthly");
  });

  it("defaults to total when the state predates the measure selector or is malformed", () => {
    expect(readUsageMeasure(undefined)).toBe("total");
    expect(readUsageMeasure(null)).toBe("total");
    expect(readUsageMeasure({ usageGranularity: "weekly" })).toBe("total");
    expect(readUsageMeasure({ usageMeasure: "cached" })).toBe("total");
  });

  it("restores every supported measure", () => {
    expect(readUsageMeasure({ usageMeasure: "total" })).toBe("total");
    expect(readUsageMeasure({ usageMeasure: "uncached" })).toBe("uncached");
  });

  it("stores granularity and measure together", () => {
    const setState = vi.fn();
    writeUsageViewState({ setState }, { usageGranularity: "weekly", usageMeasure: "uncached" });
    expect(setState).toHaveBeenCalledWith({
      usageGranularity: "weekly",
      usageMeasure: "uncached"
    });
  });
});
