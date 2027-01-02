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
  it("full: two tiles, the total, the strip and ranked rows", async () => {
    mocks.invoke.mockResolvedValue(reply([["alpha", 12.5], ["beta", 6.25]]));
    const { popover } = open();
    await flush();

    expect(texts(popover, ".usage-popover__tile")[0]).toBe("5-hour62%resets in 2h10m");
    expect(texts(popover, ".usage-popover__tile")[1]).toMatch(/^Weekly41%resets \w{3} \d\d:\d\d$/);
    expect(popover.querySelector(".is-warning")).toBeNull();
    expect(popover.querySelector('[aria-label="Weekly used"]')!.getAttribute("aria-valuenow")).toBe("41");
    expect(popover.querySelector(".usage-popover__header b")!.textContent).toBe("$18.75");
    expect(Array.from(popover.querySelectorAll<HTMLElement>(".usage-popover__strip i"), (i) => i.style.flexGrow)).toEqual(["12.5", "6.25"]);
    expect(texts(popover, ".usage-popover__name")).toEqual(["alpha", "beta"]);
    expect(texts(popover, ".usage-popover__amount")).toEqual(["$12.50", "$6.25"]);
    expect(popover.querySelector<HTMLElement>(".usage-popover__name")!.title).toBe("C:\\work\\alpha");
    expect(popover.querySelector('[title="Estimate from local Claude transcripts, not your bill"]')).not.toBeNull();
    expect(popover.textContent).not.toContain("not priced");
  });

  it("folds the projects after the top 3 and counts unpriced messages", async () => {
    mocks.invoke.mockResolvedValue(reply([["a", 7], ["b", 6], ["c", 5], ["d", 4], ["e", 3]], HOUR, 4));
    const { popover } = open();
    await flush();
    expect(texts(popover, ".usage-popover__name")).toEqual(["a", "b", "c", "2 more"]);
    expect(texts(popover, ".usage-popover__amount")[3]).toBe("$7.00");
    expect(popover.textContent).toContain("4 messages not priced (unknown model)");
  });

  it("a hover on a row dims the other parts of the strip", async () => {
    mocks.invoke.mockResolvedValue(reply([["a", 7], ["b", 6]]));
    const { popover } = open();
    await flush();
    const dimmed = () => Array.from(popover.querySelectorAll(".usage-popover__strip i"), (i) => i.classList.contains("is-dim"));
    const row = popover.querySelectorAll(".usage-popover__row")[1];
    row.dispatchEvent(new MouseEvent("mouseenter"));
    expect(dimmed()).toEqual([true, false]);
    row.dispatchEvent(new MouseEvent("mouseleave"));
    expect(dimmed()).toEqual([false, false]);
  });

  it("loading", () => {
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    const { popover } = open();
    expect(popover.querySelector('[role="status"]')!.textContent).toBe("Reading transcripts. The first read is slow.");
  });

  it("no transcripts at all", async () => {
    mocks.invoke.mockResolvedValue({ labels: {}, rows: [] });
    const { popover } = open();
    await flush();
    expect(popover.textContent).toContain("Projects appear after your first Claude session.");
  });

  it("no cost in the period", async () => {
    mocks.invoke.mockResolvedValue(reply([["alpha", 9]], OLD_HOUR));
    const { popover } = open();
    await flush();
    button(popover, "Today").click();
    expect(popover.querySelector(".usage-popover__header b")!.textContent).toBe("$0.00");
    expect(popover.textContent).toContain("No Claude cost in this period.");
  });

  it("error, then Retry reads again and keeps the focus inside", async () => {
    mocks.invoke.mockRejectedValueOnce({ code: "io_error", message: "Cannot read X: denied" });
    const { popover } = open(usage(), { pinned: true });
    await flush();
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
    const week = button(popover, "7d");
    week.focus();
    week.click();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(week);
    expect(week.getAttribute("aria-pressed")).toBe("true");
    expect(button(popover, "30d").getAttribute("aria-pressed")).toBe("false");
    expect(week.getAttribute("aria-label")).toBe("7 days");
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
  it.each([
    ["missing", "No limit data yet"],
    ["invalid", "Limit data is unreadable"],
  ] as const)("%s: hint and a setup button that calls onSetup once and closes", (status, answer) => {
    const onSetup = vi.fn();
    const { popover } = open(usage({ status, five_hour: null, seven_day: null, captured_at: null }), { onSetup });
    expect(popover.textContent).toContain(answer);
    button(popover, "Set up usage tap").click();
    expect(onSetup).toHaveBeenCalledTimes(1);
    expect(popover.isConnected).toBe(false);
  });

  it("ok with no windows: no setup button", () => {
    const { popover } = open(usage({ five_hour: null, seven_day: null }), { onSetup: vi.fn() });
    expect(popover.textContent).toContain("No limit data yet");
    expect(popover.textContent).not.toContain("Set up usage tap");
  });

  it("warns from 85% on that tile only, and says when the limit is reached", () => {
    const tiles = (pct: number) => {
      const { popover } = open(usage({ five_hour: { used_pct: pct, resets_at: NOW + 4320 } }));
      return texts(popover, ".usage-popover__tile.is-warning");
    };
    expect(tiles(84.9)).toEqual([]);
    expect(tiles(85)).toEqual(["5-hour85%resets in 1h12m"]);
    expect(tiles(100)).toEqual(["5-hour limit reached100%resets in 1h12m"]);
  });

  it("the last hour counts down in both tiles, also while the popover stays open", async () => {
    const { popover } = open(usage({ seven_day: { used_pct: 41, resets_at: NOW + 3620 } }));
    const weekly = (): HTMLElement => popover.querySelectorAll<HTMLElement>(".usage-popover__tile")[1];
    expect(weekly().textContent).toMatch(/resets \w{3} \d\d:\d\d$/);
    expect(popover.querySelector(".is-soon")).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(weekly().textContent).toBe("Weekly41%resets in 1h0m");
    expect(weekly().querySelector(".is-soon")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3_570_000);
    expect(weekly().textContent).toBe("Weekly41%resets in <1m");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(weekly().textContent).toBe("Weekly--reset");
    expect(popover.querySelectorAll(".usage-popover__tile")[1].querySelector(".is-soon")).toBeNull();
  });

  it("a window past its reset shows no old figure and no warning", () => {
    const { popover } = open(usage({ five_hour: { used_pct: 92, resets_at: NOW - 1 } }));
    expect(texts(popover, ".usage-popover__tile")[0]).toBe("5-hour--reset");
    expect(popover.querySelector(".is-warning")).toBeNull();
    expect(popover.querySelector('[aria-label="5-hour used"]')!.getAttribute("aria-valuenow")).toBe("0");
  });

  it("shows the age of the limits only when they are old", () => {
    expect(open().popover.textContent).not.toContain("as of");
    const { popover } = open(usage({ captured_at: NOW - 52 * 60 }));
    expect(popover.textContent).toContain("Limits as of 52m ago");
    expect(popover.querySelector(".usage-popover__tiles")!.classList.contains("is-stale")).toBe(true);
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
