// Sidebar sash drag-resize and Ctrl+Shift+B visibility toggle support
// (finding #16 extraction from `main.ts`).

import { mainEl, sidebarFooterEl, sidebarNewWorkspaceBtn, sidebarResizeHandleEl, sidebarToggleBtn } from "./appDom";
import { requireConnected } from "./appConnectionGuard";
import { appState, persistSettings } from "./appState";
import { setResizeHeld } from "./appTerminalInput";
import { newWorkspaceFlow } from "./appWorkspaceFlows";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { shortcutDisplay } from "./shortcuts";

const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 400;

export function applySidebarWidth(width: number): void {
  appState.sidebarWidth = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
  document.documentElement.style.setProperty("--sidebar-width", `${appState.sidebarWidth}px`);
}

export function applySidebarVisibility(): void {
  mainEl.classList.toggle("sidebar-hidden", !appState.settings.sidebarVisible);
  sidebarToggleBtn.setAttribute("aria-pressed", String(appState.settings.sidebarVisible));
}

/** The tab strip button. `toggle` is the action of the menu and the shortcut. */
export function wireSidebarToggle(toggle: () => void): void {
  sidebarToggleBtn.title = `Toggle Sidebar (${shortcutDisplay("view.toggleSidebar")})`;
  // The click must not move the focus, as with the shortcut: focus on the terminal closes an open diff or file.
  sidebarToggleBtn.addEventListener("mousedown", (event) => event.preventDefault());
  sidebarToggleBtn.addEventListener("click", () => {
    toggle();
    // Typing goes to the terminal when the focus has no visible place: body, this button, or the hidden sidebar.
    const active = document.activeElement;
    const inHiddenSidebar = !appState.settings.sidebarVisible && !!active?.closest("#sidebar");
    if (active === document.body || active === sidebarToggleBtn || inHiddenSidebar) focusKeyboardCapture();
  });
}

export function wireSidebarResize(): void {
  let dragging = false;
  sidebarResizeHandleEl.addEventListener("pointerdown", (event) => {
    dragging = true;
    setResizeHeld(true);
    sidebarResizeHandleEl.classList.add("is-active");
    sidebarResizeHandleEl.setPointerCapture(event.pointerId);
  });
  sidebarResizeHandleEl.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    applySidebarWidth(event.clientX);
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    setResizeHeld(false);
    sidebarResizeHandleEl.classList.remove("is-active");
    appState.settings.sidebarWidth = appState.sidebarWidth;
    persistSettings();
  };
  sidebarResizeHandleEl.addEventListener("pointerup", stop);
  sidebarResizeHandleEl.addEventListener("pointercancel", stop);
}

export function wireNewWorkspaceControls(): void {
  // MINOR guard (finding #6): "New Workspace" starts with a
  // `pick_workspace_folder`/`workspace.create` round trip -- must not fire
  // while herdr is not connected, same as every other sidebar/tab-strip
  // click (spec §4 "not interactive ... A click shows the notice").
  sidebarNewWorkspaceBtn.addEventListener("click", () => {
    if (!requireConnected()) return;
    void newWorkspaceFlow();
  });
  sidebarFooterEl.addEventListener("click", () => {
    if (!requireConnected()) return;
    void newWorkspaceFlow();
  });
  sidebarFooterEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (!requireConnected()) return;
    void newWorkspaceFlow();
  });
}
