// @vitest-environment jsdom
//
// The sidebar button of the tab strip: its pressed state, its click, and where the focus goes.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mainEl, sidebarToggleBtn } from "../../src/appDom";
import { applySidebarVisibility, wireSidebarToggle } from "../../src/appSidebarResize";
import { registerKeyboardCapture } from "../../src/keyboard/focusCapture";

const mocks = vi.hoisted(() => ({ appState: { settings: { sidebarVisible: true } } }));

vi.mock("../../src/appState", () => ({ appState: mocks.appState, persistSettings: vi.fn() }));
vi.mock("../../src/appConnectionGuard", () => ({ requireConnected: vi.fn() }));
vi.mock("../../src/appTerminalInput", () => ({ setResizeHeld: vi.fn() }));
vi.mock("../../src/appWorkspaceFlows", () => ({ newWorkspaceFlow: vi.fn() }));
vi.mock("../../src/appDom", () => ({
  mainEl: document.createElement("div"),
  sidebarToggleBtn: document.createElement("button"),
}));

const capture = document.createElement("textarea");
const sidebar = document.createElement("aside");
const commitBox = document.createElement("textarea");
const diff = document.createElement("textarea");
const toggle = vi.fn(() => {
  mocks.appState.settings.sidebarVisible = !mocks.appState.settings.sidebarVisible;
  applySidebarVisibility();
});

describe("sidebar toggle button", () => {
  beforeAll(() => {
    sidebar.id = "sidebar";
    sidebar.append(commitBox);
    document.body.append(sidebarToggleBtn, sidebar, diff, capture);
    registerKeyboardCapture(capture);
    wireSidebarToggle(toggle);
    applySidebarVisibility(); // as `main.ts` does at startup
  });

  afterEach(() => {
    mocks.appState.settings.sidebarVisible = true;
    applySidebarVisibility();
    toggle.mockClear();
    (document.activeElement as HTMLElement | null)?.blur();
  });

  it("aria-pressed follows the sidebar", () => {
    expect(sidebarToggleBtn.getAttribute("aria-pressed")).toBe("true");
    mocks.appState.settings.sidebarVisible = false;
    applySidebarVisibility();
    expect(sidebarToggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(mainEl.classList.contains("sidebar-hidden")).toBe(true);
  });

  it("a click runs the toggle once and gives the terminal the lost focus", () => {
    expect(sidebarToggleBtn.title).toBe("Toggle Sidebar (Ctrl+Shift+B)");
    sidebarToggleBtn.click();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(sidebarToggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(capture);
  });

  it("a press keeps the focus of an open diff", () => {
    diff.focus();
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    sidebarToggleBtn.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    sidebarToggleBtn.click();
    expect(document.activeElement).toBe(diff);
  });

  it("hiding the sidebar moves the focus out of it", () => {
    commitBox.focus();
    sidebarToggleBtn.click();
    expect(document.activeElement).toBe(capture);
  });
});
