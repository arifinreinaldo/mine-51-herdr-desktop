import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import {
  costAnswer,
  loadUsageHistory,
  periodStartMs,
  projectName,
  summarizeCost,
  type CostLoad,
  type CostSummary,
  type HistoryReply,
  type HistoryRow,
} from "../../src/usageHistory";

// Local noon, so the day edges below hold in any whole-hour time zone.
const NOW_MS = new Date(2026, 11, 14, 12).getTime();

/** A row at local day `d` of December 2026, hour `h`. */
function row(d: number, h: number, project: string, usd: number, unpriced = 0): HistoryRow {
  return { hour: new Date(2026, 11, d, h).toISOString().slice(0, 13), project, usd, unpriced };
}

describe("loadUsageHistory", () => {
  it("asks for the last 31 days as a 13-character UTC hour key", async () => {
    invoke.mockResolvedValue({ labels: {}, rows: [] });
    await loadUsageHistory(Date.UTC(2026, 11, 14, 8, 30));
    expect(invoke).toHaveBeenCalledWith("usage_history", { since: "2026-11-13T08" });
  });
});

describe("summarizeCost", () => {
  it("cuts each period at local midnight", () => {
    expect(periodStartMs(1, NOW_MS)).toBe(new Date(2026, 11, 14).getTime());
    const rows = [row(14, 0, "today", 1), row(13, 23, "yesterday", 1), row(8, 0, "d7", 1), row(7, 23, "d8", 1)];
    const names = (period: 1 | 7 | 30) =>
      summarizeCost({ labels: {}, rows }, period, NOW_MS)
        .projects.map((p) => p.project)
        .sort();
    expect(names(1)).toEqual(["today"]);
    expect(names(7)).toEqual(["d7", "today", "yesterday"]);
    expect(names(30)).toEqual(["d7", "d8", "today", "yesterday"]);
  });

  it("sums per project, ranks by cost and drops amounts under half a cent", () => {
    const rows = [row(14, 1, "small", 1), row(14, 2, "big", 2), row(14, 3, "big", 3), row(14, 4, "dust", 0.004)];
    const summary = summarizeCost({ labels: { big: "C:\\code\\api" }, rows }, 1, NOW_MS);
    expect(summary.projects).toEqual([
      { project: "big", name: "api", path: "C:\\code\\api", usd: 5 },
      { project: "small", name: "small", path: null, usd: 1 },
    ]);
    expect(summary.totalUsd).toBeCloseTo(6.004);
  });

  it("sums the unpriced messages of the period only", () => {
    const rows = [row(14, 1, "a", 1, 2), row(14, 2, "b", 0, 3), row(1, 1, "a", 1, 9)];
    expect(summarizeCost({ labels: {}, rows }, 1, NOW_MS).unpriced).toBe(5);
  });

  it("has data when the reply has any row or label, even outside the period", () => {
    const has = (reply: HistoryReply) => summarizeCost(reply, 1, NOW_MS).hasAnyData;
    expect(has({ labels: {}, rows: [] })).toBe(false);
    expect(has({ labels: {}, rows: [row(1, 1, "a", 1)] })).toBe(true);
    expect(has({ labels: { a: "/x/a" }, rows: [] })).toBe(true);
  });
});

describe("projectName", () => {
  it("is the last non-empty path segment", () => {
    expect(projectName("C:\\a\\b\\")).toBe("b");
    expect(projectName("/x/y")).toBe("y");
    expect(projectName("y")).toBe("y");
  });
});

describe("costAnswer", () => {
  const summary: CostSummary = {
    projects: [{ project: "s", name: "api", path: "/c/api", usd: 12.345 }],
    totalUsd: 12.345,
    unpriced: 0,
    hasAnyData: true,
  };

  it("covers loading, error, no transcripts and no cost", () => {
    expect(costAnswer({ state: "loading" }, 30)).toBe("Reading Claude transcripts…");
    expect(costAnswer({ state: "error", message: "x" }, 30)).toBe("Cannot read Claude transcripts.");
    expect(costAnswer({ state: "ready", summary: { ...summary, projects: [], hasAnyData: false } }, 30)).toBe(
      "No Claude transcripts on this machine yet.",
    );
    const none: CostLoad = { state: "ready", summary: { ...summary, projects: [] } };
    expect(costAnswer(none, 1)).toBe("No Claude cost today.");
    expect(costAnswer(none, 7)).toBe("No Claude cost in the last 7 days.");
    expect(costAnswer(none, 30)).toBe("No Claude cost in the last 30 days.");
  });

  it("names the top project with the period and the estimate", () => {
    expect(costAnswer({ state: "ready", summary }, 7)).toBe("api cost the most in the last 7 days: $12.35 est.");
  });
});
