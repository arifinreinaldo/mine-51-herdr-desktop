// @vitest-environment jsdom
//
// Finding #11 "Menu hover-switch works repeatedly (menus.ts:270-285
// onClose clobbers openMenuName)": switching menus by hovering a
// different title opens the new one (setting `openMenuName` to it)
// *before* `openMenu`'s own `openOverlay` synchronously closes the
// previous one, which fires that previous menu's stale `onClose` --
// clobbering `openMenuName` back to `null` right after it was set. The
// bug only shows up on the *second* hover-switch (the first works by
// coincidence), so this test switches through three menus.

import { beforeEach, describe, expect, it } from "vitest";
import { allMenus, wireMenuBar, type MenuBarContext } from "../../../src/ui/menus";
import { DARK_MODERN_COLORS } from "../../../src/themes/dark-modern";
import { closeActiveOverlay } from "../../../src/ui/overlay";

function fakeContext(): MenuBarContext {
  const overlayRoot = document.createElement("div");
  document.body.appendChild(overlayRoot);
  const noop = () => {};
  return {
    overlayRoot,
    onNewWorkspace: noop,
    onNextWorkspace: noop,
    onPreviousWorkspace: noop,
    onNewTab: noop,
    onCloseTab: noop,
    onRenameActiveTab: noop,
    onNextTab: noop,
    onPreviousTab: noop,
    onMoveTabLeft: noop,
    onMoveTabRight: noop,
    onSplitRight: noop,
    onSplitDown: noop,
    onClosePane: noop,
    onToggleZoom: noop,
    onClearPane: noop,
    onJumpToNextNeedingAttention: noop,
    onToggleAgentList: noop,
    onToggleSessions: noop,
    agentSort: "priority",
    onSetAgentSort: noop,
    sidebarVisible: true,
    onToggleSidebar: noop,
    sourceControlOpen: false,
    onToggleSourceControl: noop,
    onToggleKanban: noop,
    onToggleChat: noop,
    themes: [{ id: "dark-modern", label: "Dark Modern", kind: "dark", colors: DARK_MODERN_COLORS }],
    currentThemeId: "dark-modern",
    onSelectTheme: noop,
    onImportTheme: noop,
    onZoomIn: noop,
    onZoomOut: noop,
    onZoomReset: noop,
    fontSize: 14,
    desktopNotifications: true,
    onToggleDesktopNotifications: noop,
    syncTabNameToClaude: false,
    onToggleSyncTabNameToClaude: noop,
    blockedAlerts: true,
    onToggleBlockedAlerts: noop,
    onOpenSettings: noop,
    onOpenHerdrConfig: noop,
    onOpenKeyboardShortcuts: noop,
    onReloadConfig: noop,
    onSetupWizard: noop,
    onStopServer: noop,
    autostartEnabled: false,
    onToggleAutostart: noop,
    updateAvailable: false,
    latestReleaseNotesAvailable: false,
    releaseNotesPresent: false,
    onOpenWhatsNewOrUpdateReady: noop,
    onDetach: noop,
    onReconnect: noop,
    onAbout: noop,
    onOpenLicenses: noop,
  };
}

function makeTitleEls(names: string[]): HTMLElement[] {
  return names.map((name) => {
    const el = document.createElement("span");
    el.dataset.menu = name;
    document.body.appendChild(el);
    return el;
  });
}

describe("wireMenuBar: hover-switch (finding #11)", () => {
  let ctx: MenuBarContext;
  let titleEls: HTMLElement[];

  beforeEach(() => {
    ctx = fakeContext();
    titleEls = makeTitleEls(["workspace", "tab", "pane"]);
    wireMenuBar(titleEls, ctx);
  });

  it("hovering a second, then a third, menu title switches each time (not just the first)", () => {
    const [workspaceTitle, tabTitle, paneTitle] = titleEls;

    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(workspaceTitle.classList.contains("is-open")).toBe(true);

    // First hover-switch: workspace -> tab.
    tabTitle.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(tabTitle.classList.contains("is-open")).toBe(true);
    expect(workspaceTitle.classList.contains("is-open")).toBe(false);

    // Second hover-switch: tab -> pane. This is the one the pre-fix bug
    // broke (tab's stale `onClose`, fired by opening pane's menu, clobbered
    // `openMenuName` back to null right after it was set to "pane").
    paneTitle.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(paneTitle.classList.contains("is-open")).toBe(true);
    expect(tabTitle.classList.contains("is-open")).toBe(false);

    // Prove `openMenuName` really tracks "pane" now (not stuck null): a
    // *third* switch must still work.
    workspaceTitle.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(workspaceTitle.classList.contains("is-open")).toBe(true);
    expect(paneTitle.classList.contains("is-open")).toBe(false);
  });

  it("clicking the already-open menu's own title closes it (openMenuName was not clobbered to some other value)", () => {
    const [workspaceTitle, tabTitle] = titleEls;
    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    tabTitle.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(tabTitle.classList.contains("is-open")).toBe(true);

    tabTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tabTitle.classList.contains("is-open")).toBe(false);
    expect(document.querySelector(".menu")).toBeNull();
  });
});

describe("allMenus: the set-once options live in the Settings dialog", () => {
  it("lists the kanban, sessions and settings items, and none of the moved toggles", () => {
    const ids = allMenus(fakeContext()).flatMap((menu) => menu.items.map((item) => item.id));
    expect(ids).toEqual(expect.arrayContaining(["view.kanban", "agents.sessions", "herdr.settings"]));
    for (const moved of ["view.desktopNotifications", "view.blockedAlerts", "view.syncTabNameToClaude", "herdr.autostart"]) {
      expect(ids).not.toContain(moved);
    }
  });
});

function dispatchKeydown(key: string): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

describe("wireMenuBar: arrow-key switching between top-level menus (phase 1.5 gap #3)", () => {
  let ctx: MenuBarContext;
  let titleEls: HTMLElement[];

  beforeEach(() => {
    ctx = fakeContext();
    // Real names (spec §4's table): the "herdr" menu has no items with an
    // icon/submenu, so it doubles as a plain menu in these tests, and
    // "view" is the one bar menu with a real submenu (Color Theme).
    titleEls = makeTitleEls(["workspace", "tab", "pane", "agents", "view", "herdr", "help"]);
    wireMenuBar(titleEls, ctx);
  });

  it("Right switches to the next top-level menu and opens it", () => {
    const [workspaceTitle, tabTitle] = titleEls;
    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(workspaceTitle.classList.contains("is-open")).toBe(true);

    dispatchKeydown("ArrowRight");
    expect(tabTitle.classList.contains("is-open")).toBe(true);
    expect(workspaceTitle.classList.contains("is-open")).toBe(false);
    expect(document.querySelectorAll(".menu")).toHaveLength(1);
  });

  it("Left switches to the previous top-level menu, wrapping from the first to the last", () => {
    const [workspaceTitle] = titleEls;
    const helpTitle = titleEls[titleEls.length - 1];
    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    dispatchKeydown("ArrowLeft");
    expect(helpTitle.classList.contains("is-open")).toBe(true);
    expect(workspaceTitle.classList.contains("is-open")).toBe(false);
  });

  it("Right wraps from the last top-level menu back to the first", () => {
    const [workspaceTitle] = titleEls;
    const helpTitle = titleEls[titleEls.length - 1];
    helpTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    dispatchKeydown("ArrowRight");
    expect(workspaceTitle.classList.contains("is-open")).toBe(true);
    expect(helpTitle.classList.contains("is-open")).toBe(false);
  });

  it("switching highlights the new menu's first enabled item", () => {
    const [workspaceTitle, tabTitle] = titleEls;
    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    dispatchKeydown("ArrowRight");
    expect(tabTitle.classList.contains("is-open")).toBe(true);
    const highlighted = document.querySelector(".menu-item.is-highlighted");
    expect(highlighted?.getAttribute("data-item-id")).toBe("tab.new"); // Tab menu's first item
  });

  it("Right on an item with a submenu opens the submenu instead of switching menus (precedence)", () => {
    const [, , , , viewTitle, herdrTitle] = titleEls;
    viewTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(viewTitle.classList.contains("is-open")).toBe(true);

    // View menu order: Toggle Sidebar (0), then Color Theme (1, has a submenu).
    dispatchKeydown("ArrowDown");
    dispatchKeydown("ArrowRight");

    expect(document.querySelectorAll(".menu")).toHaveLength(2); // the submenu opened
    expect(viewTitle.classList.contains("is-open")).toBe(true);
    expect(herdrTitle.classList.contains("is-open")).toBe(false);
  });

  it("Left inside an open submenu still just closes the submenu, leaving the top-level menu open (existing behavior)", () => {
    const [, , , , viewTitle] = titleEls;
    viewTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    dispatchKeydown("ArrowDown");
    dispatchKeydown("ArrowRight");
    expect(document.querySelectorAll(".menu")).toHaveLength(2);

    dispatchKeydown("ArrowLeft");
    expect(document.querySelectorAll(".menu")).toHaveLength(1);
    expect(viewTitle.classList.contains("is-open")).toBe(true);
  });
});

describe("wireMenuBar: menubar ARIA", () => {
  beforeEach(() => {
    closeActiveOverlay(); // an earlier test leaves a menu open, and its key listener would claim the arrows
  });

  it("titles are menu items whose aria-expanded follows the open menu", () => {
    const [workspaceTitle, tabTitle] = makeTitleEls(["workspace", "tab"]);
    wireMenuBar([workspaceTitle, tabTitle], fakeContext());
    for (const el of [workspaceTitle, tabTitle]) {
      expect(el.getAttribute("role")).toBe("menuitem");
      expect(el.getAttribute("aria-haspopup")).toBe("menu");
      expect(el.getAttribute("aria-expanded")).toBe("false");
    }
    workspaceTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(workspaceTitle.getAttribute("aria-expanded")).toBe("true");
    tabTitle.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    expect(workspaceTitle.getAttribute("aria-expanded")).toBe("false");
    expect(tabTitle.getAttribute("aria-expanded")).toBe("true");
    tabTitle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(tabTitle.getAttribute("aria-expanded")).toBe("false");
  });

  it("Left and Right on a focused title move focus between titles, with wrap, and open nothing", () => {
    const ctx = fakeContext();
    const titles = makeTitleEls(["workspace", "tab", "help"]);
    for (const el of titles) el.tabIndex = 0;
    wireMenuBar(titles, ctx);
    titles[0].focus();
    titles[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(titles[2]);
    titles[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(titles[0]);
    expect(ctx.overlayRoot.querySelector(".menu")).toBeNull();
  });
});
