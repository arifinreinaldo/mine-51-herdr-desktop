import { describe, expect, it } from "vitest";
import type { UsageState } from "../../src/usage";
import {
  USAGE_STALE_SECONDS,
  formatUsage,
  isUsageStale, usageColor,
  usageWarnings,
  worstActivePct,
} from "../../src/usage";

const NOW = 1_790_400_000; // arbitrary fixed "now" for deterministic tests

describe("usageColor", () => {
  it("is normal below 70", () => {
    expect(usageColor(0)).toBe("normal");
    expect(usageColor(69.9)).toBe("normal");
  });

  it("is warning from 70 up to (not including) 90", () => {
    expect(usageColor(70)).toBe("warning");
    expect(usageColor(89.9)).toBe("warning");
  });

  it("is danger at 90 and above", () => {
    expect(usageColor(90)).toBe("danger");
    expect(usageColor(100)).toBe("danger");
  });
});

describe("formatUsage", () => {
  it("formats the full sample with both windows and an 'as of' label", () => {
    const state: UsageState = {
      five_hour: { used_pct: 14, resets_at: NOW + 2 * 3600 },
      seven_day: { used_pct: 1, resets_at: NOW + 100 * 3600 },
      captured_at: NOW - 3 * 60,
      status: "ok",
    };
    const text = formatUsage(state, NOW);
    expect(text).toContain("5h 14%");
    expect(text).toContain("7d 1%");
    expect(text).toContain("as of 3m ago");
  });

  it("shows a window with a past resets_at as '5h -- (reset)'", () => {
    const state: UsageState = {
      five_hour: { used_pct: 50, resets_at: NOW - 1 },
      seven_day: null,
      captured_at: NOW,
      status: "ok",
    };
    expect(formatUsage(state, NOW)).toContain("5h -- (reset)");
  });

  it("omits a window that is absent", () => {
    const state: UsageState = {
      five_hour: { used_pct: 10, resets_at: NOW + 3600 },
      seven_day: null,
      captured_at: NOW,
      status: "ok",
    };
    expect(formatUsage(state, NOW)).not.toContain("7d");
  });

  it("status Missing shows the waiting message", () => {
    const state: UsageState = { five_hour: null, seven_day: null, captured_at: null, status: "missing" };
    expect(formatUsage(state, NOW)).toBe("Claude usage: waiting for a Claude Code session");
  });

  it("status Invalid shows the unreadable-file message", () => {
    const state: UsageState = { five_hour: null, seven_day: null, captured_at: null, status: "invalid" };
    expect(formatUsage(state, NOW)).toBe("Claude usage: unreadable file");
  });
});

describe("worstActivePct", () => {
  it("is the higher of two active (not-yet-reset) windows", () => {
    const state: UsageState = {
      five_hour: { used_pct: 40, resets_at: NOW + 3600 },
      seven_day: { used_pct: 95, resets_at: NOW + 3600 },
      captured_at: NOW,
      status: "ok",
    };
    expect(worstActivePct(state, NOW)).toBe(95);
  });

  it("excludes a window that has already reset from the worst-case colour", () => {
    // Code review finding #11: a window past its resets_at displays as
    // "-- (reset)" and must not still drive the danger/warning colour.
    const state: UsageState = {
      five_hour: { used_pct: 99, resets_at: NOW - 1 }, // reset, ignored
      seven_day: { used_pct: 20, resets_at: NOW + 3600 }, // active
      captured_at: NOW,
      status: "ok",
    };
    expect(worstActivePct(state, NOW)).toBe(20);
  });

  it("is 0 when every window is absent or has reset", () => {
    const state: UsageState = {
      five_hour: { used_pct: 99, resets_at: NOW - 1 },
      seven_day: null,
      captured_at: NOW,
      status: "ok",
    };
    expect(worstActivePct(state, NOW)).toBe(0);
  });
});

describe("isUsageStale", () => {
  it("is fresh at exactly the threshold and stale just after", () => {
    expect(isUsageStale(NOW - USAGE_STALE_SECONDS, NOW)).toBe(false);
    expect(isUsageStale(NOW - USAGE_STALE_SECONDS - 1, NOW)).toBe(true);
  });

  it("is not stale without captured_at", () => {
    expect(isUsageStale(null, NOW)).toBe(false);
  });
});

describe("usageWarnings", () => {
  const at = (five: number, week: number, fiveReset = NOW + 72 * 60): UsageState => ({
    five_hour: { used_pct: five, resets_at: fiveReset },
    seven_day: { used_pct: week, resets_at: NOW + 100 * 3600 },
    captured_at: NOW,
    status: "ok",
  });

  it("warns once per window from 85%, for each limit on its own", () => {
    expect(usageWarnings(at(84.9, 20), {}, NOW).texts).toEqual([]);
    const first = usageWarnings(at(85, 20), {}, NOW);
    expect(first.texts).toEqual(["5-hour limit at 85%, resets in 1h12m"]);
    expect(usageWarnings(at(93, 20, NOW + 72 * 60 + 30), first.warned, NOW).texts).toEqual([]);
    const weekly = usageWarnings(at(93, 88), first.warned, NOW);
    expect(weekly.texts).toHaveLength(1);
    expect(weekly.texts[0]).toMatch(/^Weekly limit at 88%, resets \w{3} \d{2}:\d{2}$/);
  });

  it("warns again in the next window, and not for a window that is over", () => {
    const { warned } = usageWarnings(at(90, 20), {}, NOW);
    expect(usageWarnings(at(86, 20, NOW + 6 * 3600), warned, NOW).texts).toHaveLength(1);
    expect(usageWarnings(at(99, 20, NOW - 1), {}, NOW).texts).toEqual([]);
  });
});
