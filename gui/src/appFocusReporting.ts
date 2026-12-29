// Terminal-parity spec P0 #3 "Focus reporting": keeps the GUI the
// foreground client (`ClientShellFocus`) on every DOM window focus/blur, so
// bell and OSC 52 keep reaching it
// (`src/server/headless/notifications.rs:325,338`). The reconnect loop
// separately sends one more right after each (re)connect
// (`dispatch::run_reconnect_loop`), covering a reattach that happens while
// the window is already focused.

import { invokeSafe } from "./appApi";
import { appState } from "./appState";

// A hidden page is not focused: a hidden macOS window can go without a `blur`.
function reportBlur(): void {
  if (!appState.windowFocused) return; // `blur` and `visibilitychange` can both come: report once
  appState.windowFocused = false;
  void invokeSafe("set_client_focus", { focused: false });
}

export function wireFocusReporting(): void {
  window.addEventListener("focus", () => {
    appState.windowFocused = true;
    void invokeSafe("set_client_focus", { focused: true });
  });
  window.addEventListener("blur", reportBlur);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) reportBlur();
    // A covered window or a sleeping display also hides the page. The window can keep the focus, and then no `focus`
    // event follows. This one runs every focus listener.
    else if (!appState.windowFocused && document.hasFocus()) window.dispatchEvent(new Event("focus"));
  });
}
