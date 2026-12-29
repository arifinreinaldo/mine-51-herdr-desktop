// Frontend bootstrap (spec phase1.5). Wires the theme system, layout
// shell (title bar/menus/sidebar/tab strip/status bar/popovers), the
// terminal renderer, and settings/notifications -- each a separate module
// (spec: "main.ts must not grow into a god file"; finding #16 moved the
// orchestration those modules perform out of here, leaving this file the
// startup sequence and the event listeners that fan out to them).

import "./style.css";

import { wireNativeMenuClicks } from "./macShell";
import { IS_MAC, shortcutDisplay } from "./shortcuts";
import { invokeSafe, showErrorNotice } from "./appApi";
import {
  canvas,
  keyboardCapture,
  perfHudEl,
  sidebarEl,
  statusUsageEl,
  terminalWrapEl,
  winCloseEl,
  winMaximizeEl,
  winMinimizeEl,
} from "./appDom";
import { wireAgentSuspend } from "./appAgentSuspend";
import { wireSessionsCentre } from "./appSessions";
import { wireEvents } from "./appEvents";
import { wireFlutterRun } from "./appFlutterRun";
import { wireFocusReporting } from "./appFocusReporting";
import { wireDragDropFiles } from "./dragDropFiles";
import { applyCurrentTheme, currentThemeDef, rendererThemeFrom } from "./appLookups";
import {
  initAutostartState,
  onPasteOverride,
  onShortcut,
  onTerminalKey,
  onTerminalTextCommit,
  wireMenuBarNow,
  wirePerfHudToggle,
} from "./appMenuBar";
import { appState, doneDetector, statusAge } from "./appState";
import { renderSidebarNow } from "./appSidebarPanel";
import { fileTabAction, initFiles, openFindFile } from "./appFiles";
import { initSourceControl } from "./appSourceControl";
import { initChat } from "./appChat";
import { initKanban } from "./appKanban";
import { applySidebarVisibility, applySidebarWidth, wireNewWorkspaceControls, wireSidebarResize } from "./appSidebarResize";
import { refreshAgentPopoverIfOpen, wireUsageRefresh } from "./appStatusBar";
import { renderTabsNow, wireTabStripControls } from "./appTabStrip";
import { subscribeSurface, wireInputHandlers, wireResizeObserver } from "./appTerminalInput";
import { wireTerminalMouse } from "./appTerminalMouse";
import { refreshImportedThemes } from "./appWorkspaceFlows";
import { hasTabUiFocus, installKeyboardRouting } from "./keyboard/routing";
import type { Settings } from "./settings";
import { TAB_RENDER_GUARD_REGION } from "./ui/tabs";
import { onRenderGuardReleased } from "./ui/renderGuard";
import { SIDEBAR_RENDER_GUARD_REGION } from "./ui/sidebar";
import { TerminalRenderer } from "./render/renderer";
import { wireTitlebarControls } from "./ui/titlebar";

// macOS: native traffic lights (titleBarStyle "Overlay"), so the custom
// window buttons hide and the title bar clears the lights (`.mac` in style.css).
if (IS_MAC) document.documentElement.classList.add("mac");

/** The static hints in index.html name the Windows keys; show the active table's. */
function applyShortcutHints(): void {
  const newWorkspace = shortcutDisplay("workspace.new") ?? "";
  const newTab = shortcutDisplay("tab.new") ?? "";
  document.getElementById("sidebar-new-workspace-btn")?.setAttribute("title", `New Workspace… (${newWorkspace})`);
  document.getElementById("tab-plus")?.setAttribute("title", `New Tab (${newTab})`);
  const hint = document.querySelector(".sidebar-footer__hint");
  if (hint) hint.textContent = newWorkspace;
  document.getElementById("sidebar-footer")?.setAttribute("title", `New Workspace… (${newWorkspace})`); // the strip hides the hint
}

function paintChromeSkeleton(): void {
  sidebarEl.textContent = "";
  statusUsageEl.textContent = "Claude usage: waiting for a Claude Code session";
}

// UX pass 1 spec §2 refresh (finding #2): ages ("12m", "3h", ...) go stale
// between snapshots -- a workspace or agent that's been blocked for an
// hour with no new snapshot would otherwise still read "blocked 1m" from
// whenever that snapshot happened to arrive. Every 30s, re-render the
// sidebar/tab strip (both recompute ages fresh off the wall clock) and
// refresh the open agent popover in place (never disposes/reopens it, so
// it never steals focus -- see `refreshAgentPopoverIfOpen`).
const AGE_REFRESH_INTERVAL_MS = 30_000;
function wireAgeRefresh(): void {
  window.setInterval(() => {
    renderSidebarNow();
    renderTabsNow();
    refreshAgentPopoverIfOpen();
  }, AGE_REFRESH_INTERVAL_MS);
}

function reportReadyAfterTwoFrames(startedAt: number): void {
  let sent = false;
  const send = (): void => {
    if (sent) return;
    sent = true;
    void invokeSafe("report_ready", { ms: performance.now() - startedAt });
  };
  requestAnimationFrame(() => {
    requestAnimationFrame(send);
  });
  // WKWebView does not run requestAnimationFrame while the window is hidden,
  // and the window stays hidden until report_ready, so on macOS the frames
  // above never arrive. WebView2 does run them, so Windows keeps frames only.
  if (IS_MAC) window.setTimeout(send, 300);
}

async function main(): Promise<void> {
  const startedAt = performance.now();
  paintChromeSkeleton();
  applyShortcutHints();

  // Startup order (spec §9.4): settings_get -> apply the theme -> sync_state
  // -> report_ready. The window stays `visible: false` until report_ready.
  const settingsResponse = await invokeSafe<{ settings: Settings; corrupted: boolean }>("settings_get");
  if (settingsResponse) {
    appState.settings = settingsResponse.settings;
    if (settingsResponse.corrupted) showErrorNotice("settings.json was invalid; defaults restored");
  }
  await refreshImportedThemes();
  applySidebarWidth(appState.settings.sidebarWidth);
  applySidebarVisibility();

  appState.renderer = new TerminalRenderer(
    canvas,
    terminalWrapEl,
    rendererThemeFrom(currentThemeDef().colors),
    (cols, rows, cellW, cellH) => {
      void invokeSafe("resize", { cols, rows, cellW, cellH });
    },
    undefined,
    (stats) => {
      perfHudEl.textContent =
        `decode ${stats.decodeMs.toFixed(2)}ms · paint ${stats.paintMs.toFixed(2)}ms · ` +
        `rust ${stats.rustUs.toFixed(0)}us · ${stats.fps} fps · ${stats.dirtyRows} dirty rows`;
    },
  );
  appState.renderer.setFontSize(appState.settings.fontSize);
  applyCurrentTheme();

  onRenderGuardReleased(TAB_RENDER_GUARD_REGION, () => renderTabsNow(true));
  onRenderGuardReleased(SIDEBAR_RENDER_GUARD_REGION, () => renderSidebarNow(true));
  wireInputHandlers();
  wireTerminalMouse();
  wireResizeObserver();
  wireSidebarResize();
  wireNewWorkspaceControls();
  wireTabStripControls();
  wireUsageRefresh();
  wireAgentSuspend();
  wireSessionsCentre();
  wireAgeRefresh();
  wireTitlebarControls(winMinimizeEl, winMaximizeEl, winCloseEl);
  wireMenuBarNow();
  await wireNativeMenuClicks();
  await wireFlutterRun();
  wirePerfHudToggle();
  installKeyboardRouting(keyboardCapture, {
    onShortcut,
    onTerminalKey,
    onPasteOverride,
    onTerminalTextCommit,
    onFileTabAction: fileTabAction,
    onDoubleShift: openFindFile,
  });
  wireFocusReporting();
  wireDragDropFiles();
  // Phase 1.6 spec §6.2 "No painting while minimized": WebView2 reports a
  // minimized window as `document.hidden` (Chromium's own Page Visibility
  // behavior), so this one listener covers both "minimized" and "hidden".
  document.addEventListener("visibilitychange", () => {
    appState.renderer?.setPaused(document.hidden);
  });

  await wireEvents();
  await initSourceControl();
  await initFiles();
  initKanban();
  initChat();
  await subscribeSurface();
  void initAutostartState();
  // Phase 1.6 addendum §11 item 2: no first-run auto-open. The Setup wizard
  // opens only from herdr menu ▸ Setup… (`openSetupWizard`).
  // Finding #8: reset right before the `sync_state` replay too, not just
  // on a boot_id change or a disconnect -- a no-op today (the detector's
  // baseline already starts `null`), but it is the third of the spec's
  // three reset points and must stay correct if `sync_state` is ever
  // called again later (e.g. from a future reconnect path).
  doneDetector.resetBaseline();
  statusAge.reset();
  await invokeSafe("sync_state");
  reportReadyAfterTwoFrames(startedAt);
}

void main();

// Re-exported for tests that want to assert routing without a full DOM
// bootstrap (kept minimal; most logic already lives in tested modules).
export { hasTabUiFocus };
