// @vitest-environment jsdom
//
// The Sessions centre view (`ui/sessionsPopover.ts`): row text, buttons, outside click, and the update that keeps buttons.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRow } from "../../../src/agentSuspend";
import { closeActiveOverlay } from "../../../src/ui/overlay";
import { openSessionsPopover, sessionMetaText, type SessionsPopoverCallbacks } from "../../../src/ui/sessionsPopover";

let overlayRoot: HTMLDivElement;
let anchor: HTMLDivElement;

function row(overrides: Partial<SessionRow> = {}): SessionRow {
  return { pane_id: "w1:p1", title: "api", detail: "Fix the build", status: "idle", mb: null, ...overrides };
}

function callbacks(): SessionsPopoverCallbacks & {
  onSuspend: ReturnType<typeof vi.fn>;
  onResume: ReturnType<typeof vi.fn>;
  onClosePane: ReturnType<typeof vi.fn>;
  onFocusRow: ReturnType<typeof vi.fn>;
  onClose: ReturnType<typeof vi.fn>;
} {
  return { onSuspend: vi.fn(), onResume: vi.fn(), onClosePane: vi.fn(), onFocusRow: vi.fn(), onClose: vi.fn() };
}

function popoverEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".sessions-popover");
}

function buttonTexts(rowEl: Element): string[] {
  return Array.from(rowEl.querySelectorAll("button")).map((b) => b.textContent ?? "");
}

beforeEach(() => {
  overlayRoot = document.createElement("div");
  anchor = document.createElement("div");
  anchor.textContent = "Sessions";
  document.body.append(overlayRoot, anchor);
});

afterEach(() => {
  closeActiveOverlay();
  overlayRoot.remove();
  anchor.remove();
});

describe("sessionsPopover", () => {
  it("formats the meta line", () => {
    expect(sessionMetaText(row({ mb: 512 }))).toBe("Fix the build · idle · about 512 MB");
    expect(sessionMetaText(row({ status: "working" }))).toBe("Fix the build · working");
    expect(sessionMetaText(row({ status: "suspended", mb: 600 }))).toBe("Fix the build · suspended · freed about 600 MB");
  });

  it("shows Suspend or Resume, and Close, and calls back with the row", () => {
    const cb = callbacks();
    const live = row();
    const suspended = row({ pane_id: "w1:p2", status: "suspended" });
    openSessionsPopover(overlayRoot, anchor, [live, suspended], cb);
    const rows = Array.from(document.querySelectorAll(".session-row"));
    expect(buttonTexts(rows[0])).toEqual(["Suspend", "Close"]);
    expect(buttonTexts(rows[1])).toEqual(["Resume", "Close"]);
    expect(rows[1].querySelector(".status-dot")?.getAttribute("aria-label")).toBe("suspended");

    const [suspendBtn, closeLive] = Array.from(rows[0].querySelectorAll("button"));
    const [resumeBtn, closeSuspended] = Array.from(rows[1].querySelectorAll("button"));
    suspendBtn.click();
    expect(cb.onSuspend).toHaveBeenCalledWith(live);
    resumeBtn.click();
    expect(cb.onResume).toHaveBeenCalledWith(suspended);
    closeLive.click();
    expect(cb.onClosePane).toHaveBeenCalledWith(live);
    closeSuspended.click();
    expect(cb.onClosePane).toHaveBeenCalledWith(suspended);
    expect(cb.onFocusRow).not.toHaveBeenCalled();
  });

  it("calls onFocusRow on a click anywhere on the row outside its buttons", () => {
    const cb = callbacks();
    const live = row();
    const suspended = row({ pane_id: "w1:p2", status: "suspended" });
    openSessionsPopover(overlayRoot, anchor, [live, suspended], cb);
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".session-row"));
    expect(rows).toHaveLength(2);
    rows[0].querySelector<HTMLElement>(".session-row__title")!.click();
    expect(cb.onFocusRow).toHaveBeenCalledTimes(1);
    expect(cb.onFocusRow).toHaveBeenCalledWith(live);
    rows[1].querySelector<HTMLElement>(".session-row__meta")!.click();
    expect(cb.onFocusRow).toHaveBeenCalledTimes(2);
    expect(cb.onFocusRow).toHaveBeenLastCalledWith(suspended);
  });

  it("does not call onFocusRow when a button inside the row is clicked", () => {
    const cb = callbacks();
    openSessionsPopover(overlayRoot, anchor, [row(), row({ pane_id: "w1:p2", status: "suspended" })], cb);
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".session-row button"));
    expect(buttons).toHaveLength(4);
    for (const btn of buttons) btn.click();
    expect(cb.onSuspend).toHaveBeenCalledTimes(1);
    expect(cb.onResume).toHaveBeenCalledTimes(1);
    expect(cb.onClosePane).toHaveBeenCalledTimes(2);
    expect(cb.onFocusRow).not.toHaveBeenCalled();
    expect(popoverEl()).not.toBeNull();
  });

  it("calls onFocusRow on Enter or Space on the row, not on a nested button", () => {
    const cb = callbacks();
    const live = row();
    openSessionsPopover(overlayRoot, anchor, [live], cb);
    const rowEl = document.querySelector<HTMLElement>(".session-row")!;
    expect(rowEl.tabIndex).toBe(0);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    rowEl.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    rowEl.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    expect(cb.onFocusRow).toHaveBeenCalledTimes(2);
    expect(cb.onFocusRow).toHaveBeenCalledWith(live);
    rowEl.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(cb.onFocusRow).toHaveBeenCalledTimes(2);
  });

  it("shows the empty text and focuses the popover when there is no row", () => {
    const handle = openSessionsPopover(overlayRoot, anchor, [], callbacks());
    expect(popoverEl()?.textContent).toContain("No Claude sessions in Cowbell.");
    handle.focusFirst();
    expect(document.activeElement).toBe(popoverEl());
  });

  it("ignores a mousedown on the anchor and closes on an outside mousedown", async () => {
    const cb = callbacks();
    openSessionsPopover(overlayRoot, anchor, [row()], cb);
    await new Promise((r) => setTimeout(r, 0));
    anchor.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(popoverEl()).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(popoverEl()).toBeNull();
    expect(cb.onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the row element on an equal update and rebuilds on a new title", () => {
    const handle = openSessionsPopover(overlayRoot, anchor, [row()], callbacks());
    const first = document.querySelector(".session-row");
    handle.update([row()]);
    expect(first?.isConnected).toBe(true);
    expect(document.querySelector(".session-row")).toBe(first);
    handle.update([row({ title: "New" })]);
    expect(document.querySelector(".session-row__title")?.textContent).toBe("New");
  });

  it("keeps the buttons and the focus on an MB-only update", () => {
    const handle = openSessionsPopover(overlayRoot, anchor, [row()], callbacks());
    const popover = popoverEl() as HTMLElement;
    const before = Array.from(popover.querySelectorAll("button"));
    before[0].focus();
    handle.update([row({ mb: 700 })]);
    const after = Array.from(popover.querySelectorAll("button"));
    expect(after).toHaveLength(before.length);
    after.forEach((btn, i) => expect(btn).toBe(before[i]));
    expect(popover.querySelector(".session-row__meta")?.textContent).toBe("Fix the build · idle · about 700 MB");
    expect(document.activeElement).toBe(before[0]);
  });
});
