# Spec: Cowbell macOS polish, parts A to F

Repo `/Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop`, branch `feat/kanban`, HEAD `44ab9e0f`. All paths below are under `/Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui/` (written `gui/`).

**What I ran.** I changed no file. `npx tsc --noEmit` was clean. `npx vitest run` gave 94 files and 1309 tests passed. `cargo test -p herdr-gui kanban --offline` ran without failures. `herdr agent list` answered live. The app itself, `npm run build`, clippy and the new code below were not run.

## goal
Alerts never interrupt. Closing the macOS window hides it. Cowbell has a real Settings dialog. Every kanban card opens its Claude without a surprise run.

## deliverables

| Part | Files |
|---|---|
| A | `src/ui/statusbar.ts`, `src/appDoneNotifications.ts`, `src/appEvents.ts`, `tests/unit/ui/agentPopover.test.ts`, new `tests/unit/notifications/appDoneNotifications.test.ts` |
| B | `src-tauri/src/window_chrome.rs`, `macos.rs`, `lib.rs`, `src-tauri/tauri.macos.conf.json`, `src/ui/menus.ts` |
| C | new `src/ui/settingsModal.ts`, `src/style.css`, `src/shortcuts.ts`, `src/ui/menus.ts`, `src/appMenuBar.ts`, `src/appKanban.ts`, `src/appSessions.ts`, `tests/unit/shortcuts.test.ts`, `tests/unit/ui/menus.test.ts`, new `tests/unit/ui/settingsModal.test.ts` |
| D | `src/kanban/parse.ts`, `src/kanban/kanbanApi.ts`, `src/kanbanPlan.ts`, `src/ui/kanbanView.ts`, `src/appKanban.ts`, `src-tauri/src/kanban.rs`, `agent_suspend.rs`, `lib.rs`, `tests/unit/kanban/parse.test.ts`, `plan.test.ts` |
| Wiki (same commit as its part) | `llm_wiki/CHANGELOG.md`, `areas/workspace-ui.md`, `areas/macos-port.md`, `areas/keyboard.md`, `areas/kanban.md`, `settings.md`, `code_map.md` |

**Must stay untouched:**
- Everything outside `gui/`, including root `src/`, `kanban/` and `~/dotfiles`.
- `src/settings.ts` and `src-tauri/src/settings.rs` (no new preference).
- `src/ui/modal.ts`, `src/ui/overlay.ts`, `src-tauri/src/record.rs`, `src-tauri/tauri.conf.json`, `package.json`, `Cargo.toml`.
- `src/main.ts` (exactly 200 lines; its own comments name a line ceiling).

**Commits:** one per part, in order, so each reverts alone. Do not commit without the user's OK. Proposed subjects:
- `fix: keep agent alerts from taking focus or closing dialogs`
- `feat: hide the macos window on close and keep alerts running`
- `feat: add a settings dialog and kanban and sessions shortcuts`
- `feat: open, resume and finish kanban cards from the board`

## contracts
- **Close:** `RunEvent::WindowEvent{ event: WindowEvent::CloseRequested{ api, .. } }` + `api.prevent_close()`. The run callback executes before the prevent flag is read (tauri-runtime-wry 2.11.4 `lib.rs:4438-4467`).
- **Reopen:** `RunEvent::Reopen { has_visible_windows, .. }`, macOS only, `#[non_exhaustive]` (tauri 2.11.6 `app.rs:275-282`).
- **Config key:** `"backgroundThrottling": "disabled"` (tauri-utils 2.9.3 `config.rs:1834-1845`, `2185-2200`). macOS 14+. No effect on Windows.
- **New command:** `kanban_finish(root: string, id: string) -> null`. Error codes: `invalid_id`, `not_found`, `outside_root`, `too_large`, `not_a_file`, `not_utf8`, `not_done`, `io_error`. Shape `{code, message}` (`flutter.rs:55`).
- **Reused op:** `{op:"resume_claude", pane_id, session_id}` runs `herdr agent start ... -- --resume <id>` and sends no prompt (`agent_suspend.rs:297-326`). The enum has no `deny_unknown_fields` (`:45`), so the extra `card_id` and `title` from `send` are ignored.
- **`herdr agent list` entry** (live): `{pane_id, tab_id, workspace_id, agent, agent_status, agent_session:{agent,kind,source,value}, cwd}`.
- **Plan status:** a new value `finished` in `kanban/plans/<id>.md`. `parse_plan` keeps any string (`kanban.rs:75`).
- **New shortcut ids:** `view.kanban` = Alt+Shift+K / ⇧⌘K. `agents.sessions` = Ctrl+Shift+S / ⇧⌘S.

## edge cases
- Status count clicked, then re-rendered by a snapshot: focus is on `body`. A user-opened list must still return typing to the terminal (`statusbar.ts:679-686`, `appStatusBar.ts:199-211`).
- Transition while the user's own list is open: today it is turned into an auto-opened list and closes after 8.1 s (`appDoneNotifications.ts:66-72`).
- Transition while the list is pinned: today it is disposed and reopened, which takes focus (`appStatusBar.ts:141`).
- Pinned list replaced by a menu: `agentPopoverCloser` is null and an overlay is open, so no auto-open. `onSupersededReopen` brings the list back with the cards (`overlay.ts:72-95`).
- Close from full screen: `orderOut` would leave an empty black Space. Leave full screen first.
- Native accelerator (⌘W Close Tab) while main is hidden (`lib.rs:224`).
- Two cards with the same first 40 characters in one workspace (`kanbanPlan.ts:21-24`).
- Same tab label in another workspace: the lookup stays scoped to `workspace_id` (`kanbanPlan.ts:75`).
- Plan with CRLF, two `status` lines, no front matter, or bytes that are not UTF-8 (`kanban.rs:54,58-84`).
- Card in file column Done whose plan is not `done`: refuse with `not_done`.

## counterintuitive
1. **"Cmd+Q still finalizes recordings" has nothing to do on macOS.** Recording is Windows only (`record.rs:531-535`) and `active_count` is always 0 there. Cmd+Q uses `terminate:`, which reaches `RunEvent::Exit` without `CloseRequested` or `ExitRequested`. Close prevention therefore cannot block Quit, Dock Quit, logout or `install-mac.sh`. Keep the predefined Quit item.
2. **Hiding is not enough for alerts.** Alerts are produced in page JS. WKWebView suspends a hidden page after about 5 minutes unless `backgroundThrottling` is `disabled`.
3. **Do not test `has_visible_windows` in `Reopen`.** A visible Device Explorer makes it true while main is hidden.
4. **Do not poll `is_fullscreen()`** to wait for the end of the transition. tao clears its state at once.
5. **`popover.tabIndex = -1` is load-bearing.** WebKit does not focus a clicked `<button>`. Focus goes to a focusable ancestor, else to `body`, and then "the popover held it" is false. (WebKit behaviour from memory; manual check A2.)
6. **Menu items dispose first, then run `onSelect`** (`menu.ts:179-190`). A dialog or board opened from a menu keeps its focus.
7. **`kanban-refresh` never reads `plans/`.** `status: finished` is invisible to it, and the line in `kanban.md` stays in its old column.
8. **Tests always use the Windows shortcut table** (`shortcuts.ts:528-530`) and are type-checked (`tsconfig.json` include). A missing `MenuBarContext` field breaks `tsc`, not vitest.
9. **The other caller findings are confirmed in code.** One nuance: a draft click with an open tab and an exited Claude does focus the tab, then stops (`kanbanPlan.ts:77-78`).

## design decisions

| Decision | Rejected, and why |
|---|---|
| A: guard in one `autoOpenAgentList()` | A guard in `openAgentPopover`: user opens must still replace overlays |
| B: hide `main` only | `app.hide()`: also hides the tool windows |
| B: a menu shortcut while hidden only shows the window | Also running it: ⌘W would close a tab nobody sees |
| B: macOS label "Close Window (keep agents running)" | Making it quit: duplicates Quit Cowbell |
| C: dialog reads `MenuBarContext` and calls its handlers | A settings store: a second owner of state |
| C: these menu toggles stay: Toggle Sidebar, Source Control, Color Theme, Import, Zoom, Agent sort (they change what is on screen now) | Moving all: loses quick access and shortcuts |
| C: these move to Settings only: Desktop Notifications, Agent Needs You, Sync Tab Name, Start at Login (set once) | Keeping both places: four long menu rows nobody uses daily |
| C: Kanban is Alt+Shift+K on Windows | Ctrl+Shift+K: already Clear (`shortcuts.ts:264`) |
| D: draft without a saved session shows a notice and starts nothing | Sending `plan_card` again: the surprise paid run |
| D: write `status: finished` in the plan file | Writing `kanban.md`: `kanban-refresh` replaces it |
| D: read session ids only when a new agent starts to wait | On every 2 s poll: one process per poll |

## rejected alternative
Keep window close as quit and add a menu bar tray icon for alerts. It lost: it needs a new icon, a new menu and a second lifecycle, while hide plus Dock reopen is standard on macOS and needs two match arms.

## acceptance
- Offline: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run check && npm run build`
- Live: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run install:mac`, then the manual list at the end. This quits the user's running Cowbell, so ask first.

---

# AMENDMENTS after spec review (2026-12-24): these win over the steps below

- **M1 (A3, A4): show each alert once.** Without this, a dismissed list opens again on every window focus, because cards have no timeout. In `appDoneNotifications.ts` add `let pendingShow = false; // an alert that no list showed yet`. In `handleDoneTransitions`, set `pendingShow = true` right after the cards are pushed. `autoOpenAgentList` becomes:
```ts
export function autoOpenAgentList(): void {
  if (!pendingShow) return;
  if (!appState.agentPopoverCloser) {
    if (isOverlayOpen()) return; // still pending: the next window focus shows it
    pendingShow = false;
    if (highlightCards.list().length === 0) return;
    openOrRefreshAgentPopover(true);
  } else {
    pendingShow = false;
    if (!appState.agentPopoverAutoOpened) return;
  }
  // the 8 s timer of step A3, unchanged
}
```
  A4 case 5 becomes: no pending alert -> no open. A4 case 6 becomes: a transition while unfocused, then `autoOpenAgentList()` -> opens. Add case 9: shown, closed, called again -> no second open. Add case 10: blocked by an overlay, overlay closed, called again -> opens.
- **M2 (B2): hide the app, not only the window.** With only `main` hidden, Cowbell can stay the active app, and macOS then drops the Dock bounce and probably the toast. In `hide_main`, the hide action is: if another webview window is visible, `window.hide()`; else `app.hide()`. `show_main` calls `app.show()` first on macOS (`#[cfg(target_os = "macos")]`). The design decision "hide `main` only" applies only while a tool window is open.
- **M3 (B2): cancel a late hide.** Close in full screen, then a Dock click inside 1 s, must leave the window open. Keep a `static PENDING_HIDE: AtomicBool` in `macos.rs`: set it before the wait, hide after the wait only if `swap(false)` returns true, and clear it in `show_main`.
- **M4 (new step B2b): a hidden page is not focused.** In `src/appFocusReporting.ts`, extract the blur body to a function and call it also on `visibilitychange` when `document.hidden`. Call it only when `appState.windowFocused` is true, so it reports once. If only this event ran and no `focus` follows on show, the window would stay "unfocused": the manual test must cover it. Add a unit test for both events. Add the file to part B.
- **M5 (D4, D7): a Todo click starts nothing in an existing tab.** Keep today's rule: in `plan` mode, a matching tab gets the focus and the function returns, with or without a Claude. In `openCard` use `if (tabId !== undefined && (mode === "plan" || (claude && mode !== "run"))) return;`. Remove the saved-session path of `plan` mode: it always sends `{ op: "plan_card" }` through `startClaude`, and only when no tab matches. `reopens` is then `mode === "open"`. Keep the existing test "focuses the tab that is already open" as it is. Drop the three new `planCard` cases of D7, and drop the Todo saved-session text in D8.
- **M6 (D2, D8 text): the reason not to write `kanban.md`.** `kanban-refresh` rewrites the whole file to change its header lines, so a write at the same moment can be lost. Cost: an agent that reads `kanban.md` sees a finished card in its old column.
- **M7 (reverts).** The code of each part reverts alone. `llm_wiki/CHANGELOG.md` can conflict when an older part is reverted; keep the newer entries.
- **M8.** B1 edit 1: insert `show_main` before the doc comment of the FIRST `#[tauri::command]` in `window_chrome.rs`. Part C also touches `llm_wiki/areas/agent-suspend.md`.
- **M9 (order).** Build and commit part by part. Run manual list B on the installed app before the commit of part B. B4 is pass/fail: a toast click must show the window. Add B6: close with the red button, do not switch to another app, let an agent finish; the toast, the sound and the badge must arrive.

**Review finding not taken:** "drop the live detection of blocked cards (D1, D4, D6)". The user asked for reliable Blocked cards. A Planned card whose Claude waits shows in Blocked only until the user answers; then it is Planned again and can be dragged.

---

# PART A: alerts must not interrupt

### step A1: closing the agent list returns focus only if the list held it
- `files`: `gui/src/ui/statusbar.ts`
- `edit` 1. Old:
```ts
  popover.className = "popover-layer agent-popover";
```
New:
```ts
  popover.className = "popover-layer agent-popover";
  popover.tabIndex = -1; // a click on a blank part or a button keeps the focus inside, so the close can return it
```
- `edit` 2. Old:
```ts
    popover.remove();
    notifyOverlayClosed(dispose);
    focusKeyboardCapture(); // finding #3: popover close returns focus to the terminal
    callbacks.onClose?.();
```
New:
```ts
    // Read first: `remove` blurs to body. A list that opened by itself never takes the focus of the commit box or a dialog.
    // The status count that opened a list is rebuilt by a snapshot, so the focus of a user-opened list can be on body.
    const active = document.activeElement;
    const held = popover.contains(active) || (!options.autoOpened && (active === document.body || !!options.anchor?.contains(active)));
    popover.remove();
    notifyOverlayClosed(dispose);
    if (held) focusKeyboardCapture();
    callbacks.onClose?.();
```
- `edit` 3. Old:
```ts
  if (popover.contains(document.activeElement)) return false;
```
New:
```ts
  const active = document.activeElement;
  if (active !== popover && popover.contains(active)) return false; // focus on the list itself has no place to lose
```
- `lines`: 1 / 7 / 3
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx vitest run tests/unit/ui/agentPopover.test.ts tests/unit/ui/statusbar.test.ts` -> all passed

### step A2: tests for the focus rule
- `files`: `gui/tests/unit/ui/agentPopover.test.ts`
- `edit`: add `describe("openAgentPopover: focus on close")`. Register a textarea with `registerKeyboardCapture`, as `tests/unit/ui/modal.test.ts` does. Cases:
  1. `autoOpened: true`, focus in another textarea, call the disposer -> focus stays there.
  2. `autoOpened: true`, focus on `body` -> focus does not go to the capture.
  3. `autoOpened: true`, focus on a row, then on the popover root -> focus goes to the capture.
  4. No `autoOpened`, focus on `body` -> focus goes to the capture.
  5. No `autoOpened`, focus in another textarea -> focus stays there.
  6. `refreshOpenAgentPopover` returns `true` when the popover root itself has the focus.
- `lines`: about 60
- `exec`: judgment. New tests.
- `verify`: same command as A1 -> all passed, 6 more tests

### step A3: one guarded auto-open, also when the window regains focus
- `files`: `gui/src/appDoneNotifications.ts`, `gui/src/appEvents.ts`
- `edit` 1, `appDoneNotifications.ts`. Old:
```ts
import { playCowbell } from "./notifications/cowbellSound";
```
New:
```ts
import { playCowbell } from "./notifications/cowbellSound";
import { isOverlayOpen } from "./ui/overlay";
```
- `edit` 2, same file. Replace old lines 65-73, from `  if (appState.windowFocused) {` to the line before `  } else {`, with:
```ts
  if (appState.windowFocused) {
    autoOpenAgentList();
```
- `edit` 3, same file. Insert before the comment `/** Done and blocked transitions from `:
```ts
/** Shows the agent list because cards wait. It never replaces an open dialog, menu or popover (the card, the count and
 * the sound stay), and it does not change a list that the user opened or pinned. */
export function autoOpenAgentList(): void {
  if (!appState.agentPopoverCloser) {
    if (isOverlayOpen() || highlightCards.list().length === 0) return;
    openOrRefreshAgentPopover(true);
  } else if (!appState.agentPopoverAutoOpened) {
    return;
  }
  window.clearTimeout(autoHideTimer); // one timer: a later transition restarts the 8s
  autoHideTimer = window.setTimeout(() => {
    // Cards stay until visited or dismissed; only the auto-opened popover hides. Pinned, or a card under the pointer, keeps it open.
    if (appState.settings.agentListPinned) return;
    const hovered = highlightCards.list().some((c) => hoveredHighlightPaneIds.has(c.transition.pane_id));
    if (!hovered && appState.agentPopoverAutoOpened) appState.agentPopoverCloser?.();
  }, 8100);
}

```
An already open list is not reopened. The snapshot listener refreshes it in place right after (`appEvents.ts:57`).
- `edit` 4, `appEvents.ts`. Old: `import { handleDoneTransitions, handleSemanticNotification,` -> New: `import { autoOpenAgentList, handleDoneTransitions, handleSemanticNotification,`
- `edit` 5, `appEvents.ts`. Old:
```ts
    refreshAgentPopoverIfOpen();
  });
  // Terminal-parity spec P1 #13 "Bell and notifications".
```
New:
```ts
    refreshAgentPopoverIfOpen();
    autoOpenAgentList(); // cards that came while the window was in the background
  });
  // Terminal-parity spec P1 #13 "Bell and notifications".
```
- `lines`: 1 / 10 / 20 / 2 / 1
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && grep -c "autoOpenAgentList" src/appDoneNotifications.ts src/appEvents.ts` -> no tsc output, then `2` and `2`

### step A4: tests for the guard
- `files`: new `gui/tests/unit/notifications/appDoneNotifications.test.ts`
- `edit`: start with `// @vitest-environment jsdom`. Copy the `vi.hoisted` + `vi.mock` style of `tests/unit/appSessions.test.ts`. Mock `appApi`, `macShell`, `appStatusBar`, `appLookups`, `notifications/cowbellSound` and `appState`. Give `appState` a real `HighlightCardStack` and a real `Set`. The mocked `openOrRefreshAgentPopover(auto)` sets `agentPopoverCloser` and `agentPopoverAutoOpened`. Use fake timers and the real `ui/overlay`. Cases:
  1. Focused, no overlay -> one open with `true`; the closer runs after 8100 ms.
  2. Focused, another overlay open -> no open, but one card and one `playCowbell`.
  3. The user's list is open -> no reopen, `agentPopoverAutoOpened` stays false, still open after 9000 ms.
  4. A second transition with the auto-opened list open -> no second open; the timer restarts.
  5. `autoOpenAgentList()` with no cards -> no open.
  6. `autoOpenAgentList()` with a waiting card -> opens.
  7. Pinned -> the timer does not close it.
  8. Unfocused -> no open, `notify_agent_done` is sent.
- `lines`: about 110
- `exec`: judgment. New file.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx vitest run tests/unit/notifications/appDoneNotifications.test.ts` -> 8 passed

### step A5: wiki for part A
- `files`: `gui/llm_wiki/areas/workspace-ui.md`, `gui/llm_wiki/CHANGELOG.md`
- `edit`: in `workspace-ui.md`, replace the bullet ``- The 8 s timer in `handleDoneTransitions` closes only the auto-opened agent popover. A pinned list or a hovered card keeps it open.`` with:
```md
- `autoOpenAgentList` (`src/appDoneNotifications.ts`) opens the agent list for a new card, and on window focus when cards wait. It does nothing while another overlay is open. It does not change a list that the user opened or pinned.
- Its 8 s timer closes only the auto-opened list. A pinned list or a hovered card keeps it open.
- The list gives the focus back to the terminal only if it held the focus (`dispose` in `openAgentPopover`). Focus on the terminal closes an open diff.
```
In `CHANGELOG.md`, insert above the newest entry:
```md
## 2026-12-24 — alerts do not interrupt

- The auto-opened agent list does not replace a dialog and does not take the focus. It shows again on window focus while cards wait. Page: `areas/workspace-ui.md`.

```
- `lines`: 4 / 4
- `exec`: mechanical. Exact text.
- `verify`: `grep -c "autoOpenAgentList" /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui/llm_wiki/areas/workspace-ui.md` -> `1`

**Part A verify:** `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run` -> 0 failed

---

# PART B: window close on macOS

### step B1: one function that shows main
- `files`: `gui/src-tauri/src/window_chrome.rs`, `gui/src-tauri/src/lib.rs`
- `edit` 1, `window_chrome.rs`. Insert before the first `#[tauri::command]`:
```rust
/// Shows `main` in front, also when it was hidden or minimized.
pub fn show_main(app: &AppHandle) {
    let Ok(window) = main_window(app) else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

```
- `edit` 2, `lib.rs`. Old:
```rust
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
```
New:
```rust
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window_chrome::show_main(app);
        }))
```
- `lines`: 10 / 6
- `exec`: mechanical. Exact text, same calls on Windows.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && cargo clippy --workspace -- -D warnings` -> finishes without warnings

### step B2: hide main, and keep the hidden page running
- `files`: `gui/src-tauri/src/macos.rs`, `gui/src-tauri/tauri.macos.conf.json`
- `edit` 1, append to `macos.rs`:
```rust

/// Hides `main` for a close. The app and the agent alerts go on, and the Dock icon brings the window back.
#[cfg(target_os = "macos")]
pub fn hide_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    // ponytail: a fixed wait, because tao sends no event when the window left full screen. Raise it if a black Space stays.
    const LEAVE_FULLSCREEN: std::time::Duration = std::time::Duration::from_millis(1000);
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if !window.is_fullscreen().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    let _ = window.set_fullscreen(false);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LEAVE_FULLSCREEN).await;
        let _ = window.hide();
    });
}

#[cfg(test)]
mod tests {
    /// Agent alerts run in the page. WebKit stops a hidden page after some minutes without this key.
    #[test]
    fn a_hidden_window_keeps_its_page_running() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        assert_eq!(
            conf["app"]["windows"][0]["backgroundThrottling"],
            "disabled"
        );
    }
}
```
- `edit` 2, `tauri.macos.conf.json`. Old: `        "backgroundColor": "#1f1f1f"` -> New:
```json
        "backgroundColor": "#1f1f1f",
        "backgroundThrottling": "disabled"
```
- `lines`: 35 / 3
- `exec`: mechanical. Exact text; run `cargo fmt` after.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && cargo test -p herdr-gui a_hidden_window` -> 1 passed

### step B3: close hides, Dock click shows, no action on a hidden window
- `files`: `gui/src-tauri/src/lib.rs`
- `edit` 1. Old:
```rust
    app.run(move |app_handle, event| match event {
        // Closing `main` ends the app. With a mirror tools window open, Tauri
```
New:
```rust
    app.run(move |app_handle, event| match event {
        // macOS: a closed window is not a closed app. The red button and
        // `window_close` hide `main`. Cmd+Q sends no `CloseRequested`.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" => {
            api.prevent_close();
            macos::hide_main(app_handle);
        }
        // A Dock click. An open tool window counts as visible for macOS, so
        // the flag of this event says nothing about `main`.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => window_chrome::show_main(app_handle),
        // Closing `main` ends the app. With a mirror tools window open, Tauri
```
- `edit` 2. Old:
```rust
                app.on_menu_event(|app, event| {
                    let _ = app.emit("native-menu", event.id().0.clone());
                });
```
New:
```rust
                app.on_menu_event(|app, event| {
                    // Cmd+W must not close a tab that the user cannot see: the
                    // first menu action only brings a hidden window back.
                    let hidden = app
                        .get_webview_window("main")
                        .is_some_and(|w| matches!(w.is_visible(), Ok(false)));
                    if hidden {
                        window_chrome::show_main(app);
                    } else {
                        let _ = app.emit("native-menu", event.id().0.clone());
                    }
                });
```
- `lines`: 14 / 11
- `exec`: mechanical. Exact text. If the compiler objects to a type, stop and report.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && cargo fmt --check && cargo clippy --workspace -- -D warnings` -> no output from fmt, no warnings

### step B4: say what the menu item does on macOS
- `files`: `gui/src/ui/menus.ts`
- `edit` 1. Old: `import { shortcutDisplay } from "../shortcuts";` -> New: `import { IS_MAC, shortcutDisplay } from "../shortcuts";`
- `edit` 2. Old: `    label: "Detach (keep agents running)",` -> New: `    label: IS_MAC ? "Close Window (keep agents running)" : "Detach (keep agents running)",`
- `lines`: 2 / 2
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run tests/unit/ui/menus.test.ts` -> all passed

### step B5: wiki for part B
- `files`: `gui/llm_wiki/areas/macos-port.md`, `gui/llm_wiki/CHANGELOG.md`
- `edit`: in `macos-port.md`, insert before `## Edges`:
```md
## Window close
- The red button and `window_close` hide `main` (`hide_main`, `src-tauri/src/macos.rs`). In full screen, the window leaves full screen first.
- A Dock click (`RunEvent::Reopen`) or a second start calls `show_main` (`src-tauri/src/window_chrome.rs`).
- A native menu action while `main` is hidden or minimized only shows the window (`src-tauri/src/lib.rs`).
- Cmd+Q quits. It sends no `CloseRequested`. Record does not exist on macOS, so there is no file to finalize.
- `backgroundThrottling: disabled` keeps the page and the agent alerts running. It needs macOS 14.
- Tool windows stay open when `main` hides.

```
In `CHANGELOG.md`, insert on top:
```md
## 2026-12-24 — macOS window close hides the window

- The red button hides `main`. The Dock icon shows it again, and the alerts go on. Page: `areas/macos-port.md`.

```
- `lines`: 9 / 4
- `exec`: mechanical. Exact text.
- `verify`: `grep -c "hide_main" /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui/llm_wiki/areas/macos-port.md` -> `1`

**Part B verify:** `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run check` -> exit 0

---

# PART C: Settings and menus

### step C1: two shortcuts
- `files`: `gui/src/shortcuts.ts`, `gui/tests/unit/shortcuts.test.ts`
- `edit` 1, `NAMED_SHORTCUTS`. Insert before the entry `id: "view.toggleSidebar"`:
```ts
  {
    id: "agents.sessions",
    menu: "Agents",
    label: "Claude Sessions",
    display: "Ctrl+Shift+S",
    combo: combo(true, true, false, "KeyS"),
  },
```
- `edit` 2. Insert before the entry `id: "view.zoomIn"`:
```ts
  // Ctrl+Shift+K is Clear.
  {
    id: "view.kanban",
    menu: "View",
    label: "Kanban Board",
    display: "Alt+Shift+K",
    combo: combo(false, true, true, "KeyK"),
  },
```
- `edit` 3, `MAC_ENTRIES`. After the `"agents.showList"` line add `  "agents.sessions": { combo: cmd("KeyS", { shift: true }) },`. After the `"view.sourceControl"` line add `  "view.kanban": { combo: cmd("KeyK", { shift: true }) },`.
- `edit` 4, test "matches the agreed layout". After the `view.sourceControl` line add:
```ts
    expect(shown("view.kanban")).toBe("⇧⌘K");
    expect(shown("agents.sessions")).toBe("⇧⌘S");
    expect(shown("pane.clear")).toBe("⌘K");
```
- `lines`: 7 / 8 / 2 / 3
- `exec`: mechanical. The existing tests check for duplicates and allowed classes.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx vitest run tests/unit/shortcuts.test.ts tests/unit/nativeMenu.test.ts` -> all passed

### step C2: toggles that the menu can call
- `files`: `gui/src/appKanban.ts`, `gui/src/appSessions.ts`
- `edit` 1, `appKanban.ts`. Insert before `function onSnapshot(`:
```ts
export function toggleKanban(): void {
  if (!kanbanViewEl.hidden) return closeKanban();
  if (document.querySelector(".modal-backdrop, .wizard-backdrop")) return; // the board would take the focus from the dialog
  openKanban();
}

```
- `edit` 2, `appKanban.ts`. Old:
```ts
  kanbanBtn.addEventListener("click", () => {
    if (kanbanViewEl.hidden) openKanban();
    else closeKanban();
  });
```
New:
```ts
  kanbanBtn.addEventListener("click", toggleKanban);
```
- `edit` 3, `appSessions.ts`. Old: `function toggleCentre(focusFirstRow: boolean): void {` -> New: `export function toggleCentre(focusFirstRow: boolean): void {`
- `lines`: 6 / 5 / 2
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run tests/unit/appSessions.test.ts` -> all passed

### step C3: the Settings dialog
- `files`: new `gui/src/ui/settingsModal.ts`, `gui/src/style.css`
- `edit` 1, new file:
```ts
// The Settings dialog (Cowbell ▸ Settings…). It reads `MenuBarContext` and calls the same handlers as the menus, so
// `appMenuBar.ts` stays the one owner of each option. Esc closes it (`openModal`).

import type { MenuBarContext } from "./menus";
import { openModal } from "./modal";

export function openSettingsModal(ctx: MenuBarContext): () => void {
  const close = openModal("Settings", (body) => {
    const heading = (text: string) => {
      const el = document.createElement("h3");
      el.className = "shortcuts-modal-group";
      el.textContent = text;
      body.appendChild(el);
    };
    const row = (tag: "label" | "div", text: string, ...controls: HTMLElement[]): HTMLElement => {
      const el = document.createElement(tag);
      el.className = "modal-shortcut-row settings-row";
      const name = document.createElement("span");
      name.textContent = text;
      el.append(name, ...controls);
      // An explicit tab index: without it WebKit skips selects, checkboxes and buttons when the macOS setting "Keyboard navigation" is off.
      for (const control of controls) if (!(control instanceof HTMLOutputElement)) control.tabIndex = 0;
      body.appendChild(el);
      return el;
    };
    const select = (text: string, options: readonly (readonly [string, string])[], current: string, onPick: (value: string) => void) => {
      const el = document.createElement("select");
      el.className = "db-select";
      for (const [value, label] of options) el.add(new Option(label, value, false, value === current));
      el.addEventListener("change", () => onPick(el.value));
      row("label", text, el);
    };
    const check = (text: string, checked: boolean, onToggle: () => void) => {
      const el = document.createElement("input");
      el.type = "checkbox";
      el.checked = checked;
      el.addEventListener("change", () => onToggle());
      row("label", text, el);
    };
    const button = (text: string, onClick: () => void, name?: string): HTMLButtonElement => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "btn";
      el.textContent = text;
      if (name) el.setAttribute("aria-label", name);
      el.addEventListener("click", onClick);
      return el;
    };

    heading("Appearance");
    select("Color theme", ctx.themes.map((t) => [t.id, t.label] as const), ctx.currentThemeId, (id) => ctx.onSelectTheme(id));
    const size = document.createElement("output");
    const zoom = (step: () => void) => () => {
      step();
      size.textContent = `${ctx.fontSize} px`;
    };
    size.textContent = `${ctx.fontSize} px`;
    const sizeRow = row(
      "div",
      "Font size",
      size,
      button("−", zoom(() => ctx.onZoomOut()), "Smaller font"),
      button("+", zoom(() => ctx.onZoomIn()), "Larger font"),
      button("Reset", zoom(() => ctx.onZoomReset()), "Reset font size"),
    );
    sizeRow.setAttribute("role", "group");
    sizeRow.setAttribute("aria-label", "Font size");

    heading("Agents");
    select(
      "Agent list order",
      [
        ["priority", "Priority"],
        ["server_order", "Server order"],
      ],
      ctx.agentSort,
      (mode) => ctx.onSetAgentSort(mode as MenuBarContext["agentSort"]),
    );
    check("Desktop notifications", ctx.desktopNotifications, () => ctx.onToggleDesktopNotifications());
    check("Alert when an agent needs you", ctx.blockedAlerts, () => ctx.onToggleBlockedAlerts());
    check("Sync tab name to the Claude app (types /rename into an idle Claude)", ctx.syncTabNameToClaude, () => ctx.onToggleSyncTabNameToClaude());

    heading("General");
    check("Start at login", ctx.autostartEnabled, () => ctx.onToggleAutostart());
    const config = button("Open herdr config…", () => {
      close();
      ctx.onOpenHerdrConfig();
    });
    config.classList.add("modal-copy-btn");
    config.tabIndex = 0;
    body.appendChild(config);
  });
  return close;
}
```
- `edit` 2, `style.css`. Insert after the `.modal-copy-btn { margin-top: 10px; }` block (it ends at line 1739):
```css

/* Settings dialog: the rows reuse .modal-shortcut-row. */
.settings-row {
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}

.settings-row > span {
  flex: 1;
}

.settings-row input {
  accent-color: var(--focusBorder);
}
```
- `lines`: 88 / 15
- `exec`: judgment. New file. It compiles only after C4 adds the context fields.
- `verify`: after C5

### step C4: menu items and context fields
- `files`: `gui/src/ui/menus.ts`
- `edit` 1, interface. Add after `  onToggleAgentList(): void;`: `  onToggleSessions(): void;`. After `  onToggleSourceControl(): void;`: `  onToggleKanban(): void;`. After `  onZoomReset(): void;`:
```ts
  /** In px, for the Settings dialog. */
  readonly fontSize: number;
```
After `  onOpenSettings(): void;`: `  onOpenHerdrConfig(): void;`
- `edit` 2, `agentsMenuItems`. Insert before the item `id: "agents.sortPriority"`:
```ts
    {
      id: "agents.sessions",
      label: "Claude Sessions",
      shortcut: shortcutDisplay("agents.sessions"),
      onSelect: ctx.onToggleSessions,
    },
```
- `edit` 3, `viewMenuItems`. Replace the four items `view.desktopNotifications`, `view.blockedAlerts`, `view.syncTabNameToClaude`, `view.sourceControl` with:
```ts
    {
      id: "view.sourceControl",
      label: "Source Control",
      shortcut: shortcutDisplay("view.sourceControl"),
      checked: ctx.sourceControlOpen,
      separatorBefore: true,
      onSelect: ctx.onToggleSourceControl,
    },
    {
      id: "view.kanban",
      label: "Kanban Board",
      shortcut: shortcutDisplay("view.kanban"),
      onSelect: ctx.onToggleKanban,
    },
```
- `edit` 4, `herdrMenuItems`. Delete the whole item `id: "herdr.autostart"` (6 lines).
- `lines`: 6 / 6 / 34 / 6
- `exec`: mechanical. Exact text.
- `verify`: after C5

### step C5: wire the handlers
- `files`: `gui/src/appMenuBar.ts`
- `edit` 1, imports. After `import { findInFileViewer } from "./appFiles";` add `import { toggleKanban } from "./appKanban";`. After `import { focusSidebarForKeyboard } from "./appSidebarPanel";` add `import { toggleCentre } from "./appSessions";`. After `import { openLicensesModal } from "./ui/licensesModal";` add `import { openSettingsModal } from "./ui/settingsModal";`.
- `edit` 2. Insert before `  agentSort: appState.settings.agentSort,` in the object literal (two-space indent): `  onToggleSessions: () => toggleCentre(true),`
- `edit` 3. Insert before `  themes: BUILT_IN_THEMES,`: `  onToggleKanban: toggleKanban,`
- `edit` 4. Insert before `  desktopNotifications: appState.settings.desktopNotifications,` in the object literal:
```ts
  get fontSize() {
    return appState.settings.fontSize;
  },
```
- `edit` 5. Old: `  onOpenSettings: () => void invokeSafe("open_settings"),` -> New:
```ts
  onOpenSettings: () => {
    refreshMenuBarContext(); // an imported theme is in the registry before the next snapshot
    openSettingsModal(menuBarContext);
  },
  onOpenHerdrConfig: () => void invokeSafe("open_settings"),
```
- `edit` 6, `SHORTCUT_HANDLERS`. After the `"agents.showList"` line add `  "agents.sessions": () => menuBarContext.onToggleSessions(),`. After the `"view.sourceControl"` line add `  "view.kanban": () => menuBarContext.onToggleKanban(),`.
- `lines`: 3 / 1 / 1 / 3 / 6 / 2
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit 2>&1 | grep -v tests/unit/ui/menus.test.ts` -> no output (the test context gets its fields in C6)

### step C6: tests for part C
- `files`: `gui/tests/unit/ui/menus.test.ts`, new `gui/tests/unit/ui/settingsModal.test.ts`
- `edit` 1, `menus.test.ts`. In `fakeContext()` add `onToggleSessions: noop,`, `onToggleKanban: noop,`, `fontSize: 14,`, `onOpenHerdrConfig: noop,`. Import `allMenus` and add one test: the ids of all items contain `view.kanban`, `agents.sessions` and `herdr.settings`, and none of `view.desktopNotifications`, `view.blockedAlerts`, `view.syncTabNameToClaude`, `herdr.autostart`.
- `edit` 2, new file, jsdom. Build a context with `vi.fn()` handlers. Cases:
  1. Every `select` and `input` sits in a `label` with text; every button has text or an `aria-label`; each control has `getAttribute("tabindex") === "0"`.
  2. The initial values equal the context.
  3. A `change` on each checkbox and select calls exactly its own handler once, with the picked value for the selects.
  4. "Larger font" calls `onZoomIn`, and the output shows the new `ctx.fontSize`.
  5. "Open herdr config…" closes the dialog and calls `onOpenHerdrConfig`.
  6. Esc closes the dialog.
- `lines`: about 20 / about 90
- `exec`: judgment. New tests.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run tests/unit/ui/menus.test.ts tests/unit/ui/settingsModal.test.ts` -> all passed

### step C7: wiki for part C
- `files`: `gui/llm_wiki/settings.md`, `areas/keyboard.md`, `areas/workspace-ui.md`, `areas/kanban.md`, `areas/agent-suspend.md`, `code_map.md`, `CHANGELOG.md`
- `edit`:
  - `settings.md`: change "The checked item `View ▸ Sync Tab Name to the Claude App` toggles it" and "The checked item `View ▸ Alert When an Agent Needs You` toggles it" to "The Settings dialog toggles it". Add under `## Edges`: ``- `Cowbell ▸ Settings…` opens `src/ui/settingsModal.ts`. It calls the `MenuBarContext` handlers, so `src/appMenuBar.ts` owns each option. `Open herdr config…` opens herdr's `config.toml`.``
  - `keyboard.md`, under `## Edges`: ``- `view.kanban` is Alt+Shift+K on Windows (Ctrl+Shift+K is Clear) and Cmd+Shift+K on macOS. `agents.sessions` is Ctrl+Shift+S and Cmd+Shift+S.``
  - `workspace-ui.md`: change "the View option `Sync Tab Name to the Claude App`" to "the setting `Sync tab name to the Claude app`".
  - `kanban.md`: change `- No shortcut.` to ``- `View ▸ Kanban Board` (`view.kanban`) toggles it. It does nothing while a dialog is open.``
  - `agent-suspend.md`: change "No shortcut or menu item exists." to "`Agents ▸ Claude Sessions` (`agents.sessions`) also opens it."
  - `code_map.md`: add `src/ui/settingsModal.ts` to the `[[settings]]` row.
  - `CHANGELOG.md`, on top:
```md
## 2026-12-24 — Settings dialog

- `Settings…` opens a dialog with the Cowbell options. Four checked menu items moved there. New shortcuts open the kanban board and the Sessions centre. Pages: `settings.md`, `areas/keyboard.md`.

```
- `lines`: about 14
- `exec`: judgment. Small text edits in seven files.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && grep -rc "settingsModal" llm_wiki/settings.md llm_wiki/code_map.md` -> `1` each

**Part C verify:** `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run && npm run build` -> 0 failed, build succeeds

---

# PART D: kanban flow

### step D1: place cards by card id, and accept `finished`
- `files`: `gui/src/kanban/parse.ts`, `gui/tests/unit/kanban/parse.test.ts`
- `edit` 1. Old: `export function placeCards(board: Board, plans: readonly PlanSummary[], blockedTabs: ReadonlySet<string>)` -> New: same line with `blockedIds: ReadonlySet<string>`
- `edit` 2. Old:
```ts
      if (column !== "done" && column !== "finished") {
        const tabBlocked = card.tab !== null && blockedTabs.has(card.tab);
        if (tabBlocked || plan?.status === "blocked") {
          to = "blocked";
          blocked = plan?.blocked ?? blocked ?? (tabBlocked ? "the agent waits for you" : null);
```
New:
```ts
      if (plan?.status === "finished") {
        to = "finished"; // the user accepted the work (`kanban_finish`)
        blocked = null;
      } else if (column !== "done" && column !== "finished") {
        const waits = card.id !== null && blockedIds.has(card.id);
        if (waits || plan?.status === "blocked") {
          to = "blocked";
          blocked = plan?.blocked ?? blocked ?? (waits ? "the agent waits for you" : null);
```
- `edit` 3, the doc comment of `placeCards`. Old: `herdr reports a blocked tab; neither` -> New: `herdr reports an agent that waits (blockedIds: card ids); neither`. Rewrap the comment.
- `edit` 4, test line 83. Old: `new Set(["w1:t1"])` -> New: `new Set(["a"])`. Add a test: `status: "finished"` gives `finished` from Todo, Planned, Doing, Blocked and Done, also when the id is in the blocked set.
- `lines`: 2 / 11 / 3 / 12
- `exec`: judgment. One new test; the rest is exact.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx vitest run tests/unit/kanban/parse.test.ts` -> all passed

### step D2: the `kanban_finish` command
- `files`: `gui/src-tauri/src/agent_suspend.rs`, `kanban.rs`, `lib.rs`, `gui/src/kanban/kanbanApi.ts`
- `edit` 1, `agent_suspend.rs`. Insert before the doc comment of `card_ref`:
```rust
/// A card id becomes a file name: no dot and no separator.
pub fn valid_card_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

```
In `card_ref`, replace the comment `// The id becomes a file name: no dot and no separator.` and the five-line `if` condition with `if !valid_card_id(card_id) {`.
- `edit` 2, `kanban.rs` line 1. Old: `//! Kanban board, read-only:` -> New: `//! Kanban board:`. After line 2 add `//! The only write is `kanban_finish`: the status of one plan file. `kanban.md` is never written.`
- `edit` 3, `kanban.rs`. Insert before `#[cfg(test)]`:
```rust
/// `text` with the front matter `status: done` changed to `finished`. `None` when the status is not `done`.
/// As in `parse_plan`, the last `status` line counts.
fn finished_text(text: &str) -> Option<String> {
    let mut lines = text.split_inclusive('\n');
    let first = lines.next().filter(|l| l.trim_end() == "---")?;
    let mut at = first.len();
    let mut status = None;
    for line in lines {
        if line.trim_end() == "---" {
            break;
        }
        if let Some((_, rest)) = line
            .split_once(':')
            .filter(|(key, _)| key.trim() == "status")
        {
            status = Some((at + line.len() - rest.trim_start().len(), rest.trim()));
        }
        at += line.len();
    }
    let (start, old) = status.filter(|(_, value)| *value == "done")?;
    Some(format!(
        "{}finished{}",
        &text[..start],
        &text[start + old.len()..]
    ))
}

/// Moves a Done card to Finished: the user accepted the work. Only the status value in the plan file changes.
// ponytail: an edit between the read and the rename is lost. A done plan has no writer; add a lock if one appears.
fn finish_plan(root: &str, id: &str) -> Result<(), ApiError> {
    if !crate::agent_suspend::valid_card_id(id) {
        return Err(api_error("invalid_id", "Invalid card id"));
    }
    let rel = format!("kanban/plans/{id}.md");
    let (text, _) = read_capped(root, &rel, MAX_PLAN_BYTES).map_err(|e| {
        if e.code == "not_found" {
            api_error("not_found", "The card has no plan file")
        } else {
            e
        }
    })?;
    // `read_capped` replaces bytes that are not UTF-8. Such a text must not go back to the file.
    if text.contains('\u{FFFD}') {
        return Err(api_error("not_utf8", "The plan file is not UTF-8"));
    }
    let Some(next) = finished_text(&text) else {
        return Err(api_error("not_done", "The plan is not done"));
    };
    let path = confine(root, &rel)?;
    // The name does not end with `.md`, so `read_plans` skips it.
    let tmp = path.with_extension(format!("md.tmp.{}", std::process::id()));
    let written = std::fs::write(&tmp, next).and_then(|()| std::fs::rename(&tmp, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written.map_err(|e| api_error("io_error", e.to_string()))
}

#[tauri::command]
pub async fn kanban_finish(root: String, id: String) -> Result<(), ApiError> {
    tokio::task::spawn_blocking(move || finish_plan(&root, &id))
        .await
        .map_err(|e| api_error("fs_failed", e.to_string()))?
}

```
- `edit` 4, `kanban.rs` tests:
```rust
    #[test]
    fn finish_changes_only_the_status_value() {
        let before = "---\r\nid: k1\r\nstatus:  done \r\nsession: s-1\r\n---\r\n# Steps\r\n- [x] status: done\r\n";
        let after = finished_text(before).unwrap();
        assert_eq!(
            after,
            before.replacen("status:  done ", "status:  finished ", 1)
        );
        assert_eq!(parse_plan("k1", &after).status.as_deref(), Some("finished"));
        for other in [
            "---\nstatus: running\n---\n",
            "---\nstatus: done\nstatus: running\n---\n",
            "status: done\n",
            "",
        ] {
            assert_eq!(finished_text(other), None, "{other:?}");
        }
    }

    #[test]
    fn finish_writes_the_plan_file_only() {
        let dir = temp_root("finish");
        let plans = dir.join("kanban/plans");
        std::fs::write(dir.join("kanban/kanban.md"), "## Todo\n").unwrap();
        std::fs::write(plans.join("k1.md"), "---\nstatus: done\n---\n# Goal\n").unwrap();
        std::fs::write(plans.join("k2.md"), b"---\nstatus: done\n---\n\xff").unwrap();
        let root = dir.to_string_lossy();
        finish_plan(&root, "k1").unwrap();
        let read = |p: PathBuf| std::fs::read_to_string(p).unwrap();
        assert_eq!(
            read(plans.join("k1.md")),
            "---\nstatus: finished\n---\n# Goal\n"
        );
        assert_eq!(read(dir.join("kanban/kanban.md")), "## Todo\n");
        let code = |id: &str| finish_plan(&root, id).unwrap_err().code;
        assert_eq!(code("k1"), "not_done");
        assert_eq!(code("k2"), "not_utf8");
        assert_eq!(code("k3"), "not_found");
        assert_eq!(code("../kanban"), "invalid_id");
        assert_eq!(std::fs::read_dir(&plans).unwrap().count(), 2); // no temporary file stays
    }
```
- `edit` 5, `lib.rs`. Old: `            kanban::kanban_read,` -> New: the same line, then `            kanban::kanban_finish,`
- `edit` 6, append to `kanbanApi.ts`:
```ts

/** Moves a Done card to Finished in its plan file. `not_done`: the plan changed after the board was drawn. */
export function kanbanFinish(root: string, id: string): Promise<void> {
  return invoke("kanban_finish", { root, id });
}
```
- `lines`: 16 / 3 / 68 / 42 / 1 / 5
- `exec`: mechanical. Exact text; run `cargo fmt` after.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && cargo test -p herdr-gui kanban && cargo test -p herdr-gui card && cargo clippy --workspace -- -D warnings` -> all passed, no warnings

### step D3: planning saves its session
- `files`: `gui/src-tauri/src/agent_suspend.rs`
- `edit` 1. Old: `with status: draft. Change no other file` -> New: `with status: draft and session: <your session id>. Change no other file`
- `edit` 2, test `plan_card_starts_claude_then_sends_the_card`. After the `kanban/plans/k7f3.md` assertion add `        assert!(calls[1][3].contains("session: <your session id>"));`
- `lines`: 2 / 1
- `exec`: mechanical. The run prompt already uses the same words.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && cargo test -p herdr-gui plan_card` -> all passed

### step D4: find the Claude of a card, and open it without a prompt
- `files`: `gui/src/kanbanPlan.ts`
- `edit` 1, header comment lines 1-3. New:
```ts
// The Claude of a kanban card. A click on a Todo card starts Claude to write the plan (`plan_card` in
// `agent_suspend.rs`). A move to Doing makes Claude do the plan (`run_card`), in the planning session if it is open.
// A click on a Doing card shows its Claude, or resumes it. A click on a draft, Blocked or Done card never sends a prompt.
```
- `edit` 2, imports. Old: `import type { Card } from "./kanban/parse";` -> New:
```ts
import type { RawAgent } from "./appTypes";
import { COLUMNS, type Board, type Card, type PlanSummary } from "./kanban/parse";
```
- `edit` 3, types. Replace the `type Mode` and `type CardOp` lines with:
```ts
type Mode = "plan" | "run" | "show" | "open";
type CardOp =
  | { op: "plan_card" }
  | { op: "run_card"; reuse: boolean; session_id: string | null }
  | { op: "resume_claude"; session_id: string };

const run = (session_id: string | null): CardOp => ({ op: "run_card", reuse: false, session_id });
/** Opens the saved session. It sends no prompt. */
const resume = (session_id: string): CardOp => ({ op: "resume_claude", session_id });
```
- `edit` 4. Replace `startRun` and `agentOfSession` (old lines 44-64) with:
```ts
/** Starts Claude with the saved session of the card. Without one, or when it is gone, it starts `fresh`. `null`: no new Claude. */
async function startSession(paneId: string, card: Card, saved: (id: string) => CardOp, fresh: CardOp | null): Promise<void> {
  if (card.session !== null) {
    try {
      return await startClaude(saved(card.session), paneId, card);
    } catch (err) {
      // These two mean that a program is in the pane. Another error: the session is gone (deleted, another computer).
      if (fresh === null || codeOf(err) === "agent_not_ready" || codeOf(err) === "agent_pane_busy") throw err;
      showInfoNotice("Could not resume the session of this card. Starting a new Claude from the plan file…");
    }
  }
  if (fresh !== null) await startClaude(fresh, paneId, card);
}

/** `herdr agent list`: the snapshot has no session ids. */
export async function listAgents(): Promise<CliAgent[]> {
  return (await invoke<{ agents: CliAgent[] }>("herdr_cli", { op: { op: "agent_list" } })).agents;
}

/**
 * The tab of a card and the Claude in it. The session of the plan file decides, also after a tab rename. The tab name is
 * the fallback, only in the workspace of the board. It skips a Claude that has the session of another card: two cards
 * can have the same name.
 */
export function findCard(
  card: Card,
  workspaceId: string,
  agents: readonly CliAgent[],
  plans: readonly PlanSummary[],
): { tabId?: string; claude?: Pick<RawAgent, "pane_id" | "agent_status"> } {
  const bySession = card.session === null ? undefined : agents.find((a) => a.agent_session?.value === card.session);
  if (bySession) return { tabId: bySession.tab_id, claude: bySession };
  // ponytail: two cards with one name and no session share a tab. A card id in the herdr tab would split them.
  const taken = new Set(plans.filter((p) => p.id !== card.id).map((p) => p.session));
  const label = tabLabel(card.title);
  for (const tab of appState.snapshot?.tabs ?? []) {
    if (tab.workspace_id !== workspaceId || tab.label !== label) continue;
    const claude = appState.snapshot?.agents.find((a) => a.tab_id === tab.tab_id && a.agent === "claude");
    const session = agents.find((a) => a.pane_id === claude?.pane_id)?.agent_session?.value;
    if (session !== undefined && taken.has(session)) continue;
    return { tabId: tab.tab_id, claude };
  }
  return {};
}

/** The ids of the cards whose Claude waits for the user. */
export function waitingCardIds(board: Board, plans: readonly PlanSummary[], workspaceId: string, agents: readonly CliAgent[]): Set<string> {
  const ids = new Set<string>();
  const panes = new Set((appState.snapshot?.agents ?? []).filter((a) => a.agent_status === "blocked").map((a) => a.pane_id));
  if (panes.size === 0) return ids;
  const sessions = new Map(plans.map((p) => [p.id, p.session]));
  for (const card of COLUMNS.flatMap((c) => board.columns[c])) {
    if (card.id === null) continue;
    const { claude } = findCard({ ...card, session: sessions.get(card.id) ?? null }, workspaceId, agents, plans);
    if (claude && panes.has(claude.pane_id)) ids.add(card.id);
  }
  return ids;
}
```
- `edit` 5, `openCard`. Add the parameter `plans: readonly PlanSummary[]` before `mode`. Replace old lines 74-82 with:
```ts
    const { tabId, claude } = findCard(card, workspaceId, await listAgents(), plans);
    if (tabId !== undefined) await api("tab.focus", { tab_id: tabId });
    if (claude && mode !== "run") return;
    if (mode === "open" && card.session === null) {
      return showInfoNotice("The Claude of this card is closed and its plan file has no session to open again. Nothing was started.");
    }
    // A card can be in Doing with no plan file: the user edited the board, and a Claude can work on it in another tab.
    if ((mode === "run" || mode === "show") && card.progress === null) {
      return showErrorNotice("This card has no plan file, so Cowbell cannot find or start its Claude");
    }
```
Replace old lines 97-99 with:
```ts
    const reopens = mode === "open" || (mode === "plan" && card.session !== null);
    showInfoNotice(reopens ? `Opening the Claude of "${label}" again…` : `Starting Claude to ${mode === "plan" ? "plan" : "do"} "${label}"…`);
    if (mode === "open") await startSession(paneId, card, resume, null);
    else if (mode === "plan") await startSession(paneId, card, resume, { op: "plan_card" });
    else await startSession(paneId, card, run, run(null));
```
Replace the `showErrorNotice(...)` call in `catch` with:
```ts
    const failed = mode === "plan" ? "Planning did not start" : mode === "open" ? "The Claude of this card did not open" : "The plan did not start";
    showErrorNotice(
      codeOf(err) !== "agent_not_ready"
        ? `${failed}: ${errorMessage(err)}`
        : mode === "plan"
          ? "Claude waits for an answer in the tab and did not get the card. Answer it, close the tab, then click the card again."
          : mode === "open"
            ? "Claude is not ready in the tab. Answer it there."
            : "Claude is not ready in the tab and did not get the card. Answer it there, then tell it to continue the plan.",
    );
```
- `edit` 6. Replace the exports (old lines 113-122) with:
```ts
type CardAction = (card: Card, root: string, workspaceId: string, plans: readonly PlanSummary[]) => Promise<void>;

/** Todo: shows the planning Claude, opens its saved session, or starts a new one that writes the plan. */
export const planCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "plan");

/** Does the plan of a card. Claude sets `status: running` in the plan file, and that moves the card to Doing. */
export const runCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "run");

/** Shows the Claude that does the card, or resumes it when it is closed. It sends nothing to an open Claude. */
export const showCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "show");

/** Draft, Blocked and Done: shows the Claude, or opens its saved session. It never sends a prompt and never starts a new Claude. */
export const openCardClaude: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "open");
```
- `lines`: 6 / 3 / 11 / 85 / 32 / 20
- `exec`: judgment. A large rewrite of one flow.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit 2>&1 | grep "src/kanbanPlan.ts"` -> no output

### step D5: clickable and movable cards
- `files`: `gui/src/ui/kanbanView.ts`
- `edit` 1. Replace `KanbanActions` with:
```ts
export interface KanbanActions {
  /** A click on a Todo card. */
  onPlan: (card: Card) => void;
  /** A Planned card was moved to Doing. */
  onRun: (card: Card) => void;
  /** A click on a Doing card. */
  onShow: (card: Card) => void;
  /** A click on a draft, Blocked or Done card. It sends no prompt. */
  onOpen: (card: Card) => void;
  /** A Done card was moved to Finished. */
  onFinish: (card: Card) => void;
}
```
- `edit` 2, `wireRun`. New signature and target:
```ts
/** Drag to the next column, or Shift+→. Pointer capture, not HTML5 drag: see `tabs.ts`. */
function wireMove(node: HTMLElement, card: Card, to: Column, onMove: (card: Card) => void): void {
```
Rename `const doing = () => ...` to `const target = () => node.closest(".kanban__board")?.querySelector<HTMLElement>(`.kanban__col--${to}`) ?? null;`. Rename its three uses `doing()` to `target()` and the two calls `onRun(card)` to `onMove(card)`. Old: `// The click that follows a drag must not open the planning tab.` -> New: `// The click that follows a drag must not open the card.`
- `edit` 3. Insert before `cardEl`:
```ts
interface CardUse {
  run: (card: Card) => void;
  hint: string;
}

/** The click of a card. An approved plan and a Finished card have none. */
function clickOf(column: Column, isDraft: boolean, a: KanbanActions): CardUse | null {
  if (column === "todo") return { run: a.onPlan, hint: "Click: go to the planning Claude, or start one to plan this card (uses tokens)" };
  if (column === "doing") return { run: a.onShow, hint: "Click: go to the Claude of this card. If it is closed, resume it and continue the plan (uses tokens)" };
  if (isDraft || column === "blocked" || column === "done") return { run: a.onOpen, hint: "Click: go to the Claude of this card. If it is closed, open its session again. No prompt is sent" };
  return null;
}

/** The move of a card to the next column. */
function moveOf(column: Column, a: KanbanActions): (CardUse & { to: Column }) | null {
  if (column === "planned") return { to: "doing", run: a.onRun, hint: "Drag to Doing (or Shift+→): approve and run the plan (uses tokens)" };
  if (column === "done") return { to: "finished", run: a.onFinish, hint: "Drag to Finished (or Shift+→): accept the work" };
  return null;
}
```
- `edit` 4, `cardEl`. Replace old lines 85-104 (from the signature to the `kanban-card--movable` line) with:
```ts
function cardEl(card: Card, column: Column, actions: KanbanActions): HTMLElement {
  const isDraft = column === "planned" && card.plan === "draft"; // the user did not approve it yet
  const click = card.id === null ? null : clickOf(column, isDraft, actions);
  const move = card.id === null ? null : moveOf(column, actions);
  const node = el(click ? "button" : "div", "kanban-card");
  if (click || move) node.title = [click?.hint, move?.hint].filter(Boolean).join(". ");
  if (move) {
    wireMove(node, card, move.to, move.run); // before the click listener: it stops the click after a drag
    node.classList.add("kanban-card--movable");
    if (!click) node.tabIndex = 0;
  }
  if (click) {
    node.setAttribute("type", "button");
    node.addEventListener("click", () => click.run(card));
  }
```
- `lines`: 8 / 14 / 23 / 35
- `exec`: mechanical. Exact text and named renames.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit 2>&1 | grep "src/ui/kanbanView.ts"` -> no output

### step D6: connect the board
- `files`: `gui/src/appKanban.ts`
- `edit` 1, line 1. Old: `(it does not write the board)` -> New: `(it does not write \`kanban.md\`)`
- `edit` 2, imports: `import { errorMessage, showErrorNotice } from "./appApi";`, `import type { CliAgent } from "./agentSuspend";`, `import { listAgents, openCardClaude, planCard, runCard, showCard, waitingCardIds } from "./kanbanPlan";`, `import { kanbanFinish, kanbanRead, type KanbanRead } from "./kanban/kanbanApi";`
- `edit` 3. Replace `blockedTabs()` with:
```ts
let agents: CliAgent[] = []; // `herdr agent list`: the snapshot has no session ids
let agentsKey = "";

/** Reads the session ids again when another agent starts to wait. Until then, and after a failed read, the tab name finds the card. */
async function refreshAgents(): Promise<void> {
  const waiting = (appState.snapshot?.agents ?? []).filter((a) => a.agent_status === "blocked");
  const key = waiting.map((a) => `${a.pane_id}:${a.state_change_seq}`).join(" ");
  if (loaded.kind !== "ok" || key === agentsKey) return;
  agentsKey = key;
  if (key === "") return;
  const list = await listAgents().catch((): CliAgent[] => []);
  if (key !== agentsKey) return; // a newer read runs
  agents = list;
  render();
}
```
- `edit` 4, `viewModel`. Old: `    columns: placeCards(board, loaded.data.plans, blockedTabs()),` -> New:
```ts
    columns: placeCards(board, loaded.data.plans, workspaceId === null ? new Set() : waitingCardIds(board, loaded.data.plans, workspaceId, agents)),
```
- `edit` 5, `render`. As the first line of the body add `  void refreshAgents(); // it renders again when the ids arrive`. Old: `    void action(card, at, workspace);` -> New: `    void action(card, at, workspace, loaded.kind === "ok" ? loaded.data.plans : []);`. Replace the `renderKanban(...)` line with:
```ts
  const onFinish = (card: Card) => {
    if (at === null || card.id === null) return;
    kanbanViewEl.focus(); // the next render drops the focused card
    void kanbanFinish(at, card.id).then(refresh, (err: unknown) => showErrorNotice(`The card did not move to Finished: ${errorMessage(err)}`));
  };
  renderKanban(kanbanViewEl, model, {
    onPlan: inTab(planCard),
    onRun: inTab(runCard),
    onShow: inTab(showCard),
    onOpen: inTab(openCardClaude),
    onFinish,
  });
```
- `lines`: 2 / 6 / 19 / 2 / 16
- `exec`: mechanical. Exact text.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit 2>&1 | grep -v tests/unit/kanban` -> no output

### step D7: tests for the card flow
- `files`: `gui/tests/unit/kanban/plan.test.ts`
- `edit`:
  - Mocks: add `listed: [] as object[]` to `mocks` and reset it in `beforeEach`. In `mockImplementation(async (cmd, args))` return `{ agents: mocks.listed }` for `args.op?.op === "agent_list"`. In `calls`, filter out `agent_list`. In `run`, pass `[]` as `plans`.
  - Change existing tests:
    - "focuses the tab that is already open": add a Claude in `w1:t4`.
    - "starts nothing when the tab was not created": reject only `api`.
    - "finds a renamed tab": set `mocks.listed` and expect `calls("herdr_cli")` to equal `[]`.
    - "resumes a closed session": drop `.slice(1)`; `cli` rejects once with the code, then resolves.
    - Each `actions` object gets `onOpen` and `onFinish`.
  - New cases for `openCardClaude`:
    1. A live Claude (idle, working, blocked) -> only `tab.focus`.
    2. Closed with session `s-1` -> `tab.create`, then exactly one `resume_claude` with `session_id: "s-1"`.
    3. Open tab without Claude, with a session -> `resume_claude` in `w1:p4`, no `tab.create`.
    4. No session -> no `tab.create`, no `herdr_cli`, notice contains "Nothing was started".
    5. The resume fails with `agent_start_failed` -> one send, an error notice, no second Claude.
  - New cases for `planCard`: an open tab whose Claude exited -> `plan_card` in `w1:p4`; a saved session -> `resume_claude` and no `plan_card`; that session is gone -> `plan_card`.
  - New cases for `findCard` and `waitingCardIds`: a session match wins over the label; the same label in `w2` is not matched; a same-name tab whose Claude has the session of another card is skipped; a blocked Claude gives the card id by session and by label.
  - New cases for `renderKanban`: Blocked and Done with an id are buttons that call `onOpen`; Finished and approved Planned are not; Done dropped on `.kanban__col--finished` calls `onFinish` once and not `onOpen`; Shift+→ on Done calls `onFinish`; no id -> no button.
- `lines`: about 160
- `exec`: judgment. Test design.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run tests/unit/kanban` -> all passed

### step D8: wiki for part D
- `files`: `gui/llm_wiki/areas/kanban.md`, `gui/llm_wiki/CHANGELOG.md`
- `edit`, `kanban.md`:
  - Purpose: "Cowbell does not write `kanban.md`. It writes only the status of a plan file."
  - Key files: ``- `kanban_finish(root, id)` changes `status: done` to `finished` in one plan file. It writes a temporary file, then renames it. It refuses another status (`not_done`) and a file that is not UTF-8.``
  - Placement: replace "A blocked herdr agent in the card `tab`" with "A Claude of the card that waits (`waitingCardIds`)". Add "Plan `status: finished`: Finished, from every column."
  - Plan a card: the prompt also asks for `session`. A Todo card with a saved session opens it without a prompt.
  - Replace "Only Planned to Doing is a drag. Done to Finished is not built." with "Planned to Doing and Done to Finished are drags. There is no undo for Finished: edit the plan file."
  - New section:
```md
## Open the Claude of a card
- A click on a draft, Blocked or Done card calls `openCardClaude`. It focuses the live Claude, or opens the saved session with `resume_claude`. It sends no prompt.
- Without a saved session it starts nothing and shows a notice.
- `findCard` looks for the session first, then for the tab name in the workspace of the board. It skips a Claude that has the session of another card.
```
  - Outside this repo: ``- `kanban-refresh` does not read `plans/`. A finished card stays in its old column in `kanban.md`.``
  - `CHANGELOG.md`, on top:
```md
## 2026-12-24 — kanban cards open their Claude

- Draft, Blocked and Done cards open their Claude without a prompt. Done to Finished writes `status: finished` (new command `kanban_finish`). Page: `areas/kanban.md`.

```
- `lines`: about 22
- `exec`: judgment. Edits across one page.
- `verify`: `grep -c "kanban_finish" /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui/llm_wiki/areas/kanban.md` -> 1 or more

**Part D verify:** `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run check` -> exit 0

---

# PART E: small macOS motion

Added 2026-12-24 on the user's request. CSS only, in its own commit: `feat: add subtle motion to dialogs and panels on macos`.

- Scope: the `.mac` class (`src/main.ts:61`), so Windows does not change. The global `prefers-reduced-motion` rule in `style.css` already covers the new animations.
- Dialogs: the backdrop fades in, and the dialog fades and grows from 97%, in 160 ms.
- Menus and popovers: fade only, 100 ms. Their code measures the element to place it, so a scale or a shift would give a wrong position.
- Kanban board: the panel fades in when it opens, 140 ms. The animation is on the panel, not on the cards: `renderKanban` rebuilds the cards on each change and would replay it.
- No exit animation: the close code removes the element at once, and a delay would hold back the focus return.
- No motion in the terminal, the tabs or the status dots.

### step E1: entry animations
- `files`: `gui/src/style.css`
- `edit`: insert before the global `@media (prefers-reduced-motion: reduce)` block that contains `*::before`:
```css
/* macOS entry motion. Menus and popovers only fade: their code measures them to place them. */
.mac .modal-backdrop {
  animation: mac-fade 160ms ease-out;
}

.mac .modal {
  animation: mac-grow 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.mac .menu,
.mac .popover-layer {
  animation: mac-fade 100ms ease-out;
}

/* On the panel, not on the cards: each board change rebuilds the cards. */
.mac #kanban-view {
  animation: mac-fade 140ms ease-out;
}

@keyframes mac-fade {
  from {
    opacity: 0;
  }
}

@keyframes mac-grow {
  from {
    scale: 0.97;
  }
}

```
- `lines`: 34
- `exec`: mechanical. Exact text. Check the id of the kanban panel in `index.html` first.
- `verify`: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run build && grep -c "mac-grow" dist/assets/*.css` -> 1 or more

**Manual test E:** open Settings, a context menu, the agent list and the kanban board: each appears softly, with no jump and no flicker while agents change status. Turn on Reduce Motion in System Settings: they appear at once.

---

# PART F: a visible sidebar button

Added 2026-12-25 on the user's request. The toggle exists (`view.toggleSidebar`, Cmd+B, Ctrl+Shift+B on Windows), but no control shows it. Own commit: `feat: add a sidebar toggle button to the tab strip`. Both platforms.

### step F1: the button
- `files`: `gui/index.html`, `gui/src/appDom.ts`, `gui/src/appSidebarResize.ts`, `gui/src/appMenuBar.ts`, `gui/src/style.css` only if `.kanban-btn` cannot be reused, one unit test
- `edit`: add `<button type="button" id="sidebar-toggle-btn" class="kanban-btn" aria-label="Toggle Sidebar" aria-pressed="true">` as the FIRST child of `#tab-strip`, so it stays on screen when the sidebar is hidden. Use an inline 16x16 SVG in the style of the kanban icon: a rounded rectangle with a vertical line at one third.
- The click calls the existing `menuBarContext.onToggleSidebar()`. Add no second toggle and no new setting. After a click, typing goes to the terminal, as after the shortcut.
- `applySidebarVisibility` is the one place that sets `aria-pressed` (true = sidebar visible), so the button, the menu, the shortcut and Source Control stay in step.
- The `title` is "Toggle Sidebar" plus the shortcut from `shortcutDisplay("view.toggleSidebar")`.
- No width animation: each frame would resize the terminal grid and every program in it.
- `exec`: judgment.
- `verify`: `npx tsc --noEmit && npx vitest run` -> 0 failed. The test covers `aria-pressed` for both states and that a click runs the existing toggle.
- Wiki: one line in `llm_wiki/areas/workspace-ui.md`.

**Manual test F:** click the button: the sidebar hides and the terminal uses the full width. Click again: it returns at its old width. Cmd+B changes the button state too.

---

## smallest-change check
- A1: the unconditional focus call is the root cause; a guard in the diff view would leave the commit box case.
- A2, A4, C6, D7: these rules have no test today.
- A3: one function serves both triggers and removes the wrong takeover of a user's list.
- B1: three callers need the same three lines.
- B2: `hide()` alone breaks full screen, and the config key is the only switch for page suspension.
- B3: two match arms; no plugin and no state.
- B4: the old label is false on macOS after B3.
- C1: two table rows; menus, cheat sheet and native menu read them.
- C2: the board has no exported toggle, and the export on the centre is one word.
- C3: reuses `openModal`, `.modal-shortcut-row`, `.db-select` and `.btn`; only the rows are new.
- C4, C5: one context field per action; the handlers exist.
- D1: `card.tab` is never written, so ids must replace it.
- D2: no write path exists; it reuses `read_capped`, `confine` and the id rule.
- D3: without a session in the plan file, a closed draft can never be reopened.
- D4: extends `openCard` by one mode; `resume_claude` already exists.
- D5: the existing drag code gets a target column instead of a copy.
- D6: wiring only.
- A5, B5, C7, D8: `gui/CLAUDE.md` requires the wiki in the same commit.

## manual test list (live macOS app)

**A**
1. Open a diff and type in the commit box. Let an agent finish in another tab. The list opens and closes after 8 s; the diff and the typing stay.
2. Click the pin or a blank part of an auto-opened list, then press Esc. Typing goes to the terminal.
3. Open Settings or a menu and let an agent finish. Sound and count change; the dialog stays. Switch to another app and back with a card waiting: the list shows.

**B**
1. Press the red button. The window hides, and a Dock click shows it. Repeat with a Device Explorer window open, and with `open -a Cowbell`.
2. Close from full screen. No black Space stays.
3. Hide for more than 6 minutes, then let an agent finish. Sound, toast and Dock badge arrive. This also proves that `blur` fired on hide; I expect it but could not verify it from source.
4. Click the toast while hidden. Note whether the window shows. I do not know which event macOS sends.
5. Press ⌘W while hidden: the window shows and no tab closes. Press ⌘Q: `pgrep -fl Cowbell` prints nothing, and the next start restores size and position.

**C**
1. ⌘, then only Tab, arrows and Space through all controls. Repeat with System Settings > Keyboard > Keyboard navigation off. This Mac has it on, so the default case is untested, and the `tabIndex` remedy is from my knowledge of WebKit.
2. Restart: each changed option is kept. "Open herdr config…" opens `config.toml`.
3. ⇧⌘K and ⇧⌘S toggle once per press, from the terminal and from the menu.

**D** (use a scratch project)
1. Click Blocked, Done and draft cards with a live Claude, with a closed Claude, and with no session. No prompt is sent.
2. Drag Done to Finished. `git diff --no-index` against a copy of the plan file shows one changed line.
3. Give two cards in two workspaces the same title and block one Claude. Only its own card moves to Blocked.

## follow-ups outside this scope
- `src/ui/usagePopover.ts:254` has the same unconditional focus return and opens on hover, so hovering the usage item closes an open diff. One line fixes it, but nobody asked for it.
- `~/dotfiles/claude/skills/kanban/templates/AGENTS.md:43` lists the statuses without `finished`.
- On macOS 13 and older, alerts can stop some minutes after the window hides.

## open questions
None block the work.

## overall verify
```
cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run check && npm run build
```
Expected: exit 0; cargo fmt, clippy, cargo test, tsc and vitest pass with more than 1309 tests; `dist/` is rebuilt with a new timestamp.