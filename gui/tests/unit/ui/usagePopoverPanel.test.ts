// @vitest-environment jsdom
//
// The usage popover panel: its states, the period switch and the pinned rules.
// Each test resets the modules, because the panel keeps the last reply and period.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageState } from "../../../src/usage";
import type { UsagePopoverOptions } from "../../../src/ui/usagePopover";
import type { HistoryReply } from "../../../src/usageHistory";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

const NOW = Math.floor(new Date(2026, 11, 14, 12, 0).getTime() / 1000);
const HOUR = new Date(NOW * 1000).toISOString().slice(0, 13);
const OLD_HOUR = new Date((NOW - 3 * 86_400) * 1000).toISOString().slice(0, 13);

let overlayRoot: HTMLDivElement;
let anchor: HTMLDivElement;
let panel: typeof import("../../../src/ui/usagePopover");
let usageModule: typeof import("../../../src/usage");

function usage(overrides: Partial<UsageState> = {}): UsageState {
  return {
    five_hour: { used_pct: 62, resets_at: NOW + 7800 },
    seven_day: { used_pct: 41, resets_at: NOW + 200_000 },
    captured_at: NOW - 60,
    status: "ok",
    ...overrides,
  };
}

function reply(projects: [string, number][], hour = HOUR, unpriced = 0): HistoryReply {
  return {
    labels: Object.fromEntries(projects.map(([name]) => [name, `C:\\work\\${name}`])),
    rows: projects.map(([name, usd], i) => ({ hour, project: name, usd, unpriced: i === 0 ? unpriced : 0 })),
  };
}

function open(state = usage(), options: Partial<UsagePopoverOptions> = {}) {
  const dispose = panel.openUsagePopover(overlayRoot, anchor, state, NOW, { pinned: false, ...options });
  return { dispose, popover: overlayRoot.lastElementChild as HTMLElement };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const texts = (root: HTMLElement, selector: string) =>
  Array.from(root.querySelectorAll(selector), (node) => node.textContent);
const button = (root: HTMLElement, label: string) =>
  Array.from(root.querySelectorAll("button")).find((b) => b.textContent === label)!;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  vi.resetModules();
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(reply([["alpha", 12.5]]));
  panel = await import("../../../src/ui/usagePopover");
  usageModule = await import("../../../src/usage");
  overlayRoot = document.createElement("div");
  anchor = document.createElement("div");
  document.body.append(overlayRoot, anchor);
});

afterEach(() => {
  vi.useRealTimers();
  overlayRoot.remove();
  anchor.remove();
});

describe("cost states", () => {
  it("full: forecast answer, hatched mark, ranked rows and footnote", async () => {
    usageModule.recordUsageSamples(usage({ captured_at: NOW - 1200, five_hour: { used_pct: 42, resets_at: NOW + 7800 } }));
    mocks.invoke.mockResolvedValue(reply([["alpha", 12.5], ["beta", 6.25]]));
    const { popover } = open();
    await flush();

    const [limit, cost] = texts(popover, ".usage-popover__answer");
    expect(limit).toMatch(/^Yes: 5-hour full around \d\d:\d\d at the recent pace\.$/);
    expect(popover.querySelector(".usage-popover__answer")!.classList.contains("is-hit")).toBe(true);
    expect(cost).toBe("alpha cost the most in the last 30 days: $12.50 est.");
    expect(popover.querySelector<HTMLElement>('[aria-label="5-hour used"] > u')!.style.left).toBe("62%");
    expect(popover.querySelector('[aria-label="Weekly used"] > u')).toBeNull();
    expect(popover.querySelector('[aria-label="Weekly used"]')!.getAttribute("aria-valuenow")).toBe("41");
    expect(texts(popover, ".usage-popover__name")).toEqual(["alpha", "beta"]);
    expect(texts(popover, ".usage-popover__amount")).toEqual(["$12.50", "$6.25"]);
    expect(popover.querySelector<HTMLElement>(".usage-popover__name")!.title).toBe("C:\\work\\alpha");
    expect(popover.querySelector(".usage-popover__foot")!.textContent).toBe(
      "Estimate from local Claude transcripts, not your bill.",
    );
    expect(popover.textContent).not.toMatch(/THIS PANE|ACCOUNT|Today\$/);
  });

  it("folds the projects after the top 5 and counts unpriced messages", async () => {
    mocks.invoke.mockResolvedValue(
      reply([["a", 7], ["b", 6], ["c", 5], ["d", 4], ["e", 3], ["f", 2], ["g", 1]], HOUR, 4),
    );
    const { popover } = open();
    await flush();
    expect(popover.querySelectorAll(".usage-popover__name")).toHaveLength(5);
    expect(popover.textContent).toContain("2 more projects$3.00");
    expect(popover.textContent).toContain("not your bill. 4 message(s) unpriced (unknown model).");
  });

  it("loading", () => {
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    const { popover } = open();
    expect(texts(popover, ".usage-popover__answer")[1]).toBe("Reading Claude transcripts…");
    expect(popover.querySelector('[role="status"]')!.textContent).toBe(
      "Reading Claude transcripts…The first read takes longest.",
    );
  });

  it("no transcripts at all", async () => {
    mocks.invoke.mockResolvedValue({ labels: {}, rows: [] });
    const { popover } = open();
    await flush();
    expect(texts(popover, ".usage-popover__answer")[1]).toBe("No Claude transcripts on this machine yet.");
    expect(popover.textContent).toContain("Projects appear after your first Claude session.");
  });

  it("no cost in the period", async () => {
    mocks.invoke.mockResolvedValue(reply([["alpha", 9]], OLD_HOUR));
    const { popover } = open();
    await flush();
    button(popover, "Today").click();
    expect(texts(popover, ".usage-popover__answer")[1]).toBe("No Claude cost today.");
    expect(popover.textContent).toContain("No Claude cost in this period.");
  });

  it("error, then Retry reads again and keeps the focus inside", async () => {
    mocks.invoke.mockRejectedValueOnce({ code: "io_error", message: "Cannot read X: denied" });
    const { popover } = open(usage(), { pinned: true });
    await flush();
    expect(texts(popover, ".usage-popover__answer")[1]).toBe("Cannot read Claude transcripts.");
    expect(popover.querySelector('[role="alert"]')!.textContent).toContain("Cannot read X: denied");
    expect(popover.textContent).toContain("Limits are still live. Saved totals are kept.");

    button(popover, "Retry").focus();
    button(popover, "Retry").click();
    expect(popover.querySelector('[role="status"]')).not.toBeNull();
    expect(document.activeElement).toBe(popover);
    await flush();
    expect(texts(popover, ".usage-popover__name")).toEqual(["alpha"]);
  });

  it("switches the period without a new read and keeps the focus on the button", async () => {
    const { popover } = open();
    await flush();
    const week = button(popover, "7 days");
    week.focus();
    week.click();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(week);
    expect(week.getAttribute("aria-pressed")).toBe("true");
    expect(button(popover, "30 days").getAttribute("aria-pressed")).toBe("false");
    expect(texts(popover, ".usage-popover__answer")[1]).toBe("alpha cost the most in the last 7 days: $12.50 est.");
  });

  it("shows the last reply at once on the next open", async () => {
    const first = open();
    await flush();
    first.dispose();
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    expect(texts(open().popover, ".usage-popover__name")).toEqual(["alpha"]);
  });

  it("does not throw when it closes before the read resolves", async () => {
    const { dispose, popover } = open();
    dispose();
    await flush();
    expect(popover.querySelector(".usage-popover__name")).toBeNull();
  });
});

describe("limit states", () => {
  const limitAnswer = (state: UsageState) => texts(open(state).popover, ".usage-popover__answer")[0];

  it.each([
    ["missing", "No limit data yet."],
    ["invalid", "Limit data is unreadable."],
  ] as const)("%s: hint and a setup button that calls onSetup once and closes", (status, answer) => {
    const onSetup = vi.fn();
    const { popover } = open(usage({ status, five_hour: null, seven_day: null, captured_at: null }), { onSetup });
    expect(texts(popover, ".usage-popover__answer")[0]).toBe(answer);
    expect(popover.textContent).toContain("Claude's statusline sends it after a reply.");
    button(popover, "Set up usage tap").click();
    expect(onSetup).toHaveBeenCalledTimes(1);
    expect(popover.isConnected).toBe(false);
  });

  it("ok with no windows: no setup button", () => {
    const { popover } = open(usage({ five_hour: null, seven_day: null }), { onSetup: vi.fn() });
    expect(texts(popover, ".usage-popover__answer")[0]).toBe("No limit data from Claude Code yet.");
    expect(popover.textContent).not.toContain("Set up usage tap");
  });

  it("5-hour reached", () => {
    expect(limitAnswer(usage({ five_hour: { used_pct: 100, resets_at: NOW + 4320 } }))).toBe(
      "Yes: 5-hour limit reached, resets in 1h12m.",
    );
  });

  it("weekly hit wins over 5-hour", () => {
    const full = { used_pct: 100, resets_at: NOW + 4320 };
    expect(limitAnswer(usage({ five_hour: full, seven_day: full }))).toMatch(/^Yes: weekly limit reached, resets /);
  });

  it("stale samples", () => {
    expect(limitAnswer(usage({ captured_at: NOW - 42 * 60 }))).toBe("No forecast: last limit data 42m ago.");
  });

  it("no forecast, and a reset window draws an empty meter", () => {
    const { popover } = open(usage({ five_hour: { used_pct: 62, resets_at: NOW - 1 } }));
    expect(texts(popover, ".usage-popover__answer")[0]).toBe("No forecast: not enough recent activity.");
    expect(popover.textContent).toContain("5-hour-- (reset)");
    expect(popover.querySelector('[aria-label="5-hour used"]')!.getAttribute("aria-valuenow")).toBe("0");
    expect(popover.querySelector("u")).toBeNull();
  });
});

describe("pinned rules", () => {
  const mousedown = (target: HTMLElement) => target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

  it("pinned focuses the root and Escape calls onEscape", () => {
    const onEscape = vi.fn();
    const { popover } = open(usage(), { pinned: true, onEscape });
    expect(document.activeElement).toBe(popover);
    popover.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("an outside mousedown closes it, a mousedown on the anchor or inside does not", async () => {
    const onClose = vi.fn();
    const { popover } = open(usage(), { pinned: true, onClose });
    await flush();
    mousedown(anchor);
    mousedown(popover);
    expect(popover.isConnected).toBe(true);
    mousedown(document.body);
    expect(popover.isConnected).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("unpinned takes no focus and ignores an outside mousedown", async () => {
    const { popover } = open();
    await flush();
    expect(document.activeElement).not.toBe(popover);
    mousedown(document.body);
    expect(popover.isConnected).toBe(true);
  });
});
