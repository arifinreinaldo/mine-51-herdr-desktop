import { requestCloseTab } from "./tabClose";
import { requestClosePane } from "./paneClose";
// The menu bar's declarative action table (`MenuBarContext`), the
// keyboard-shortcut dispatch table that mirrors it, and the handful of
// chrome actions (F2 rename, the perf HUD toggle) that don't cleanly
// belong to any other extracted module (finding #16 extraction from
// `main.ts`).

import { api, invokeSafe } from "./appApi";
import { herdrMenuDotEl, menuTitleEls, overlayRoot, perfHudEl, tabListEl } from "./appDom";
import {
  activeTabIndex,
  applyCurrentTheme,
  focusedPaneId,
  focusedPaneShowsChat,
  focusedWorkspaceTabs,
  neighbourWorkspaceId,
} from "./appLookups";
import {
  applySidebarVisibility,
  isSidebarNarrow,
  openSidebarDrawer,
  toggleSidebarDrawer,
  wireSidebarToggle,
} from "./appSidebarResize";
import { applySourceControlVisibility } from "./appSourceControl";
import { findInFileViewer } from "./appFiles";
import { applyChatZoom, findInChat, toggleChat } from "./appChat";
import { toggleKanban } from "./appKanban";
import { triggerRunAction } from "./appFlutterRun";
import { focusSidebarForKeyboard } from "./appSidebarPanel";
import { toggleCentre } from "./appSessions";
import { nextAttentionTarget } from "./agents";
import { appState, persistSettings, seenDoneTabs, statusAge, tabMru } from "./appState";
import { renameTab } from "./appAgentSuspend";
import { focusAgentSequence, openOrRefreshAgentPopover } from "./appStatusBar";
import { copyLastSelection } from "./appTerminalMouse";
import { sendKeyEvent, sendPaste, sendTextCommit } from "./appTerminalInput";
import { openFindBar } from "./ui/findBar";
import { enterCopyMode } from "./copyMode";
import { clearFocusedPane } from "./paneActions";
import { scrollFocusedPaneByPage, scrollFocusedPaneToEdge } from "./scroll";
import { importThemeFlow, newWorkspaceFlow } from "./appWorkspaceFlows";
import { DEFAULT_FONT_SIZE_PX } from "./render/renderer";
import type { AgentSort } from "./settings";
import type { ShortcutAction } from "./shortcuts";
import { BUILT_IN_THEMES } from "./themes/index";
import { openModal } from "./ui/modal";
import { syncNativeMenu } from "./macShell";
import { allMenus, wireMenuBar, type MenuBarContext } from "./ui/menus";
import { closeActiveOverlay } from "./ui/overlay";
import { openKeyboardShortcutsModal } from "./ui/shortcutsModal";
import { openLicensesModal } from "./ui/licensesModal";
import { openSettingsModal } from "./ui/settingsModal";
import { openSetupWizard } from "./wizard/wizard";
import { startTabInlineRename, type TabRow } from "./ui/tabs";
import { resolveIndexForShortcut } from "./workspace/focusByIndex";
import {
  canMoveLeft,
  canMoveRight,
  moveLeftInsertIndex,
  moveRightInsertIndex,
} from "./workspace/tabMove";

// Phase 1.6 §3.3 "herdr menu ▸ Start at Login": cached here (not in
// `appState.settings`) because it's not a GUI setting -- it's read from
// the OS (HKCU Run via `tauri-plugin-autostart`), so it must be re-fetched
// rather than persisted/defaulted like the rest of `menuBarContext`.
let autostartEnabled = false;

/** Fetches the current autostart registration once at startup, so the
 * menu's checkmark reflects reality on the very first open. */
export async function initAutostartState(): Promise<void> {
  autostartEnabled = (await invokeSafe<boolean>("autostart_get")) ?? false;
  menuBarContext.autostartEnabled = autostartEnabled;
}

/** F2 (tab UI focus only) and `Tab ▸ Rename Tab…` both trigger the same
 * inline rename UI double-click uses (spec §4/§6), not a native prompt. */
function renameFocusedTab(): void {
  const tabs = focusedWorkspaceTabs();
  // Finding #11 "F2 renames the tab with UI focus (else active)": F2's own
  // `requiresTabFocus` gate already guarantees `activeElement` is *some*
  // `.tab` by the time this runs; prefer that one over the server's own
  // "active" tab, falling back to it only when nothing more specific has
  // focus (the `Tab ▸ Rename Tab…` menu item's own path, spec §4).
  const focusedTabId = (document.activeElement as HTMLElement | null)?.dataset.tabId;
  const active = tabs.find((t) => t.tab_id === focusedTabId) ?? tabs.find((t) => t.focused);
  if (!active) return;
  const tabEl = tabListEl.querySelector<HTMLElement>(`.tab[data-tab-id="${CSS.escape(active.tab_id)}"]`);
  const labelEl = tabEl?.querySelector<HTMLElement>(".tab-label");
  if (!tabEl || !labelEl) return;
  const row: TabRow = { tab_id: active.tab_id, label: active.label, focused: active.focused, agent_status: active.agent_status };
  startTabInlineRename(labelEl, row, {
    onRenameTab: (id, label) => void renameTab(id, label),
  });
}

export const menuBarContext: MenuBarContext = {
  overlayRoot,
  onNewWorkspace: () => void newWorkspaceFlow(),
  onNextWorkspace: () => {
    const id = neighbourWorkspaceId(1);
    if (id) void api("workspace.focus", { workspace_id: id });
  },
  onPreviousWorkspace: () => {
    const id = neighbourWorkspaceId(-1);
    if (id) void api("workspace.focus", { workspace_id: id });
  },
  onNewTab: () => void api("tab.create", { workspace_id: appState.snapshot?.focused_workspace_id ?? undefined, focus: true }),
  onCloseTab: () => {
    if (appState.snapshot?.focused_tab_id) requestCloseTab(appState.snapshot.focused_tab_id);
  },
  onRenameActiveTab: renameFocusedTab,
  onNextTab: () => {
    const tabs = focusedWorkspaceTabs();
    const index = activeTabIndex();
    const next = tabs[(index + 1 + tabs.length) % tabs.length];
    if (next) void api("tab.focus", { tab_id: next.tab_id });
  },
  onPreviousTab: () => {
    const tabs = focusedWorkspaceTabs();
    const index = activeTabIndex();
    const next = tabs[(index - 1 + tabs.length) % tabs.length];
    if (next) void api("tab.focus", { tab_id: next.tab_id });
  },
  onMoveTabLeft: () => {
    const index = activeTabIndex();
    const active = focusedWorkspaceTabs()[index];
    if (active && canMoveLeft(index)) void api("tab.move", { tab_id: active.tab_id, insert_index: moveLeftInsertIndex(index) });
  },
  onMoveTabRight: () => {
    const tabs = focusedWorkspaceTabs();
    const index = activeTabIndex();
    const active = tabs[index];
    if (active && canMoveRight(index, tabs.length)) void api("tab.move", { tab_id: active.tab_id, insert_index: moveRightInsertIndex(index) });
  },
  onSplitRight: () => {
    const paneId = focusedPaneId();
    if (paneId) void api("pane.split", { direction: "right", target_pane_id: paneId, focus: true });
  },
  onSplitDown: () => {
    const paneId = focusedPaneId();
    if (paneId) void api("pane.split", { direction: "down", target_pane_id: paneId, focus: true });
  },
  onClosePane: () => {
    const paneId = focusedPaneId();
    if (paneId) requestClosePane(paneId);
  },
  onToggleZoom: () => {
    const paneId = focusedPaneId();
    if (paneId) void api("pane.zoom", { pane_id: paneId });
  },
  onClearPane: clearFocusedPane,
  onJumpToNextNeedingAttention: () => {
    const snapshot = appState.snapshot;
    if (!snapshot) return;
    const byPane = new Map(snapshot.agents.map((a) => [a.pane_id, a]));
    // agent_order for ties; a done whose tab the user has seen counts as idle, as in the status bar.
    const agents = snapshot.agent_order.flatMap((id) => {
      const agent = byPane.get(id);
      return agent ? [{ ...agent, agent_status: seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status) }] : [];
    });
    const now = Date.now();
    const target = nextAttentionTarget(agents, snapshot.focused_pane_id, (paneId) => statusAge.ageMs(paneId, now));
    if (target) void focusAgentSequence(target);
  },
  onToggleAgentList: () => {
    // Finding #11: `agentPopoverCloser` is now reliably reset by the
    // popover's own `onClose` (fired for every close path, not just a row
    // click), so this check always reflects reality -- Ctrl+Shift+A can
    // no longer get stuck thinking it's still open after it already closed
    // some other way.
    if (appState.agentPopoverCloser) {
      closeActiveOverlay();
    } else {
      openOrRefreshAgentPopover(false);
    }
  },
  onToggleSessions: () => toggleCentre(true),
  agentSort: appState.settings.agentSort,
  // Finding #15 "menu check marks update immediately on selection": each
  // setter below also updates `menuBarContext` itself, not just
  // `settings` -- the menu rebuilds fresh from `menuBarContext` every time
  // it opens, and otherwise this field stayed stale until the *next*
  // unrelated snapshot event happened to call `refreshMenuBarContext()`.
  onSetAgentSort: (mode: AgentSort) => {
    appState.settings.agentSort = mode;
    menuBarContext.agentSort = mode;
    persistSettings();
  },
  sidebarVisible: appState.settings.sidebarVisible,
  onToggleSidebar: () => {
    if (toggleSidebarDrawer()) return;
    appState.settings.sidebarVisible = !appState.settings.sidebarVisible;
    menuBarContext.sidebarVisible = appState.settings.sidebarVisible;
    applySidebarVisibility();
    persistSettings();
  },
  sourceControlOpen: appState.settings.sourceControlOpen,
  onToggleSourceControl: () => {
    appState.settings.sourceControlOpen = !appState.settings.sourceControlOpen;
    menuBarContext.sourceControlOpen = appState.settings.sourceControlOpen;
    // The section lives in the sidebar: opening it while hidden would show nothing.
    if (appState.settings.sourceControlOpen && !appState.settings.sidebarVisible && !isSidebarNarrow()) {
      appState.settings.sidebarVisible = true;
      menuBarContext.sidebarVisible = true;
      applySidebarVisibility();
    }
    applySourceControlVisibility();
    if (appState.settings.sourceControlOpen) openSidebarDrawer();
    persistSettings();
  },
  onToggleKanban: toggleKanban,
  onToggleChat: toggleChat,
  themes: BUILT_IN_THEMES,
  currentThemeId: appState.settings.theme,
  onSelectTheme: (id: string) => {
    appState.settings.theme = id;
    menuBarContext.currentThemeId = id;
    applyCurrentTheme();
    persistSettings();
  },
  onImportTheme: () => void importThemeFlow(),
  onZoomIn: () => {
    appState.renderer?.setFontSize(appState.renderer.getFontSizePx() + 1);
    appState.settings.fontSize = appState.renderer?.getFontSizePx() ?? appState.settings.fontSize;
    applyChatZoom();
    persistSettings();
  },
  onZoomOut: () => {
    appState.renderer?.setFontSize(appState.renderer.getFontSizePx() - 1);
    appState.settings.fontSize = appState.renderer?.getFontSizePx() ?? appState.settings.fontSize;
    applyChatZoom();
    persistSettings();
  },
  onZoomReset: () => {
    appState.renderer?.setFontSize(DEFAULT_FONT_SIZE_PX);
    appState.settings.fontSize = DEFAULT_FONT_SIZE_PX;
    applyChatZoom();
    persistSettings();
  },
  get fontSize() {
    return appState.settings.fontSize;
  },
  desktopNotifications: appState.settings.desktopNotifications,
  onToggleDesktopNotifications: () => {
    appState.settings.desktopNotifications = !appState.settings.desktopNotifications;
    menuBarContext.desktopNotifications = appState.settings.desktopNotifications;
    persistSettings();
  },
  syncTabNameToClaude: appState.settings.syncTabNameToClaude,
  onToggleSyncTabNameToClaude: () => {
    appState.settings.syncTabNameToClaude = !appState.settings.syncTabNameToClaude;
    menuBarContext.syncTabNameToClaude = appState.settings.syncTabNameToClaude;
    persistSettings();
  },
  blockedAlerts: appState.settings.blockedAlerts,
  onToggleBlockedAlerts: () => {
    appState.settings.blockedAlerts = !appState.settings.blockedAlerts;
    menuBarContext.blockedAlerts = appState.settings.blockedAlerts;
    persistSettings();
  },
  onOpenSettings: () => {
    refreshMenuBarContext(); // an imported theme is in the registry before the next snapshot
    openSettingsModal(menuBarContext);
  },
  onOpenHerdrConfig: () => void invokeSafe("open_settings"),
  onSetupWizard: () => openSetupWizard(),
  onStopServer: () => {
    const agentCount = appState.snapshot?.agents.length ?? 0;
    const dispose = openModal("Stop herdr server?", (body) => {
      const p = document.createElement("p");
      p.textContent =
        agentCount > 0
          ? `${agentCount} agent(s) running will stop.`
          : "No agents are currently running.";
      body.appendChild(p);
      const actions = document.createElement("div");
      actions.className = "confirm-popover__actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => dispose());
      const confirmBtn = document.createElement("button");
      confirmBtn.className = "btn btn--danger";
      confirmBtn.textContent = "Stop Server";
      confirmBtn.addEventListener("click", () => {
        dispose();
        void invokeSafe("engine_stop_server");
      });
      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);
      body.appendChild(actions);
    });
  },
  autostartEnabled,
  onToggleAutostart: () => {
    autostartEnabled = !autostartEnabled;
    menuBarContext.autostartEnabled = autostartEnabled;
    void invokeSafe("autostart_set", { enabled: autostartEnabled });
  },
  // Keyboard shortcuts feature: one modal implementation
  // (`ui/shortcutsModal.ts`), opened from here, from the Ctrl+Shift+/
  // shortcut, and from the Help menu's own item -- never duplicated.
  onOpenKeyboardShortcuts: () => {
    openKeyboardShortcutsModal();
  },
  onReloadConfig: () => void api("server.reload_config"),
  updateAvailable: false,
  latestReleaseNotesAvailable: false,
  releaseNotesPresent: false,
  onOpenWhatsNewOrUpdateReady: () => {
    openModal(appState.snapshot?.update_available ? "Update Ready" : "What's New", (body) => {
      const text = document.createElement("p");
      text.textContent = appState.snapshot?.release_notes?.body ?? "";
      body.appendChild(text);
      if (appState.snapshot?.update_available && appState.snapshot.update_install_command) {
        const btn = document.createElement("button");
        btn.className = "btn modal-copy-btn";
        btn.textContent = "Copy update command";
        btn.addEventListener("click", () => void navigator.clipboard.writeText(appState.snapshot!.update_install_command));
        body.appendChild(btn);
      }
    });
  },
  onDetach: () => void invokeSafe("window_close"),
  onReconnect: () => void invokeSafe("reconnect"),
  onAbout: () => {
    openModal("About Cowbell", (body) => {
      const tagline = document.createElement("p");
      tagline.textContent = "Cowbell — a desktop for herdr";
      body.appendChild(tagline);
      const versionEl = document.createElement("p");
      versionEl.textContent = "Version …";
      body.appendChild(versionEl);
      void invokeSafe<string>("app_version").then((version) => {
        if (version) versionEl.textContent = `Version ${version}`;
      });
      // Finding #14 "About shows the server version": plumbed through the
      // `connection-status` event's `serverVersion` (from the welcome
      // handshake), cached module-side so it survives a re-render.
      const serverVersionEl = document.createElement("p");
      serverVersionEl.textContent = appState.serverVersion
        ? `Server version: ${appState.serverVersion}`
        : "Server version: unknown (not connected)";
      body.appendChild(serverVersionEl);
      const licence = document.createElement("p");
      licence.textContent = "Licensed under FSL-1.1-ALv2. herdr is © Herdr, Inc. and contributors, Apache-2.0.";
      body.appendChild(licence);
      const nonAffiliation = document.createElement("p");
      nonAffiliation.textContent = "Cowbell is not affiliated with or endorsed by herdr or Herdr, Inc.";
      body.appendChild(nonAffiliation);
      const attribution = document.createElement("p");
      attribution.textContent = "Codicons © Microsoft, CC-BY-4.0";
      body.appendChild(attribution);
      const licensesBtn = document.createElement("button");
      licensesBtn.className = "btn modal-copy-btn";
      licensesBtn.textContent = "Licenses…";
      licensesBtn.addEventListener("click", () => openLicensesModal());
      body.appendChild(licensesBtn);
    });
  },
  onOpenLicenses: () => {
    openLicensesModal();
  },
};

export function refreshMenuBarContext(): void {
  menuBarContext.agentSort = appState.settings.agentSort;
  menuBarContext.sidebarVisible = appState.settings.sidebarVisible;
  menuBarContext.sourceControlOpen = appState.settings.sourceControlOpen;
  menuBarContext.currentThemeId = appState.settings.theme;
  menuBarContext.themes = appState.themeRegistry.list();
  menuBarContext.desktopNotifications = appState.settings.desktopNotifications;
  menuBarContext.syncTabNameToClaude = appState.settings.syncTabNameToClaude;
  menuBarContext.blockedAlerts = appState.settings.blockedAlerts;
  menuBarContext.autostartEnabled = autostartEnabled;
  menuBarContext.updateAvailable = Boolean(appState.snapshot?.update_available);
  menuBarContext.latestReleaseNotesAvailable = Boolean(appState.snapshot?.latest_release_notes_available);
  menuBarContext.releaseNotesPresent = Boolean(appState.snapshot?.release_notes);
  herdrMenuDotEl.hidden = !(menuBarContext.updateAvailable || Boolean(appState.snapshot?.integration_updates_available));
  const dotLabel = menuBarContext.updateAvailable ? "herdr update available" : "Integration updates available";
  herdrMenuDotEl.title = dotLabel;
  herdrMenuDotEl.setAttribute("aria-label", dotLabel);
  syncNativeMenu(allMenus(menuBarContext));
}

/** Alt+1..8 / Ctrl+Shift+1..8 (fixed position) and Alt+9 / Ctrl+Shift+9
 * (last, spec: "keyboard shortcuts feature"): resolves `n` against
 * `items.length` via `resolveIndexForShortcut` and fires `onFocus` with
 * the resolved item, or does nothing when `n` is out of range. */
function focusByIndex<T>(items: readonly T[], n: number, onFocus: (item: T) => void): void {
  const index = resolveIndexForShortcut(n, items.length);
  if (index !== undefined) onFocus(items[index]);
}

function focusTabByIndex(n: number): void {
  focusByIndex(focusedWorkspaceTabs(), n, (tab) => void api("tab.focus", { tab_id: tab.tab_id }));
}

function focusWorkspaceByIndex(n: number): void {
  focusByIndex(appState.snapshot?.workspaces ?? [], n, (workspace) =>
    void api("workspace.focus", { workspace_id: workspace.workspace_id }),
  );
}

/** Alt+` ("toggle to the previously focused tab", keyboard shortcuts
 * feature): jumps to the second-most-recently-focused tab tracked by
 * `tabMru` (fed from every snapshot in `main.ts`). A no-op with nothing
 * tracked yet, or if that tab no longer exists in the current snapshot. A
 * cross-workspace jump focuses the workspace first, awaited before the
 * tab -- doing both in one `tab.focus` isn't how the wire protocol works
 * (spec §1: pane/tab/workspace actions are always separate calls). */
async function toggleToPreviousTab(): Promise<void> {
  const previousTabId = tabMru.previousTabId();
  if (!previousTabId) return;
  const snapshot = appState.snapshot;
  const tab = snapshot?.tabs.find((t) => t.tab_id === previousTabId);
  if (!tab) return;
  if (tab.workspace_id !== snapshot?.focused_workspace_id) {
    await api("workspace.focus", { workspace_id: tab.workspace_id });
  }
  await api("tab.focus", { tab_id: previousTabId });
}

/** The 9 `tab.focusByIndex.<n>` / `workspace.focusByIndex.<n>` ids
 * `shortcuts.ts`'s `digitRangeShortcuts` generates, each mapped to the same
 * two handlers parameterized by `n` -- built once here rather than spelled
 * out 18 times, since `SHORTCUT_HANDLERS` below is otherwise a literal,
 * one-line-per-id table matching every other id in `shortcuts.ts`. */
const RANGE_SHORTCUT_HANDLERS: Record<string, () => void> = {};
for (let n = 1; n <= 9; n++) {
  RANGE_SHORTCUT_HANDLERS[`tab.focusByIndex.${n}`] = () => focusTabByIndex(n);
  RANGE_SHORTCUT_HANDLERS[`workspace.focusByIndex.${n}`] = () => focusWorkspaceByIndex(n);
}

const SHORTCUT_HANDLERS: Readonly<Record<string, () => void>> = {
  "workspace.new": () => menuBarContext.onNewWorkspace(),
  "workspace.next": () => menuBarContext.onNextWorkspace(),
  "workspace.previous": () => menuBarContext.onPreviousWorkspace(),
  "tab.new": () => menuBarContext.onNewTab(),
  "tab.close": () => menuBarContext.onCloseTab(),
  "tab.rename": renameFocusedTab,
  "tab.next": () => menuBarContext.onNextTab(),
  "tab.previous": () => menuBarContext.onPreviousTab(),
  "tab.moveLeft": () => menuBarContext.onMoveTabLeft(),
  "tab.moveRight": () => menuBarContext.onMoveTabRight(),
  "tab.togglePrevious": () => void toggleToPreviousTab(),
  "pane.splitRight": () => menuBarContext.onSplitRight(),
  "pane.splitDown": () => menuBarContext.onSplitDown(),
  "pane.close": () => menuBarContext.onClosePane(),
  "pane.toggleZoom": () => menuBarContext.onToggleZoom(),
  // macOS only (Cmd+Option+arrows, iTerm2): move focus to the neighbouring pane.
  "pane.focusLeft": () => void api("pane.focus_direction", { direction: "left" }),
  "pane.focusRight": () => void api("pane.focus_direction", { direction: "right" }),
  "pane.focusUp": () => void api("pane.focus_direction", { direction: "up" }),
  "pane.focusDown": () => void api("pane.focus_direction", { direction: "down" }),
  "agents.jumpToNextNeedingAttention": () => menuBarContext.onJumpToNextNeedingAttention(),
  "agents.showList": () => menuBarContext.onToggleAgentList(),
  "agents.sessions": () => menuBarContext.onToggleSessions(),
  "view.toggleSidebar": () => menuBarContext.onToggleSidebar(),
  "view.sourceControl": () => menuBarContext.onToggleSourceControl(),
  "view.kanban": () => menuBarContext.onToggleKanban(),
  "view.chat": () => menuBarContext.onToggleChat(),
  "view.zoomIn": () => menuBarContext.onZoomIn(),
  "view.zoomOut": () => menuBarContext.onZoomOut(),
  "view.zoomReset": () => menuBarContext.onZoomReset(),
  "view.focusSidebar": () => focusSidebarForKeyboard(),
  "herdr.settings": () => menuBarContext.onOpenSettings(),
  "herdr.showShortcuts": () => menuBarContext.onOpenKeyboardShortcuts(),
  // Terminal-parity spec.
  "pane.copy": () => void copyLastSelection(), // P0 #1
  "pane.paste": onPasteOverride, // P0 #4 "Shift+Insert", same as Ctrl+Shift+V
  "pane.find": () => {
    if (findInFileViewer()) return; // the viewer shows: search the file, not the terminal it covers
    if (focusedPaneShowsChat()) return findInChat(); // not the terminal under it
    openFindBar();
  }, // P1 #7
  "pane.clear": clearFocusedPane, // P1 #12
  "pane.copyMode": () => {
    if (!focusedPaneShowsChat()) enterCopyMode();
  }, // P1 #8
  "pane.scrollPageUp": () => void scrollFocusedPaneByPage("up"), // P1 #10
  "pane.scrollPageDown": () => void scrollFocusedPaneByPage("down"),
  "pane.scrollToTop": () => void scrollFocusedPaneToEdge("top"),
  "pane.scrollToBottom": () => void scrollFocusedPaneToEdge("bottom"),
  "run.play": () => triggerRunAction("play"),
  "run.hotReload": () => triggerRunAction("reload"),
  "run.hotRestart": () => triggerRunAction("restart"),
  ...RANGE_SHORTCUT_HANDLERS,
};

export function onShortcut(action: ShortcutAction): void {
  SHORTCUT_HANDLERS[action.id]?.();
}

function keyCodeToWire(code: { kind: string; value?: unknown }): unknown {
  if (code.kind === "Char" || code.kind === "F") {
    return { [code.kind]: code.value };
  }
  return code.kind;
}

export function onTerminalKey(mapped: { code: { kind: string; value?: unknown }; modifiers: number }): void {
  sendKeyEvent({ code: keyCodeToWire(mapped.code), modifiers: mapped.modifiers });
}

/** Terminal-parity spec P0 #4 "Paste": a Rust `clipboard_read_text` command
 * (using the `arboard` clipboard crate the mouse-selection pass already
 * added, `src-tauri/src/clipboard.rs`) replaces
 * `navigator.clipboard.readText()`, so this reserved Ctrl+Shift+V override
 * no longer depends on the webview's own clipboard-read permission/policy.
 * Paste still always goes through `Paste(text)` (`sendPaste`), so the
 * server adds bracketed paste. */
export function onPasteOverride(): void {
  void invokeSafe<string | null>("clipboard_read_text").then((text) => {
    if (text) sendPaste(text);
  });
}

/** P0 #2 "AltGr": an AltGr press sends the composed character as a plain
 * text commit, exactly like ordinary typed text. */
export function onTerminalTextCommit(text: string): void {
  sendTextCommit(text);
}

/** Ctrl+Shift+Alt+P (spec §8a.4 "Perf HUD"): outside the §1 allowed
 * shortcut classes (a discrepancy between §1's exhaustive list and §8a.4
 * introducing a new Ctrl+Shift+Alt+* combo), handled as its own listener
 * rather than added to `shortcuts.ts`'s claimed table. */
export function wirePerfHudToggle(): void {
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.ctrlKey && event.shiftKey && event.altKey && event.code === "KeyP") {
        event.preventDefault();
        // Finding #14 "Ctrl+Shift+Alt+P must not also reach the
        // terminal": this listener is registered before
        // `installKeyboardRouting`'s, so both run on the same keydown
        // (also on `document`, capture phase) unless this one stops it --
        // `preventDefault()` alone only suppresses the browser's own
        // default action, not the other listener's own forward-to-
        // terminal logic.
        event.stopImmediatePropagation();
        const visible = !(appState.renderer?.isPerfHudVisible() ?? false);
        appState.renderer?.setPerfHudVisible(visible);
        perfHudEl.hidden = !visible;
      }
    },
    true,
  );
}

export function wireMenuBarNow(): void {
  wireMenuBar(menuTitleEls, menuBarContext);
  wireSidebarToggle(() => menuBarContext.onToggleSidebar());
  syncNativeMenu(allMenus(menuBarContext));
}
