# Suspend and resume a Claude pane

## Purpose
Suspend ends the Claude Code process in one pane and frees its memory. The pane, tab and workspace stay.
Claude and its MCP servers stop. Resume starts `claude --resume <id>` in the same pane. The conversation continues.
The user starts both actions from the Sessions centre, the `Sessions` button in the status bar. `Agents ▸ Claude Sessions` (`agents.sessions`) also opens it.
"Suspended" is GUI-local. herdr has no such status, and `AgentStatus` in `src/agents.ts` does not change.
When the setting `syncTabNameToClaude` is on, a tab rename in Cowbell also types `/rename <name>` into the one idle Claude of the tab. The setting is off by default. See "Tab rename sync".

## Key files
- `src/agentSuspend.ts` - the pure layer: gates, record type, `reconcileSuspended`, failure texts. It has no side effect.
- `src/appAgentSuspend.ts` - the flow: confirm, keys, timers, snapshot reconcile. `wireAgentSuspend` (line 224) subscribes to `snapshotBus`. `src/main.ts:151` calls it. `renameTab` (line 234) is the tab rename sync.
- `src-tauri/src/agent_suspend.rs` - Tauri commands `herdr_cli` (line 244) and `agent_private_bytes` (line 280).
- `src/appSessions.ts` - the orchestration of the Sessions centre. `wireSessionsCentre` (line 120) wires the button and the snapshot refresh. `src/main.ts:152` calls it.
- `src/ui/sessionsPopover.ts` - the view of the centre. `openSessionsPopover` (line 99) builds the popover.
- `sessionRows` (`src/agentSuspend.ts:211`) - the pure row list of the centre. The row `title` is the tab name from `sessionTabName` (a renamed tab keeps its name; a default tab reads `workspace - index`). The Claude task title is the meta line (`detail`). Limit: a tab renamed to digits only reads as a default tab.
- `crate::platform::process_tree_private_bytes` (`platform_win32.rs:183`, `platform_macos.rs:157`) - the private bytes of a process tree. `agent_private_bytes` calls it. The macOS version returns `None`.
- `src/settings.ts:31` and `src-tauri/src/settings.rs` - the stored field `suspendedAgents`. `src/settings.ts:33` - the stored field `syncTabNameToClaude`. See [[settings]].
- Tests: `tests/unit/agentSuspend.test.ts`, `tests/unit/appAgentSuspend.test.ts` (23 tests), `tests/unit/ui/sessionsPopover.test.ts`, `tests/unit/appSessions.test.ts`. Rust tests sit in `agent_suspend.rs` and `platform_win32.rs`.

## Why the Rust commands run the herdr CLI
- The GUI client socket cannot call `agent.list`, `agent.start` or `pane.process_info`. herdr rejects them for a client socket.
- `run_herdr` (`agent_suspend.rs:222`) runs the herdr binary instead. The binary path is found once and kept in `HERDR_PATH`.
- The webview sends a typed operation: `{op:"agent_list"}`, `{op:"resume_claude", pane_id, session_id}` or `{op:"rename_claude", pane_id, name}`. It never sends a command line.
- Chat uses four more ops. See [[chat]].
  - `{op:"claude_screen", pane_id}` only reads. It gives `screen`, `prompt` or `turn`.
  - `{op:"send_claude", pane_id, text}` sends a message into an empty prompt.
  - `{op:"claude_ready", pane_id}` only reads. It gives `ready`, `free` or `busy` from the rules of `herdr agent explain`.
  - `{op:"stop_claude", pane_id, text}` sends one `esc` to a Claude that works on a turn. `text` is optional. It gives `{returned}`, or the error `not_working` or `stop_unknown`.
- `claimPane` (`src/appAgentSuspend.ts`) puts a pane in the `busy` set for the stop of Chat. During a stop, a suspend, a resume and a rename do nothing. During one of these, a stop does nothing.
- `cli_args` (line 141) checks the pane id and the session id. It gives the argv lists of an op, one per CLI call, in run order. An id with a leading `-` is rejected.
- `parse_cli_output` (line 179) turns the CLI stdout or stderr into the result or an `ApiError {code, message}`.
- `agent_list` has a 10 s timeout. `resume_claude` has a 75 s timeout, longer than the 60 s that herdr waits.
- `rename_claude` makes three CLI calls with a 10 s timeout each.
- `agent_private_bytes` sums the private bytes of the pane foreground process and all its child processes. It returns `None` on macOS and Linux, and when a value is unknown.

## Flow: suspend
1. The Suspend button of a centre row calls `requestSuspend` (`appAgentSuspend.ts:53`) for one pane.
2. `requestSuspend` stops when the GUI is not connected, when a request is busy for the pane, or when an exit timer runs.
3. `suspendSnapshotReason` (`agentSuspend.ts:48`) checks the snapshot. The agent must be `claude` and its status `idle` or `done`.
4. `requestSuspend` runs `agent list` and `agent_private_bytes` together. `suspendBlockReason` (line 57) adds two checks: a session id and a folder.
5. `openConfirmPopover` shows "Suspend <title>?" and "Frees about X MB. Unsent text in the prompt is discarded." The title comes from `agentTaskTitle`, or is "Claude".
6. On confirm, `runSuspend` (line 88) reads `agent list` again and repeats both gates. Claude may start work while the confirm is open.
7. `runSuspend` starts the 10 s exit timer and sets the record with `exited:false`. Then it awaits `saveSettings`. A failed save shows an error, forgets the record and sends no key.
8. `runSuspend` then calls `focusAgentSequence` (`appStatusBar.ts:62`) for the workspace, the tab and the pane. The view moves to that pane.
   herdr drops key presses for a pane that the GUI client does not view (herdr `src/server/headless.rs:2394-2424`, `src/server/headless/client_views.rs:493-518`).
   A pane that left the snapshot gets `forget` and no key.
9. `safeToType` (line 144) runs before each key batch. It is true only while the exit timer runs and the snapshot gate gives no reason.
10. The first batch is `suspendEvents` (`agentSuspend.ts:71`): Ctrl+E, 64 times Ctrl+U, and the text `/exit`. `invokeOk("send_input")` sends it.
11. `runSuspend` waits 300 ms (`SUBMIT_DELAY_MS`). It runs `safeToType` again and sends Enter.
12. If a `safeToType` check fails, or `send_input` fails, `runSuspend` calls `forget`. `forget` shows no notice.
    A failed check before Enter also shows an info notice: "Suspend stopped". `/exit` can still be in the prompt.
13. Claude exits. The next snapshot has no agent in the pane. `onSnapshot` (line 199) sets `exited:true` and shows "Suspended <title>. Freed about X MB."

## Flow: resume
1. The Resume button of a suspended row calls `requestResume` (`appAgentSuspend.ts:158`). It resolves `true` only on success. The centre then focuses the pane.
2. A second Resume during the `agent list` await returns with no notice, because the `busy` set holds the pane.
   After that await, the pane is in `resuming`. A Resume then shows "Still resuming <title>…" and sends nothing, for example from a reopened centre.
3. `requestResume` runs `agent list`. `resumeBlockReason` (`agentSuspend.ts:164`) checks the record, the pane, the other agents and the folder.
4. The folder is `foreground_cwd` of the pane, or `cwd`. `sameCwd` changes `\` to `/`, strips a trailing `/` and ignores case.
5. A sticky notice "Resuming <title>…" is added to `errorNoticesEl`. A normal notice would vanish after 4 s.
6. The pane id goes into the `resuming` set. `reconcileSuspended` skips every pane in that set.
7. `herdr_cli` runs `herdr agent start cowbell-<ms hex> --kind claude --pane <P> --timeout 60000 -- --resume <id>`.
8. On success, `forget` deletes the record. On failure, `resumeFailureText` gives the error and the record stays.
   For `agent_start_failed`, the text adds a folder hint: Claude may have started in the wrong folder.
9. A `finally` block removes the pane id from `resuming` and removes the sticky notice.

## Record lifecycle
- The record is `settings.suspendedAgents[pane_id]`: `sessionId`, `cwd`, `title`, `suspendedAt`, `freedMB`, `exited`.
- herdr clears the session id when Claude exits. So `runSuspend` saves the record before it sends any key.
- A new record has `exited:false`. While Claude runs, the Sessions centre shows the pane as its live Claude row, with Suspend and Close. No menu item exists.
- `reconcileSuspended` (`agentSuspend.ts:121`) sets `exited:true` when the pane is in the snapshot and has no agent.
- `visibleSuspendedPaneIds` (line 103) lists the panes that show as suspended: a valid record, `exited:true`, no agent in the pane.
- `reconcileSuspended` drops a record in these cases:
  - The record is malformed. This includes a `suspendedAt` that is not a number.
  - The pane is not in the snapshot.
  - `exited` is true and an agent runs in the pane again.
  - `exited` is false and the record is older than `DORMANT_MS` (60 000 ms).
- The age check runs before the flip. A Claude that exits after the window never shows a record with an old session id.
- `onSnapshot` returns at once when the snapshot has no panes. A starting server must not wipe the records.
- `onSnapshot` also watches the exit window. If the agent turns `working`, `forget` runs and the error "Not suspended: Claude got the text as a prompt and started a turn. Check the pane." shows.
- `onExitTimeout` (line 149) fires after 10 s without an exit. It shows an error that names the dialog hazard and the 1-minute window. The record stays dormant.
- The GUI can quit or reload in the exit window. The timer dies, and the record stays `exited:false`. The first snapshot after the start flips it, or `DORMANT_MS` drops it.
- Cowbell never kills Claude. A kill ends `claude.exe` only. The MCP servers would stay alive.

## Failure reasons
Suspend, from `suspendSnapshotReason` and `suspendBlockReason`:
- "Not a Claude Code pane", "Claude is working", "Claude is waiting for you", "Claude is not idle".
- "Claude has no session id yet", "The pane folder is unknown".
- "Claude is already closing in this pane" when an exit timer runs.

The centre runs the full gates. A blocked Suspend shows the reason as a notice.

Resume, from `resumeBlockReason`:
- "No suspended Claude session for this pane", "The pane is gone", "An agent already runs in this pane".
- "This Claude session already runs in another pane", "The pane folder is unknown".
- "Claude keeps this session in <cwd>. Change to that folder in the pane, then resume."

Resume CLI errors, from `resumeFailureText`:
- `agent_pane_busy`: "a program still runs in the pane".
- `timeout`: "Claude did not start in 60 s". The text names the typed text at the prompt as a cause.
- `agent_not_ready`: "Claude started and waits for an answer in the pane."
- Any other code: "Resume failed: <message>".

Rust error codes: `not_installed`, `invalid_argument`, `herdr_cli_failed`, `herdr_cli_output`.

## Sessions centre
- Placement: the `Sessions` button (`#status-sessions`, `index.html:129`) sits in the status bar, directly right of the agent counts. It is a sibling of `#status-agent-counts`, because `renderAgentCounts` clears that element on each render.
- The popover has its own class `.sessions-popover`. The agent popover refresh queries `.agent-popover`, so it never touches the centre.
- Rows: one row per Claude pane, in snapshot pane order. A row keeps its place when it turns suspended.
- `currentRows` (`appSessions.ts:27`) maps each status through `seenDoneTabs.effectiveStatus`, as the status bar does. A seen done reads "idle".
- Memory: `openCentre` (`appSessions.ts:71`) reads `agent_private_bytes` once per open for each live row. `openGeneration` drops a reply from an earlier open. On macOS (`IS_MAC`) the centre skips the read.
- `update` (`ui/sessionsPopover.ts:116`) rebuilds the rows only when the pane ids, statuses or titles change. Otherwise it rewrites only the `.session-row__meta` text, so an MB reply does not replace a button.
- Refresh: after each snapshot, the centre updates in a `queueMicrotask` (`appSessions.ts:131`). The suspend reconcile and `seenDoneTabs` are then current.
- Resume: the click closes the centre first. On success, `resumeAndFocus` (`appSessions.ts:40`) reads the pane place again from the snapshot and calls `focusAgentSequence`. A gone pane gets no focus.
  `resumeAndFocus` keeps `focused_pane_id` from the click. If the user moved the focus during the resume, the pane gets no focus, unless the pane had the focus at the click.
- Row click: a click on a row outside its buttons calls `onFocusRow` (`ui/sessionsPopover.ts:52`). Live and suspended rows both do this.
  `onFocusRow` (`appSessions.ts:84`) stops when herdr is not connected (`requireConnected`). It reads the pane place again from the snapshot. A gone pane gets no focus, and the centre stays open.
  Otherwise it closes the centre and calls `focusAgentSequence`. A button click in the row does not focus the pane or close the centre.
- Close (`closeRow`, `appSessions.ts:50`):
  - A live row uses `requestClosePane`. An idle Claude closes with no confirm. A working or blocked Claude gets the existing confirm. The last pane of the last tab goes through the tab confirm.
  - Exception: an idle or done Claude in the workspace's last pane keeps the pane (`exit_claude`). After Claude leaves, the backend types `clear` in the shell (`clear_after_exit`, `agent_suspend.rs`). A Claude that stays for 10 s gets no keys. `cmd.exe` has no `clear`.
  - A suspended row confirms first: "Close <title>?". The record goes with the pane, and Cowbell can then not resume it.
  - A pane that left the snapshot is skipped, at the click and again in the confirm.
  - The confirm anchors to the canvas. `openConfirmPopover` clamps only horizontally, so a row anchor near the status bar pushes the confirm off the screen.
- Reopen: the centre passes `onSupersededReopen` to `openOverlay`. An overlay that replaces the centre gives it back when it closes. The reopen runs only while its open is the latest (`generation === openGeneration`).
- Keyboard: Enter or Space on `Sessions` opens the centre and focuses the first row button. With no row, the popover itself gets the focus. Esc closes the centre.
  A row has `tabIndex` 0 and `role="button"`. Enter or Space on the focused row calls `onFocusRow`. A key on a row button does not.

## UI surfaces
- Sessions centre: the `Sessions` button in the status bar opens a popover with one row per Claude pane. A live row has Suspend and Close. A suspended row has a hollow idle dot with `aria-label="suspended"`, Resume and Close. A click on a row outside its buttons focuses the pane.

## Tab rename sync
- `renameTab` (`appAgentSuspend.ts:234`) is the one commit path of an inline tab rename.
  The tab strip (double-click, context menu) and F2 / `Tab ▸ Rename Tab…` call it. The workspace rename does not call it.
- The setting `syncTabNameToClaude` is off by default. The Settings dialog turns it on (`src/appMenuBar.ts`).
  The live check of the draft clear has not run (see "Not verified"). If the clear fails, the draft and `/rename` go to Claude as a paid prompt.
- A rename from the herdr CLI, the TUI or another client types nothing. The GUI gets no `tab.renamed` event.
  A diff of two snapshots would misfire, and two Cowbell windows would type twice.
- The order:
  1. `requireConnected` stops the rename when herdr is not connected.
  2. `api("tab.rename")` renames the tab. A failed rename shows the error and types nothing.
  3. When `syncTabNameToClaude` is off, `renameTab` stops here. It types nothing and shows no notice.
  4. `renameSyncPlan` (`agentSuspend.ts:239`) reads the current snapshot after that await. It gives one of three outcomes:
     - No Claude in the tab: `null`. Nothing happens and no notice shows.
     - Two or more Claudes: the info notice "N Claude sessions in this tab: the name was not synced to the Claude app".
     - One Claude that is not idle or done: the info notice "<suspendSnapshotReason>: the tab name was not synced to the Claude app".
     - One idle or done Claude: its `paneId`.
  5. `renameTab` types nothing when the pane is in `busy`, `exitTimers` or `resuming`. A suspend or resume is in flight, and the clear would wipe its `/exit`.
     The info notice "Claude is busy with another action: the tab name was not synced to the Claude app" shows.
     The pane goes into `busy` for the CLI call, so a second quick rename types nothing and shows that notice.
  6. `herdr_cli` runs the op `rename_claude`.
- `rename_arg` (`agent_suspend.rs:68`) trims the name. The name must then have 1 to 100 chars.
  It refuses `char::is_control` and the zero-width, bidi and line-separator characters of `is_hidden_char`.
  herdr sends the text as a bracketed paste. A CR or LF would submit early, and ESC can end the paste.
- `rename_calls` (line 112) checks the pane id and the name first. A refused value gives an error and no CLI call, so no draft is cleared.
  It then gives the two key calls in run order. `herdr_cli` runs them in that order and stops at the first failure.
- `rename_claude` makes three CLI calls:
  1. `herdr agent list`. `rename_block_reason` (line 127) requires the agent of the pane to be `claude` with the status `idle` or `done`.
     Else `herdr_cli` returns the error `agent_not_ready` ("Claude is not idle" or "Claude is not in the pane") and sends no key.
  2. `clear_prompt_args` (line 101): `herdr agent send-keys <P> ctrl+e` and 64 `ctrl+u`.
  3. `herdr agent prompt <P> "/rename <name>"`, with no `--wait`. A slash command never turns `working`, so `--wait` would fail.
- The CLI, not `send_input`, types the keys. herdr drops `send_input` keys for a pane that the GUI does not view (herdr `src/server/headless.rs:2394-2424`).
- herdr refuses both calls when Claude is not the pane foreground process (`agent_not_ready`). `agent prompt` also refuses a blocked Claude.
  herdr does not refuse a working Claude. The snapshot gate in `renameSyncPlan` and the `agent list` check in `rename_block_reason` catch it.
- A CLI error shows the error notice "The tab name was not synced to the Claude app: <message>".
- `renameSyncPlan` does not use `seenDoneTabs.effectiveStatus`. That map only changes `done` to `idle`, and the gate passes both.

## Limits
- A tab rename: Ctrl+E reaches only the end of the cursor line. A draft line after the cursor joins `/rename`. Enter then sends it as a paid prompt. No watcher detects it.
- A tab rename: the last check is the `agent list` call, before the two key calls. Claude can turn `working` in the short window between that check and the prompt.
- A tab rename: herdr reports the "Switch model?" dialog as `done`. The keys and the Enter can land in that dialog.
- A tab rename: a name with a ZWJ emoji is refused, because U+200D is in the `is_hidden_char` range. The error notice shows.
- Ctrl+E reaches only the end of the cursor line. A draft line after the cursor joins `/exit`. Enter can then send it as a prompt and start a paid turn. The suspend then stops with "Claude got the text as a prompt".
- herdr reports the "Switch model?" dialog as `done`. The `/exit` keys can land in that dialog. The only guard is the 10 s timeout notice.
- A late exit within 1 minute (`DORMANT_MS`) can resume an old session id if the user ran `/clear` in that minute. After 1 minute the record is dropped, and a later exit offers no Resume.
- `agent_private_bytes` always returns `None` on macOS, so the confirm says "Frees its memory."
- On Windows, herdr submits text typed at the pane shell prompt together with its own start line. Claude does not start, and Resume fails after up to 60 s with `timeout`. This comes from the herdr source code.
- The MB figure is private bytes (commit charge), not resident RAM. All texts say "about X MB".
- `pane.move` to another workspace gives the pane a new id. The old id leaves the snapshot, and `reconcileSuspended` drops the record. The user resumes by hand.
- A resumed agent shows as `cowbell-<ms hex>` in herdr (`herdr agent list`, the TUI).
- A user `cd` away from the saved folder blocks Resume until the user changes back.
- `src/agentSuspend.ts` copies the 64 Ctrl+U clear and the 300 ms delay. It does not import `src/claudeModels.ts` or `src/usage.ts`.
- Step 7 of docs/suspend-resume-spec.md was not built; the centre replaces it. Its steps 4 and 6 were dropped too.
- Any overlay that replaces the centre gives it back when it closes: a confirm, the auto-opened agent popover, a menu, a modal.
- While the agent popover covers the centre, each agent popover refresh reopens the centre for a moment.
- With a pinned agent list, a confirm from the centre takes the one reopen slot; the list does not come back by itself.
- A click on Sessions while a confirm from the centre is open closes both. A second click opens the centre.
- A suspended row that is the last pane of the last tab gets two confirms.
- A Resume success can move focus up to 60 s after the click.
- Live MB is unknown on macOS.
- A working Claude whose title changes rebuilds its row; a click in that moment can drop.

## Not verified
The live smoke test (step 9 of `docs/suspend-resume-spec.md`) has not run. These points are open:
- `/exit` typed with `send_input` frees the Claude process and the MCP server processes.
- `agent start ... -- --resume <id>` works on pwsh 7.
- `--resume` works from a different cwd. The code blocks a folder mismatch before it reaches Claude.
- On Windows, the private bytes figure is commit charge, not RAM. Compare it with the real memory that the suspend frees. The GUI says "about X MB".

The live smoke test of the Sessions centre (step 10 of `docs/session-centre-spec.md`) has not run. These points are open:
- Suspend of a hidden pane from the centre: the MB text shows, and the buttons do not flicker when it arrives.
- The centre comes back when the suspend confirm closes. The row turns suspended in the same position.
- Resume from the centre focuses the workspace, the tab and the pane of the resumed Claude.
- Close from the centre: an idle Claude closes with no confirm, and its row leaves the open centre.
- Enter or Space on `Sessions` opens the centre with focus on the first row button.
- The centre comes back after the auto-opened agent popover closes.
- A row click moves the view to the workspace, the tab and the pane of the row, and closes the centre.

The live smoke test of the tab rename sync (step 7 of `docs/tab-rename-sync-spec.md`) has not run. These points are open:
- Claude runs a `/rename` that arrives as a bracketed paste through `agent prompt`, and starts no turn.
- `agent send-keys ctrl+u` empties a Claude draft on Windows. In plain pwsh it arrived as a literal `^U`. If it fails, a draft plus `/rename` goes to Claude as a paid prompt.
- The full name reaches the Claude app thread, also for a hidden tab.
