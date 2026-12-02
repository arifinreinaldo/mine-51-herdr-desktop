# Spec: finish Suspend / Resume, then the Sessions centre (Cowbell GUI)

## Header

**goal**: Wire up the half-built suspend code (persistence and Rust commands). Then add a `Sessions` button to the status bar. It lists every Claude pane with Suspend/Resume and Close, and focuses the pane after a successful Resume. The Sessions centre is the only entry point: there is no shortcut and no menu item (user decision B, 2026-12-01).

**branch (user decision C, 2026-12-01)**: all work happens on `feat/session-centre`.
- The branch already exists and is checked out at `10f7ee6b001bd9cb6d1d97022ddefc61a03b887e`. That is the same commit as `chore/sync-upstream-windows` (checked with `git rev-parse HEAD chore/sync-upstream-windows`).
- It does not branch from `origin/main`, which goes against `gui/CLAUDE.md:15`. The reason: `origin/main` is 205 commits behind HEAD (`git rev-list --count origin/main..HEAD` = 205, and `HEAD..origin/main` = 0). It also lacks prerequisites: `git cat-file -e origin/main:gui/src-tauri/src/platform_win32.rs` fails.
- No step commits. The commit plan is Risk 7.

**baseline (measured 2026-12-01 at `10f7ee6b`, with the same dirty tree)**
- `npx tsc --noEmit`: 10 errors, all `TS2339 'suspendedAgents'` in `src/appAgentSuspend.ts`. Re-checked on `feat/session-centre`.
- `npx vitest run`: 88 files, 1191 tests, all pass. Vitest does not type-check, so the suspend tests already pass.
- `cargo check -p herdr-gui`: ok.
- `cargo test -p herdr-gui`: 443 + 2 + 1 passed.
- `cargo clippy --workspace -- -D warnings`: clean. CI runs this same clippy inside `npm run check` (`package.json:13`), without `--all-targets`.
- `cargo fmt --check`: the only `Diff in` is `conn.rs:466`. That file is in the dirty tree and is not part of this feature.
- `rustfmt --check --edition 2021 src/settings.rs src/engine.rs src/agent_suspend.rs src/platform_win32.rs src/platform_macos.rs`: silent.
- `cargo clippy -p herdr-gui --all-targets -- -D warnings`: fails at committed `engine.rs:1320:36` (unused `sh`). CI does not run `--all-targets`.

**CI** (`.github/workflows/gui.yml`, macOS and Windows):
- It runs `npm ci`, then `npm run build` (`tsc && vite build`), then `npm run check`.
- `npm run check` (`package.json:13`) is `cargo fmt --check && cargo clippy --workspace -- -D warnings && cargo test --workspace && tsc --noEmit && vitest run`.
- It runs from `gui/`, so cargo covers the whole workspace (`gui/Cargo.toml`: `src-tauri`, `crates/herdr-wire`).
- The overall verify covers all of this, with three exceptions:
  - `vite build` and the `herdr-wire` tests run only in CI.
  - The full `cargo fmt --check` is replaced by a scoped rustfmt check plus a check that only `conn.rs` differs.

**state of the old spec (`docs/suspend-resume-spec.md`), checked against the code**
- Done:
  - old step 1;
  - the old step 3 file `agent_suspend.rs` (not registered, so never compiled);
  - the old step 5 module and its tests. `appAgentSuspend.ts` also has an extra `safeToType`; keep it.
- Not done: old step 2, the old step 3 Cargo/engine/lib edits, the old step 5 `main.ts` wiring, and old step 8.
- Dropped by decision B: old step 4 (Ctrl+Shift+P) and old step 6 (Agents menu, pane context menu, shortcut handler). Step 4 of this spec deletes the exports that only those steps used.
- Dropped: old step 7. The Sessions centre replaces it.
- `llm_wiki/areas/agent-suspend.md` exists, but it describes things that were never built: the shortcut, both menus, the step 7 popover rows, `main.ts:150`, `shortcuts.ts:178`, `appStatusBar.ts:77` and `statusbar.ts:468`.

**deliverables**
- Create:
  - `gui/src/ui/sessionsPopover.ts`
  - `gui/src/appSessions.ts`
  - `gui/tests/unit/ui/sessionsPopover.test.ts`
  - `gui/tests/unit/appSessions.test.ts`
- Edit (clean files):
  - `gui/src/settings.ts`, `gui/src-tauri/src/settings.rs`, `gui/src-tauri/Cargo.toml`, `gui/src-tauri/src/engine.rs` (one word), `gui/src-tauri/src/lib.rs`
  - `gui/src/main.ts`, `gui/index.html`, `gui/src/appDom.ts`, `gui/src/style.css`
  - Wiki: `gui/llm_wiki/map.md`, `code_map.md`, `settings.md`, `areas/macos-port.md`
- Edit (untracked feature files):
  - `gui/src/agentSuspend.ts`, `gui/src/appAgentSuspend.ts`, `gui/src-tauri/src/agent_suspend.rs`
  - `gui/tests/unit/agentSuspend.test.ts`, `gui/tests/unit/appAgentSuspend.test.ts`, `gui/llm_wiki/areas/agent-suspend.md`
- Edit (DIRTY files; only what the feature strictly needs):
  - `gui/src-tauri/src/platform_win32.rs` and `platform_macos.rs`: append at end of file only. The unrelated dirty hunks (`CONNECT_DENIED_HINT`) are at lines ~97-112, so the new hunk stays separate.
  - `gui/llm_wiki/CHANGELOG.md` (CRLF, see Line endings): the new top entry sits next to the uncommitted 2026-11-29 entry.
- Must stay untouched:
  - `src/appStatusBar.ts`, `src/ui/statusbar.ts` (old step 7 dropped).
  - Decision B: `src/shortcuts.ts` (only imported for `IS_MAC`), `src/ui/menus.ts`, `tests/unit/ui/menus.test.ts`, `src/appMenuBar.ts`, `src/ui/paneContextMenu.ts`, `tests/unit/ui/paneContextMenu.test.ts`, `src/appTerminalMouse.ts`, `llm_wiki/areas/keyboard.md`.
  - Reused as they are: `src/ui/overlay.ts`, `src/ui/confirmPopover.ts`, `src/paneClose.ts`, `src/tabClose.ts`.
  - `src/appEvents.ts`, `src/usage.ts`, `src/claudeModels.ts`, `src/paneChrome/`, and `AgentStatus` in `src/agents.ts:9`.
  - The other dirty files: `commands.rs`, `conn.rs`, `memory.rs`, `appDoneNotifications.ts`, `appSidebarResize.ts`, `appTerminalInput.ts`, `render/renderer.ts`, `notifications/cowbellSound.ts`.
  - `docs/*`, and the herdr core `../src`.
- Line endings (checked with a python byte count):
  - Every touched file is LF except `gui/llm_wiki/CHANGELOG.md`.
  - That file is CRLF in the working tree: `git ls-files --eol` gives `i/lf w/crlf attr/text=auto eol=lf`, and it has 132 CRLF out of 132 LF.
  - Keep LF everywhere else. Step 9 writes the CHANGELOG lines with CRLF.

**contracts**

| Contract | Exact shape | Source |
|---|---|---|
| `requestResume` | `requestResume(paneId: string): Promise<boolean>`. `true` only after `herdr_cli resume_claude` resolves and `forget` runs. `false` on every early exit and on failure. | changed in step 5; today `appAgentSuspend.ts:179` returns `Promise<void>` |
| `requestSuspend` | `requestSuspend(paneId: string): Promise<void>`, unchanged | `appAgentSuspend.ts:88` |
| `requestClosePane` | `requestClosePane(paneId: string, anchor?: HTMLElement \| null): void` | `src/paneClose.ts:14` |
| `focusAgentSequence` | `(row: {workspace_id, tab_id, pane_id}) => Promise<void>`. `RawPane` fits it. | `src/appStatusBar.ts:62`, `src/appTypes.ts:36-49` |
| `openOverlay` | `openOverlay(dispose: () => void, options?: { escapableFromOutside?: boolean; onSupersededReopen?: () => void }): void`. One pending reopen slot. A newer supersede overwrites it. | `src/ui/overlay.ts:7-24,37,72-88`; precedent `src/ui/statusbar.ts:773-776` |
| `openConfirmPopover` | `(root, anchor, {titlePrefix, titleName, titleSuffix?, detail, confirmLabel, onConfirm, onCancel?}) => () => void`. Cancel is focused on open. | `src/ui/confirmPopover.ts:31-53,180` |
| `IS_MAC` | `export const IS_MAC: boolean` (user-agent test). `shortcuts.ts` has no imports. | `src/shortcuts.ts:530` |
| `canvas` | `export const canvas: HTMLCanvasElement` (`#terminal`) | `src/appDom.ts:26` |
| `SessionRow` | `{ pane_id: string; title: string; where: string; status: AgentStatus \| "suspended"; mb: number \| null }` | new, `agentSuspend.ts` (step 6) |
| `sessionRows` | `(panes: readonly Pick<RawPane,"pane_id"\|"workspace_id"\|"tab_id">[], agents: readonly RawAgent[], records: SuspendedAgents, liveMB: ReadonlyMap<string, number\|null>, where: (workspaceId, tabId) => string) => SessionRow[]` | new, step 6 |
| `openSessionsPopover` | `(overlayRoot, anchor, rows, callbacks: {onSuspend, onResume, onClosePane, onClose?, onSupersededReopen?}) => { close(): void; update(rows): void; focusFirst(): void }` | new, step 7 |
| DOM | `<div id="status-sessions" class="status-item" role="button" tabindex="0">Sessions</div>`, a sibling directly after `#status-agent-counts`, exported as `statusSessionsEl` | `index.html:128`, `src/appDom.ts:32` |
| Rust platform | `pub fn process_tree_private_bytes(root: u32) -> Option<u64>`, with the same signature in `platform_win32.rs` and `platform_macos.rs` | `gui/CLAUDE.md:18,22` |
| Tauri `herdr_cli` | `invoke("herdr_cli", { op: { op: "agent_list" } \| { op: "resume_claude", pane_id, session_id } })` → CLI `result`, or `ApiError {code, message}` | `agent_suspend.rs:159`, `commands.rs:183-186` |
| Tauri `agent_private_bytes` | `invoke("agent_private_bytes", { paneId })` → `number \| null`. Never rejects. Runs `herdr pane process-info` first. | `agent_suspend.rs:180-199` |
| `invokeSafe` | `invokeSafe<T>(cmd, args?) => Promise<T \| undefined>` | `src/appApi.ts:35` |
| Settings field | TS `suspendedAgents: Record<string, SuspendedAgent>`; Rust `suspended_agents: HashMap<String, serde_json::Value>` (`rename_all = "camelCase"`) | `settings.rs:24-25` |
| Settings file | `%APPDATA%\herdr-gui\settings.json` | `settings.rs:122-127`, `platform_win32.rs:28-30` |
| CLI JSON (smoke step) | `herdr workspace list` → `result.workspaces[]{workspace_id, label, focused, active_tab_id}`; `herdr pane list` → `result.panes[]{pane_id, workspace_id, tab_id, focused, agent, agent_session}` | live, herdr 0.9.5 |

**edge cases**
- **Button placement.** `renderAgentCounts` clears its element on every render (`ui/statusbar.ts:64`). So the button must be a sibling of `#status-agent-counts` in `index.html`, never a child.
- **Own popover class.** `refreshOpenAgentPopover` and `scrollAgentPopoverToStatusGroup` query `.agent-popover` (`ui/statusbar.ts:794`, `appStatusBar.ts:160`). So the centre uses its own class, `.sessions-popover`.
- **Outside click versus the toggle.** A mousedown on the button would close the popover, and the click would then reopen it. So the outside handler ignores targets inside the anchor (`anchor.contains(target)`). `confirmPopover.ts:149` does the same with `event.target !== anchor`. The Sessions button holds only a text node, so the two tests agree.
- **Confirm anchors.**
  - These confirms anchor to the canvas, never to a row button: the suspend confirm (`appAgentSuspend.ts:110`), the working/blocked pane confirm (`paneClose.ts:29`, no anchor passed) and the new suspended-row confirm (step 8).
  - Reason: `openConfirmPopover` sets `top = anchorRect.top` (`confirmPopover.ts:56-59`) and clamps only horizontally (`:174-176`). A row button just above the status bar would push the confirm off-screen.
  - The last-pane path goes through `requestCloseTab`. That anchors to the tab element, or to the tab list when the tab is not in the strip (a hidden workspace) (`tabClose.ts:34`). Both sit at the top of the window.
- **Close on a live row** keeps today's behaviour:
  - an idle Claude closes with no confirm (`paneClose.ts:25-27`);
  - a working or blocked Claude gets the existing confirm (`paneClose.ts:29-38`);
  - the last pane of the last tab goes to `requestCloseTab` and its "Close the last tab of <ws>?" confirm (`tabClose.ts:23-44`).
- **Close on a suspended row confirms first** (decision A).
  - Why: the pane leaves the snapshot, `reconcileSuspended` drops the record (`agentSuspend.ts:138`), and Cowbell can no longer resume it.
  - If that pane is also the last pane of the last tab, the tab confirm follows as a second confirm. Accepted: the two confirms name two different losses, and accepting needs no code.
- **Close on a row whose pane left the snapshot is skipped silently.** `paneCloseDecision` returns `{kind:"close"}` for a missing pane (`workspace/paneClose.ts:20-21`), so `requestClosePane` would call `pane.close` and show herdr's error. The check runs at the click and again inside the confirm's `onConfirm` (step 8).
- **Reopen ("sticky centre").**
  - The centre passes `onSupersededReopen` to `openOverlay`. Any overlay that replaces it gives it back when that overlay closes (`overlay.ts:72-95`): a confirm, the auto-opened agent popover (`appDoneNotifications.ts:46`), a menu, a hover popover or a modal.
  - Only the user's own close ends the centre: Esc, an outside click, the button, or Resume.
  - A confirm's dispose runs `notifyOverlayClosed`, and that reopens the centre. It does this before `focusKeyboardCapture` and before `onConfirm` (`confirmPopover.ts:108-111,156-162`). So the reopened centre shows the rows from before the action, keyboard focus sits on the terminal, and the next snapshot updates the rows.
- **Agent popover refresh over the centre.** `openOrRefreshAgentPopover` closes and then reopens the agent popover (`appStatusBar.ts:135-144`). While that popover covers the centre, each refresh (a new done) briefly reopens the centre, fires its MB reads, and replaces it again. `openGeneration` drops those reads.
- **Stale reopen.** `overlay.ts:37` keeps one pending reopen. Suppose the user opens a newer centre over the overlay that replaced the older one. Closing the newer centre would then fire the older reopen. So the reopen runs only while its open is still the latest (`generation === openGeneration`, step 8).
- **A click on Sessions while a confirm from the centre is open.** The mousedown closes the confirm (outside click, `confirmPopover.ts:148-153`), which reopens the centre. The click then toggles the centre closed. A second click opens it. Accepted.
- **Pinned agent list.** Opening the centre over a pinned agent list arms the list's reopen. A confirm that then replaces the centre overwrites that one slot (`overlay.ts:80`). So the pinned list does not come back by itself; a click on the agent counts brings it back.
- **Snapshot refresh timing.**
  - `publishSnapshot` calls handlers in subscribe order (`snapshotBus.ts:19`). After it, the listener does more work: `appEvents.ts:26,28,34`, where line 34 is `updateSeenDoneTabs()`.
  - The centre's subscriber defers its refresh with `queueMicrotask`. So it runs after every handler and after that work: `wireAgentSuspend`'s reconcile has already flipped a record to `exited:true`, and `effectiveStatus` is current.
  - `main.ts` needs no subscribe order. The microtask re-reads `handle`, so a centre that closed in between gets no update.
- **Refresh churn.**
  - Snapshots arrive often, and an MB reply arrives for each live row. `update` rebuilds the rows only when the key changes: pane ids, statuses and titles (step 7). Otherwise it rewrites only the `.session-row__meta` text (`where`, MB) and does not touch focus. So an MB reply never replaces a button under the pointer.
  - The rows keep snapshot pane order, so a row that turns suspended keeps its place.
  - A focus-based guard like `refreshOpenAgentPopover` would not help: WKWebView does not focus a button on click.
- **Stale row object in the buttons.** The buttons keep the row object from the last rebuild, so after a meta-only update its `where` and `mb` can be older. The callbacks read only `pane_id`, `status` and `title`, and those are all in the key (step 7, step 8).
- **Late memory replies.** Each open increments `openGeneration`. A reply from an earlier open, or one that arrives after close, writes nothing.
- **Resume takes up to 60 s** (`agent_suspend.rs:23-25`). After success, the code reads the pane's workspace and tab again from `appState.snapshot.panes`, and skips the focus if the pane is gone.
- **Resume closes the centre on the click.** Its dispose calls `focusKeyboardCapture`, so keyboard focus does not stay on a removed button. This is the centre's own close, so it arms no reopen.
- **Double dispose.** A guard flag stops a second dispose, which would otherwise steal focus from a confirm that replaced the centre. The `mousedown` listener is added on a 0 ms timer, so the guard also stops that timer from adding a listener after an early dispose.
- **Esc.** The central router closes overlays only while focus is on the terminal capture (`keyboard/routing.ts:142-150`). The popover's own listener handles Esc when focus is inside it or on the button.
- **Keyboard open.**
  - Enter or Space on `#status-sessions` opens the centre and focuses the first row button. With no rows, it focuses the popover itself (`tabIndex = -1`), so Esc still reaches the popover's listener.
  - The anchor's keydown calls `preventDefault`. Without it, the Enter keypress would land on the button that now has focus and click it. The precedent for this care is `confirmPopover.ts:124-137`.
  - A click open and a reopen move no focus.
- **Dormant record.** A record with `exited:false` and Claude still in the pane shows as a live row, because `visibleSuspendedPaneIds` needs `exited` (`agentSuspend.ts:102-106`).
- **Malformed `freedMB`.** A malformed `freedMB` in `settings.json` gives `mb: null`, because `isRecord` does not check `freedMB` (`agentSuspend.ts:89-99`).
- **Status words.** Rows map the status through `seenDoneTabs.effectiveStatus`, like the status bar (`appStatusBar.ts:34,47`). A seen done reads "idle" in both places.
- **macOS.** `process_tree_private_bytes` returns `None`. So the centre skips the `agent_private_bytes` calls (`IS_MAC`), each of which would run `herdr pane process-info` for nothing (`agent_suspend.rs:184-190`). Live rows show no MB text.
- **No Claude panes.** The popover shows "No Claude sessions in Cowbell."
- **Suspend on a working or blocked row.** `requestSuspend` shows its notice and types nothing (`appAgentSuspend.ts:94-98`).

**counterintuitive**
1. Vitest passes with the suspend code while tsc fails, because vitest does not type-check. Only tsc shows the missing `suspendedAgents` field.
2. `npx tsc --noEmit 2>&1 | tail; echo $?` prints `0` even with 10 errors, because the pipe returns `tail`'s exit code. Every verify below uses a bare command or `set -o pipefail`.
3. The dirty set changed since the old spec. `lib.rs`, `appStatusBar.ts` and `ui/statusbar.ts` are now clean, so the old "named hunks only" rules for them no longer apply. `platform_*.rs` and `llm_wiki/CHANGELOG.md` are dirty.
4. `agent_suspend.rs` has never been compiled, because no `pub mod` line exists. Its Win32 code compiles for the first time in step 2.
5. CI's clippy is inside `npm run check` (`package.json:13`) and has no `--all-targets`. It is clean at baseline, and lints in `#[cfg(test)]` modules are not gated by CI. CI's `cargo fmt --check` covers every Rust file, so a commit that includes the dirty `conn.rs` fails CI (Risk 7).
6. `cargo fmt --check` already fails on dirty `conn.rs:466`. The feature gate has two parts:
   - A scoped `rustfmt --check` on the five touched Rust files that have no `mod x;` child. `lib.rs` is left out, because rustfmt follows its `mod` lines into `conn.rs`.
   - `[ -z "$(cargo fmt --check 2>&1 | grep '^Diff in' | grep -v conn.rs)" ]`, which is the only check that covers `lib.rs`. A `!`-negated pipe would be wrong under `pipefail`: cargo fmt's nonzero exit makes the negation pass even when another file differs.
7. `requestResume` returns from inside a nested `try { return true } catch { return false } finally {}`. tsc treats the end of the function as unreachable, so the new `Promise<boolean>` return type compiles.
8. A done in an unseen tab still auto-opens the agent popover over the centre (`appDoneNotifications.ts:46`), but the centre is no longer lost: `onSupersededReopen` brings it back when the agent popover closes. This needs no edit to the dirty `appDoneNotifications.ts`. The reopen also follows menus, hover popovers and modals (edge case "Reopen"). Verified in `overlay.ts:72-95`.
9. `cargo test -p herdr-gui --lib -- <filter1> <filter2>` accepts two filters (checked live).
10. Under `noUnusedLocals` (`tsconfig.json`), deleting the three menu exports cascades. `isSuspended` and the `visibleSuspendedPaneIds`, `shortcutDisplay` and `MenuItemSpec` imports must go too, or tsc fails. Checked with grep: nothing else in `src/` uses them.
11. In Git Bash, `grep -c $'\r$'` counted LF files as CRLF (it reported `settings.md` as 18/18 while git reports `w/lf`). Use `git ls-files --eol` or a python byte count.
12. `IS_MAC` in `appSessions.ts` is a platform check in shared code, which seems to contradict `gui/CLAUDE.md:22`. But `gui/CLAUDE.md:17` names `IS_MAC` in `src/shortcuts.ts` as the frontend platform edge, and `appSourceControl.ts:224` and `macShell.ts:16` use it the same way. `shortcuts.ts` has no imports, so the import adds no cycle. jsdom's user agent has no "Macintosh", so the unit tests run the Windows path on both CI runners.
13. `afterEach(closeActiveOverlay)` is not enough in `appSessions.test.ts`. Closing a confirm fires the centre's reopen and leaves a centre open, and the next test's click then closes it. Use `while (isOverlayOpen()) closeActiveOverlay();` (`overlay.ts:48-59`).

**rejected alternative**: Keep the `#[cfg(windows)]` and `#[cfg(not(windows))]` bodies of `process_tree_private_bytes` in `agent_suspend.rs`, as the old spec has it.
- Why it lost: `gui/CLAUDE.md:18,22` says "Rust platform facts live in `crate::platform`" and "Do not add platform checks to shared core code". The file is not yet committed, so keeping the bodies would add exactly those checks.
- My call: move the body unchanged into `crate::platform`. It becomes one `pub fn` with the same signature in both platform files. The pure `tree_sum` stays shared, and the Windows test moves to a `#[cfg(test)] mod tests` in `platform_win32.rs`.
- Precedent for a platform file calling a crate module: `platform_win32.rs:146` (`crate::engine`).
- This relocates existing per-OS code and adds no new per-OS behaviour, which respects the design's "no new platform edge".

**acceptance**
- Offline: the overall `verify` at the end. Expected:
  - tsc silent;
  - vitest 90 files with 0 failed, and 1209 tests (1191 − 3 deleted + 21 new `it` blocks);
  - cargo lib about 451 on Windows with 0 failed;
  - clippy clean, rustfmt silent, and no `Diff in` except `conn.rs`;
  - `ALL-OK`.
- Live: step 10, gated on the user. Suspend a hidden pane from the centre, resume from the centre with a focus move checked through the CLI, and close from the centre.

**ui direction** (caller's direction; no tone scores given)
- Placement: a `Sessions` text button in the status bar, directly right of the agent counts (idle is the last count) and left of the spacer. It uses `.status-item`, plus `.is-open` while the popover is open (existing CSS, `style.css:932-935`).
- Skeleton (popover above the button, left-aligned to it, 380 px wide):
  ```
  CLAUDE SESSIONS
  ●  Fix the build                          [Suspend] [Close]
     api · main · idle · about 512 MB
  ○  Review migration plan                  [Resume]  [Close]
     web · tab 2 · suspended · freed about 600 MB
  ```
- Type and color: existing tokens only (`.popover-layer`, `.btn`, `--fs-xs`, `--descriptionForeground`, `--list-hoverBackground`), plus a status dot from `createStatusDot`. A suspended row uses the hollow idle dot with `aria-label="suspended"`. No new colors.
- States:
  - MB not known yet, or macOS: no MB part.
  - Empty: "No Claude sessions in Cowbell."
  - Working row: Suspend shows the existing notice "Claude is working". Close shows the existing confirm.
  - Suspended row, Close: the confirm "Close **<title>**?", with the text "Cowbell forgets this suspended session. You cannot resume it from Cowbell after this.", Cancel focused, and "Close pane".
  - After a confirm or another overlay closes, the centre comes back. Keyboard focus is on the terminal.
  - Keyboard: Enter or Space on Sessions opens the centre with focus on the first row button.
  - Resume: the centre closes, and the existing sticky notice "Resuming <title>…" shows. After success the pane gets focus. After a failure the existing error notice shows, and focus does not move.
  - Disconnected: the rows show the last snapshot, and the existing guards and notices handle the actions.

**smallest-change check**
- s0: Without a re-measured baseline on the right branch, unrelated failures in the dirty tree would be blamed on this work.
- s1: serde drops unknown fields, so the Rust field is the only way the record survives a save. The TS field fixes all 10 tsc errors. The existing round-trip test is extended, not duplicated.
- s2: The commands exist, but nothing registers them. This step adds only the registration and the two Cargo features.
- s3: Repo rule (`gui/CLAUDE.md:18,22`). It moves code and writes no new logic.
- s4: Decision B removes the only callers, and `noUnusedLocals` forces the cascade. Deleting dead exports beats keeping them.
- s5: `requestResume` gives no success signal today, and the centre needs one. A return value is the smallest signal: no event and no callback. The wiring is two lines in `main.ts`.
- s6: The rows combine snapshot panes, agents and records. That logic belongs in the existing pure module, next to `visibleSuspendedPaneIds`.
- s7: No existing popover has per-row action buttons, and reusing `.agent-popover` would break its refresh query. A small view of its own reuses `openOverlay` (including its existing reopen option), `.popover-layer`, `.btn` and `createStatusDot`. The meta-only update is one `querySelectorAll` loop, not a keyed diff.
- s8: The glue reuses `requestSuspend`, `requestResume`, `requestClosePane`, `focusAgentSequence`, `openConfirmPopover`, `subscribeSnapshot` and `IS_MAC`. It adds only the focus after resume, the MB read, the suspended-row confirm and the generation guard.
- s9: Repo rule: a code change gets a wiki update (`gui/CLAUDE.md:9,20`). The current page describes code that does not exist.
- s10: Process exit, focus moves and real MB cannot be verified offline.

---

## Steps

### step 0 — confirm the branch and re-record the baseline
- **files**: none
- **edit**: none
- **lines**: 0
- **exec**: mechanical. Fixed commands.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr && git branch --show-current && git rev-parse HEAD && cd gui && npx tsc --noEmit | grep -c TS2339; set -o pipefail; npx vitest run 2>&1 | tail -4`.
  - Expected: `feat/session-centre`, then `10f7ee6b001bd9cb6d1d97022ddefc61a03b887e`, then `10`, then `Test Files 88 passed (88)` and `Tests 1191 passed (1191)`.
  - If the branch is different, stop and report. If only the numbers differ, record them and judge later steps against them.

### step 1 — persist `suspendedAgents` (old step 2) and extend the round-trip test
- **files**: `gui/src-tauri/src/settings.rs`, `gui/src/settings.ts`
- **edit**:
  - settings.rs (a): `    #[serde(default)]\n    pub source_control_open: bool,\n}` → `    #[serde(default)]\n    pub source_control_open: bool,\n    /// Suspend / Resume (\`src/agentSuspend.ts\`): \`{pane_id -> record}\`. Untyped on\n    /// purpose: one malformed record must not mark the whole file corrupted\n    /// (that resets every setting). The frontend checks each record.\n    #[serde(default)]\n    pub suspended_agents: HashMap<String, serde_json::Value>,\n}`
  - settings.rs (b): `            source_control_open: false,\n        }` → `            source_control_open: false,\n            suspended_agents: HashMap::new(),\n        }`
  - settings.rs (c): `        assert!(!response.settings.source_control_open);\n        let _ = std::fs::remove_file(&path);` → `        assert!(!response.settings.source_control_open);\n        assert!(response.settings.suspended_agents.is_empty());\n        let _ = std::fs::remove_file(&path);`
  - settings.rs (d), in `save_then_load_round_trips` (line 250). Old text:
    ```
            settings.workspace_colors.insert("ws-1".to_string(), 3);
            save_settings_to(&path, &settings).unwrap();
            let response = load_settings_from(&path);
            assert!(!response.corrupted);
            assert_eq!(response.settings, settings);
    ```
    New text:
    ```
            settings.workspace_colors.insert("ws-1".to_string(), 3);
            // One valid record and one malformed one. The field is untyped, so both
            // survive, and the file does not load as corrupted.
            let valid = serde_json::json!({
                "sessionId": "53ed52ed-6ecb-4216-95c4-8d7899d52363",
                "cwd": "C:\\proj",
                "title": "Fix the build",
                "suspendedAt": 1,
                "freedMB": 600,
                "exited": true
            });
            let malformed = serde_json::json!({ "exited": "not a bool" });
            settings.suspended_agents.insert("w1:p1".to_string(), valid);
            settings.suspended_agents.insert("w1:p2".to_string(), malformed.clone());
            save_settings_to(&path, &settings).unwrap();
            let response = load_settings_from(&path);
            assert!(!response.corrupted);
            assert_eq!(response.settings, settings);
            assert_eq!(response.settings.suspended_agents["w1:p2"], malformed);
    ```
    `settings.workspace_colors.insert("ws-1"` is unique (line 257).
  - If `rustfmt --check` reports a diff only in these new lines, run `rustfmt --edition 2021 src/settings.rs`. The file is rustfmt-clean at baseline and has no `mod x;` child.
  - settings.ts (a): `import { invoke } from "@tauri-apps/api/core";` → `import { invoke } from "@tauri-apps/api/core";\nimport type { SuspendedAgent } from "./agentSuspend";`
  - settings.ts (b): `  sourceControlOpen: boolean;\n}` → `  sourceControlOpen: boolean;\n  /** Suspend / Resume: \`{pane id -> suspended Claude record}\`, reconciled on each snapshot (\`appAgentSuspend.ts\`). */\n  suspendedAgents: Record<string, SuspendedAgent>;\n}`
  - settings.ts (c): `  sourceControlOpen: false,\n};` → `  sourceControlOpen: false,\n  suspendedAgents: {},\n};`
- **lines**: settings.rs 21 (a 5, b 1, c 1, d 14); settings.ts 5
- **exec**: mechanical. The text is exact, the anchors are checked (`settings.rs:66-68,102-103,257-261,341-342`, `settings.ts:5,28-29,49-50`), and the rustfmt fallback is fixed.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && cd src-tauri && set -o pipefail && rustfmt --check --edition 2021 src/settings.rs && cargo test -p herdr-gui --lib settings:: 2>&1 | grep -E "save_then_load_round_trips|^test result"`.
  - tsc prints nothing and exits 0, so all 10 errors are gone.
  - rustfmt prints nothing.
  - Then `test settings::tests::save_then_load_round_trips ... ok` and `test result: ok.` with 0 failed.

### step 2 — register the Rust commands (rest of old step 3)
- **files**: `gui/src-tauri/Cargo.toml`, `gui/src-tauri/src/engine.rs`, `gui/src-tauri/src/lib.rs`
- **edit**:
  - Cargo.toml: `    "Win32_Security",                 # CreateJobObjectW's SECURITY_ATTRIBUTES parameter\n] }` → `    "Win32_Security",                 # CreateJobObjectW's SECURITY_ATTRIBUTES parameter\n    "Win32_System_Diagnostics_ToolHelp", # platform_win32.rs: process_tree_private_bytes walks the process tree\n    "Win32_System_ProcessStatus",     # platform_win32.rs: GetProcessMemoryInfo (private bytes)\n] }`
  - engine.rs:371: `async fn run_output_with_timeout(` → `pub(crate) async fn run_output_with_timeout(`. Unique: the test at :1401 continues with `_kills`.
  - lib.rs (a): `pub mod android;` → `pub mod agent_suspend;\npub mod android;`
  - lib.rs (b): `            statusline::statusline_undo,\n        ])` → `            statusline::statusline_undo,\n            agent_suspend::herdr_cli,\n            agent_suspend::agent_private_bytes,\n        ])`
  - If `agent_suspend.rs` does not compile, fix only that file. The Win32 calls were checked against the `windows-0.61.3` sources but never compiled.
  - If `private_bytes_of_this_process` fails, apply the old spec's fallback: change the `OpenProcess` rights to `PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ`, add `PROCESS_VM_READ` to the `Threading` import, and update the comment.
- **lines**: Cargo.toml 2, engine.rs 1, lib.rs 3
- **exec**: judgment. The edits are exact, but this is the first compile of unsafe Win32 code, which may need a fix.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui/src-tauri && set -o pipefail && cargo test -p herdr-gui --lib agent_suspend 2>&1 | grep -E "^test agent_suspend|^test result"`. Expected: 8 lines `test agent_suspend::tests::… ok`, including `private_bytes_of_this_process`, then `test result: ok. 8 passed; 0 failed`.

### step 3 — move the per-OS body to `crate::platform` (dirty files: end-of-file append only)
- **files**: `gui/src-tauri/src/agent_suspend.rs`, `gui/src-tauri/src/platform_win32.rs` (dirty), `gui/src-tauri/src/platform_macos.rs` (dirty)
- **edit**:
  - agent_suspend.rs (a): `    .ok()?;\n    process_tree_private_bytes(pid)\n}` → `    .ok()?;\n    crate::platform::process_tree_private_bytes(pid)\n}`
  - agent_suspend.rs (b): delete the whole block from `#[cfg(windows)]\nfn process_tree_private_bytes(root: u32) -> Option<u64> {` through `#[cfg(not(windows))]\nfn process_tree_private_bytes(_root: u32) -> Option<u64> {\n    None\n}`, and the blank line after it (today's lines 222-276).
  - agent_suspend.rs (c): in `mod tests`, delete the blank line, the 3-line doc comment, `#[cfg(windows)]`, `#[test]` and `fn private_bytes_of_this_process() { … }` (today's lines 384-392).
  - platform_win32.rs: append after the last `}` (the end of `kill_process_tree`, line 179):
    ```rust

    /// Private bytes (commit charge) of `root` and all of its descendants, for
    /// `agent_suspend::agent_private_bytes`. `None` when `root` cannot be read.
    pub fn process_tree_private_bytes(root: u32) -> Option<u64> {
        // <body: today's agent_suspend.rs lines 224-269 verbatim (the four `use`
        //  lines, the Toolhelp snapshot `unsafe` block with its SAFETY comment,
        //  and the `tree_sum(...)` call with its closure), except
        //  `tree_sum(` becomes `crate::agent_suspend::tree_sum(`>
    }

    #[cfg(test)]
    mod tests {
        /// `OpenProcess` gives a handle with only the rights it asks for, so this
        /// also proves `PROCESS_QUERY_LIMITED_INFORMATION` is enough for
        /// `GetProcessMemoryInfo`.
        #[test]
        fn private_bytes_of_this_process() {
            assert!(super::process_tree_private_bytes(std::process::id()).unwrap_or(0) > 0);
        }
    }
    ```
    If step 2 used the `PROCESS_VM_READ` fallback, carry it over.
  - platform_macos.rs: append after the last `}` (the end of `kill_process_tree`):
    ```rust

    /// Not measured off Windows: `agent_private_bytes` returns `None`, and the
    /// suspend confirm says "Frees its memory."
    pub fn process_tree_private_bytes(_root: u32) -> Option<u64> {
        None
    }
    ```
- **lines**: agent_suspend.rs about 66 removed and 1 changed; platform_win32.rs about 62 added; platform_macos.rs 6 added
- **exec**: mechanical. An exact cut and paste. The macOS stub cannot compile here; the macOS CI job checks it.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui/src-tauri && set -o pipefail && cargo test -p herdr-gui --lib -- agent_suspend private_bytes_of_this_process 2>&1 | grep -E "private_bytes_of_this_process|^test result" && ! grep -qE "cfg\((not\()?windows" src/agent_suspend.rs && rustfmt --check --edition 2021 src/agent_suspend.rs src/platform_win32.rs src/platform_macos.rs && git diff --unified=0 src/platform_win32.rs src/platform_macos.rs | grep -c "^@@"`.
  - Expected: `test platform::tests::private_bytes_of_this_process ... ok`, then `test result: ok. 8 passed; 0 failed`.
  - rustfmt prints nothing.
  - The hunk count is `4`: two unrelated hunks plus two end-of-file hunks.

### step 4 — delete the shortcut and menu exports (decision B)
- **files**: `gui/src/appAgentSuspend.ts`, `gui/tests/unit/appAgentSuspend.test.ts`
- **edit**:
  - appAgentSuspend.ts (a): the first three lines
    ```
    // Suspend / Resume of the focused Claude pane: the flow around the pure layer in `agentSuspend.ts`.
    // Import cycle: appTerminalMouse -> appAgentSuspend -> appTerminalInput -> appTerminalMouse.
    // It is harmless only while no top-level statement here reads an import: keep module state to `new Map()`, `new Set()` and numbers.
    ```
    → `// Suspend / Resume of one Claude pane: the flow around the pure layer in \`agentSuspend.ts\`.`
    The cycle needed old step 6's `appTerminalMouse` → `appAgentSuspend` import. After decision B only `main.ts` and `appSessions.ts` import this module.
  - (b): `  toMB,\n  visibleSuspendedPaneIds,\n  type CliAgent,` → `  toMB,\n  type CliAgent,`
  - (c): delete the line `import { shortcutDisplay } from "./shortcuts";`
  - (d): delete the line `import type { MenuItemSpec } from "./ui/menu";`
  - (e): delete `function isSuspended(paneId: string): boolean {\n  return visibleSuspendedPaneIds(appState.settings.suspendedAgents, appState.snapshot?.agents ?? []).includes(paneId);\n}\n\n` (today's lines 42-45).
  - (f): delete from `export function toggleSuspendFocused(): void {` through the closing `}` of `paneSuspendMenuItem` and the blank line after it (today's lines 60-87, 28 lines). Afterwards, `forget`'s closing `}`, one blank line and `export async function requestSuspend` follow each other.
  - Keep `agentInPane` and `suspendSnapshotReason`: `requestSuspend`, `runSuspend` and `safeToType` still use them.
  - appAgentSuspend.test.ts (a): `import { paneSuspendMenuItem, requestResume, requestSuspend, wireAgentSuspend } from "../../src/appAgentSuspend";` → `import { requestResume, requestSuspend, wireAgentSuspend } from "../../src/appAgentSuspend";`
  - (b): delete the blank line and the whole `describe("paneSuspendMenuItem", () => { … });` block at the end of the file (today's lines 262-277, 3 tests). The file then ends with the `});` that closes `describe("requestResume")`.
- **lines**: appAgentSuspend.ts 39 (a 4, b-d 3, e 4, f 28); test 18
- **exec**: mechanical. Exact deletions; the cascade is checked under `noUnusedLocals`.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && ! grep -nE "toggleSuspendFocused|agentSuspendMenuItem|paneSuspendMenuItem|isSuspended|shortcutDisplay|MenuItemSpec|Import cycle" src/appAgentSuspend.ts tests/unit/appAgentSuspend.test.ts && ! grep -rq appAgentSuspend src/appTerminalMouse.ts src/appMenuBar.ts src/ui && npx vitest run tests/unit/appAgentSuspend.test.ts`. Expected: tsc silent, no grep output, then `Tests 11 passed (11)`.

### step 5 — `requestResume` returns success; wire the suspend snapshot reconcile
- **files**: `gui/src/appAgentSuspend.ts`, `gui/tests/unit/appAgentSuspend.test.ts`, `gui/src/main.ts`
- **edit**:
  - appAgentSuspend.ts (a): `export async function requestResume(paneId: string): Promise<void> {\n  if (!requireConnected()) return;` → `/** \`true\` only when herdr started Claude with \`--resume\`: the Sessions centre then focuses the pane (\`appSessions.ts\`). */\nexport async function requestResume(paneId: string): Promise<boolean> {\n  if (!requireConnected()) return false;`
  - (b): `…?.title ?? "Claude"}…\`);\n    return;\n  }\n  if (busy.has(paneId)) return;` → the same text, with each `return;` changed to `return false;`
  - (c): `    if (agents === undefined) return; // CLI failed; [] is a valid answer\n    const record = appState.settings.suspendedAgents[paneId];` → the same, with `return false;`. The `const record` line makes this anchor unique: the same comment line also appears in `requestSuspend` and `runSuspend`.
  - (d): `      showInfoNotice(reason ?? "No suspended Claude session for this pane");\n      return;` → `…\n      return false;`
  - (e): `      forget(paneId);\n    } catch (err) {\n      showErrorNotice(resumeFailureText(err));\n    } finally {` → `      forget(paneId);\n      return true;\n    } catch (err) {\n      showErrorNotice(resumeFailureText(err));\n      return false;\n    } finally {`
  - appAgentSuspend.test.ts (a): `    await requestResume(P);\n\n    expect(mocks.invoke).toHaveBeenCalledWith(` → `    expect(await requestResume(P)).toBe(true);\n\n    expect(mocks.invoke).toHaveBeenCalledWith(`
  - (b): `    await requestResume(P);\n    expect(noticeText()).toContain("Still resuming Fix the build…");` → `    expect(await requestResume(P)).toBe(false);\n    expect(noticeText()).toContain("Still resuming Fix the build…");`
  - (c): `    await first;\n` → `    expect(await first).toBe(false);\n`
  - main.ts (a): `import { wireEvents } from "./appEvents";` → `import { wireAgentSuspend } from "./appAgentSuspend";\nimport { wireEvents } from "./appEvents";`
  - main.ts (b): `  wireUsageRefresh();` → `  wireUsageRefresh();\n  wireAgentSuspend();`
- **lines**: appAgentSuspend.ts about 10, test 3, main.ts 2
- **exec**: mechanical. Exact text; anchors at `main.ts:24,148`.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/appAgentSuspend.test.ts tests/unit/agentSuspend.test.ts`. Expected: tsc silent, then both files pass with 0 failed (`appAgentSuspend.test.ts` has 11 tests).

### step 6 — pure session rows (`sessionRows`), with tests
- **files**: `gui/src/agentSuspend.ts`, `gui/tests/unit/agentSuspend.test.ts`
- **edit**:
  - agentSuspend.ts: add `import { agentTaskTitle } from "./agentText";` after the `./agents` type import. `agentText` imports only a type, so the module stays pure.
  - Append at the end of the file:
    ```ts
    /** One row of the Sessions centre (`appSessions.ts`): a live Claude pane or a suspended one. */
    export interface SessionRow {
      pane_id: string;
      title: string;
      /** "<workspace> · <tab>", from the caller's labels. */
      where: string;
      /** herdr's status for a live Claude, or "suspended". */
      status: AgentStatus | "suspended";
      /** About this many MB: read when the centre opens for a live row, the stored `freedMB` for a suspended row. `null` when not known. */
      mb: number | null;
    }

    /** Every Claude pane in Cowbell, in snapshot pane order, so a row keeps its
     * place when it turns suspended. `where` is passed in so this module stays pure. */
    export function sessionRows(
      panes: readonly Pick<RawPane, "pane_id" | "workspace_id" | "tab_id">[],
      agents: readonly RawAgent[],
      records: SuspendedAgents,
      liveMB: ReadonlyMap<string, number | null>,
      where: (workspaceId: string, tabId: string) => string,
    ): SessionRow[] {
      const suspended = new Set(visibleSuspendedPaneIds(records, agents));
      return panes.flatMap((pane): SessionRow[] => {
        const agent = agents.find((a) => a.pane_id === pane.pane_id && a.agent === "claude");
        if (!agent && !suspended.has(pane.pane_id)) return [];
        const base = { pane_id: pane.pane_id, where: where(pane.workspace_id, pane.tab_id) };
        if (agent) return [{ ...base, title: agentTaskTitle(agent) ?? "Claude", status: agent.agent_status, mb: liveMB.get(pane.pane_id) ?? null }];
        const record = records[pane.pane_id];
        // `isRecord` does not check `freedMB`: a hand-edited settings.json may hold anything there.
        return [{ ...base, title: record.title, status: "suspended", mb: typeof record.freedMB === "number" ? record.freedMB : null }];
      });
    }
    ```
  - agentSuspend.test.ts: add `describe("sessionRows")` with one `it` per case. Fixtures:
    - `rawAgent(pane_id, agent)`: a full `RawAgent`, idle, with title "Fix the build", built like `rawAgent` in `appAgentSuspend.test.ts:39-52`.
    - `pane(id)`: `{pane_id: id, workspace_id: "w1", tab_id: "w1:t1"}`.
    - `where = (w, t) => \`${w}/${t}\``.
    - The existing `record()` builder (exited, freedMB 600).
  - Cases:
    1. Panes `[a,b,c,d]`, agents `[claude in a, codex in b]`, records `{c: record({title:"Old"})}`, `liveMB = new Map([["a", 512]])`:
       - The row pane ids are `["a","c"]`.
       - Row a matches `{title:"Fix the build", status:"idle", mb:512, where:"w1/w1:t1"}`.
       - Row c matches `{title:"Old", status:"suspended", mb:600}`.
    2. A record `{exited:false}` for a, with Claude still in a, gives one row with status `"idle"`. An exited record for a, with Claude back in a, also gives one live row.
    3. A suspended record with `freedMB: "x"` (cast through `unknown`) gives `mb: null`. A live pane that is missing from `liveMB` gives `mb: null`.
- **lines**: source about 30 added; test about 45 added
- **exec**: judgment. New exported code, and the executor writes the test fixtures.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/agentSuspend.test.ts`. Expected: tsc silent, then all pass, including the 3 `sessionRows` cases.

### step 7 — the popover view, its CSS and tests
- **files**: create `gui/src/ui/sessionsPopover.ts` and `gui/tests/unit/ui/sessionsPopover.test.ts`; edit `gui/src/style.css`
- **edit**:
  - Create `ui/sessionsPopover.ts`:
    ```ts
    // The Sessions centre popover (`appSessions.ts`, docs/session-centre-design.md):
    // one row per Claude pane, with Suspend or Resume, and Close. DOM only: the
    // caller builds the rows (`sessionRows`, agentSuspend.ts) and owns the actions.

    import type { SessionRow } from "../agentSuspend";
    import { focusKeyboardCapture } from "../keyboard/focusCapture";
    import { notifyOverlayClosed, openOverlay } from "./overlay";
    import { createStatusDot, statusWord } from "./statusDot";

    export interface SessionsPopoverCallbacks {
      onSuspend(row: SessionRow): void;
      onResume(row: SessionRow): void;
      onClosePane(row: SessionRow): void;
      /** Fires from inside `dispose()`, however the popover closed. */
      onClose?(): void;
      /** Passed to `openOverlay`: runs once an overlay that replaced this popover closes (overlay.ts:15-23). */
      onSupersededReopen?(): void;
    }

    export interface SessionsPopoverHandle {
      close(): void;
      /** Rebuilds the rows when the pane ids, statuses or titles change. Otherwise it rewrites only the meta lines. */
      update(rows: readonly SessionRow[]): void;
      /** Focuses the first row button, or the popover itself when there is no row. */
      focusFirst(): void;
    }

    /** Line 2 of a row, e.g. "api · main · idle · about 512 MB". */
    export function sessionMetaText(row: SessionRow): string {
      const word = row.status === "suspended" ? "suspended" : statusWord(row.status);
      const mb = row.mb ? `${row.status === "suspended" ? "freed about" : "about"} ${row.mb} MB` : null;
      return [row.where, word, mb].filter(Boolean).join(" · ");
    }

    function actionButton(label: string, onClick: () => void): HTMLButtonElement {
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.textContent = label;
      btn.addEventListener("click", onClick);
      return btn;
    }

    function buildRowEl(row: SessionRow, callbacks: SessionsPopoverCallbacks): HTMLElement {
      const el = document.createElement("div");
      el.className = "session-row";
      el.dataset.paneId = row.pane_id;
      const suspended = row.status === "suspended";
      // A suspended pane gets the hollow idle dot, named "suspended".
      const dot = createStatusDot(row.status === "suspended" ? "idle" : row.status);
      if (suspended) dot.setAttribute("aria-label", "suspended");
      const text = document.createElement("div");
      text.className = "session-row__text";
      const title = document.createElement("div");
      title.className = "session-row__title";
      title.textContent = row.title;
      const meta = document.createElement("div");
      meta.className = "session-row__meta";
      meta.textContent = sessionMetaText(row);
      text.append(title, meta);
      // The buttons keep this row object. A meta-only update can leave its `where` and `mb` older; no callback reads them.
      const primary = suspended
        ? actionButton("Resume", () => callbacks.onResume(row))
        : actionButton("Suspend", () => callbacks.onSuspend(row));
      el.append(dot, text, primary, actionButton("Close", () => callbacks.onClosePane(row)));
      return el;
    }

    function renderRows(popover: HTMLElement, rows: readonly SessionRow[], callbacks: SessionsPopoverCallbacks): void {
      popover.textContent = "";
      const header = document.createElement("div");
      header.className = "sessions-popover__header";
      header.textContent = "CLAUDE SESSIONS";
      popover.appendChild(header);
      if (rows.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sessions-popover__empty";
        empty.textContent = "No Claude sessions in Cowbell.";
        popover.appendChild(empty);
        return;
      }
      for (const row of rows) popover.appendChild(buildRowEl(row, callbacks));
    }

    /** Opens the popover above `anchor` (the status bar's Sessions button). */
    export function openSessionsPopover(
      overlayRoot: HTMLElement,
      anchor: HTMLElement,
      rows: readonly SessionRow[],
      callbacks: SessionsPopoverCallbacks,
    ): SessionsPopoverHandle {
      const popover = document.createElement("div");
      popover.className = "popover-layer sessions-popover";
      // Focus target when a rebuild removes the focused button, or when there is no row.
      popover.tabIndex = -1;
      const anchorRect = anchor.getBoundingClientRect();
      const rootRect = overlayRoot.getBoundingClientRect();
      popover.style.left = `${anchorRect.left - rootRect.left}px`;
      popover.style.bottom = `${rootRect.bottom - anchorRect.top + 4}px`;

      let disposed = false;
      let lastKey = "";
      function update(next: readonly SessionRow[]): void {
        if (disposed) return;
        // Ids, statuses and titles decide the buttons. Anything else only rewrites
        // the meta lines: a rebuild under the pointer can drop a click.
        const key = JSON.stringify(next.map((row) => [row.pane_id, row.status, row.title]));
        if (key === lastKey) {
          const metas = popover.querySelectorAll<HTMLElement>(".session-row__meta");
          for (const [i, row] of next.entries()) metas[i].textContent = sessionMetaText(row);
          return;
        }
        lastKey = key;
        const hadFocus = popover.contains(document.activeElement);
        renderRows(popover, next, callbacks);
        if (hadFocus) popover.focus();
      }
      update(rows);

      function focusFirst(): void {
        (popover.querySelector<HTMLElement>(".session-row button") ?? popover).focus();
      }

      // With focus on the terminal capture, the central router closes it on Esc (keyboard/routing.ts:142-150).
      const onKeydown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        const active = document.activeElement;
        if (!popover.contains(active) && !anchor.contains(active)) return;
        event.preventDefault();
        dispose();
      };
      document.addEventListener("keydown", onKeydown, true);
      // The anchor's own click toggles the popover: closing on its mousedown too would reopen it.
      const onOutsideClick = (event: MouseEvent) => {
        const target = event.target as Node;
        if (!popover.contains(target) && !anchor.contains(target)) dispose();
      };
      window.setTimeout(() => {
        if (!disposed) document.addEventListener("mousedown", onOutsideClick);
      }, 0);

      function dispose(): void {
        // A second dispose would move focus off a confirm that replaced this popover.
        if (disposed) return;
        disposed = true;
        document.removeEventListener("keydown", onKeydown, true);
        document.removeEventListener("mousedown", onOutsideClick);
        popover.remove();
        notifyOverlayClosed(dispose);
        focusKeyboardCapture();
        callbacks.onClose?.();
      }
      // Before the append, as in `openConfirmPopover`: the overlay it closes moves focus.
      openOverlay(dispose, { onSupersededReopen: callbacks.onSupersededReopen });
      overlayRoot.appendChild(popover);
      return { close: dispose, update, focusFirst };
    }
    ```
  - style.css: after the block `.agent-popover__footer {\n  padding: 4px 14px 2px;\n  font-size: var(--fs-xs);\n  color: var(--descriptionForeground);\n}` (line 1455), insert:
    ```css

    /* Sessions centre (`ui/sessionsPopover.ts`). */
    .sessions-popover {
      width: 380px;
      padding: 6px 0;
      max-height: min(60vh, 520px);
      overflow-y: auto;
    }

    .sessions-popover__header {
      padding: 2px 12px 6px;
      font-size: var(--fs-xs);
      font-weight: 600;
      color: var(--descriptionForeground);
    }

    .sessions-popover__empty {
      padding: 4px 12px;
      color: var(--descriptionForeground);
    }

    .session-row {
      display: grid;
      grid-template-columns: 12px minmax(0, 1fr) auto auto;
      column-gap: 8px;
      align-items: center;
      padding: 4px 12px;
    }

    .session-row:hover {
      background: var(--list-hoverBackground);
    }

    .session-row__title,
    .session-row__meta {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .session-row__meta {
      font-size: var(--fs-xs);
      color: var(--descriptionForeground);
    }
    ```
  - Create `tests/unit/ui/sessionsPopover.test.ts`:
    - The first line is `// @vitest-environment jsdom`. Use real timers. Write one `it` per numbered case.
    - Fixture `row(overrides)`: `{pane_id:"w1:p1", title:"Fix the build", where:"ws · tab", status:"idle", mb:null}`.
    - Per test: create `overlayRoot` and `anchor` and append both to `document.body`. In `afterEach`: `closeActiveOverlay()`, then remove both.
    - Cases:
      1. `sessionMetaText`:
         - `row({mb:512})` → `"ws · tab · idle · about 512 MB"`
         - `row({status:"working"})` → `"ws · tab · working"`
         - `row({status:"suspended", mb:600})` → `"ws · tab · suspended · freed about 600 MB"`
      2. Open with `[row(), row({pane_id:"w1:p2", status:"suspended"})]`:
         - Row 1 button texts are `["Suspend","Close"]`; row 2 button texts are `["Resume","Close"]`.
         - Row 2's `.status-dot` has `aria-label` `"suspended"`.
         - Each button click calls `onSuspend`, `onResume` or `onClosePane` with its row.
      3. Open with `[]`:
         - The popover text contains `"No Claude sessions in Cowbell."`.
         - `handle.focusFirst()` makes `document.activeElement` the `.sessions-popover` element.
      4. After `await new Promise((r) => setTimeout(r, 0))`:
         - A `mousedown` on `anchor` leaves `.sessions-popover` in place.
         - A `mousedown` on `document.body` removes it and calls `onClose` exactly once.
      5. `update`:
         - Keep a reference to the first `.session-row`. `update([row()])` with equal content leaves that same element in the DOM.
         - `update([row({title:"New"})])` changes the `.session-row__title` text to `"New"`.
      6. An MB-only update keeps the buttons and the focus:
         - Open with `[row()]`. Keep `before = [...popover.querySelectorAll("button")]` and call `before[0].focus()`.
         - Call `handle.update([row({mb:700})])`.
         - Each button in `[...popover.querySelectorAll("button")]` `toBe` the same index in `before`.
         - The `.session-row__meta` text is `"ws · tab · idle · about 700 MB"`.
         - `document.activeElement` `toBe` `before[0]`.
- **lines**: view about 135 added; CSS about 45 added; test about 105 added
- **exec**: judgment. New files, and the executor writes the tests.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/ui/sessionsPopover.test.ts tests/unit/ui/agentPopover.test.ts`. Expected: tsc silent, then both files pass with 0 failed (`sessionsPopover.test.ts`: 6 tests). `agentPopover.test.ts` proves that the agent popover is unaffected.

### step 8 — orchestration, button, wiring and tests
- **files**: create `gui/src/appSessions.ts` and `gui/tests/unit/appSessions.test.ts`; edit `gui/index.html`, `gui/src/appDom.ts`, `gui/src/main.ts`
- **edit**:
  - index.html: `      <div id="status-agent-counts"></div>\n      <div class="statusbar-spacer"></div>` → `      <div id="status-agent-counts"></div>\n      <div id="status-sessions" class="status-item" role="button" tabindex="0" title="Claude sessions: suspend, resume, close">Sessions</div>\n      <div class="statusbar-spacer"></div>`
  - appDom.ts: `export const statusAgentCountsEl = document.getElementById("status-agent-counts") as HTMLDivElement;` → that line, followed by `\nexport const statusSessionsEl = document.getElementById("status-sessions") as HTMLDivElement;`
  - Create `appSessions.ts`:
    ```ts
    // The Sessions centre (docs/session-centre-design.md): the status bar's
    // `Sessions` button and its popover, listing every Claude pane in Cowbell.
    // The actions reuse `requestSuspend` / `requestResume` (appAgentSuspend.ts)
    // and `requestClosePane` (paneClose.ts). This module adds the focus after a
    // resume, the memory read on open, and the confirm before a suspended pane closes.

    import { sessionRows, toMB, type SessionRow } from "./agentSuspend";
    import { requestResume, requestSuspend } from "./appAgentSuspend";
    import { invokeSafe } from "./appApi";
    import { canvas, overlayRoot, statusSessionsEl } from "./appDom";
    import { tabLabel, workspaceLabel } from "./appLookups";
    import { appState, seenDoneTabs } from "./appState";
    import { focusAgentSequence } from "./appStatusBar";
    import { requestClosePane } from "./paneClose";
    import { IS_MAC } from "./shortcuts";
    import { subscribeSnapshot } from "./snapshotBus";
    import { openConfirmPopover } from "./ui/confirmPopover";
    import { openSessionsPopover, type SessionsPopoverHandle } from "./ui/sessionsPopover";

    /** MB per live pane, read once per open (`agent_private_bytes`). */
    const liveMB = new Map<string, number | null>();
    let handle: SessionsPopoverHandle | null = null;
    /** Increments on each open: a memory reply or a reopen from an earlier open does nothing. */
    let openGeneration = 0;

    function currentRows(): SessionRow[] {
      const snap = appState.snapshot;
      // The status the status bar counts: a done in a tab the user has seen reads idle (appStatusBar.ts:34,47).
      const agents = (snap?.agents ?? []).map((a) => ({ ...a, agent_status: seenDoneTabs.effectiveStatus(a.tab_id, a.agent_status) }));
      return sessionRows(snap?.panes ?? [], agents, appState.settings.suspendedAgents, liveMB, (workspaceId, tabId) =>
        `${workspaceLabel(workspaceId)} · ${tabLabel(tabId)}`,
      );
    }

    function paneExists(paneId: string): boolean {
      return appState.snapshot?.panes.some((p) => p.pane_id === paneId) ?? false;
    }

    async function resumeAndFocus(paneId: string): Promise<void> {
      if (!(await requestResume(paneId))) return;
      // Up to 60 s passed: read the pane's place now, not at the click.
      const pane = appState.snapshot?.panes.find((p) => p.pane_id === paneId);
      if (pane) await focusAgentSequence(pane);
    }

    function closeRow(row: SessionRow): void {
      // A missing pane would get `pane.close` and herdr's error (workspace/paneClose.ts:20-21): skip it.
      if (!paneExists(row.pane_id)) return;
      // A live row closes as it does today. No anchor: a row anchor would push a confirm below the window (confirmPopover.ts:56-59,174-176).
      if (row.status !== "suspended") {
        requestClosePane(row.pane_id);
        return;
      }
      // The record goes with the pane (reconcileSuspended), and with it the only way to resume.
      openConfirmPopover(overlayRoot, canvas, {
        titlePrefix: "Close ",
        titleName: row.title,
        titleSuffix: "?",
        detail: "Cowbell forgets this suspended session. You cannot resume it from Cowbell after this.",
        confirmLabel: "Close pane",
        onConfirm: () => {
          if (paneExists(row.pane_id)) requestClosePane(row.pane_id);
        },
      });
    }

    function openCentre(focusFirstRow = false): void {
      liveMB.clear();
      const generation = ++openGeneration;
      const rows = currentRows();
      statusSessionsEl.classList.add("is-open");
      handle = openSessionsPopover(overlayRoot, statusSessionsEl, rows, {
        onSuspend: (row) => void requestSuspend(row.pane_id),
        onResume: (row) => {
          // Close first: the dispose gives keyboard focus back to the terminal before the pane focus moves.
          handle?.close();
          void resumeAndFocus(row.pane_id);
        },
        onClosePane: closeRow,
        onClose: () => {
          handle = null;
          statusSessionsEl.classList.remove("is-open");
        },
        // A confirm, the auto-opened agent popover or any other overlay replaced the centre: bring it back, unless a newer open happened since.
        onSupersededReopen: () => {
          if (generation === openGeneration) openCentre();
        },
      });
      if (focusFirstRow) handle.focusFirst();
      // macOS measures nothing (platform_macos.rs): skip one `herdr pane process-info` run per row.
      if (IS_MAC) return;
      for (const row of rows) {
        if (row.status === "suspended") continue;
        void invokeSafe<number | null>("agent_private_bytes", { paneId: row.pane_id }).then((bytes) => {
          if (generation !== openGeneration || !handle) return;
          liveMB.set(row.pane_id, toMB(bytes));
          handle.update(currentRows());
        });
      }
    }

    function toggleCentre(focusFirstRow: boolean): void {
      if (handle) handle.close();
      else openCentre(focusFirstRow);
    }

    export function wireSessionsCentre(): void {
      statusSessionsEl.addEventListener("click", () => toggleCentre(false));
      statusSessionsEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          // Also stops the Enter keypress from clicking the row button that now has focus.
          event.preventDefault();
          toggleCentre(true);
        }
      });
      subscribeSnapshot(() => {
        // After every snapshot handler and the rest of the appEvents listener: the suspend reconcile and seenDoneTabs are current.
        queueMicrotask(() => handle?.update(currentRows()));
      });
    }
    ```
  - main.ts (a): `import { wireAgentSuspend } from "./appAgentSuspend";` → that line, followed by `\nimport { wireSessionsCentre } from "./appSessions";`
  - main.ts (b): `  wireAgentSuspend();` → `  wireAgentSuspend();\n  wireSessionsCentre();`. No order comment: the microtask removes the order need.
  - Create `tests/unit/appSessions.test.ts`:
    - The first line is `// @vitest-environment jsdom`. Use real timers. Write one `it` per numbered case.
    - Mocks (hoisted `vi.fn()`s):
      - `../../src/appAgentSuspend` → `{requestResume, requestSuspend}`
      - `../../src/appStatusBar` → `{focusAgentSequence}`
      - `../../src/paneClose` → `{requestClosePane}`
      - `../../src/appApi` → `{invokeSafe}`
      - `../../src/appState` → `{appState: mocks.appState, seenDoneTabs: {effectiveStatus: (_tab: string, s: unknown) => s}}`
      - `../../src/appLookups` → `{workspaceLabel: (id: string) => id, tabLabel: (id: string) => id}`
      - `../../src/appDom` → `{overlayRoot: document.createElement("div"), statusSessionsEl: document.createElement("div"), canvas: document.createElement("canvas")}`
    - Keep these real: `agentSuspend`, `ui/sessionsPopover`, `ui/confirmPopover`, `ui/overlay`, `snapshotBus`, `shortcuts`.
    - Setup:
      - `beforeAll`: append `overlayRoot` and `statusSessionsEl` to `document.body`.
      - Call `wireSessionsCentre()` once at module level.
      - `beforeEach`: reset the mocks. `invokeSafe` resolves `641_728_512`, and `requestResume` resolves `true`. Set `appState.snapshot` to the base snapshot and `appState.settings.suspendedAgents` to `{[P]: record}`.
      - `afterEach`: `while (isOverlayOpen()) closeActiveOverlay();` (counterintuitive 13).
    - Fixtures:
      - `P = "w1:p1"`: suspended, with an exited record and no agent. The record has title "Old task", freedMB 600, cwd `C:\proj`, and the session ID from `appAgentSuspend.test.ts`.
      - `Q = "w1:p2"`: a live idle claude agent, as a full `RawAgent`.
      - `pane(id, workspace_id = "w1", tab_id = "w1:t1")`.
      - `snapshot(panes = [pane(P), pane(Q)], agents = [claude in Q])`, cast through `unknown` to `RawSnapshot`.
      - Helpers: `button(paneId, label)` finds the button with that text in `.session-row[data-pane-id="<paneId>"]`; `centre()` is `document.querySelector(".sessions-popover")`.
    - Cases. Wait with `await vi.waitFor(...)`. For a negative check, flush with `await new Promise((r) => setTimeout(r, 0))`.
      1. Open reads memory for live rows only, and an MB reply keeps the buttons. Click `statusSessionsEl`, then keep `const before = button(Q, "Suspend")` synchronously. Then:
         - `invokeSafe` is called exactly once, with `("agent_private_bytes", {paneId: Q})`.
         - The Q row meta eventually contains `"about 612 MB"`.
         - `button(Q, "Suspend")` `toBe` `before`.
         - The P row meta contains `"freed about 600 MB"`.
         - `statusSessionsEl` has class `is-open`.
      2. Resume focuses after success. Open, then click Resume in the P row:
         - `centre()` is null at once.
         - `focusAgentSequence` is eventually called with `objectContaining({pane_id: P, workspace_id: "w1", tab_id: "w1:t1"})`.
      3. Resume failure does not focus. Set `requestResume` to resolve `false`. Open, click Resume, flush: `focusAgentSequence` is not called.
      4. Resume focuses the pane's place at success, not at the click:
         - Make `requestResume` return a promise with a captured `resolve`. Open, and click Resume in P.
         - Set `appState.snapshot = snapshot([pane(P, "w2", "w2:t1"), pane(Q)])`, then call `resolve(true)`.
         - `focusAgentSequence` is eventually called with `objectContaining({pane_id: P, workspace_id: "w2", tab_id: "w2:t1"})`.
      5. Live rows use the shared flows. Open:
         - Suspend in the Q row calls `requestSuspend` with `Q`.
         - Close in the Q row calls `requestClosePane` with exactly `(Q)` (`toHaveBeenCalledWith(Q)`), and no `.confirm-popover` exists.
      6. Close on a suspended row confirms first, and the centre comes back. Open, then click Close in the P row:
         - `.confirm-popover` exists and its text contains `"Old task"`.
         - `centre()` is null, and `requestClosePane` is not called.
         - Click `.confirm-popover .btn--danger`. Then `requestClosePane` is called once with exactly `(P)`, `centre()` is not null, and `statusSessionsEl` has `is-open`.
      7. Cancel keeps the pane, and the centre comes back. Open, click Close in P, then click the first `.confirm-popover .btn` (Cancel): `requestClosePane` is not called, and `centre()` is not null.
      8. A pane that left the snapshot is skipped. Open and click Close in P. Set `appState.snapshot = snapshot([pane(Q)])`, without a publish. Click `.btn--danger`: `requestClosePane` is not called.
      9. An overlay that replaced the centre gives it back (the agent-popover path). Open. With `const other = () => notifyOverlayClosed(other)`, call `openOverlay(other)`: `centre()` is null. Call `other()`: `centre()` is not null.
      10. A stale reopen does not bring back a closed centre:
          - Open, then click Close in P, so the confirm is open.
          - `statusSessionsEl.click()` opens a newer centre: `centre()` is not null, and `.confirm-popover` is gone.
          - `statusSessionsEl.click()` again, then flush: `centre()` is null.
      11. Snapshot refresh and toggle:
          - Open. Set `appState.snapshot` to the same snapshot with `agents: []`, then `publishSnapshot(it)`.
          - The Q row eventually goes away (`vi.waitFor`; the refresh is a microtask), and the P row stays.
          - A second click on `statusSessionsEl` makes `centre()` null.
      12. A keyboard open focuses the first row button:
          - Dispatch `const ev = new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true})` on `statusSessionsEl`.
          - `centre()` is not null, `ev.defaultPrevented` is `true`, and `document.activeElement` `toBe` `button(P, "Resume")`. P comes first in pane order.
- **lines**: appSessions.ts about 115 added; test about 200 added; index.html 1; appDom.ts 1; main.ts 2
- **exec**: judgment. New files and a mocked async test.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/appSessions.test.ts tests/unit/ui/sessionsPopover.test.ts tests/unit/appAgentSuspend.test.ts`. Expected: tsc silent, then all three files pass with 0 failed, and `Tests 29 passed (29)` (12 + 6 + 11).

### step 9 — wiki and changelog (old step 8, rewritten for the centre)
- **files**: `gui/llm_wiki/areas/agent-suspend.md`, `gui/llm_wiki/map.md`, `gui/llm_wiki/code_map.md`, `gui/llm_wiki/settings.md`, `gui/llm_wiki/areas/macos-port.md`, `gui/llm_wiki/CHANGELOG.md` (dirty, CRLF)
- **edit**: Write in ASD-STE100 style. Take every `file:line` from `grep -n` on the edited files, not from this spec. Do not write the banned tokens of the verify grep: they belong to code that no longer exists.
  - `areas/agent-suspend.md`:
    - Purpose, line 6: replace the sentence with "The user starts both actions from the Sessions centre, the `Sessions` button in the status bar. No shortcut or menu item exists."
    - Key files:
      - Fix the `main.ts` line references.
      - Delete the three bullets at lines 13-15 (shortcut, menu, context menu).
      - Replace the line-16 bullet (`appStatusBar.ts:77` / `ui/statusbar.ts:468`) with:
        - `src/appSessions.ts` (the centre's orchestration),
        - `src/ui/sessionsPopover.ts` (the view),
        - `sessionRows` (`agentSuspend.ts`).
      - Add `crate::platform::process_tree_private_bytes` (`platform_win32.rs`, `platform_macos.rs`).
      - Tests: `appAgentSuspend.test.ts` (11 tests). Drop the menu, context-menu and `agentPopover` test files. Add `sessionsPopover.test.ts` and `appSessions.test.ts`.
    - Flow: suspend, step 1: the Suspend button of a centre row calls `requestSuspend`.
    - Flow: resume, step 1: the Resume button of a suspended row calls `requestResume`. It resolves `true` only on success; the centre then focuses the pane.
    - Failure reasons, line 78: replace the two menu sentences with "The centre runs the full gates. A blocked Suspend shows the reason as a notice."
    - Add a new section "Sessions centre":
      - placement;
      - rows in snapshot pane order;
      - `effectiveStatus`;
      - the MB read once per open with `openGeneration`, skipped on macOS (`IS_MAC`);
      - `update` rebuilds only when ids, statuses or titles change, and otherwise rewrites the meta text;
      - the refresh runs in a `queueMicrotask` after each snapshot;
      - Resume closes the centre, then focuses on success at the re-read place;
      - Close:
        - live rows use `requestClosePane` (idle with no confirm, working or blocked with a confirm, the last pane through the tab confirm);
        - suspended rows confirm first;
        - a gone pane is skipped;
        - the canvas anchor, and why;
      - the reopen through `onSupersededReopen` after any overlay, with the generation guard;
      - Enter or Space focuses the first row button.
    - UI surfaces: replace lines 94-97 with one centre bullet.
    - Limits:
      - Remove the lines about the collapsed Idle group (102), the CSI-u key (108) and the import cycle (111).
      - On line 104, remove "The shortcut is unbound on macOS." and keep the rest.
      - Add:
        - "Step 7 of docs/suspend-resume-spec.md was not built; the centre replaces it. Its steps 4 and 6 were dropped too."
        - "Any overlay that replaces the centre gives it back when it closes: a confirm, the auto-opened agent popover, a menu, a modal."
        - "While the agent popover covers the centre, each agent popover refresh reopens the centre for a moment."
        - "With a pinned agent list, a confirm from the centre takes the one reopen slot; the list does not come back by itself."
        - "A click on Sessions while a confirm from the centre is open closes both. A second click opens the centre."
        - "A suspended row that is the last pane of the last tab gets two confirms."
        - "A Resume success can move focus up to 60 s after the click."
        - "Live MB is unknown on macOS."
        - "A working Claude whose title changes rebuilds its row; a click in that moment can drop."
    - Not verified: add the centre items from step 10.
  - map.md: after the row `| Claude usage bar and statusLine tap | [[usage-statusline]] |`, add `| Suspend or resume a Claude pane, the Sessions centre, freed MB | [[agent-suspend]] |`.
  - code_map.md: after the usage row (line 19), add `| \`src/agentSuspend.ts\`, \`src/appAgentSuspend.ts\`, \`src/appSessions.ts\`, \`src/ui/sessionsPopover.ts\`, \`src-tauri/src/agent_suspend.rs\` | suspend, resume, Sessions centre | [[agent-suspend]] |`.
  - settings.md:
    - Fields: add `suspendedAgents`, and fix the line range of `src/settings.ts`.
    - Edges: add "`suspendedAgents` is `HashMap<String, serde_json::Value>` in Rust: one malformed record must not reset the file; the frontend checks each record."
  - macos-port.md, Edges: add one line: "`process_tree_private_bytes` returns `None` on macOS (`platform_macos.rs`). The suspend confirm says "Frees its memory.", and the Sessions centre skips the MB read (`IS_MAC`, `src/appSessions.ts`)."
  - CHANGELOG.md (CRLF):
    - Insert a new entry directly under `> One line per wiki update. Newest on top.` and its blank line, above `## 2026-11-29 - agent done sound`.
    - The heading is `## 2026-12-01 - suspend, resume and the Sessions centre`. Add 2-3 bullets on persistence, the Rust commands, the platform move, and the centre as the only entry point. The executor writes the bullets.
    - End every new line with CRLF.
    - If the verify shows `w/mixed`, normalize the file: `python -c "import sys; p=sys.argv[1]; b=open(p,'rb').read().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n'); open(p,'wb').write(b)" llm_wiki/CHANGELOG.md`. This is safe: the file was 132 of 132 CRLF.
- **lines**: about 85 changed or added
- **exec**: judgment. Prose and line lookups.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && grep -c "agent-suspend" llm_wiki/map.md llm_wiki/code_map.md && ! grep -nE "collapsed Idle|statusbar.ts:468|appStatusBar.ts:77|agentPopover.test|Ctrl\+Shift\+P|toggleSuspendFocused|agentSuspendMenuItem|paneSuspendMenuItem|appMenuBar|paneContextMenu|appTerminalMouse|menus\.(ts|test)|14 tests|import each other" llm_wiki/areas/agent-suspend.md && ! grep -n "Ctrl+Shift+P" llm_wiki/map.md && grep -c "## 2026-12-01" llm_wiki/CHANGELOG.md && python -c "import sys; b=open(sys.argv[1],'rb').read(); print(b.count(b'\r\n')==b.count(b'\n'))" llm_wiki/CHANGELOG.md && git ls-files --eol llm_wiki/CHANGELOG.md`. Expected:
  - `llm_wiki/map.md:1` and `llm_wiki/code_map.md:1`;
  - no output from either negated grep;
  - `1`;
  - `True`;
  - a line that contains `w/crlf` (not `w/mixed`).

### step 10 — live smoke test (main session, user-gated)
- **files**: none. Afterwards, write the results into the "Not verified" section of `llm_wiki/areas/agent-suspend.md`.
- **edit**: none
- **lines**: 0
- **exec**: judgment. A live system; it needs the user's consent and observation.
- **procedure**:
  1. **Gate.**
     - Ask the user for consent. Ask for the label `$LABEL` of a throwaway workspace with exactly one pane and nothing running.
     - Ask the user to quit the installed Cowbell: `tauri-plugin-single-instance` would only focus it.
     - In Herdr (`$HERDR_ENV=1`): `pane split --no-focus`, then `pane run` with `cd /c/Users/Reinaldo/Backend/herdr/gui && npm run tauri dev`, then `pane wait-output --regex` on the dev-server ready line, then `pane read`.
  2. **Target.** Resolve it live; never reuse an earlier value.
     - `W=$(herdr workspace list | python -c "import sys,json; ws=[w['workspace_id'] for w in json.load(sys.stdin)['result']['workspaces'] if w['label']=='$LABEL']; assert len(ws)==1, ws; print(ws[0])")`
     - `herdr pane list --workspace "$W"` must list exactly one pane. That pane is `P`; note its `tab_id` as `PT`.
     - Stop if `P` equals `$HERDR_PANE_ID`, or if `herdr agent list` already has `P`.
  3. **Start Claude.**
     - `T=K-$(python -c "import secrets; print(secrets.token_hex(4))")`
     - `herdr agent start smoke --kind claude --pane "$P"`
     - `herdr agent prompt smoke "Remember the code $T. Reply with exactly OK." --wait`
     - Note `S`, the `agent_session.value` of `P` in `herdr agent list`.
  4. **Suspend a hidden pane from the centre.**
     - Click another workspace in the sidebar, so `P` is hidden. `herdr workspace list` shows `W` with `focused: false`.
     - Click `Sessions`, right of the agent counts. The `P` row reads `<title>` / `$LABEL · <tab> · idle · about N MB`. N shows within a few seconds, and the buttons do not flicker when it arrives.
     - Click Suspend. The confirm reads "Suspend <title>?" and "Frees about N MB…". The user checks the title, then clicks Suspend.
     - The centre comes back as soon as the confirm closes.
     - Within 10 s, the notice "Suspended <title>. Freed about N MB." shows. The `P` row turns `suspended · freed about N MB`, with Resume and Close, in the same position.
     - `herdr agent list` has no `P`.
     - `%APPDATA%\herdr-gui\settings.json` has `suspendedAgents["P"].exited == true`.
     - `herdr workspace list` still shows `W` with `focused: false`: the suspend moved no focus.
  5. **Resume and focus.**
     - Another workspace still has focus. Open the centre and click Resume on `P`.
     - The centre closes at once, and "Resuming <title>…" stays until herdr answers.
     - Within 60 s, all of these hold:
       - `herdr agent list` shows `P` with value `S`.
       - `herdr workspace list` shows `W` with `focused: true` and `active_tab_id == PT`.
       - `herdr pane list --workspace "$W"` shows `P` with `focused: true`.
     - Memory proof:
       - `herdr agent prompt "$P" "What code did I ask you to remember? Reply with it followed by -RECALLED, nothing else." --wait`
       - `herdr agent read "$P" --source recent-unwrapped --lines 40 --format text | grep -c -- "$T-RECALLED"` prints 1 or more.
     - The record for `P` is gone from settings.json.
  6. **Close from the centre.**
     - If `W` must survive, first use "Split Right" in `P`'s context menu, so `P` is not the last pane.
     - Open the centre and click Close on the `P` row. An idle Claude closes with no confirm.
     - `P` leaves `herdr pane list`, and its row leaves the open centre on the next snapshot.
     - If `P` was the last pane, expect the "Close the last tab of $LABEL?" confirm. Click "Close workspace" only if the user agreed.
  7. **Optional probes.**
     - Click Suspend on a working Claude: the notice "Claude is working" shows, and nothing is typed. Click Close: the confirm "Close the pane running claude?" appears. Click Cancel; the centre comes back.
     - Suspend a Claude, then click Close on its suspended row. The confirm "Close <title>?" appears. Click Cancel. The centre comes back, and the row is unchanged.
     - Keyboard: in the dev webview console, run `document.getElementById('status-sessions').focus()`, then press Space. The centre opens with focus on the first row button. No confirm, notice or resume starts. Press Esc to close it. Repeat with Enter.
     - Keep the centre open while another agent finishes in an unseen tab. The agent popover replaces the centre. Record whether the centre comes back when the agent popover closes (Risk 1).
  8. **Clean up.** Close the dev Cowbell pane. Record in the wiki: the herdr version (0.9.5 at planning time), N, the focus results and the probe results.
- **verify**:
  - After 4: `herdr agent list | grep -c "\"pane_id\":\"$P\""` gives `0`.
  - After 5: it gives `1`. Also, `herdr workspace list | python -c "import sys,json; print([(w['focused'], w['active_tab_id']) for w in json.load(sys.stdin)['result']['workspaces'] if w['workspace_id']=='$W'])"` gives `[(True, '<PT>')]`.
  - After 5: `herdr agent read "$P" --source recent-unwrapped --lines 40 --format text | grep -c -- "$T-RECALLED"` gives `1` or more.

---

## Overall verify
`cd /c/Users/Reinaldo/Backend/herdr/gui && set -o pipefail && npx tsc --noEmit && npx vitest run 2>&1 | tail -4 && cd src-tauri && cargo check -p herdr-gui && cargo test -p herdr-gui 2>&1 | grep -E "^test result" && cargo clippy --workspace -- -D warnings && rustfmt --check --edition 2021 src/settings.rs src/engine.rs src/agent_suspend.rs src/platform_win32.rs src/platform_macos.rs && [ -z "$(cargo fmt --check 2>&1 | grep '^Diff in' | grep -v conn.rs)" ] && ! grep -qE "cfg\((not\()?windows" src/agent_suspend.rs && echo ALL-OK`

Expected:
- tsc prints nothing.
- `Test Files 90 passed (90)` and `Tests 1209 passed (1209)`, which is 1191 − 3 + 21 (3 `sessionRows` + 6 popover + 12 centre). If step 0 recorded another baseline B, expect B + 18.
- cargo check Finished.
- Every `test result: ok.` line has 0 failed. The lib count is about 451 on Windows (443 + 7 + 1). The settings test was extended, not added.
- clippy Finished with no warnings.
- rustfmt prints nothing, and no `Diff in` names a file other than `conn.rs`.
- `ALL-OK`.

Do not gate on the full `cargo fmt --check`: it already fails on dirty `conn.rs:466`. `vite build` and the `herdr-wire` tests run only in CI. The live pass is step 10.

## Risks and items not verified
1. Overlays that replace the centre.
   - A done in an unseen tab auto-opens the agent popover over the centre (`appDoneNotifications.ts:46`). The centre comes back when the agent popover closes, but a click in flight at the swap lands on the agent popover.
   - Any other overlay (menu, hover popover, modal) also gives the centre back.
   - With a pinned agent list, a confirm from the centre overwrites the list's one reopen slot (`overlay.ts:37,80`), so the list stays closed until the user clicks the agent counts.
   - Step 10.7 probes the agent popover case.
2. A Resume success can move focus up to 60 s after the click, while the user types somewhere else. The design chose this.
3. A working Claude whose title changes rebuilds its row, and a click that lands in that moment can drop. MB replies and `where` changes no longer rebuild. Idle rows, the usual suspend targets, are stable.
4. The Win32 code is compiled for the first time in step 2. The macOS stub and the CI macOS job were not run here.
5. Inherited from the old spec and still not verified live:
   - `/exit` frees the MCP children;
   - `--resume` works on pwsh 7;
   - `/exit` may briefly show `working`;
   - text typed at the shell prompt breaks the resume.
6. The overall verify runs on the dirty tree; CI builds the commit. The feature imports only code that is clean at HEAD:
   - `keyEvent` (HEAD `appTerminalInput.ts:37`);
   - `invokeSafe` and `invokeOk` (HEAD `appApi.ts:35,47`);
   - `engine.rs` and `usage.rs`.
   It does not use the dirty `CONNECT_DENIED_HINT` hunks or `conn.rs`. A build from a clean checkout of the commit was not run.
7. Commits (decision C). No step commits. When the user asks, commit on `feat/session-centre`, list the staged files first, and stage only the feature:
   - the four new files;
   - the untracked feature files: `agentSuspend.ts`, `appAgentSuspend.ts`, `agent_suspend.rs`, their two tests, `llm_wiki/areas/agent-suspend.md`;
   - the clean edited files;
   - with `git add -p`: only the end-of-file hunks of `platform_*.rs`, and the new CHANGELOG entry. The CHANGELOG needs a manual hunk edit (`e`) because the entry touches the uncommitted 2026-11-29 entry.
   `conn.rs` stays out of the commit: it is dirty and fails `cargo fmt --check` at `conn.rs:466`, which CI runs (`package.json:13`). These stay out too:
   - the other dirty files: `commands.rs`, `memory.rs`, `appDoneNotifications.ts`, `appSidebarResize.ts`, `appTerminalInput.ts`, `render/renderer.ts`, and the `CONNECT_DENIED_HINT` hunks;
   - the unrelated untracked files: `notifications/cowbellSound.ts`, `claudeModels.ts`, `public/done-sound.ogg`, their tests, `render/resizeDedupe.test.ts`, `docs/*`.
   Per `gui/CLAUDE.md:20`, the wiki goes in the same commit as the code.

Skipped on purpose:
- A row click to focus a live pane
- A disabled Suspend button with a reason (`requestSuspend`'s notice covers it)
- Batching MB replies
- A keyboard shortcut or menu item for suspend or for the centre (decision B)
- MB text on macOS
- Focus in the centre after a reopen (focus goes to the terminal)
- Merging the two confirms for a suspended last pane

Not checked:
- CI on macOS.
- A build of the commit without the dirty files.
- Whether `cargo fmt` on Windows visits the cfg-gated `platform_macos.rs` (the scoped rustfmt covers it).
- The full vitest and cargo baselines were not re-run for this amendment. Only tsc (10 errors), the scoped rustfmt and `cargo fmt --check` were re-run on `feat/session-centre`. Step 0 re-records them.