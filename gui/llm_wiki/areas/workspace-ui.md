# Sidebar, tabs, workspaces, window chrome

## Purpose
herdr owns workspaces, tabs and panes. The GUI shows them and sends actions.

## Key files
- `src/ui/sidebar.ts` - `renderSidebar`, `sidebarAttention`. `src/appSidebarPanel.ts` - `renderSidebarNow`.
- `src/ui/tabs.ts` - `renderTabStrip` (line 213), inline rename (lines 85, 135). `src/appTabStrip.ts` - `renderTabsNow` (line 77), `wireTabStripControls` (line 207).
- `src/appWorkspaceFlows.ts` - `newWorkspaceFlow` (line 15), `importThemeFlow` (line 53).
- `src/workspace/` - pure helpers: `tabMove.ts`, `tabMru.ts`, `dedupe.ts`, `colors.ts`, `focusByIndex.ts`.
- `src/ui/menus.ts` - menu bar items (`wireMenuBar`, line 334). `src/appMenuBar.ts` - `menuBarContext` (line 88).
- `src/ui/titlebar.ts` - window buttons (`wireTitlebarControls`, line 8).
- `src-tauri/src/window_chrome.rs` - `window_minimize` (line 22), `window_toggle_maximize` (line 30), `window_close` (line 48), `open_settings` (line 81).
- `src/appState.ts` - `appState` (line 20), `optimisticTabOrder` (line 28).
- `src/notifications/` - done detector, bell flash, seen-done tabs. `src-tauri/src/notify.rs` - `notify_agent_done` (line 122), `toast_text` (line 88).
- `src/appDoneNotifications.ts` - `pruneHighlightCards` (line 22), `handleDoneTransitions` (line 56).

## State
- herdr owns the order. The GUI shows `optimisticTabOrder` after a drop until the next snapshot clears it.
- `workspaceFolders` and `workspaceColors` live in settings ([[settings]]).

## Window chrome
- Windows uses a frameless window: `"decorations": false` (`src-tauri/tauri.conf.json:23`).
- macOS uses native decorations: `"decorations": true` and `titleBarStyle` Overlay (`src-tauri/tauri.macos.conf.json:12,15-16`).
- `main.ts` adds the CSS class `mac` on macOS (`src/main.ts:57`).

## Window width
The minimum window width is 480 px. `isSidebarNarrow` (`src/appSidebarResize.ts`) selects the sidebar form. `@media` rules at the end of `src/style.css` select the status bar and title bar forms.

| Window width | Sidebar | Toggle |
|---|---|---|
| under 840 px | 56 px strip | opens the drawer |
| 840 px and up | full width, or the strip | changes between them, and saves that |

- The sidebar never hides, because its toggle is in its own header. `settings.sidebarVisible: false` means the strip.
- `applySidebarVisibility` sets the class `sidebar-strip` on `#main`. The CSS uses that class, not a media query.
- The strip shows the icon of each workspace: its color, its code and its status. The open sidebar shows the same icon.
- `workspaceCodes` (`src/workspace/codes.ts`) makes the codes, unique in sidebar order. A drag or a rename can change a code.
- `wireSidebarTip` (`src/ui/sidebarTip.ts`) shows the name, the status and the branch beside a row of the strip. The label is in `#overlay-root`, because the sidebar clips its content. It removes the row `title` while it shows.
- A rename in the strip shows its box beside the icon (`position: fixed`).
- A change to the strip moves the focus out of the sidebar, to the open diff or else the terminal.
- A rebuild of the rows gives the focus back to the row of the same workspace. WebKit sends no `focusout` for a removed element.
- The drawer is the full sidebar over the editor: class `sidebar-open` on `#main`. It changes no setting and sends no `resize`.
- These close the drawer: the toggle, Esc, a press on the scrim (`#main::before`), a workspace pick, and a change to 840 px or more.
- A view that opens from the drawer also closes it: a diff, a file, kanban or Chat. One `focusin` listener on `#terminal-wrap` does that.
- While the drawer is open, focus on the terminal goes to a sidebar row, in a microtask. The views under the drawer react to the same focus event, and they run later.
- Under 840 px the status bar hides the 5 h meter and the 7 d figure. Under 600 px it also hides the status words and the context figure. The title bar hides the logo and the title.
- `fitLeft` (`src/ui/menu.ts`) moves a menu left until it fits the window.

## Sidebar rows
The look follows the chat (`docs/sidebar-polish-spec.md`). The rules are under `#sidebar-list` in `src/style.css`.

- A row is 44px with a 2px gap. `.ws::before` draws the fill, 44px high, so the fill does not go around an open file tree. The parts of the row are positioned, so they paint over it. `.ws` has no `isolation`: it can trap the rename box of the strip.
- `--ws-fill` holds the fill: normal, hover (5% of `--foreground`) or selected (12%). The status halo and the done mark use it.
- `#sidebar` repeats the chat mixes as `--ws-dim`, `--ws-blocked` and `--ws-done`.
- Keyboard focus is a 2px `--foreground` ring on `.ws::before`.
- The close button is hidden with `visibility`. While it shows, the text gets padding and the Claude mark has opacity 0, so its label stays.
- The drop caret has a -2px top margin. It sits in the gap and moves no row. `#sidebar-list` has 2px of top padding for the first position, and a `min-height` of two rows.
- `.ws-files` has negative margins that reach the edges of the sidebar. They depend on the row margin and padding.

## Edges
- `renderSidebarNow` sets `hasClaude` when a snapshot agent of the workspace has `agent === "claude"`, in any status. `renderSidebar` then draws the `.ws-claude` mark after the name. `claudeWorking` makes the mark orange while one of these agents has the status `working`. In all other states the mark is gray.
- A render guard defers tab and sidebar redraws during an inline rename or tab drag (`src/ui/renderGuard.ts:1-7`, `src/main.ts:140-141`). The release callbacks call `renderTabsNow(true)` and `renderSidebarNow(true)`.
- `renderTabsNow` and `renderSidebarNow` keep a JSON key of what they draw (rows, ages, seen-done dots; workspaces, agent lines, workspace colors, theme colors, `filesExpanded`) and return early when it is unchanged. `force=true` skips that check.
- One Tauri `snapshot` listener lives in `src/appEvents.ts`. It calls `publishSnapshot` (`src/snapshotBus.ts`); `appFiles`, `appSourceControl`, `appFlutterRun` and `appTabStrip` use `subscribeSnapshot`. A throwing subscriber is logged and does not stop the others.
- `#menubar` has `role="menubar"`. `wireMenuBar` sets the title roles and `aria-expanded`. Left and Right move focus between the titles.
- A committed tab rename (tab strip, F2, `Tab ▸ Rename Tab…`) calls `renameTab` (`src/appAgentSuspend.ts`). When the setting `Sync tab name to the Claude app` is on (default off), it types `/rename` into the Claude of the tab. See [[agent-suspend]].
- `DoneTransitionDetector.diff` (`src/notifications/doneDetector.ts:28`) fires when the status changes, the new status is `done` or `blocked`, and `state_change_seq` rises. `blocked` to `blocked` never fires.
- `shouldAlert` (line 146) decides if a transition alerts. A `done` alerts unless its tab is seen. A `blocked` alerts when `blockedAlerts` is on and its tab is not in front. The setting lives in [[settings]].
- A card stays until `isHighlightCardStale` (line 152) is true: the pane is gone, the agent left the status of the card, or its tab is in front. `pruneHighlightCards` runs on each snapshot and on window focus (`src/appEvents.ts:35,96`). The dismiss button calls `onDismissHighlight` (`src/ui/statusbar.ts:432`). No timer removes a card.
- `HighlightCardStack` (line 123) keeps one card per pane, `blocked` first, at most 3. The card label reads `NEEDS YOU` or `DONE`, with the age from `firedAt` (`src/ui/statusbar.ts:651`).
- `autoOpenAgentList` (`src/appDoneNotifications.ts`) opens the agent list once for each alert: for a new card, or on a later window focus. While another overlay is open, it does nothing and the alert waits. It does not change a list that the user opened or pinned.
- Its 8 s timer closes only the auto-opened list. A pinned list or a hovered card keeps it open.
- The list gives the focus back to the terminal only if it held the focus (`dispose` in `openAgentPopover`). Focus on the terminal closes an open diff.
- `notify_agent_done` takes `needs_you: Option<bool>` (JS key `needsYou`). `toast_text` writes `■ ws · tab` and `needs you` for `blocked`, else `✓ ws · tab` and `finished`. A `blocked` toast uses `needs_you_toast_limiter` (`src-tauri/src/commands.rs:77`), apart from `toast_limiter`. The `needsYou` toast skips `doneToastDedup`. `SemanticNotification` `NeedsAttention` stays ignored.
- The status bar lists `blocked` first (`COUNT_ORDER`, `src/ui/statusbar.ts:37`). The `blocked` item has the class `is-warning`, with white text (`src/style.css:939-946`). The blocked card has an own tint (`src/style.css:1461`).
- `DEFAULT_WORKSPACE_PALETTE` has 7 entries (`src/themes/tokens.ts:148`). `WORKSPACE_PALETTE_SIZE` derives from it (`src/workspace/colors.ts:13`). Dark Modern repeats the 7 values as `herdr.workspace.1..7`. A saved index past the end counts as unassigned.
- `Ctrl+Shift+J` (`agents.jumpToNextNeedingAttention`) calls `nextAttentionTarget` (`src/agents.ts:52`). It cycles `blocked` agents, then unseen `done` agents, each oldest first. The handler is `onJumpToNextNeedingAttention` (`src/appMenuBar.ts:144`).
- `#sidebar-toggle-btn` (sidebar header) runs `onToggleSidebar`. `applySidebarVisibility` (`src/appSidebarResize.ts`) sets its `aria-expanded` and its label, so the menu, the shortcut and Source Control keep it in step.
- A pressed tab, strip button or sidebar row changes its fill at once. The rules are at the end of `src/style.css`, below "Pressed states". The Chat buttons have rules there too.
- `renderTabStrip` keeps the scroll place of the strip. It scrolls the strip when another tab is active, or when the active tab has a new place. A tab with another place after a render glides there (`glideTabs`). A tab switch or a new wait time can also move tabs a little.
- Tests: `tests/unit/workspace/`, `tests/unit/notifications/`, `tests/unit/ui/`.
