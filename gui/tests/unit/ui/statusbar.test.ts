// @vitest-environment jsdom
//
// Finding #10 "usage popover works only once": each re-render of the
// persistent `#status-usage` element (~every 30s, and on every `usage`
// event) used to add a *fresh* set of listeners with their own
// independent, never-reset `closePopover` closure variable, so the popover
// could only ever be opened+closed successfully via the very first set of
// listeners -- every later attempt's `if (closePopover) return;` guard was
// already stuck non-null. These tests exercise the fix against a real
// (jsdom) DOM and real timers, since the bug is specifically about
// listener accumulation across repeated calls and closure state, which a
// plain-object fake can't reproduce.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { formatAsOfClock, renderAgentCounts, renderUsageStatusItem, type AgentCounts } from "../../../src/ui/statusbar";
import type { SessionMatch, UsageState } from "../../../src/usage";
import { focusKeyboardCapture } from "../../../src/keyboard/focusCapture";

// The popover reads the cost history on open; a promise that never settles keeps it loading.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock("../../../src/keyboard/focusCapture", () => ({ focusKeyboardCapture: vi.fn() }));

const NOW = 1_000_000;

function usage(overrides: Partial<UsageState> = {}): UsageState {
  return {
    five_hour: { used_pct: 15, resets_at: NOW + 5940 },
    seven_day: { used_pct: 6, resets_at: NOW + 100_000 },
    captured_at: NOW - 60,
    status: "ok",
    ...overrides,
  };
}

let el: HTMLDivElement;
let overlayRoot: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  el = document.createElement("div");
  el.tabIndex = 0;
  overlayRoot = document.createElement("div");
  document.body.append(el, overlayRoot);
});

afterEach(() => {
  vi.useRealTimers();
  el.remove();
  overlayRoot.remove();
});

function popoverCount(): number {
  return overlayRoot.querySelectorAll(".usage-popover").length;
}

describe("renderUsageStatusItem: open/close across many re-renders (finding #10)", () => {
  it("opens on hover, closes on leave, and can open again after several re-renders", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    expect(popoverCount()).toBe(1);

    el.dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(150);
    expect(popoverCount()).toBe(0);

    // Simulate the ~30s refresh tick re-rendering the same element several
    // times in between -- this must not corrupt the wiring.
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 30);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 60);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 90);

    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    expect(popoverCount()).toBe(1); // must still open -- the pre-fix bug made this a no-op
  });

  it("re-rendering does not accumulate duplicate listeners (opening twice never opens two popovers)", () => {
    for (let i = 0; i < 5; i++) renderUsageStatusItem(el, overlayRoot, usage(), NOW + i);
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    expect(popoverCount()).toBe(1);
  });

  it("closes 150ms after the pointer leaves the item, even without entering the popover", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    expect(popoverCount()).toBe(1);

    el.dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(149);
    expect(popoverCount()).toBe(1); // not yet
    vi.advanceTimersByTime(1);
    expect(popoverCount()).toBe(0);
  });

  it("does not close if the pointer enters the popover before the 150ms leave timer fires", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    const popover = overlayRoot.querySelector(".usage-popover")!;

    el.dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(100);
    popover.dispatchEvent(new MouseEvent("mouseenter")); // entered the popover in time
    vi.advanceTimersByTime(200);
    expect(popoverCount()).toBe(1);

    popover.dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(150);
    expect(popoverCount()).toBe(0);
  });

  function popover(): HTMLElement {
    return overlayRoot.querySelector<HTMLElement>(".usage-popover")!;
  }

  it("focus alone opens nothing; Enter opens it pinned with focus inside", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.focus();
    vi.runOnlyPendingTimers();
    expect(popoverCount()).toBe(0);
    expect(el.getAttribute("aria-expanded")).toBe("false");

    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(popover().contains(document.activeElement)).toBe(true);
    expect(el.getAttribute("aria-expanded")).toBe("true");
  });

  it("Esc inside a pinned popover closes it and focuses the item", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("click"));
    popover().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(popoverCount()).toBe(0);
    expect(document.activeElement).toBe(el);
    expect(el.getAttribute("aria-expanded")).toBe("false");
  });

  it("a pinned popover ignores mouseleave; an outside mousedown closes it", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("click"));
    vi.runOnlyPendingTimers();
    el.dispatchEvent(new MouseEvent("mouseleave"));
    popover().dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(500);
    expect(popoverCount()).toBe(1);

    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(popoverCount()).toBe(0);
  });

  it("hover then click pins instead of closing", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    el.dispatchEvent(new MouseEvent("click"));
    el.dispatchEvent(new MouseEvent("mouseleave"));
    vi.advanceTimersByTime(150);
    expect(popoverCount()).toBe(1);

    // Hovering back keeps it pinned, so the next click still closes it.
    el.dispatchEvent(new MouseEvent("mouseenter"));
    vi.runOnlyPendingTimers();
    el.dispatchEvent(new MouseEvent("click"));
    expect(popoverCount()).toBe(0);
  });

  it("click toggles the popover open and closed, repeatedly", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new MouseEvent("click"));
    expect(popoverCount()).toBe(1);
    el.dispatchEvent(new MouseEvent("click"));
    expect(popoverCount()).toBe(0);
    el.dispatchEvent(new MouseEvent("click"));
    expect(popoverCount()).toBe(1);
    el.dispatchEvent(new MouseEvent("click"));
    expect(popoverCount()).toBe(0);
  });
});

// UX pass 1 spec §4 "Honest disconnected state": counts dim and gain an
// "as of HH:MM" suffix while not connected.
describe("renderAgentCounts (UX pass 1 spec §4)", () => {
  const counts: AgentCounts = { working: 2, blocked: 1, done: 0, idle: 0 };

  it("no dim class and no suffix while connected (disconnected=null)", () => {
    renderAgentCounts(el, counts, vi.fn());
    expect(el.classList.contains("is-disconnected")).toBe(false);
    expect(el.querySelector(".status-agent-counts__as-of")).toBeNull();
  });

  it("adds the dim class and the 'as of HH:MM' suffix while disconnected", () => {
    renderAgentCounts(el, counts, vi.fn(), { asOfLabel: "as of 09:41" });
    expect(el.classList.contains("is-disconnected")).toBe(true);
    expect(el.querySelector(".status-agent-counts__as-of")?.textContent).toBe("as of 09:41");
  });

  // Finding #8: no snapshot has ever been received yet -- the dim style
  // still applies (there's nothing else to show while disconnected), but
  // there is no snapshot time to caption an "as of" suffix with, so none
  // renders (never a misleading "as of <now>").
  it("adds the dim class but renders no 'as of' suffix when asOfLabel is empty", () => {
    renderAgentCounts(el, counts, vi.fn(), { asOfLabel: "" });
    expect(el.classList.contains("is-disconnected")).toBe(true);
    expect(el.querySelector(".status-agent-counts__as-of")).toBeNull();
  });

  it("every count item's dot gets role=img and a matching aria-label", () => {
    renderAgentCounts(el, counts, vi.fn());
    const workingDot = el.querySelector(".status-item .status-dot--working")!;
    expect(workingDot.getAttribute("role")).toBe("img");
    expect(workingDot.getAttribute("aria-label")).toBe("working");
  });

  it("orders blocked first and tints only the blocked item as a warning", () => {
    renderAgentCounts(el, { working: 1, blocked: 2, done: 3, idle: 4 }, vi.fn());
    const items = Array.from(el.querySelectorAll(".status-item"));
    expect(items.map((i) => i.textContent)).toEqual(["2 blocked", "3 done", "1 working", "4 idle"]);
    expect(items.map((i) => (i as HTMLElement).title)).toEqual(["2 blocked", "3 done", "1 working", "4 idle"]);
    expect(items.map((i) => i.classList.contains("is-warning"))).toEqual([true, false, false, false]);
  });

  it("renders no warning item when nothing is blocked", () => {
    renderAgentCounts(el, { working: 1, blocked: 0, done: 0, idle: 0 }, vi.fn());
    expect(el.querySelector(".is-warning")).toBeNull();
  });
});

describe("formatAsOfClock (UX pass 1 spec §4)", () => {
  it("formats local HH:MM, zero-padded", () => {
    const epochMs = new Date(2026, 0, 1, 9, 5, 0).getTime();
    expect(formatAsOfClock(epochMs)).toBe("as of 09:05");
  });

  it("pads both hours and minutes", () => {
    const epochMs = new Date(2026, 0, 1, 0, 0, 0).getTime();
    expect(formatAsOfClock(epochMs)).toBe("as of 00:00");
  });
});

describe("renderUsageStatusItem: missing or unreadable data still opens the panel", () => {
  const missing = () => usage({ five_hour: null, seven_day: null, captured_at: null, status: "missing" });
  const popoverText = () => overlayRoot.querySelector(".usage-popover")?.textContent ?? "";
  const setupButton = () =>
    Array.from(overlayRoot.querySelectorAll("button")).find((b) => b.textContent === "Set up usage tap");

  it("opens the panel on a click, and its setup button calls onSetup once and closes it", () => {
    const onSetup = vi.fn();
    renderUsageStatusItem(el, overlayRoot, missing(), NOW, onSetup);
    el.click();
    expect(popoverText()).toContain("No limit data yet");
    setupButton()!.click();
    expect(onSetup).toHaveBeenCalledTimes(1);
    expect(popoverCount()).toBe(0);
  });

  it("does not stack listeners across re-renders", () => {
    for (let i = 0; i < 3; i++) renderUsageStatusItem(el, overlayRoot, missing(), NOW + i, vi.fn());
    vi.mocked(invoke).mockClear();
    el.click();
    // Each open loads once, so stacked listeners would load three times.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(popoverCount()).toBe(1);
  });

  it("marks the item as a button that opens a dialog", () => {
    renderUsageStatusItem(el, overlayRoot, missing(), NOW);
    expect(el.getAttribute("role")).toBe("button");
    expect(el.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("closes on Esc on the item, and a second Esc returns to the terminal", () => {
    renderUsageStatusItem(el, overlayRoot, missing(), NOW);
    el.click();
    const esc = () => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    esc();
    expect(popoverCount()).toBe(0);
    vi.mocked(focusKeyboardCapture).mockClear();
    esc();
    expect(focusKeyboardCapture).toHaveBeenCalledTimes(1);
  });

  it("shows the unreadable answer for an invalid file", () => {
    renderUsageStatusItem(el, overlayRoot, usage({ status: "invalid" }), NOW, vi.fn());
    el.click();
    expect(popoverText()).toContain("Limit data is unreadable");
  });

  it("has no setup button without a handler", () => {
    renderUsageStatusItem(el, overlayRoot, missing(), NOW);
    el.click();
    expect(popoverCount()).toBe(1);
    expect(setupButton()).toBeUndefined();
  });
});

function withSession(kind: SessionMatch["kind"], usedPct: number | null): Partial<UsageState> {
  return {
    session: {
      kind,
      session: {
        session_id: "s1",
        pane_id: "w1:p1",
        captured_at: NOW - 120,
        cwd: "/repo",
        model: { display_name: "Opus" },
        effort_level: null,
        fast_mode: null,
        context: { used_pct: usedPct, size: 200_000 },
        cost: { usd: 1.23, duration_ms: 47 * 60_000, api_duration_ms: 18 * 60_000, lines_added: 312, lines_removed: 88 },
      },
    },
  };
}

describe("renderUsageStatusItem: ctx item", () => {
  it("shows the focused pane's context percent, coloured by level", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withSession("pane", 75)), NOW);
    const ctx = el.querySelector(".usage-ctx");
    expect(ctx?.textContent).toBe("ctx 75%");
    expect(ctx?.classList.contains("is-warning")).toBe(true);
  });

  it("shows for a cwd match", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withSession("cwd", 10)), NOW);
    expect(el.querySelector(".usage-ctx")?.textContent).toBe("ctx 10%");
  });

  it("is hidden for a latest match, a null percent and no session", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withSession("latest", 75)), NOW);
    expect(el.querySelector(".usage-ctx")).toBeNull();
    renderUsageStatusItem(el, overlayRoot, usage(withSession("pane", null)), NOW);
    expect(el.querySelector(".usage-ctx")).toBeNull();
    renderUsageStatusItem(el, overlayRoot, usage({ session: null }), NOW);
    expect(el.querySelector(".usage-ctx")).toBeNull();
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    expect(el.querySelector(".usage-ctx")).toBeNull();
  });

  it("drops the ctx item when the session goes away on a re-render", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withSession("pane", 75)), NOW);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 30);
    expect(el.querySelector(".usage-ctx")).toBeNull();
  });
});

function withModel(kind: SessionMatch["kind"], displayName: string | null): Partial<UsageState> {
  const overrides = withSession(kind, 10);
  overrides.session!.session.model.display_name = displayName;
  return overrides;
}

describe("renderUsageStatusItem: model badge", () => {
  it("shows the focused pane's model as the item's first element", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Sonnet 5.5")), NOW);
    const first = el.firstElementChild;
    expect(first?.classList.contains("usage-model")).toBe(true);
    expect(first?.textContent).toBe("Sonnet 5.5");
  });

  it("shows for a cwd match, trimmed", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("cwd", "  Opus 5.5 ")), NOW);
    expect(el.querySelector(".usage-model")?.textContent).toBe("Opus 5.5");
  });

  it("still shows while the 5h window reads reset", () => {
    renderUsageStatusItem(
      el,
      overlayRoot,
      usage({ ...withModel("pane", "Opus 5.5"), five_hour: { used_pct: 40, resets_at: NOW - 1 } }),
      NOW,
    );
    expect(el.firstElementChild?.textContent).toBe("Opus 5.5");
    expect(el.textContent).toContain("5h — reset");
  });

  it("is hidden for a latest match, a null, empty or blank name, and no session", () => {
    for (const overrides of [
      withModel("latest", "Opus 5.5"),
      withModel("pane", null),
      withModel("pane", ""),
      withModel("pane", "   "),
      { session: null },
      {},
    ]) {
      renderUsageStatusItem(el, overlayRoot, usage(overrides), NOW);
      expect(el.querySelector(".usage-model")).toBeNull();
    }
  });

  it("is hidden while usage data is missing or unreadable", () => {
    renderUsageStatusItem(el, overlayRoot, usage({ ...withModel("pane", "Opus 5.5"), status: "missing" }), NOW);
    expect(el.querySelector(".usage-model")).toBeNull();
    renderUsageStatusItem(el, overlayRoot, usage({ ...withModel("pane", "Opus 5.5"), status: "invalid" }), NOW);
    expect(el.querySelector(".usage-model")).toBeNull();
  });

  it("drops the badge when the session goes away on a re-render", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 30);
    expect(el.querySelector(".usage-model")).toBeNull();
  });
});

describe("renderUsageStatusItem: popover sections", () => {
  it("shows the limits and the cost, and drops the old session and account blocks", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withSession("pane", 75)), NOW);
    el.dispatchEvent(new MouseEvent("click"));
    const text = overlayRoot.querySelector(".usage-popover")!.textContent!;
    for (const part of ["5-hour", "Weekly", "est. cost"]) expect(text).toContain(part);
    for (const gone of ["THIS PANE", "LAST ACTIVE SESSION", "ACCOUNT"]) expect(text).not.toContain(gone);
  });
});

describe("renderUsageStatusItem: no data and stale (usage phase 1)", () => {
  it("always shows the weekly figure next to the 5-hour one", () => {
    renderUsageStatusItem(el, overlayRoot, usage({ seven_day: { used_pct: 26, resets_at: NOW + 200_000 } }), NOW);
    expect(el.textContent).toContain("7d 26%");
    renderUsageStatusItem(el, overlayRoot, usage({ five_hour: null, seven_day: { used_pct: 26, resets_at: NOW - 1 } }), NOW);
    expect(el.textContent).toContain("7d — reset");
  });

  it("empty rate_limits renders no meter and a no-data label", () => {
    renderUsageStatusItem(el, overlayRoot, usage({ five_hour: null, seven_day: null }), NOW);
    expect(el.querySelector(".usage-meter")).toBeNull();
    expect(el.textContent).toContain("5h no data");
    expect(el.textContent).not.toContain("0%");
  });

  it("dims and titles the item once captured_at is older than 15 minutes", () => {
    renderUsageStatusItem(el, overlayRoot, usage({ captured_at: NOW - 900 }), NOW);
    expect(el.classList.contains("is-stale")).toBe(false); // exactly 15m is fresh
    renderUsageStatusItem(el, overlayRoot, usage({ captured_at: NOW - 901 }), NOW);
    expect(el.classList.contains("is-stale")).toBe(true);
    expect(el.title).toBe("as of 15m ago");
    renderUsageStatusItem(el, overlayRoot, usage({ captured_at: NOW }), NOW);
    expect(el.classList.contains("is-stale")).toBe(false);
    expect(el.title).toBe("");
  });
});
