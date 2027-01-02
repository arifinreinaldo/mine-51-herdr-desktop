# llm_wiki changelog

> One line per wiki update. Newest on top.

## 2027-01-02 — Find in Chat
- Cmd+F in a Chat searches the whole session. New command `transcript_search`, and `transcript_read` takes `around`. See [[chat]].

## 2027-01-01 — `install:mac` finds Cowbell from a Cowbell pane
- macOS `pgrep` skips the parents of the shell. The script uses `pgrep -a`, so it quits the app before it replaces the bundle.

## 2027-01-01 — The tab strip keeps its place
- The strip keeps its scroll place at a status change, and tabs glide to a new place. See [[workspace-ui]].

## 2027-01-01 — The model label does not hide
- A session with no reply shows "Model", and the menu still opens. `/clear` keeps the model in the label. See [[chat]].

## 2027-01-01 — Chat arrivals move
- New rows fade in, a queued message and the question card rise in, and the loading state waits 200 ms. See [[chat]].

## 2027-01-01 — Kanban badge and loading note
- The Blocked badge grows in, and "Loading…" waits 200 ms. See [[kanban]].

## 2027-01-01 — Pressed states
- Chat buttons, tabs, strip buttons and sidebar rows show a press at once. See [[workspace-ui]].

## 2026-12-31 — Model and effort changes are cards
- The chip is now an animated card (`ui/switchCard.ts`). See [[chat]].

## 2026-12-31 — Model and effort changes are chips
- `/model` and `/effort` show as one animated chip. See [[chat]].

## 2026-12-31 — Chat covers more of the terminal

- Options in named sessions, Dismiss, a queue that stops after an API error, and short notices. See [[chat]].

## 2026-12-31 — less Chat memory

- A hidden Chat keeps the newest 200 lines. A scroll does not load a thumbnail again. See [[chat]].

## 2026-12-30 — `/resume` in Chat

- `/resume` from Chat shows the earlier sessions in Chat, and a row switches Claude. See [[chat]].

## 2026-12-30 — answers in Chat, and a calmer kanban board

- Chat shows the options of Claude as buttons, only when the screen shows the same request. See [[chat]].
- A kanban card moves to its new column with a short motion. Only live work has colour. See [[kanban]].
- Chat shows a card for a commit and a push of Claude. See [[chat]].

## 2026-12-30 — Chat is easier to read

- The text column has a limit of 1020 px. Answers have larger text and more space between points. "Reply" and "Copy" sit above the message. The header shows the name of the tab. See [[chat]].

## 2026-12-30 — the file viewer formats Markdown

- A Markdown file opens as a formatted page, with a switch to its source. See [[files]].

## 2026-12-29 — "/context" and an unknown command show in Chat

- Chat shows the report of `/context` and "Unknown command". The scan for skills has one limit for all folders. See [[chat]].

## 2026-12-29 — "/" menu in Chat

- "/" in the message box lists commands and skills. A command that opens a screen shows the terminal, and Chat comes back. New command `chat_slash_commands` and op `claude_screen`. See [[chat]].

## 2026-12-29 — the model label shows

- Fixed: `slim` in `transcript.rs` removed `effort` and `message.model`, so the label next to Send never showed in the app. See [[chat]].

## 2026-12-29 — live line in Chat

- A line above the message box shows that Claude works: a moving mark, the step and the time. It replaces the text "Claude is working". New file `src/chat/live.ts`, which also hides secrets in the step. See [[chat]].

## 2026-12-29 — quiet rows in the sidebar

- The workspace rows match the chat: rounded fill, neutral selection, one line for the branch, no left bar for a blocked row. The header says "Workspaces" and has no chevron. See [[workspace-ui]].

## 2026-12-29 — new look, reply, edit and stop in Chat

- The message box has a new design with file tiles, an add button, a drop state and a line that tells the state. Messages have heads, day lines and a tool bar with "Reply" and "Copy". New command: `pick_files`.
- Fixed: the queue did not send while only a background agent ran. New op: `claude_ready` of `herdr_cli`. Enter goes straight to Claude when Claude can take it.
- The user can edit a queued message, start a stopped queue with "Continue", and stop Claude with Ctrl+C or a button. New op: `stop_claude`.
- A stop never clears a draft that the user typed in the terminal. The queue goes on after a stop while a background agent runs (`free`). A stop and a suspend or a rename exclude each other (`claimPane`).
- Chat opens by default in a pane with Claude (`openByDefault`).
- The tab bar has no Chat button. The switch, the View menu and the shortcut open Chat.
- The message box shows the model and the effort, and a menu changes them. New op: `set_claude`. New files: `src/chat/model.ts`, `src/ui/modelMenu.ts`. The "Open Terminal" icon is gone from the message box.
- New file: `src/chat/reply.ts`. Pages: `areas/chat.md`, `areas/agent-suspend.md`.

## 2026-12-29 — pasted images and file links in Chat

- The message box takes a pasted image. Dropped files and pasted images show as chips with the file name. Sent messages show a file mention as a link that shows the file in its folder. The queue shows names too.
- New commands: `chat_save_pasted_image`, `chat_reveal_file`. New file: `src/chat/mentions.ts`. New platform items: `create_private_dir`, `create_private_file`. Page: `areas/chat.md`.

## 2026-12-29 — readable turns, requests and a queue in Chat

- A blocked Claude shows its request in Chat: the full command, the edit, the question or the plan. The answer still goes in the terminal.
- A line above the message box tells the files edited, the failures not fixed and the start of the answer. Steps are tight, diffs start closed, and rows show the real command. New states: "Waiting" and "You refused".
- Messages that the user sends while Claude works wait in a queue of Cowbell. The user can remove one or send it now. A failed send or another Claude in the pane stops the queue. New files: `src/chat/queue.ts`, `src/chat/turn.ts`.
- An enlarged image zooms. New file: `src/ui/zoomImage.ts`. Page: `areas/chat.md`.

## 2026-12-29 — message box in Chat

- Chat has a message box that sends to Claude and takes dropped files. New op: `send_claude` of `herdr_cli`. It refuses if the terminal prompt has a draft. Page: `areas/chat.md`.
- The messages use the full width of the pane. The terminal of a Claude pane has the `Chat | Terminal` switch too.
- Images are small thumbnails with `Open`. An image that the user mentions with `@` shows in the message.
- Fixed: a curly quote from macOS broke a file mention in the message box.
- Fixed: Enter on a sidebar row also reached the terminal. Esc in a rename box saved the name in Chromium.

## 2026-12-29 — collapsing sidebar

- The sidebar collapses to a 56 px strip of icons with unique codes, and does not hide. Hover or focus shows the name, the status and the branch. The toggle moved from the tab strip to the sidebar header. This replaces the 52 px rail and the color bar. The New Workspace button in the header is gone, because the footer has one. Page: `areas/workspace-ui.md`.

## 2026-12-29 — narrow windows

- The window can be 480 px wide. The sidebar becomes a 52 px rail under 840 px and hides under 600 px. The toggle then opens it as a drawer. The status bar, menus and popovers fit. Chat shows an enlarged image beside the messages from 1500 px. Pages: `areas/workspace-ui.md`, `areas/chat.md`.

## 2026-12-29 — Chat view

- A button, `View ▸ Chat` and Cmd+Shift+L show the session of a Claude pane as messages, read-only. New commands: `transcript_read`, `transcript_image`, `chat_image_file`. `appState.chatPanes` keeps input away from the terminal below. Page: `areas/chat.md`.

## 2026-12-29 — the first window size reaches herdr

- A `resize` during the handshake failed, and herdr kept the hello size. Cowbell now sends a changed size again after the connect. The log shows the hello size and each size from the page. Page: `protocol.md`.

## 2026-12-25 — macOS window close hides the window

- The red button hides the app, or only `main` while a tool window is open. The Dock icon shows it again, and the alerts go on. A hidden page counts as unfocused. Page: `areas/macos-port.md`.

## 2026-12-25 — kanban cards open their Claude

- Draft, Blocked and Done cards open their Claude without a prompt. A waiting Claude moves its card to Blocked, found by session or tab name. Done to Finished writes `status: finished` (new command `kanban_finish`). Page: `areas/kanban.md`.

## 2026-12-25 — sidebar button and full width

- A button in the tab strip shows and hides the sidebar. `#editor` has an explicit grid column: before, a hidden sidebar left the terminal 0 px wide. Page: `areas/workspace-ui.md`.

## 2026-12-25 — macOS entry motion

- Dialogs fade and grow in. Menus, popovers and the kanban board fade in. macOS only. File: `src/style.css`.

## 2026-12-25 — Settings dialog

- `Settings…` opens a dialog with the Cowbell options. Four checked menu items moved there. New shortcuts open the kanban board and the Sessions centre. Pages: `settings.md`, `areas/keyboard.md`.

## 2026-12-24 — alerts do not interrupt

- The auto-opened agent list does not replace a dialog and does not take the focus. Each alert opens the list once. An alert that no list showed opens it on a later window focus. Page: `areas/workspace-ui.md`.

## 2026-12-24 — steady usage figures, no forecast

- `merge_limits` stops old or empty limits of another session. The status item shows the weekly figure. One warning at 85%. The 5-hour forecast is gone. The popover has limit tiles and one cost strip. Page: `areas/usage-statusline.md`.

## 2026-12-23 — plan a kanban card

- A click on a Todo card opens a tab with Claude and sends the card. New op `plan_card` of `herdr_cli`, new file `src/kanbanPlan.ts`. Pages: `areas/kanban.md`, `code_map.md`.
- A Todo card with a written plan shows in Planned. A drag from Planned to Doing makes Claude do the plan (op `run_card`). A click on a Doing card shows its Claude or resumes it. Page: `areas/kanban.md`.

## 2026-12-22 — read-only kanban board

- A button left of the tab strip opens the board of the workspace (`kanban/kanban.md` and `kanban/plans/`). New command `kanban_read`. Pages: `areas/kanban.md`, `map.md`, `code_map.md`.

## 2026-12-16 — Claude mark in the sidebar

- A workspace row shows a Claude mark after its name when a tab of the workspace has a running Claude. See `areas/workspace-ui.md`.

## 2026-12-15 — Sessions Close clears the pane

- After `/exit` on the last pane, `herdr_cli` waits up to 10 s for Claude to leave, then types `clear` in the shell. See `areas/agent-suspend.md`.

## 2026-12-14 - usage history: limits answer and cost by project
- New command `usage_history` (`src-tauri/src/usage_history.rs`) reads the Claude transcripts and keeps hourly token totals in `usage-history.json`. Page: `areas/usage-statusline.md`.
- The usage popover moved to `src/ui/usagePopover.ts`. It shows the limit answer and the cost by project for 1, 7 or 30 days. The context, cost, lines and `Today` rows left it. Page: `areas/usage-statusline.md`.
- `fiveHourFullAt` replaces the burn-rate ETA. It uses the last 60 min up to now, and the weekly window has no forecast. `USAGE_SAMPLE_LIMIT` is 3600. Page: `areas/usage-statusline.md`.
- A click on the usage item pins the popover. With no data, it opens the popover with `Set up usage tap`. Page: `areas/usage-statusline.md`.
- New paths `src/usageHistory.ts`, `src/ui/usagePopover.ts` and `src-tauri/src/usage_history.rs`. Page: `code_map.md`.

## 2026-12-09 - blocked alerts, persistent cards, reserved status colour
- `.ws-chip` is a 3 px by 14 px bar (`src/style.css:426`). No status glyph is a bar. Page: `areas/workspace-ui.md`.
- `DEFAULT_WORKSPACE_PALETTE` has 7 entries. Blue, lime and indigo left it. `WORKSPACE_PALETTE_SIZE` derives from it, and a saved index past the end counts as unassigned. Page: `areas/workspace-ui.md`.
- The status bar lists `blocked` first. The `blocked` item has the class `is-warning` and white text. Page: `areas/workspace-ui.md`.
- Highlight cards have no timeout. `isHighlightCardStale` and `pruneHighlightCards` remove a card when its pane is gone, its status changed or its tab is in front. A dismiss button removes one card. The label shows the real age from `firedAt`. Page: `areas/workspace-ui.md`.
- New setting `blockedAlerts` (Rust `blocked_alerts`), on by default. `View ▸ Alert When an Agent Needs You` toggles it. Pages: `settings.md`, `areas/workspace-ui.md`.
- `notify_agent_done` takes `needs_you`. `toast_text` writes the `■` title and `needs you` body. A `blocked` toast has its own limiter `needs_you_toast_limiter`. Page: `areas/workspace-ui.md`.
- `DoneTransitionDetector.diff` also fires for `blocked`. `shouldAlert` gates it. A `blocked` card shows `NEEDS YOU`, sorts first and has a blocked tint. Page: `areas/workspace-ui.md`.
- `Ctrl+Shift+J` calls `nextAttentionTarget`: `blocked` agents, then unseen `done` agents, each oldest first. Page: `areas/workspace-ui.md`.

## 2026-12-03 - tab rename sync is opt-in and re-checks Claude
- New setting `syncTabNameToClaude` (Rust `sync_tab_name_to_claude`), off by default. `View ▸ Sync Tab Name to the Claude App` toggles it. When it is off, `renameTab` renames the tab and types nothing. The live check of the draft clear has not run. Pages: `areas/agent-suspend.md`, `settings.md`.
- `rename_calls` (`src-tauri/src/agent_suspend.rs`) gives the rename key calls in run order. `cli_args` now gives one argv list per CLI call, and `herdr_cli` stops at the first failure. Page: `areas/agent-suspend.md`.
- Before the clear keys, `herdr_cli` runs `herdr agent list`. `rename_block_reason` requires an idle or done Claude in the pane, else the op fails with `agent_not_ready` and sends no key. Page: `areas/agent-suspend.md`.
- A rename while a suspend, resume or other rename of the pane runs now shows an info notice instead of nothing. Page: `areas/agent-suspend.md`.

## 2026-12-03 - Sessions centre names rows by tab
- `sessionRows` titles a row with `sessionTabName` (`src/agentSuspend.ts`): the tab name if renamed, else `workspace - index`. The task title moves to the meta line. Page: `areas/agent-suspend.md`.

## 2026-12-02 - tab rename sync to the Claude app
- A tab rename committed in Cowbell calls `renameTab` (`src/appAgentSuspend.ts`). After `tab.rename`, it types `/rename <name>` into the one idle Claude of the tab. The Claude app thread then gets the same name. Two or more Claudes, or a busy Claude, show a notice and get no keys. Pages: `areas/agent-suspend.md`, `areas/workspace-ui.md`, `areas/keyboard.md`, `map.md`, `code_map.md`.
- New `herdr_cli` op `rename_claude` (`src-tauri/src/agent_suspend.rs`): `rename_arg` checks the name, `herdr agent send-keys` empties a draft, and `herdr agent prompt` types the command. The live smoke test has not run.

## 2026-12-01 - suspend, resume and the Sessions centre
- `settings.suspendedAgents` now persists: `suspended_agents` in `settings.rs` keeps each record untyped. `lib.rs` registers the `herdr_cli` and `agent_private_bytes` commands from `agent_suspend.rs`. Pages: `areas/agent-suspend.md`, `settings.md`.
- The per-OS `process_tree_private_bytes` moved to `crate::platform` (`platform_win32.rs`, `platform_macos.rs`). The macOS version returns `None`. Page: `areas/macos-port.md`.
- The `Sessions` button in the status bar (`src/appSessions.ts`, `src/ui/sessionsPopover.ts`) is the only entry point for Suspend, Resume and Close. No shortcut or menu item exists. Pages: `areas/agent-suspend.md`, `map.md`, `code_map.md`.
- Suspend now focuses the workspace, the tab and the pane before it sends `/exit`. herdr drops key presses for a pane that the GUI client does not view. Page: `areas/agent-suspend.md`.
- Review fixes: a resume does not take the focus when the user moved it. A stopped suspend shows a notice about `/exit` in the prompt. `agent_start_failed` adds a folder hint. A Rust test pins the `suspendedAgents` key. Page: `areas/agent-suspend.md`.
- A click on a Sessions centre row outside its buttons focuses the workspace, the tab and the pane, and closes the centre (`onFocusRow`). Enter or Space on a focused row does the same. Page: `areas/agent-suspend.md`.

## 2026-11-29 - agent done sound
- `handleDoneTransitions` and `handleSemanticNotification` (`src/appDoneNotifications.ts`) call `playCowbell` (`src/notifications/cowbellSound.ts`). The sound plays for an unseen done, focused or not. `MIN_GAP_MS` (1.5 s) drops repeats.

## 2026-11-24 - drop stale flutter marker
- Removed the `flutter.rs:359` marker row from `shortcut-markers.md` and the link in `areas/flutter-android.md`. Commit d3afbbda made module detection generic, so the marker is gone.

## 2026-11-24 - platform edge 6/6: mirror tracker
- The Windows mirror tracker (`run`, `resize`, `apply`, `build_window`, `find_scrcpy_window`) moved to `mirror_tools_win32.rs`. `mirror_tools.rs` re-exports `run`. Page: `areas/flutter-android.md`.

## 2026-11-24 - platform edge 5/6: process facts
- Spawn flags, `apply_no_window`, `detach_server`, the herdr exe name and folders, the install and Gemini commands and `kill_process_tree` live in `crate::platform`. `engine.rs` re-exports `apply_no_window`. Pages: `protocol.md`, `areas/flutter-android.md`.

## 2026-11-24 - platform edge 4/6: paths and gates
- `config_base`, `app_data_base`, `log_dir`, the prevent-default plugin, the local socket name and both path gates live in `crate::platform`. `settings.rs` and `lib.rs` keep the temp-dir fallback. Pages: `settings.md`, `protocol.md`, `areas/macos-port.md`.

## 2026-11-24 - platform edge 3/6: platform module
- New `crate::platform` (`platform_win32.rs`, `platform_macos.rs`, mounted in `lib.rs`). Both files declare the same `pub` signatures. The tap script, its file name and `tap_command` live there. Pages: `conventions.md`, `code_map.md`, `areas/usage-statusline.md`, `areas/macos-port.md`.

## 2026-11-24 - platform edge 2/6: browser args
- `main_browser_args` and its callers in `android_db.rs` and `device_explorer.rs` have no `#[cfg(windows)]` now. Tauri 2.11.6 accepts `additional_browser_args` on every OS and applies it only on Windows.

## 2026-11-24 - platform edge 1/6: link modifier
- `isLinkModifier` moved from `src/links.ts` to `src/shortcuts.ts`, the TS platform edge. `links.ts` no longer imports `IS_MAC`. Pages: `areas/macos-port.md`, `shortcut-markers.md`.

## 2026-11-23 - Option+Arrow on macOS
- Option+Left/Right switch tabs and Option+Up/Down switch workspaces on macOS, as on Windows. Option+Arrow no longer sends the shell word-jump. Page: `areas/keyboard.md`.

## 2026-11-23 - usage reconcile fixes
- Fixed the shared-command test (it no longer inherits `HERDR_PANE_ID`). `parse_session_json` now rejects a non-object `/session`. Burn samples append only when `pct` changes. The burn ETA is `null` when it is past or the data is stale. Page: `areas/usage-statusline.md`.
- Dropped branch B's flat v2 schema and its "Last session" block. The per-session file keeps one contract.

## 2026-11-23 - usage reconcile
- Merged `perf/gui-optimize` into the per-session usage work. The per-session file contract is `{captured_at, pane_id, session}` (tap `herdr-usage-tap v3`). From the other branch: `5h no data`, stale dim, burn-rate ETA, `Today` cost row (sums `cost.usd` by `captured_at`) and the `scriptOutdated` wizard flag. Page: `areas/usage-statusline.md`.

## 2026-11-20 - Alt+arrow tab and workspace shortcuts
- Alt+Left/Right switch tabs and Alt+Up/Down switch workspaces on Windows (`altCombos` in `src/shortcuts.ts`, arrows added to `ALLOWED_ALT_ONLY_CODES`). `routeKeydown` claims them only while the terminal has focus. Tests: `shortcuts.test.ts`, `keyboard/routing.test.ts`. Page: `areas/keyboard.md`.

## 2026-11-11 - cursor stays visible while it moves
- `TerminalRenderer.setGrid` restarts the blink in its "on" phase when the cursor moves (`restartCursorBlink`, `src/render/renderer.ts`). Before, a Right arrow in a Claude Code prompt could land in the "off" phase and hide the caret for up to 530 ms. Page: `areas/render-themes.md`.

## 2026-11-09 - native Android modules not named app
- `flutter.rs` `has_module_manifest`: `match_android_dir` accepts any module folder with `src/main/AndroidManifest.xml`, not only `app`. A Compose Multiplatform project with `androidApp` now gets the Android toolbar. Test `an_android_module_not_named_app_also_matches`.

## 2026-11-08 - web-page consent for Ctrl+click
- `open_local_path` (`commands.rs`) takes `confirmed: Option<bool>`. A real `.html` or `.htm` file fails the allowlist, so `needs_consent` returns the `needs_consent` error code with the file name. It opens only when `confirmed` is true. Other blocked types still return `unsafe_path`.
- `is_safe_local_file` and `needs_consent` share `local_file_ok`. The drive-letter, stream and symlink checks apply to both. Constants `ALLOWED` and `CONSENT` hold the extensions. Windows test `web_pages_ask_for_consent_and_other_types_never_do`.
- `links.ts` `openLocalPath(path, confirmed)` opens `openConsentDialog` (`ui/consentDialog.ts`) on `needs_consent`. Cancel has focus. Open calls again with `confirmed` true. Test: `openLocalPath.test.ts`.
- Source: re-applied by hand from `stash@{0}` (feat/git-source-control). The rest of that stash is not applied.

## 2026-11-08 - UI/UX critique fixes
- Auto-opened Done popover no longer claims Esc from the terminal: new `OpenAgentPopoverOptions.autoOpened` (fed from `appState.agentPopoverAutoOpened` in `appStatusBar.ts`); `statusbar.ts` skips outside Esc and sets `escapableFromOutside` false for it.
- `style.css`: white text on warning amber, `--errorForeground` for danger text, explicit `background` on `.btn--primary:hover` and `.btn--danger:hover`, 2px foreground focus ring on `.ws.is-selected` and `.tab.active`.
- Keyboard and aria: `tabs.ts` `aria-selected` and Left/Right focus moves; `sidebar.ts` Delete key and "Close Workspace…" context item open the existing close confirm; `runToolbar.ts` keeps `aria-label` in step with `title`.
- Theme: the herdr palette `orange` in `themes/herdr.ts` is now `#f0883e`. The blocked colour no longer equals the peach active-tab fill. `style.css` gives the rename input on the active tab a foreground border. `contrast.test.ts` checks blocked against `tab.activeBackground` at 1.3:1 or more.
- Modal: `modal.ts` `trapTab` wraps Tab and Shift+Tab at the first and last control. `.modal` has `tabIndex = -1` and takes focus after `openOverlay`. Ctrl, Alt and Meta Tab pass through. Test: `modal.test.ts`.
- Menu ARIA: `menu.ts` sets `menuitemcheckbox` with `aria-checked`, `aria-disabled` and `aria-haspopup`. `menus.ts` `wireMenuBar` sets title roles and `aria-expanded`. `#menubar` has `role="menubar"`. Left and Right move focus between titles.
- Run shortcuts: `run.play`, `run.hotReload` and `run.hotRestart` in `shortcuts.ts`. `appMenuBar.ts` calls `triggerRunAction` in `appFlutterRun.ts`, which calls `RunToolbar.trigger`. Tooltips show the key. Test: `runToolbar.test.ts`.

## 2026-11-06 - per-session Claude usage
- Taps (`herdr-usage.ps1`, `herdr-usage.sh`) also write `~/.claude/herdr-usage/<session_id>.json`, before the legacy file. `usage.rs`: `default_sessions_dir`, `parse_session_json`, `read_sessions` (24 h ignore, 7 d prune by mtime). `lib.rs` `run_usage_poll_loop` adds `sessions` to the `usage` event.
- `usage.ts`: `sessionForPane` (pane, unique cwd, latest) and the session formatters. `statusbar.ts`: `ctx NN%` for kinds `pane` and `cwd`; popover `ACCOUNT` block (5-hour, Weekly) plus a session block, each with `as of Nm ago`. `appStatusBar.ts` feeds the focused pane's session.
- `stepUsage.ts`: new `Update tap` button (the tap has no version marker). P3 (prompt cache, pr) deferred.
- `areas/usage-statusline.md` rewritten with fresh line refs; `code_map.md` rows still correct. Tests: `scripts/test-statusline.ps1`, `usagePopover.test.ts`, `statusbar.test.ts`.

## 2026-11-05 - usage phase 2
- The tap writes per-session files `~/.claude/herdr-usage/<session_id>.json` (whitelist: model, cost, lines, context). `usage.rs` adds `sessions` to the `usage` event. The popover shows `Last session` and `Today` cost. Tap scripts carry `herdr-usage-tap v2`; `statusline_status` returns `scriptOutdated` and the wizard offers `Update script`. `areas/usage-statusline.md` updated. Tests: `usage.rs`, `statusline.rs` sh test, `tests/unit/usagePopover.test.ts`, `tests/unit/ui/statusbar.test.ts`.

## 2026-11-05 - usage phase 1
- The status bar shows `5h no data` when the limits are missing. Before, it drew a false 0% meter. It dims and shows `as of N m ago` after 15 minutes without a fresh sample (`isUsageStale`). The popover shows a burn-rate ETA from in-memory samples (`addUsageSample`, `formatBurnEta`). `areas/usage-statusline.md` updated; the stale `lib.rs:264` reference is now `:291`. Tests in `tests/unit/usage.test.ts` and `tests/unit/ui/statusbar.test.ts`.

## 2026-11-05 - Cowbell 0.2.0
- Version moves from 0.1.0 to 0.2.0 in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `Cargo.lock`. The release adds gui CI, flutter and adb fallbacks on macOS, incremental Find File ranking and one shared snapshot listener.

## 2026-11-01 - snapshot bus and per-region render skip
- New `src/snapshotBus.ts` (`subscribeSnapshot`, `publishSnapshot`). `appEvents.ts` holds the one `snapshot` listener; four modules subscribe. `renderTabsNow` and `renderSidebarNow` skip when their JSON key is unchanged; `main.ts` render-guard release passes `force=true`. `areas/workspace-ui.md` updated; test `tests/unit/snapshotBus.test.ts`.

## 2026-11-01 - incremental Find File ranking
- `fuzzy.ts`: new `makeRanker`; `rankPaths` shares `byRank`. `quickOpen.ts`: 30 ms rank debounce, flush on Enter and arrows. Marker moved to `fuzzy.ts:75`. `areas/files.md` and `shortcut-markers.md` updated.

## 2026-11-01 - flutter and adb fallbacks on macOS
- `flutter.rs`: `resolve_adb` adds the Homebrew folders after the default SDK; `resolve_flutter` adds `flutter_extra_dirs` after `PATH`. New seams `resolve_adb_in`, `resolve_flutter_in`. `areas/flutter-android.md` updated.

## 2026-11-01 - gui CI workflow
- `build-test.md`: new CI section for `.github/workflows/gui.yml`; notes the fmt and clippy baseline failures.

## 2026-11-01 - merge git-source-control into gui-phase1; mac open-path gate
- Merged `feat/git-source-control` (open-path gate, install status, device explorer, smart search) into `feat/gui-phase1`, which holds the macOS work. No conflicts.
- `is_safe_local_file` (`commands.rs`): the `C:\` drive-letter rule is now `#[cfg(windows)]`. On unix the gate needs an absolute path; the extension allowlist and the symlink check still apply. New test `local_file_gate_unix`.
- Mirror tools strip on macOS: new `mirror_tools_macos.rs` docks the strip beside scrcpy via `CGWindowListCopyWindowInfo` (owner pid + layer 0; title only when visible), in points with scale 1.0; the work area is divided by the monitor's own scale. No Screen Recording or Accessibility prompt. Spec: `docs/mirror-tools-macos-spec.md`. Windows code unchanged. Record stays Windows only.
- `android.rs`: `find_tool` takes several dirs; `resolve_scrcpy` also checks `/opt/homebrew/bin` and `/usr/local/bin` on macOS (`resolve_scrcpy_in` is the test seam).
- `POSIX_PATH` also matches after a backtick, `=` and `<`; a backtick ends the path. Gate test: a `.txt` symlink to a `.sh` is rejected.
- `areas/macos-port.md`, `areas/flutter-android.md`, `code_map.md`, `docs/mirror-toolbar-spec.md` updated.
- `links.ts`, `appTerminalMouse.ts`: Cmd+click and Cmd+hover on macOS (`isLinkModifier`); `pathAtColumn` and `pathAtWrappedRows` also match absolute `/` paths (`POSIX_PATH`). Restored from a stash that the merge had left behind. Added the `install:mac` script to `package.json`.
- `code_map.md`: the terminal-links row now says `C:\...` or `/...` file paths.

## 2026-10-30 - device explorer: tree, app data, device root, drop
- `areas/device-explorer.md`: rewritten for the tree with three roots; new commands `android_debuggable_apps`, `android_push_dropped`; new Limits (two path rules, `permission_denied`, app-data pull, `not_pullable`, drop); fresh line refs.
- `map.md` and `code_map.md`: new route text; added `capabilities/device-explorer.json`.
- `shortcut-markers.md`: added `APP_PULL_MAX_ITEMS` (`device_explorer.rs:27`); `TRANSFER_TIMEOUT` is now `:23`, `MAX_ENTRIES` `:25`; 24 markers.
- `areas/sqlite-inspector.md`: `lib.rs:184` to `:186`; noted that the device explorer shares `pull_file`.
- `areas/usage-statusline.md`: `lib.rs` refs +2 (`:264`, `:279`, `:275`).
- `doc-mismatches.md`: `docs/device-explorer-spec.md` is read-only; phases 2 and 3 superseded it.

## 2026-10-29 - device explorer: upload, sync, delete
- `areas/device-explorer.md`: new commands `android_push_paths`, `android_delete_path`; refreshed its line refs and the Limits.
- Renamed marker `PULL_TIMEOUT` to `TRANSFER_TIMEOUT` (`device_explorer.rs:22`); `MAX_ENTRIES` is now `:24`.
- Moved `lib.rs` refs by +3 in `sqlite-inspector.md` and `usage-statusline.md`.

## 2026-10-29 - smart Find File
- `fuzzy.ts`: a multi-word query ("rad page") matches the file name word by word, and a word can match a folder name. One word must hit the name.
- Added the command `fs_grep` (`git grep`, git roots only, 3+ characters). `quickOpen.ts` lists the hits under "In files", and `onOpenAt` opens the file at the line.
- Moved line refs in `areas/files.md` and the `fuzzy.ts` marker row (`:42` to `:72`).

## 2026-10-29 - device explorer
- Added the room `areas/device-explorer.md` for the Explorer button, `device_explorer.rs` and `device-explorer.html`.
- Added rows to map, code_map and shortcut-markers (`PULL_TIMEOUT`, `MAX_ENTRIES`; 23 markers). Added the room to index.
- Moved line refs: `lib.rs` (+1 after `mod device_explorer`), `android_db.rs` (+3 after line 331, rustfmt), `vite.config.ts` (now 13-24), `createRunToolbar`, `wireFlutterRun`, `mirror-install` listener, `flutterApi.ts` db wrappers.
- Fixed `lib.rs:3-26` to `4-31` (module list) and the `cfg(windows)` range to `19-24`. Both were stale before this change.

## 2026-10-28 - APK installs only on the scrcpy window
- Removed the APK install from the Cowbell window (`android_install_apk`, `installApks`, `splitApks`). A dropped file is pasted like any file.
- The strip now reads the install status from the stdout and stderr log of scrcpy (`follow_scrcpy_log`). Updated flutter-android, doc-mismatches, shortcut-markers (21 markers), map.

## 2026-10-27 - file-path links
- Added the Ctrl+click file-path link to `code_map` and one `shortcut-markers` row (19 markers).

## 2026-10-24 - wiki scaffolded and seeded
- Created map, index, code_map, architecture, conventions, protocol, doc-mismatches, shortcut-markers, build-test, settings and the feature rooms in `areas/`.
