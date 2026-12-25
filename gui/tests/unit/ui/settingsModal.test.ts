// @vitest-environment jsdom
//
// The Settings dialog is a view over `MenuBarContext`: each control shows one
// value of the context and calls one of its handlers.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DARK_MODERN_COLORS } from "../../../src/themes/dark-modern";
import type { MenuBarContext } from "../../../src/ui/menus";
import { closeActiveOverlay } from "../../../src/ui/overlay";
import { openSettingsModal } from "../../../src/ui/settingsModal";

function fakeContext() {
  return {
    themes: [
      { id: "dark-modern", label: "Dark Modern", kind: "dark", colors: DARK_MODERN_COLORS },
      { id: "other", label: "Other", kind: "dark", colors: DARK_MODERN_COLORS },
    ],
    currentThemeId: "other",
    fontSize: 14,
    agentSort: "server_order",
    desktopNotifications: true,
    blockedAlerts: false,
    syncTabNameToClaude: true,
    autostartEnabled: false,
    onSelectTheme: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onZoomReset: vi.fn(),
    onSetAgentSort: vi.fn(),
    onToggleDesktopNotifications: vi.fn(),
    onToggleBlockedAlerts: vi.fn(),
    onToggleSyncTabNameToClaude: vi.fn(),
    onToggleAutostart: vi.fn(),
    onOpenHerdrConfig: vi.fn(),
  };
}

type Fake = ReturnType<typeof fakeContext>;

const controls = () => Array.from(document.querySelectorAll<HTMLElement>(".modal select, .modal input, .modal button"));
const selects = () => Array.from(document.querySelectorAll<HTMLSelectElement>(".modal select"));
const checks = () => Array.from(document.querySelectorAll<HTMLInputElement>(".modal input"));
const button = (name: string) => controls().find((el) => (el.getAttribute("aria-label") ?? el.textContent) === name)!;
const handlers = (ctx: Fake) => Object.entries(ctx).filter(([key]) => /^on[A-Z]/.test(key)) as [string, ReturnType<typeof vi.fn>][];
const called = (ctx: Fake) => handlers(ctx).flatMap(([key, fn]) => fn.mock.calls.map((args) => [key, ...args]));

describe("openSettingsModal", () => {
  let ctx: Fake;

  beforeEach(() => {
    ctx = fakeContext();
    openSettingsModal(ctx as unknown as MenuBarContext);
  });

  afterEach(() => {
    closeActiveOverlay();
    document.body.innerHTML = "";
  });

  it("labels every control and puts it in the tab order", () => {
    expect(controls()).toHaveLength(10);
    for (const el of controls()) {
      expect(el.getAttribute("tabindex")).toBe("0");
      if (el.tagName === "BUTTON") expect(el.getAttribute("aria-label") ?? el.textContent).toBeTruthy();
      else expect(el.closest("label")?.querySelector("span")?.textContent).toBeTruthy();
    }
  });

  it("shows the values of the context", () => {
    expect(selects().map((el) => el.value)).toEqual(["other", "server_order"]);
    expect(checks().map((el) => el.checked)).toEqual([true, false, true, false]);
    expect(document.querySelector(".modal output")?.textContent).toBe("14 px");
  });

  it("calls only the handler of the changed control, once", () => {
    const changes: [() => HTMLElement, unknown[]][] = [
      [() => Object.assign(selects()[0], { value: "dark-modern" }), ["onSelectTheme", "dark-modern"]],
      [() => Object.assign(selects()[1], { value: "priority" }), ["onSetAgentSort", "priority"]],
      [() => checks()[0], ["onToggleDesktopNotifications"]],
      [() => checks()[1], ["onToggleBlockedAlerts"]],
      [() => checks()[2], ["onToggleSyncTabNameToClaude"]],
      [() => checks()[3], ["onToggleAutostart"]],
    ];
    for (const [control, expected] of changes) {
      for (const [, fn] of handlers(ctx)) fn.mockClear();
      control().dispatchEvent(new Event("change"));
      expect(called(ctx)).toEqual([expected]);
    }
  });

  it("shows the new font size after a zoom", () => {
    ctx.onZoomIn.mockImplementation(() => (ctx.fontSize = 15));
    button("Larger font").click();
    expect(ctx.onZoomIn).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".modal output")?.textContent).toBe("15 px");
  });

  it("closes, then opens the herdr config", () => {
    button("Open herdr config…").click();
    expect(document.querySelector(".modal-backdrop")).toBeNull();
    expect(ctx.onOpenHerdrConfig).toHaveBeenCalledTimes(1);
  });

  it("closes on Esc", () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".modal-backdrop")).toBeNull();
  });
});
