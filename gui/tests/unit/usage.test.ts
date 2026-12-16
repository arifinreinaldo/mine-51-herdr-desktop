import { describe, expect, it } from "vitest";
import type { UsageState } from "../../src/usage";
import {
  USAGE_SAMPLE_LIMIT,
  USAGE_STALE_SECONDS,
  addUsageSample,
  fiveHourFullAt,
  formatUsage,
  isUsageStale, usageColor,
  limitAnswer,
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

describe("usage samples", () => {
  it("ignores a duplicate or older captured_at", () => {
    const samples = addUsageSample([], NOW, 20);
    expect(addUsageSample(samples, NOW, 25)).toBe(samples);
    expect(addUsageSample(samples, NOW - 5, 25)).toBe(samples);
  });

  it("clears the samples when usage decreases (window reset)", () => {
    let samples = addUsageSample([], NOW - 600, 80);
    samples = addUsageSample(samples, NOW, 3);
    expect(samples).toEqual([{ t: NOW, pct: 3 }]);
  });

  it("keeps only the newest USAGE_SAMPLE_LIMIT samples", () => {
    let samples: ReturnType<typeof addUsageSample> = [];
    for (let i = 0; i < USAGE_SAMPLE_LIMIT + 8; i++) samples = addUsageSample(samples, NOW + i, i);
    expect(samples).toHaveLength(USAGE_SAMPLE_LIMIT);
    expect(samples[0].t).toBe(NOW + 8);
  });

  it("ignores a sample whose pct did not change", () => {
    let samples = addUsageSample([], NOW, 5);
    samples = addUsageSample(samples, NOW + 60, 5);
    expect(samples).toEqual([{ t: NOW, pct: 5 }]);
    samples = addUsageSample(samples, NOW + 120, 6);
    expect(samples).toHaveLength(2);
  });
});

describe("fiveHourFullAt", () => {
  const window = { used_pct: 30, resets_at: NOW + 5 * 3600 };
  const samples = [{ t: NOW - 1200, pct: 10 }];

  it("projects 100% within the window", () => {
    // 20% in 20 minutes = 1% per minute; 70% left = 4200 s.
    expect(fiveHourFullAt(samples, window, NOW, NOW)).toBe(NOW + 4200);
  });

  it("is null for a span under 10 minutes", () => {
    expect(fiveHourFullAt([{ t: NOW - 599, pct: 10 }], window, NOW, NOW)).toBeNull();
  });

  it("is null when every sample is older than 1 hour", () => {
    expect(fiveHourFullAt([{ t: NOW - 3601, pct: 10 }], window, NOW, NOW)).toBeNull();
  });

  it("is null for a flat rate", () => {
    expect(fiveHourFullAt([{ t: NOW - 1200, pct: 30 }], window, NOW, NOW)).toBeNull();
  });

  it("is null after the reset", () => {
    expect(fiveHourFullAt(samples, { ...window, resets_at: NOW - 1 }, NOW, NOW)).toBeNull();
  });

  it("is null when stale or without captured_at", () => {
    expect(fiveHourFullAt(samples, window, NOW - USAGE_STALE_SECONDS - 1, NOW)).toBeNull();
    expect(fiveHourFullAt(samples, window, null, NOW)).toBeNull();
  });

  it("is null at 100%", () => {
    expect(fiveHourFullAt(samples, { ...window, used_pct: 100 }, NOW, NOW)).toBeNull();
  });

  it("lowers the pace with idle time", () => {
    // Same samples 20 minutes later: 20% in 40 minutes, so 70% left = 8400 s.
    const later = NOW + 1200;
    expect(fiveHourFullAt(samples, window, later, later)).toBe(later + 8400);
  });
});

describe("limitAnswer", () => {
  const five = { used_pct: 30, resets_at: NOW + 72 * 60 };
  const week = { used_pct: 40, resets_at: NOW + 100 * 3600 };
  const ok: UsageState = { five_hour: five, seven_day: week, captured_at: NOW, status: "ok" };
  const empty = { five_hour: null, seven_day: null, captured_at: null };

  it("reports missing, invalid and windowless data without a hit", () => {
    expect(limitAnswer({ ...empty, status: "missing" }, null, NOW)).toEqual({
      text: "No limit data yet.",
      hit: false,
    });
    expect(limitAnswer({ ...empty, status: "invalid" }, null, NOW)).toEqual({
      text: "Limit data is unreadable.",
      hit: false,
    });
    expect(limitAnswer({ ...empty, status: "ok" }, null, NOW)).toEqual({
      text: "No limit data from Claude Code yet.",
      hit: false,
    });
  });

  it("says the weekly limit is reached, also when both windows are at 100", () => {
    const state = { ...ok, five_hour: { ...five, used_pct: 100 }, seven_day: { ...week, used_pct: 100 } };
    const answer = limitAnswer(state, null, NOW);
    expect(answer.text).toMatch(/^Yes: weekly limit reached, resets (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{2}:\d{2}\.$/);
    expect(answer.hit).toBe(true);
  });

  it("says the 5-hour limit is reached", () => {
    expect(limitAnswer({ ...ok, five_hour: { ...five, used_pct: 100 } }, null, NOW)).toEqual({
      text: "Yes: 5-hour limit reached, resets in 1h12m.",
      hit: true,
    });
  });

  it("gives the forecast time", () => {
    const answer = limitAnswer(ok, NOW + 600, NOW);
    expect(answer.text).toMatch(/^Yes: 5-hour full around \d{2}:\d{2} at the recent pace\.$/);
    expect(answer.hit).toBe(true);
  });

  it("says how old stale data is", () => {
    expect(limitAnswer({ ...ok, captured_at: NOW - 42 * 60 }, null, NOW)).toEqual({
      text: "No forecast: last limit data 42m ago.",
      hit: false,
    });
  });

  it("otherwise says there is not enough activity", () => {
    expect(limitAnswer(ok, null, NOW)).toEqual({ text: "No forecast: not enough recent activity.", hit: false });
  });
});
