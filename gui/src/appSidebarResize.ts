// Sidebar sash drag-resize, the strip, the drawer, and Ctrl+Shift+B toggle support
// (finding #16 extraction from `main.ts`).

import {
  diffViewEl,
  keyboardCapture,
  mainEl,
  overlayRoot,
  sidebarEl,
  sidebarFooterEl,
  sidebarNewWorkspaceBtn,
  sidebarResizeHandleEl,
  sidebarToggleBtn,
  terminalWrapEl,
} from "./appDom";
import { requireConnected } from "./appConnectionGuard";
import { appState, persistSettings } from "./appState";
import { setResizeHeld } from "./appTerminalInput";
import { newWorkspaceFlow } from "./appWorkspaceFlows";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { shortcutDisplay } from "./shortcuts";
import { focusSidebarRow } from "./ui/sidebar";
import { wireSidebarTip } from "./ui/sidebarTip";

const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 400;

export function applySidebarWidth(width: number): void {
  appState.sidebarWidth = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width));
  document.documentElement.style.setProperty("--sidebar-width", `${appState.sidebarWidth}px`);
}

/** The label of a row in the strip. */
export const sidebarTip = wireSidebarTip(sidebarEl, overlayRoot, () => mainEl.classList.contains("sidebar-strip"));

/** The sidebar is full (also as a drawer) or a 56px strip of icons. It never hides. */
export function applySidebarVisibility(): void {
  const full = isSidebarNarrow() ? isDrawerOpen() : appState.settings.sidebarVisible;
  mainEl.classList.toggle("sidebar-strip", !full);
  sidebarToggleBtn.setAttribute("aria-expanded", String(full));
  const label = full ? "Collapse Sidebar" : "Expand Sidebar";
  sidebarToggleBtn.setAttribute("aria-label", label);
  sidebarToggleBtn.title = `${label} (${shortcutDisplay("view.toggleSidebar")})`;
  sidebarTip.hide();
  // The strip hides most parts, and typing must not go to a hidden place.
  if (!full && document.activeElement?.closest("#sidebar")) focusEditor();
}

/** Under this width the sidebar is a strip, and the toggle opens it as a drawer over the editor. */
const NARROW = "(max-width: 839.98px)";

export function isSidebarNarrow(): boolean {
  return window.matchMedia?.(NARROW).matches ?? false; // jsdom has no matchMedia
}

function isDrawerOpen(): boolean {
  return mainEl.classList.contains("sidebar-open");
}

/** Under 840px: shows the sidebar over the editor. The saved visibility and the terminal size do not change. */
export function openSidebarDrawer(): void {
  if (!isSidebarNarrow()) return;
  mainEl.classList.add("sidebar-open");
  applySidebarVisibility();
  focusSidebarRow(sidebarEl);
}

/** `refocus` gives the focus to an open diff, else to the terminal. */
export function closeSidebarDrawer(refocus = true): void {
  if (!isDrawerOpen()) return;
  // A rename commits on blur. Without it the hidden input keeps the render guard, and `focusKeyboardCapture` does nothing.
  if (refocus) (document.activeElement as HTMLElement | null)?.blur();
  mainEl.classList.remove("sidebar-open");
  applySidebarVisibility();
  if (refocus) focusEditor();
}

function focusEditor(): void {
  if (diffViewEl.hidden) focusKeyboardCapture();
  else diffViewEl.focus(); // focus on the terminal closes a diff
}

/** Under 840px: opens or closes the drawer and returns true. */
export function toggleSidebarDrawer(): boolean {
  if (!isSidebarNarrow()) return false;
  if (isDrawerOpen()) closeSidebarDrawer();
  else openSidebarDrawer();
  return true;
}

/** The button in the sidebar header. `toggle` is the action of the menu and the shortcut. */
export function wireSidebarToggle(toggle: () => void): void {
  // The click must not move the focus, as with the shortcut: focus on the terminal closes an open diff or file.
  sidebarToggleBtn.addEventListener("mousedown", (event) => event.preventDefault());
  sidebarToggleBtn.addEventListener("click", () => {
    toggle();
    if (isDrawerOpen()) return; // the focus is in the drawer
    const active = document.activeElement;
    if (active === document.body || active === sidebarToggleBtn) focusKeyboardCapture();
  });
  wireSidebarDrawer();
}

/** A workspace pick closes the drawer too (`appSidebarPanel.ts`). */
function wireSidebarDrawer(): void {
  // The scrim is `#main::before`, so a press on it has `#main` as its target.
  mainEl.addEventListener("mousedown", (event) => {
    if (event.target !== mainEl || !isDrawerOpen()) return;
    event.preventDefault();
    closeSidebarDrawer();
  });
  // Capture phase: the file tree stops its key events (`ui/sidebar.ts`, `isolateFilesElement`).
  document.addEventListener(
    "keydown",
    (event) => {
      const target = event.target as Element;
      if (event.key !== "Escape" || !isDrawerOpen()) return;
      if (target !== document.body && !target.closest?.("#sidebar")) return;
      if (target.classList.contains("tab-rename-input")) return; // its own Esc cancels the rename
      event.preventDefault();
      event.stopPropagation();
      closeSidebarDrawer();
    },
    true,
  );
  window.matchMedia?.(NARROW).addEventListener("change", () => {
    closeSidebarDrawer(!appState.settings.sidebarVisible);
    applySidebarVisibility();
  });
  // A diff, a file, kanban or Chat opened from the drawer. A second file does not change `hidden`, so watch the focus.
  // Focus that comes from the capture is only a view that takes it back after a menu closed.
  terminalWrapEl.addEventListener("focusin", (event) => {
    if (event.target !== keyboardCapture && event.relatedTarget !== keyboardCapture) closeSidebarDrawer(false);
  });
  // Typed keys must not reach the terminal under the scrim after a menu or popover closed.
  // Later, not now: the views under the drawer also react to this focus, and a rename or a dialog can take it next.
  keyboardCapture.addEventListener("focus", () => {
    if (!isDrawerOpen()) return;
    queueMicrotask(() => {
      if (isDrawerOpen() && terminalWrapEl.contains(document.activeElement)) focusSidebarRow(sidebarEl);
    });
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
