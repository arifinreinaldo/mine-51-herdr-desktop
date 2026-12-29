// @vitest-environment jsdom
//
// The button in the sidebar header: the strip, the drawer, and where the focus goes.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { diffViewEl, fileViewerEl, keyboardCapture as capture, mainEl, sidebarEl, sidebarToggleBtn, terminalWrapEl } from "../../src/appDom";
import { applySidebarVisibility, openSidebarDrawer, toggleSidebarDrawer, wireSidebarToggle } from "../../src/appSidebarResize";
import { registerKeyboardCapture } from "../../src/keyboard/focusCapture";
import { isRenderGuarded } from "../../src/ui/renderGuard";
import { SIDEBAR_RENDER_GUARD_REGION } from "../../src/ui/sidebar";
import { startInlineRename } from "../../src/ui/tabs";

const mocks = vi.hoisted(() => ({ appState: { settings: { sidebarVisible: true } } }));

vi.mock("../../src/appState", () => ({ appState: mocks.appState, persistSettings: vi.fn() }));
vi.mock("../../src/appConnectionGuard", () => ({ requireConnected: vi.fn() }));
vi.mock("../../src/appTerminalInput", () => ({ setResizeHeld: vi.fn() }));
vi.mock("../../src/appWorkspaceFlows", () => ({ newWorkspaceFlow: vi.fn() }));
vi.mock("../../src/appDom", () => {
  const view = () => Object.assign(document.createElement("div"), { tabIndex: -1, hidden: true });
  return {
    mainEl: document.createElement("div"),
    overlayRoot: document.createElement("div"),
    sidebarToggleBtn: document.createElement("button"),
    sidebarEl: document.createElement("div"),
    terminalWrapEl: document.createElement("div"),
    keyboardCapture: document.createElement("textarea"),
    diffViewEl: view(),
    fileViewerEl: view(),
  };
});

// jsdom has no matchMedia.
const media = Object.assign(new EventTarget(), { matches: false });
const setNarrow = (narrow: boolean): void => {
  media.matches = narrow;
  media.dispatchEvent(new Event("change"));
};
const sidebar = document.createElement("aside");
const commitBox = document.createElement("textarea");
const diff = document.createElement("textarea");
const toggle = vi.fn(() => {
  if (toggleSidebarDrawer()) return; // as `onToggleSidebar` does
  mocks.appState.settings.sidebarVisible = !mocks.appState.settings.sidebarVisible;
  applySidebarVisibility();
});

describe("sidebar toggle button", () => {
  beforeAll(() => {
    sidebar.id = "sidebar";
    const sourceControl = document.createElement("section");
    sourceControl.id = "source-control";
    sourceControl.append(commitBox);
    sidebar.append(sidebarToggleBtn, sidebarEl, sourceControl);
    terminalWrapEl.append(capture, diffViewEl, fileViewerEl);
    mainEl.append(sidebar, terminalWrapEl);
    document.body.append(mainEl, diff);
    registerKeyboardCapture(capture);
    vi.stubGlobal("matchMedia", (query: string) => {
      expect(query).toBe("(max-width: 839.98px)");
      return media;
    });
    wireSidebarToggle(toggle);
    applySidebarVisibility(); // as `main.ts` does at startup
  });

  afterEach(() => {
    mocks.appState.settings.sidebarVisible = true;
    applySidebarVisibility();
    toggle.mockClear();
    (document.activeElement as HTMLElement | null)?.blur();
  });

  it("the button and the strip follow the sidebar", () => {
    expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("true");
    mocks.appState.settings.sidebarVisible = false;
    applySidebarVisibility();
    expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("false");
    expect(mainEl.classList.contains("sidebar-strip")).toBe(true);
  });

  it("a click runs the toggle once and gives the terminal the lost focus", () => {
    expect(sidebarToggleBtn.title).toBe("Collapse Sidebar (Ctrl+Shift+B)");
    sidebarToggleBtn.click();
    expect(sidebarToggleBtn.title).toBe("Expand Sidebar (Ctrl+Shift+B)");
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("false");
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

  it("the strip moves the focus out of a part that it hides, also from the menu and a narrow window", () => {
    for (const collapse of [() => sidebarToggleBtn.click(), toggle, () => setNarrow(true)]) {
      commitBox.focus();
      collapse();
      expect(mainEl.classList.contains("sidebar-strip")).toBe(true);
      expect(document.activeElement).toBe(capture);
      setNarrow(false);
      mocks.appState.settings.sidebarVisible = true;
      applySidebarVisibility();
    }
  });

  it("a collapse keeps an open diff and leaves no focus in the strip", () => {
    diffViewEl.hidden = false;
    commitBox.focus();
    toggle();
    expect(document.activeElement).toBe(diffViewEl);
    diffViewEl.hidden = true;
    toggle();
    const newWorkspace = document.createElement("button");
    sidebar.append(newWorkspace);
    newWorkspace.focus();
    toggle();
    expect(document.activeElement).toBe(capture);
    newWorkspace.remove();
  });

  describe("under 840px", () => {
    const isOpen = () => mainEl.classList.contains("sidebar-open");
    const row = () => sidebarEl.querySelector<HTMLElement>(".ws")!;
    const settle = () => Promise.resolve();
    const esc = (target: EventTarget) => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    const scrim = () => mainEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    const onRename = vi.fn();
    const rename = () => {
      startInlineRename(row().querySelector<HTMLElement>("span")!, { id: "w1", label: "one" }, { onRename }, SIDEBAR_RENDER_GUARD_REGION);
      return document.activeElement as HTMLInputElement;
    };

    beforeEach(() => {
      sidebarEl.innerHTML = '<div class="ws is-selected" tabindex="0"><span>one</span><div class="ws-files"><button></button></div></div>';
      sidebarEl.querySelector(".ws-files")!.addEventListener("keydown", (event) => event.stopPropagation());
      onRename.mockClear();
      setNarrow(true);
      sidebarToggleBtn.click();
    });

    afterEach(() => {
      setNarrow(false);
      diffViewEl.hidden = true;
      fileViewerEl.hidden = true;
      sidebarEl.textContent = "";
    });

    it("the toggle opens the drawer and keeps the saved visibility", () => {
      expect(isOpen()).toBe(true);
      expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(row());
      expect(mocks.appState.settings.sidebarVisible).toBe(true);
      sidebarToggleBtn.click();
      expect(isOpen()).toBe(false);
      expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(capture);
      expect(mocks.appState.settings.sidebarVisible).toBe(true);
    });

    it("the scrim closes it, a press in the sidebar does not", () => {
      row().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      expect(isOpen()).toBe(true);
      scrim();
      expect(isOpen()).toBe(false);
      expect(document.activeElement).toBe(capture);
    });

    it("Esc closes it from a row, the file tree and body, and nowhere else", () => {
      for (const target of [row, () => sidebarEl.querySelector(".ws-files button")!, () => document.body]) {
        openSidebarDrawer();
        expect(esc(target()).defaultPrevented).toBe(true);
        expect(isOpen()).toBe(false);
        expect(document.activeElement).toBe(capture);
      }
      expect(esc(row()).defaultPrevented).toBe(false); // closed: not ours
      openSidebarDrawer();
      esc(diff);
      expect(isOpen()).toBe(true);
    });

    it("a change to wide closes it", () => {
      setNarrow(false);
      expect(isOpen()).toBe(false);
      expect(document.activeElement).toBe(row()); // the sidebar still shows
      expect(sidebarToggleBtn.getAttribute("aria-expanded")).toBe("true");
      mocks.appState.settings.sidebarVisible = false;
      setNarrow(true);
      openSidebarDrawer();
      setNarrow(false);
      expect(document.activeElement).toBe(capture);
      expect(mainEl.classList.contains("sidebar-strip")).toBe(true);
    });

    it("focus on the terminal goes to a row, also with a view that takes the focus back", async () => {
      capture.focus();
      await settle();
      expect(isOpen()).toBe(true);
      expect(document.activeElement).toBe(row());
      // As `appFiles.ts`, which listens after this file.
      const redirect = () => fileViewerEl.focus();
      capture.addEventListener("focus", redirect);
      capture.focus();
      await settle();
      capture.removeEventListener("focus", redirect);
      expect(isOpen()).toBe(true);
      expect(document.activeElement).toBe(row());
    });

    it("a rename in the drawer keeps it open and can be saved or cancelled", async () => {
      capture.focus(); // the menu closes
      const input = rename();
      await settle();
      expect(isOpen()).toBe(true);
      expect(document.activeElement).toBe(input);
      input.value = "two";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      expect(onRename).toHaveBeenCalledWith("w1", "two");
      expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
      onRename.mockClear();
      const second = rename();
      second.value = "three";
      esc(second);
      expect(onRename).not.toHaveBeenCalled();
      expect(isOpen()).toBe(true);
    });

    it("the scrim and the toggle save a rename and give the focus to the terminal", () => {
      for (const close of [scrim, () => sidebarToggleBtn.click()]) {
        openSidebarDrawer();
        const input = rename();
        input.value = "two";
        close();
        expect(onRename).toHaveBeenLastCalledWith("w1", "two");
        expect(isRenderGuarded(SIDEBAR_RENDER_GUARD_REGION)).toBe(false);
        expect(isOpen()).toBe(false);
        expect(document.activeElement).toBe(capture);
      }
      expect(onRename).toHaveBeenCalledTimes(2);
    });

    it("a diff or a file opened from a row closes it and keeps the focus", () => {
      for (const view of [diffViewEl, fileViewerEl, fileViewerEl]) {
        openSidebarDrawer();
        view.hidden = false; // the third time the viewer was already open
        view.focus();
        expect(isOpen()).toBe(false);
        expect(document.activeElement).toBe(view);
      }
    });

    it("the scrim keeps an open diff and focuses it", () => {
      diffViewEl.hidden = false;
      scrim();
      expect(diffViewEl.hidden).toBe(false);
      expect(document.activeElement).toBe(diffViewEl);
    });
  });
});
