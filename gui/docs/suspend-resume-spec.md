# Spec: Suspend / Resume of a Claude agent pane (Cowbell GUI)

## Header

**goal**: Ctrl+Shift+P (and two menu items) suspends the focused Claude pane, which frees its memory (Claude and its MCP servers) and keeps the pane, tab and workspace. The same key resumes the same conversation in the same pane.

**deliverables**

- Create (6):
  - `gui/src/agentSuspend.ts`: the pure gate and record layer.
  - `gui/src/appAgentSuspend.ts`: orchestration.
  - `gui/src-tauri/src/agent_suspend.rs`: the commands `herdr_cli` and `agent_private_bytes`, with tests.
  - `gui/tests/unit/agentSuspend.test.ts`.
  - `gui/tests/unit/appAgentSuspend.test.ts`.
  - `gui/llm_wiki/areas/agent-suspend.md`.
- Touch, with clean files:
  - `gui/src/settings.ts`, `gui/src-tauri/src/settings.rs`, `gui/src-tauri/Cargo.toml` (windows features only), `gui/src-tauri/src/engine.rs` (one word)
  - `gui/src/shortcuts.ts`, `gui/src/ui/menus.ts`, `gui/tests/unit/ui/menus.test.ts`, `gui/src/appMenuBar.ts`
  - `gui/src/ui/paneContextMenu.ts`, `gui/tests/unit/ui/paneContextMenu.test.ts`, `gui/src/appTerminalMouse.ts`, `gui/src/main.ts`, `gui/tests/unit/ui/agentPopover.test.ts`
  - Wiki: `map.md`, `code_map.md`, `settings.md`, `areas/keyboard.md`, `CHANGELOG.md`
- Touch, with dirty files (they already hold uncommitted, unrelated work). Edit only the named hunks and never rewrite a whole file:
  - `gui/src/appStatusBar.ts`: 1 import, inserted after the clean line 8 (`import { requireConnected } from "./appConnectionGuard";`), and the `agentPopoverRows` tail.
  - `gui/src/ui/statusbar.ts`: 3 small hunks.
  - `gui/src-tauri/src/lib.rs`: 1 `pub mod` line and 2 handler lines.
- Must stay untouched:
  - `gui/src/usage.ts` and the untracked `gui/src/claudeModels.ts`. The suspend code copies the 64× Ctrl+U clear and the 300 ms delay, and imports neither file.
  - `gui/src/paneChrome/paneChrome.ts` and `gui/src/style.css`: v1 has no pane header chip.
  - `AgentStatus` in `gui/src/agents.ts:9`.
  - All herdr core under `../src`.
- Every touched file is CRLF (`core.autocrlf=true`). Keep the line endings. New files may be LF, and git normalizes them.

**contracts**

| Contract | Exact shape | Source |
|---|---|---|
| Tauri `herdr_cli` | `invoke("herdr_cli", { op: { op: "agent_list" } })` or `{ op: { op: "resume_claude", pane_id, session_id } }`. The inner keys stay snake_case, because Tauri camelCases top-level argument names only. Returns the CLI `result` object. Errors are `ApiError {code, message}`. | new `agent_suspend.rs`; `ApiError` at `src-tauri/src/commands.rs:182-186` |
| Tauri `agent_private_bytes` | `invoke("agent_private_bytes", { paneId })` returns `number \| null` (bytes, commit charge) | new `agent_suspend.rs` |
| CLI argv: list | `herdr agent list` returns stdout `{"id":"cli:agent:list","result":{"agents":[{pane_id, agent, agent_status, cwd, agent_session:{agent:"claude",kind:"id",source:"herdr:claude",value:"<uuid>"}, title?, ...}],"type":"agent_list"}}`. There is no `foreground_cwd` key. | live responses 2026-11-20, herdr 0.9.3 |
| CLI argv: resume | `herdr agent start cowbell-<ms hex> --kind claude --pane <P> --timeout 60000 -- --resume <id>` | `herdr agent start --help` (live); herdr `src/cli/agent/bindings.rs:266-268` |
| CLI argv: memory | `herdr pane process-info --pane <P>` returns `result.process_info.foreground_processes[0].pid`. On Windows that entry is `claude.exe`. | live response for `w1W:p1`; herdr `src/platform/windows.rs:1967-1972` |
| CLI output | Exit 0: one JSON line on stdout. Exit 1: `{"id":..,"error":{"code","message"}}` on stderr. Exit 2: usage text. Start error codes used here: `agent_pane_busy`, `agent_not_ready`, `agent_start_failed` (herdr `src/cli/agent.rs:440-460`), and `timeout` with the message "timed out waiting for agent startup" (herdr `src/cli/agent.rs:553-559`). | herdr `src/cli.rs:730-738` |
| Agent name rule | `[a-z][a-z0-9_-]{0,31}`, unique among live agents | herdr `src/app/agents.rs:15-20,165-171` |
| Pane must be an idle shell | `agent_pane_busy` only when the shell has descendants. Text typed at the prompt is not checked. | herdr `src/app/agents.rs:187-195,423-429`; `src/platform/windows.rs:1697-1708` |
| Agent target | `agent prompt` and `agent read` accept a pane id when an agent runs in that pane | herdr `src/app/terminal_targets.rs:74-85` |
| Settings field | TS `suspendedAgents: Record<string, SuspendedAgent>`; Rust `suspended_agents: HashMap<String, serde_json::Value>`; wire key `suspendedAgents` | `src-tauri/src/settings.rs:24-25` (`rename_all = "camelCase"`) |
| `SuspendedAgent` | `{ sessionId: string; cwd: string; title: string; suspendedAt: number; freedMB: number \| null; exited: boolean }` | new `agentSuspend.ts` |
| Dormant window | `DORMANT_MS = 60_000`: a record with `exited:false` older than `suspendedAt + DORMANT_MS` is dropped | new `agentSuspend.ts` |
| Shortcut | id `agents.toggleSuspend`, menu `Agents`, `Ctrl+Shift+P`, `combo(true, true, false, "KeyP")` | `src/shortcuts.ts` |
| send_input | `invokeOk("send_input", { paneId, events })` targets any pane, not only the focused one | `src-tauri/src/commands.rs:225-234`; herdr `src/server/pane_input.rs:326-331` |

**edge cases**

- **Claude still runs during the exit window.** A "drop the record when an agent is in P" rule would delete the new record on the first snapshot. The record carries `exited:false` until the agent leaves P, so the rule now reads "drop only when `exited && agent in P`". Evidence: `snapshotBus` fans out each snapshot (`src/appEvents.ts:27`).
- **The session id disappears on exit.** herdr clears it when Claude exits (herdr `src/terminal/state.rs:551-560`). So the record is saved with an awaited `saveSettings`, never with the 150 ms debounce (`src/appState.ts:79-87`), before any key goes out. A failed save aborts the suspend.
- **The exit times out after 10 s.**
  - The record stays dormant: not visible, because an agent is still in P.
  - An error notice names the dialog hazard and the 1-minute window.
  - A late exit within `DORMANT_MS` (60 s after `suspendedAt`) flips the record to visible.
  - `reconcileSuspended` drops a record that still has `exited:false` 60 s after `suspendedAt`. It checks age before it flips anything, so a late exit after that minute never shows a session id that may be old by then.
  - A new suspend may overwrite the record once the timer has ended.
  - There is never a hard kill. `TerminateProcess` on the `process-info` pid ends only `claude.exe`. Its MCP servers stay alive as orphans (Windows ends no process tree without a job), so the memory is not freed. Claude also skips its own exit path (the final session write and the SessionEnd hooks).
- **The GUI quits or reloads inside the exit window.** The timer dies with the page, and the saved record keeps `exited:false`. After the restart, the first snapshot flips the record if Claude has exited. If Claude still runs, `DORMANT_MS` drops the record. Without the age rule, the record would wait forever.
- **`/exit` is sent as a prompt.** Ctrl+E reaches only the end of the cursor's line, so a draft line after the cursor joins `/exit`, and Enter can submit it as a prompt that starts a paid turn. If the agent in P turns `working` while its exit timer runs, `onSnapshot` drops the record and shows "Not suspended: Claude got the text as a prompt and started a turn. Check the pane." `runSuspend` sends no more keys once the record is gone.
- **"Switch model?" dialog.** herdr reports it as `done` (`llm_wiki/areas/usage-statusline.md:66`). The `/exit` keys can land in the dialog. Mitigation is only the timeout notice. This is a documented limit.
- **`claude --resume` starts, then exits.** The CLI then fails with `agent_start_failed` (herdr `src/cli/agent.rs:451-460`). But a snapshot taken while Claude ran would see `exited && agent in P` and drop the record before the error arrives. The `resuming` set keeps the pane out of `reconcileSuspended` until the CLI returns. `requestResume` deletes the record on success and keeps it on failure.
- **herdr restarts while a pane is suspended.** Pane ids persist across restore (herdr `src/persist/restore.rs:339-402`). The pane comes back as a plain shell, the record still matches, and Resume is offered. The cwd check guards against a pane id that now belongs to an unrelated pane.
- **Transient empty snapshot.** `onSnapshot` returns early on `panes.length === 0`, so a starting server cannot wipe every record as "pane gone".
- **cwd forms differ.** `process-info` gives `...voice-transcriber-to-text\` while `agent list` gives `...voice-transcriber-to-text` (live). `sameCwd` changes `\` to `/`, strips the trailing `/` and lowercases.
- **Same session already live in another pane.** Checked with `agent list` (`agent_session.value`).
- **The user `cd`s away while suspended.** Resume shows "Claude keeps this session in <cwd>. Change to that folder in the pane, then resume."
- **Text typed at the pane's shell prompt.** `agent_pane_busy` checks only for shell descendants (herdr `src/app/agents.rs:187-195`, `src/platform/windows.rs:1697-1708`). Input validation does nothing on Windows (herdr `src/pane.rs:3682-3686`). herdr writes its launch line plus Enter into the pane (herdr `src/app/agents.rs:201,222`, `src/app/api_helpers.rs:60-67`), so the shell runs the typed text joined with that line. Claude does not start, and the CLI fails with `timeout` after up to 60 s. `resumeFailureText` names this cause. A sticky "Resuming <title>…" notice stays until the CLI returns, because a normal notice is removed after 4 s (`src/appApi.ts:8`).
- **A leftover child process in the pane.** herdr returns `agent_pane_busy`, mapped to a visible sentence.
- **A second Resume press while one runs.** It shows "Still resuming <title>…" and sends nothing.
- **Malformed record in `settings.json`.** Untyped on the Rust side, so the file still loads. `reconcileSuspended` drops the bad record on the next snapshot. That includes a non-number `suspendedAt`, which would otherwise turn the age rule into `NaN` and never fire. A typed struct would make `load_settings_from` mark the whole file corrupted and reset every setting (`src-tauri/src/settings.rs:150-156`).
- **`pane.move` to another workspace.** The public pane id contains the workspace id (herdr `src/workspace.rs:143-145`). So the moved pane gets a new id, the old id leaves `snapshot.panes`, and reconcile drops the record. The session can then be resumed only by hand.
- **Ctrl+Shift+P inside terminal apps.** The GUI router takes the key in every pane, so terminal apps that read CSI-u keys no longer get Ctrl+Shift+P.
- **The agent name is visible.** A resumed agent is named `cowbell-<ms hex>` in herdr (`herdr agent list`, the TUI).
- **Plain shell panes.** The context menu gets the suspend item only for a pane that runs Claude or shows as suspended (`paneSuspendMenuItem`). A plain shell pane has no dead entry.

**counterintuitive**

1. The GUI client socket cannot call `agent.list`, `agent.start` or `pane.process_info`: all three are `client_shell=false` (herdr `src/api/schema.rs:81,90,98`), and `decode_endpoint_request` rejects them (herdr `src/server/client_transport.rs:99-103`). Spawning the CLI is required. The precedent is `engine::stop_server` (`src-tauri/src/engine.rs:453`). The CLI inherits `HERDR_SESSION`/`HERDR_SOCKET_PATH`, the same variables `socket::client_socket_path` reads (`src-tauri/src/socket.rs:32-40`).
2. `pane get` is not needed. `agent list` already holds `agent_session.value`, `agent_status` and `cwd`, and it is also the source for the "same session live elsewhere" check (live response).
3. The snapshot `RawAgent` has no session id and no cwd (herdr `src/protocol/wire.rs:1070-1086`). The menu items can gate synchronously only on not-claude, working, blocked and not-idle. "No session id yet" appears as a notice after the click. This deviates from the brief.
4. **There is no sidebar agent row.** `src/ui/sidebar.ts:2` says "no agents section". The surface the brief means is the agent popover row (`buildAgentRowEl`, `src/ui/statusbar.ts:458`). Suspended rows get `agent_status:"idle"`, so they land in the collapsed "N idle" group (`statusbar.ts:514-517`).
5. **Ctrl+Shift+P is free in the GUI router.**
   - There is no table entry (`src/shortcuts.ts:59-341`).
   - The perf HUD uses Ctrl+Shift+Alt+P (`src/appMenuBar.ts:484`), and `matchesCombo` requires `alt` to match (`shortcuts.ts:541-548`).
   - `tauri-plugin-prevent-default`'s PRINT flag calls preventDefault on Ctrl+Shift+P (plugin `src/lib.rs:307-309`), exactly as FIND does on Ctrl+Shift+G and RELOAD on Ctrl+Shift+R. Both of those already work as GUI shortcuts (`view.sourceControl`, `run.hotReload`), because preventDefault does not stop the capture router.
   - On macOS the shortcut is unbound: there is no `MAC_ENTRIES` row.
6. Step 6 closes an import cycle: `appTerminalMouse` → `appAgentSuspend` → `appTerminalInput` → `appTerminalMouse` (`appTerminalInput.ts:12`). The cycle is harmless, because only function bodies use these imports. No top-level statement in `appAgentSuspend.ts` reads `keyEvent` or any other import; module state is only `new Map()`, `new Set()` and number constants. Keep it that way.
7. herdr `agent start` waits up to `--timeout` (default 30 s, herdr `src/cli/agent.rs:266`). The Rust timeout (75 s) must exceed the 60 s passed in, or `kill_on_drop` kills the CLI mid-wait.
8. Adding `windows` crate features changes no `Cargo.lock`, because the lock holds versions, not features. Both features exist in `windows-0.61.3` (`Cargo.toml:613,647` of that crate).
9. New required `MenuBarContext` members break `tests/unit/ui/menus.test.ts:17-70` under strict tsc. That one fixture line is part of step 6. `PaneContextMenuCallbacks.suspendItem` is optional, so `paneContextMenu.test.ts` needs no fixture edit. Step 6 adds two test cases there only so that its verify can fail.
10. **The exit goes through `/exit` typed with `send_input`, not a kill and not exit keys.**
    - `TerminateProcess` on the `process-info` pid loses: it ends `claude.exe` only and leaves the MCP servers running (see "never a hard kill").
    - Claude's exit keys (Ctrl+C or Ctrl+D) lose: they need a second press inside a short time window, and the first Ctrl+C only clears a non-empty prompt. That depends on timing. `/exit` is one explicit command with no timing window. (This describes Claude Code's own UI; it was not verified here.)
11. After `agent start ... -- --resume <id>`, the `agent_session.value` that `agent list` reports for the pane comes from the launch arguments (herdr `src/app/agents.rs:163-164,226-227`). It matches even if Claude opened a new conversation. So the live acceptance proves memory with a code word, not with the session id.

**rejected alternative**: Extend herdr's client-shell allowlist (`client_commands.rs`) so the GUI could call `agent.list` and `agent.start` over its socket. It lost because it changes herdr core outside `gui/` and falls under the frozen endpoint-contract rules in `AGENTS.md` ("Stable client endpoint contract"). The CLI path needs no protocol change.

**acceptance**

- Offline, from `gui/`:
  `npx tsc --noEmit && npx vitest run && cargo test -p herdr-gui && cargo clippy -p herdr-gui --all-targets -- -D warnings && rustfmt --check --edition 2021 src-tauri/src/agent_suspend.rs`
- Live: step 9 (main session, user-gated). Pass condition, in order:
  1. `herdr agent list` loses `P` after the suspend.
  2. `settings.json` holds `suspendedAgents["<P>"].exited == true`.
  3. After Resume, `herdr agent list` shows `P` again with the same `agent_session.value`. This is necessary but not sufficient (counterintuitive 11).
  4. Memory proof: `herdr agent prompt "$P" "What code did I ask you to remember? Reply with it followed by -RECALLED, nothing else." --wait`, then `herdr agent read "$P" --source recent-unwrapped --lines 40 --format text | grep -c -- "$T-RECALLED"` prints `1` or more. The string `$T-RECALLED` never appears in the pane before the resume, so a new conversation cannot print it.
  5. The record is gone from `settings.json`.

**ui direction** (the caller's elements only; no tone scores were given)

- Popover row: hollow idle dot with `aria-label="suspended"`, and meta text "suspended".
- Menus: "Resume Agent", or "Suspend Agent", or "Suspend Agent (<reason>)" disabled. Hint Ctrl+Shift+P. The pane context menu shows the item only on Claude panes and suspended panes.
- Confirm: "Suspend <title>?" / "Frees about X MB. Unsent text in the prompt is discarded." / [Cancel] [Suspend]. Cancel has focus (existing `openConfirmPopover`).
- The MB figure is private bytes (commit charge), not resident RAM, so every text says "about X MB".
- Notices:
  - "Suspended <title>. Freed about X MB."
  - "Resuming <title>…": sticky until herdr answers.
  - "Still resuming <title>…" on a second press.
  - "Not suspended: Claude got the text as a prompt and started a turn. Check the pane."
  - The 10 s timeout error, and each block reason.

**smallest-change check**

- s0: Without a baseline, failures that already exist in the dirty tree would be blamed on this work.
- s1: The pure gate and record logic needs a home that can be tested. No existing module owns pane-session records.
- s2: serde drops unknown fields, so the Rust field is the only way the record survives a save.
- s3: No existing command runs the herdr CLI with arguments or reads process memory. This step reuses `locate_herdr` (cached once), `apply_no_window` and `run_output_with_timeout`.
- s4: The shortcut table is the single source for routing and hints.
- s5: The flow (CLI calls, confirm, keys, snapshot reconcile) has no existing owner. It reuses `openConfirmPopover`, `send_input`, `keyEvent`, `subscribeSnapshot`, and the `#error-notices` container and classes for the sticky notice.
- s6: The Agents menu and the context menu are the two entry points the brief requires. This step reuses `MenuItemSpec`. `paneSuspendMenuItem` keeps plain shell panes free of a dead item without changing `MenuBarContext`.
- s7: Suspended panes leave `snapshot.agents`. Only the popover rows can keep them listed.
- s8: The repo rule says each code change gets a wiki update (`gui/CLAUDE.md`).
- s9: Several behaviours cannot be verified offline (see Risks) and need a live run.

---

## Steps

### step 0: record the baseline before any edit
- **files**: none
- **edit**: none. Run the acceptance command and save any failing test names or clippy lints. Those belong to the existing dirty tree, not to this work. `llm_wiki/build-test.md` notes an `fmt` diff in `commands.rs`, which is why `fmt` is scoped to the new file.
- **lines**: 0
- **exec**: mechanical. Fixed command, no choice.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit; npx vitest run 2>&1 | tail -5; cargo clippy -p herdr-gui --all-targets -- -D warnings 2>&1 | tail -5`. Expected output: whatever the baseline is. Record it.

### step 1: pure gate and record layer, with tests
- **files**: create `gui/src/agentSuspend.ts` and `gui/tests/unit/agentSuspend.test.ts`
- **edit**: Create `gui/src/agentSuspend.ts` with this text:
```ts
// Suspend / Resume of a Claude agent pane: the pure gate and record layer.
// "Suspended" is GUI-local: `AgentStatus` (agents.ts:9) mirrors herdr's wire
// enum and never gets it. A record keeps what herdr forgets when Claude
// exits: herdr clears the session id then (herdr src/terminal/state.rs:551-560).

import type { AgentStatus } from "./agents";
import type { RawAgent, RawPane } from "./appTypes";
import { MODIFIER_CONTROL } from "./input/keymap";

/** One suspended pane: `settings.suspendedAgents[pane_id]`. */
export interface SuspendedAgent {
  sessionId: string;
  /** Claude's folder: `claude --resume <id>` finds the session only there. */
  cwd: string;
  title: string;
  /** Epoch ms. Starts the `DORMANT_MS` window. */
  suspendedAt: number;
  /** Measured before the suspend; `null` when not known. */
  freedMB: number | null;
  /** `false` from the store until the agent leaves the pane. */
  exited: boolean;
}

export type SuspendedAgents = Record<string, SuspendedAgent>;

/** One entry of `herdr agent list` (herdr `AgentInfo`, src/api/schema/agents.rs:210). */
export interface CliAgent {
  pane_id: string;
  agent?: string;
  agent_status: AgentStatus;
  cwd?: string;
  agent_session?: { agent: string; kind: string; value: string };
}

/** Claude session ids are UUIDs. The id goes on a command line, so no leading `-`. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Ctrl+U presses that empty the prompt: the same count as the model switch (`claudeModels.ts`). */
const PROMPT_CLEAR_KEYS = 64;

/** How long a record may wait for Claude to exit. After it, the keys did not
 * work (a dialog took them, or the GUI restarted in the window), and a late
 * exit must not offer a session id that can be old by then. */
export const DORMANT_MS = 60_000;

/** Why this agent cannot be suspended now, from the snapshot alone, or `null`. */
export function suspendSnapshotReason(agent: { agent?: string | null; agent_status: AgentStatus } | undefined): string | null {
  if (agent?.agent !== "claude") return "Not a Claude Code pane";
  if (agent.agent_status === "idle" || agent.agent_status === "done") return null;
  if (agent.agent_status === "working") return "Claude is working";
  if (agent.agent_status === "blocked") return "Claude is waiting for you";
  return "Claude is not idle";
}

/** The full gate on a `herdr agent list` entry: the snapshot gate, a session id and a folder. */
export function suspendBlockReason(agent: CliAgent | undefined): string | null {
  const reason = suspendSnapshotReason(agent);
  if (reason) return reason;
  const session = agent?.agent_session;
  if (session?.agent !== "claude" || session.kind !== "id" || !SESSION_ID.test(session.value)) {
    return "Claude has no session id yet";
  }
  if (!agent?.cwd) return "The pane folder is unknown";
  return null;
}

/** `send_input` events that empty Claude's prompt and type `/exit`, without
 * Enter: the caller waits, then sends Enter. `key` is `keyEvent` from
 * `appTerminalInput.ts`, passed in so this module stays pure. */
export function suspendEvents(key: (code: unknown, modifiers: number) => unknown): unknown[] {
  const ctrl = (char: string) => key({ Char: char }, MODIFIER_CONTROL);
  // shortcut: Ctrl+E reaches only the end of the cursor's line, so draft lines after the cursor survive and join `/exit` (as in the model switch), upgrade when Claude Code gets a clear-input key.
  return [ctrl("e"), ...Array.from({ length: PROMPT_CLEAR_KEYS }, () => ctrl("u")), { TextCommit: "/exit" }];
}

export function toMB(bytes: number | null | undefined): number | null {
  return typeof bytes === "number" && bytes > 0 ? Math.round(bytes / 1_048_576) : null;
}

export function suspendDetail(freedMB: number | null): string {
  const frees = freedMB ? `Frees about ${freedMB} MB.` : "Frees its memory.";
  return `${frees} Unsent text in the prompt is discarded.`;
}

export function suspendedNotice(record: SuspendedAgent): string {
  return record.freedMB ? `Suspended ${record.title}. Freed about ${record.freedMB} MB.` : `Suspended ${record.title}.`;
}

function isRecord(value: unknown): value is SuspendedAgent {
  const r = value as Partial<SuspendedAgent> | null;
  return (
    typeof r?.sessionId === "string" &&
    SESSION_ID.test(r.sessionId) &&
    typeof r.cwd === "string" &&
    typeof r.title === "string" &&
    typeof r.suspendedAt === "number" &&
    typeof r.exited === "boolean"
  );
}

/** Panes that show as suspended: a valid, exited record and no agent in the pane. */
export function visibleSuspendedPaneIds(records: SuspendedAgents, agents: readonly Pick<RawAgent, "pane_id">[]): string[] {
  return Object.keys(records).filter(
    (id) => isRecord(records[id]) && records[id].exited && !agents.some((a) => a.pane_id === id),
  );
}

export interface ReconcileResult {
  records: SuspendedAgents;
  /** Records whose agent left the pane in this snapshot. */
  exited: string[];
  changed: boolean;
}

/** One snapshot against the records. A record goes when it is malformed, its
 * pane is gone, an agent runs in its pane again after the exit (resumed, or a
 * new `claude`), or Claude did not exit within `DORMANT_MS`. The age check
 * runs before the flip, so a late exit after the window never shows a record.
 * A record in `keep` (a Resume in flight) stays as it is. */
export function reconcileSuspended(
  records: SuspendedAgents,
  panes: readonly Pick<RawPane, "pane_id">[],
  agents: readonly Pick<RawAgent, "pane_id">[],
  now: number,
  keep: ReadonlySet<string>,
): ReconcileResult {
  const next: SuspendedAgents = {};
  const exited: string[] = [];
  let changed = false;
  for (const [id, record] of Object.entries(records)) {
    if (keep.has(id)) {
      next[id] = record;
      continue;
    }
    const agentLive = agents.some((a) => a.pane_id === id);
    if (
      !isRecord(record) ||
      !panes.some((p) => p.pane_id === id) ||
      (record.exited && agentLive) ||
      (!record.exited && now - record.suspendedAt > DORMANT_MS)
    ) {
      changed = true;
      continue;
    }
    if (!record.exited && !agentLive) {
      next[id] = { ...record, exited: true };
      exited.push(id);
      changed = true;
      continue;
    }
    next[id] = record;
  }
  return { records: next, exited, changed };
}

/** `\` to `/`, no trailing `/`, lower case (a copy of `normalizeCwd` in `usage.ts`). */
export function sameCwd(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** Why `record` cannot be resumed in `paneId` now, or `null`. `live` is `herdr agent list`. */
export function resumeBlockReason(
  record: SuspendedAgent | undefined,
  pane: Pick<RawPane, "cwd" | "foreground_cwd"> | undefined,
  paneId: string,
  live: readonly CliAgent[],
): string | null {
  if (!isRecord(record)) return "No suspended Claude session for this pane";
  if (!pane) return "The pane is gone";
  if (live.some((a) => a.pane_id === paneId)) return "An agent already runs in this pane";
  if (live.some((a) => a.agent_session?.value === record.sessionId)) return "This Claude session already runs in another pane";
  const cwd = pane.foreground_cwd ?? pane.cwd;
  if (!cwd) return "The pane folder is unknown";
  if (!sameCwd(cwd, record.cwd)) return `Claude keeps this session in ${record.cwd}. Change to that folder in the pane, then resume.`;
  return null;
}

/** A failed Resume in words. `err` is the Rust `ApiError` ({code, message}). */
export function resumeFailureText(err: unknown): string {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  if (code === "agent_pane_busy") return "Resume failed: a program still runs in the pane. Close it, then try again.";
  // herdr types its start line plus Enter into the shell and does not check the prompt on Windows (herdr src/pane.rs:3682-3686).
  if (code === "timeout") {
    return "Resume failed: Claude did not start in 60 s. Text typed at the pane's prompt breaks the start command. Clear the prompt, then try again.";
  }
  if (code === "agent_not_ready") return "Claude started and waits for an answer in the pane.";
  return `Resume failed: ${typeof message === "string" && message ? message : String(err)}`;
}
```
  Create `gui/tests/unit/agentSuspend.test.ts` with tests for:
  - **`suspendBlockReason`**:
    - `null` for idle and for done.
    - The exact strings for: undefined; `agent:"codex"`; working; blocked; unknown; a missing `agent_session`; session value `"-rf"`; a missing cwd.
  - **`suspendSnapshotReason`**: `{agent:null, agent_status:"idle"}` gives "Not a Claude Code pane".
  - **`suspendEvents`**: with `(code, modifiers) => ({code, modifiers})`, length is 66. Index 0 is `{code:{Char:"e"}, modifiers: MODIFIER_CONTROL}`, index 1 is Ctrl+U, and index 65 is `{TextCommit:"/exit"}`.
  - **Texts**:
    - `suspendDetail(612)` gives `"Frees about 612 MB. Unsent text in the prompt is discarded."`
    - `suspendDetail(null)` gives `"Frees its memory. Unsent text in the prompt is discarded."`
    - `toMB(641_728_512)` gives `612`; `toMB(null)` gives `null`.
    - `suspendedNotice` with freedMB 600 gives `"Suspended Fix the build. Freed about 600 MB."`
  - **`reconcileSuspended`** (every call passes `NOW` and `new Set()` unless the case says otherwise):
    - An `exited:false` record with no agent becomes `exited:true`, `exited` is `["w1:p1"]`, and `changed` is true.
    - An `exited:false` record whose agent is still in the pane gives `changed:false` and the record stays.
    - From records `{a: exited, b: exited, c: malformed {sessionId:7}, d: exited}`, panes `[a,c,d]` and agents `[a]`, the result keeps only `["d"]`.
    - Age rule, agent still in the pane: an `exited:false` record with `suspendedAt: NOW - 60_001` is dropped.
    - Age rule, agent gone (this case tells the age rule apart from an `agentLive` variant): an `exited:false` record with `suspendedAt: NOW - 60_001` and no agent is dropped, not flipped. `exited` is `[]`.
    - A record with `suspendedAt: "x"` is dropped as malformed.
    - `keep`: an exited record with an agent in its pane and `keep = new Set(["w1:p1"])` stays unchanged, and `changed` is false.
  - **`visibleSuspendedPaneIds`**: `{a: exited, b: not exited, c: exited}` with agents `[c]` gives `["a"]`.
  - **`resumeBlockReason`**:
    - `null` for `{cwd:"c:/proj/", foreground_cwd:null}` against record cwd `C:\proj`.
    - Each of the six reason strings, using `cliAgent({pane_id:"w2:p1"})` for the other-pane case.
  - **`sameCwd`**: `sameCwd("C:\\Proj\\","c:/proj")` is true.
  - **`resumeFailureText`**: `agent_pane_busy` matches `/still runs/` and does not match `/text/`; `timeout` matches `/did not start in 60 s/`; `agent_start_failed` gives `"Resume failed: <message>"`.

  Use the fixtures `ID = "53ed52ed-6ecb-4216-95c4-8d7899d52363"`, `NOW = 1_790_000_000_000`, a `cliAgent(overrides)` builder (claude, idle, cwd `C:\proj`, session `{agent:"claude",kind:"id",value:ID}`) and a `record(overrides)` builder (exited true, freedMB 600, title "Fix the build", suspendedAt `NOW`).
- **lines**: about 160 added (source), about 130 added (test)
- **exec**: judgment. New files; the executor writes the test file.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/agentSuspend.test.ts`. Expected: all pass.

### step 2: persist `suspendedAgents` (Rust and TS)
- **files**: `gui/src-tauri/src/settings.rs`, `gui/src/settings.ts`
- **edit**:
  - settings.rs (a): `    #[serde(default)]\n    pub source_control_open: bool,\n}` becomes `    #[serde(default)]\n    pub source_control_open: bool,\n    /// Suspend / Resume (`src/agentSuspend.ts`): `{pane_id -> record}`. Untyped on\n    /// purpose: one malformed record must not mark the whole file corrupted\n    /// (that resets every setting). The frontend checks each record.\n    #[serde(default)]\n    pub suspended_agents: HashMap<String, serde_json::Value>,\n}`
  - settings.rs (b): `            source_control_open: false,\n        }` becomes `            source_control_open: false,\n            suspended_agents: HashMap::new(),\n        }`
  - settings.rs (c): `        assert!(!response.settings.source_control_open);\n        let _ = std::fs::remove_file(&path);` becomes `        assert!(!response.settings.source_control_open);\n        assert!(response.settings.suspended_agents.is_empty());\n        let _ = std::fs::remove_file(&path);`
  - settings.ts (a): `import { invoke } from "@tauri-apps/api/core";` becomes `import { invoke } from "@tauri-apps/api/core";\nimport type { SuspendedAgent } from "./agentSuspend";`
  - settings.ts (b): `  sourceControlOpen: boolean;\n}` becomes `  sourceControlOpen: boolean;\n  /** Suspend / Resume: \`{pane id -> suspended Claude record}\`, reconciled on each snapshot (\`appAgentSuspend.ts\`). */\n  suspendedAgents: Record<string, SuspendedAgent>;\n}`
  - settings.ts (c): `  sourceControlOpen: false,\n};` becomes `  sourceControlOpen: false,\n  suspendedAgents: {},\n};`
- **lines**: settings.rs 8, settings.ts 5
- **exec**: mechanical. Exact text.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && cargo test -p herdr-gui settings:: && npx tsc --noEmit`. Expected: settings tests pass, and tsc shows no new errors against the step 0 baseline.

### step 3: Rust commands `herdr_cli` and `agent_private_bytes`
- **files**: `gui/src-tauri/Cargo.toml`, `gui/src-tauri/src/engine.rs`, `gui/src-tauri/src/lib.rs` (dirty), create `gui/src-tauri/src/agent_suspend.rs`
- **edit**:
  - Cargo.toml: `    "Win32_Security",                 # CreateJobObjectW's SECURITY_ATTRIBUTES parameter\n] }` becomes `    "Win32_Security",                 # CreateJobObjectW's SECURITY_ATTRIBUTES parameter\n    "Win32_System_Diagnostics_ToolHelp", # agent_suspend.rs: walk Claude's process tree\n    "Win32_System_ProcessStatus",     # agent_suspend.rs: private bytes (GetProcessMemoryInfo)\n] }`
  - engine.rs: `async fn run_output_with_timeout(` becomes `pub(crate) async fn run_output_with_timeout(`
  - lib.rs (a): `pub mod android;` becomes `pub mod agent_suspend;\npub mod android;`
  - lib.rs (b): `            statusline::statusline_undo,\n        ])` becomes `            statusline::statusline_undo,\n            agent_suspend::herdr_cli,\n            agent_suspend::agent_private_bytes,\n        ])`
  - Create `agent_suspend.rs`:
```rust
//! Suspend and Resume of a Claude agent pane (`src/appAgentSuspend.ts`).
//!
//! The GUI client socket cannot call `agent.list`, `agent.start` or
//! `pane.process_info`: herdr marks them `client_shell = false` (herdr
//! `src/api/schema.rs:81,90,98`). So these commands run the herdr CLI, like
//! `engine::stop_server`. The webview passes typed operations only, never a
//! command line, and this module checks every value.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::Value;
use tokio::process::Command as AsyncCommand;

use crate::commands::ApiError;
use crate::engine::{apply_no_window, locate_herdr, run_output_with_timeout, EngineStatus};

/// `herdr agent start --timeout`: how long herdr waits for Claude to be ready.
const START_WAIT_MS: &str = "60000";
/// Longer than `START_WAIT_MS`, so herdr answers before `kill_on_drop` fires.
const START_TIMEOUT: Duration = Duration::from_secs(75);
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);

/// The herdr binary, found once: `locate_herdr` runs `herdr --version` (up to
/// 3 s) on every call, and one suspend makes three CLI calls.
// shortcut: a herdr moved to another path while the GUI runs is not seen until restart, upgrade when that matters.
static HERDR_PATH: OnceLock<PathBuf> = OnceLock::new();

/// One CLI call: `{"op":"agent_list"}` or
/// `{"op":"resume_claude","pane_id":"w1:p2","session_id":"<uuid>"}`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HerdrCliOp {
    AgentList,
    ResumeClaude { pane_id: String, session_id: String },
}

/// The tap's pane rule, with a first character that cannot start a CLI flag.
pub fn valid_pane_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
}

/// herdr agent names: `[a-z][a-z0-9_-]{0,31}`, unique among live agents
/// (herdr `src/app/agents.rs:15-20,165`). The time makes each name new.
pub fn resume_agent_name(now_ms: u128) -> String {
    format!("cowbell-{now_ms:x}")
}

/// The argv after the herdr binary.
pub fn cli_args(op: &HerdrCliOp, name: &str) -> Result<Vec<String>, String> {
    match op {
        HerdrCliOp::AgentList => Ok(vec!["agent".into(), "list".into()]),
        HerdrCliOp::ResumeClaude { pane_id, session_id } => {
            if !valid_pane_id(pane_id) {
                return Err(format!("invalid pane id: {pane_id}"));
            }
            // The id follows `--resume` on Claude's command line: no leading `-`.
            if !crate::usage::is_valid_session_id(session_id) || session_id.starts_with('-') {
                return Err("invalid Claude session id".into());
            }
            Ok([
                "agent", "start", name, "--kind", "claude", "--pane", pane_id.as_str(),
                "--timeout", START_WAIT_MS, "--", "--resume", session_id.as_str(),
            ]
            .into_iter()
            .map(String::from)
            .collect())
        }
    }
}

/// herdr prints the response JSON on stdout (exit 0), or an error JSON on
/// stderr (exit 1), one line each (herdr `src/cli.rs:730-737`).
pub fn parse_cli_output(success: bool, stdout: &[u8], stderr: &[u8]) -> Result<Value, ApiError> {
    if success {
        let response: Value = serde_json::from_slice(stdout).map_err(|err| ApiError {
            code: "herdr_cli_output".into(),
            message: format!("herdr printed no JSON: {err}"),
        })?;
        return Ok(response.get("result").cloned().unwrap_or(Value::Null));
    }
    let text = String::from_utf8_lossy(stderr).trim().to_string();
    if let Ok(response) = serde_json::from_str::<Value>(&text) {
        let code = response.pointer("/error/code").and_then(Value::as_str);
        let message = response.pointer("/error/message").and_then(Value::as_str);
        if let (Some(code), Some(message)) = (code, message) {
            return Err(ApiError { code: code.into(), message: message.into() });
        }
    }
    Err(ApiError {
        code: "herdr_cli_failed".into(),
        message: if text.is_empty() { "herdr exited with an error".into() } else { text },
    })
}

async fn herdr_path() -> Result<PathBuf, ApiError> {
    if let Some(path) = HERDR_PATH.get() {
        return Ok(path.clone());
    }
    let EngineStatus::Found { path, .. } = locate_herdr().await else {
        return Err(ApiError { code: "not_installed".into(), message: "herdr is not installed".into() });
    };
    // Only a found herdr is kept: a missing one is probed again on the next call.
    Ok(HERDR_PATH.get_or_init(|| path).clone())
}

async fn run_herdr(args: Vec<String>, timeout: Duration) -> Result<Value, ApiError> {
    let path = herdr_path().await?;
    // Inherits HERDR_SESSION / HERDR_SOCKET_PATH, so it reaches the GUI's server.
    let mut cmd = AsyncCommand::new(path);
    cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    apply_no_window(&mut cmd);
    let output = run_output_with_timeout(cmd, timeout)
        .await
        .map_err(|message| ApiError { code: "herdr_cli_failed".into(), message })?;
    parse_cli_output(output.status.success(), &output.stdout, &output.stderr)
}

/// `herdr agent list`, or `herdr agent start ... -- --resume <id>`. Returns
/// the response `result` object.
#[tauri::command]
pub async fn herdr_cli(op: HerdrCliOp) -> Result<Value, ApiError> {
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let args = cli_args(&op, &resume_agent_name(now_ms))
        .map_err(|message| ApiError { code: "invalid_argument".into(), message })?;
    let timeout = match op {
        HerdrCliOp::AgentList => QUERY_TIMEOUT,
        HerdrCliOp::ResumeClaude { .. } => START_TIMEOUT,
    };
    run_herdr(args, timeout).await
}

/// Private bytes of the pane's foreground process (Claude) and all of its
/// descendants (its MCP servers): the "about X MB" figure. Private bytes are
/// commit charge, not resident RAM, so the GUI always says "about". `None`
/// when unknown, and always on macOS and Linux.
#[tauri::command]
pub async fn agent_private_bytes(pane_id: String) -> Option<u64> {
    if !valid_pane_id(&pane_id) {
        return None;
    }
    let args = vec!["pane".into(), "process-info".into(), "--pane".into(), pane_id];
    let info = run_herdr(args, QUERY_TIMEOUT).await.ok()?;
    // Windows lists one foreground process: the top of the agent chain
    // (herdr `src/platform/windows.rs:1967-1972`).
    let pid = u32::try_from(info.pointer("/process_info/foreground_processes/0/pid")?.as_u64()?).ok()?;
    process_tree_private_bytes(pid)
}

/// Sums `bytes` over `root` and every descendant in `procs` (pid, parent pid).
/// `None` when `root` cannot be read; an unreadable descendant counts 0.
pub fn tree_sum(root: u32, procs: &[(u32, u32)], bytes: impl Fn(u32) -> Option<u64>) -> Option<u64> {
    let mut total = bytes(root)?;
    let mut seen = HashSet::from([root]);
    let mut queue = vec![root];
    while let Some(parent) = queue.pop() {
        for &(pid, ppid) in procs {
            if ppid == parent && seen.insert(pid) {
                total += bytes(pid).unwrap_or(0);
                queue.push(pid);
            }
        }
    }
    Some(total)
}

#[cfg(windows)]
fn process_tree_private_bytes(root: u32) -> Option<u64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut procs = Vec::new();
    // SAFETY: `entry` is a sized PROCESSENTRY32W that lives across every call;
    // the snapshot handle is closed below.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            procs.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    tree_sum(root, &procs, |pid| {
        // SAFETY: the handle comes from `OpenProcess` and is closed below;
        // `counters` is sized by its own `cb` field.
        unsafe {
            // The query right alone: the test `private_bytes_of_this_process` proves it is enough.
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut counters = PROCESS_MEMORY_COUNTERS_EX {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                ..Default::default()
            };
            let read = GetProcessMemoryInfo(
                process,
                (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(),
                counters.cb,
            );
            let _ = CloseHandle(process);
            read.ok().map(|()| counters.PrivateUsage as u64)
        }
    })
}

#[cfg(not(windows))]
fn process_tree_private_bytes(_root: u32) -> Option<u64> {
    None
}
```
  Add a `#[cfg(test)] mod tests` with these tests:
  1. `cli_args(AgentList)` equals `["agent","list"]`.
  2. The exact resume argv for `w1W:p1` and the live session id `53ed52ed-6ecb-4216-95c4-8d7899d52363`, with `--timeout 60000` before `--`.
  3. Each of these is rejected: `("-x","abc")`, `("w1 p1","abc")`, `("","abc")`, `("w1:p1","-abc")`, `("w1:p1","a b")`, `("w1:p1","")`.
  4. Both webview JSON shapes deserialize into the matching variants.
  5. `resume_agent_name(1_790_000_000_000)` is 32 bytes or fewer, starts with `cowbell-`, and has only lowercase, digit and `-` bytes.
  6. `parse_cli_output`:
     - Success with `{"id":..,"result":{"agents":[],"type":"agent_list"}}` gives `["type"] == "agent_list"`.
     - The stderr error JSON gives code `agent_pane_busy` and message `busy`.
     - The usage text gives code `herdr_cli_failed`.
  7. `tree_sum`, with `procs = [(2,1),(3,2),(4,1),(9,7),(1,3)]`:
     - `bytes = pid*10` gives `Some(100)`. The loop through 1→2→3→1 counts each pid once, and 9 is skipped.
     - Pid 3 unreadable with 5 each gives `Some(15)`.
     - Root unreadable gives `None`.
  8. Windows only, with this exact text:
```rust
    /// `OpenProcess` gives a handle with only the rights it asks for, so this
    /// also proves `PROCESS_QUERY_LIMITED_INFORMATION` is enough for
    /// `GetProcessMemoryInfo`.
    #[cfg(windows)]
    #[test]
    fn private_bytes_of_this_process() {
        assert!(process_tree_private_bytes(std::process::id()).unwrap_or(0) > 0);
    }
```
  If test 8 fails, change the `OpenProcess` rights to `PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ`, add `PROCESS_VM_READ` back to the `Threading` import, and update the comment above `OpenProcess`.

  Run `rustfmt` on the file after you write it.
- **lines**: Cargo.toml 2, engine.rs 1, lib.rs 3, agent_suspend.rs about 255 added
- **exec**: judgment. New file and unsafe Win32 code. The Cargo, engine and lib edits are mechanical.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && cargo test -p herdr-gui agent_suspend 2>&1 | grep -E "private_bytes_of_this_process|test result"; cargo clippy -p herdr-gui --all-targets -- -D warnings 2>&1 | grep -c agent_suspend; rustfmt --check --edition 2021 src-tauri/src/agent_suspend.rs`. Expected: `test agent_suspend::tests::private_bytes_of_this_process ... ok` and `test result: ok.`, then a clippy grep count of `0`, and rustfmt prints nothing.

### step 4: claim Ctrl+Shift+P
- **files**: `gui/src/shortcuts.ts`
- **edit**: Replace
```
    label: "Show Agent List",
    display: "Ctrl+Shift+A",
    combo: combo(true, true, false, "KeyA"),
  },
```
  with the same four lines followed by
```
  // Suspend / Resume (`appAgentSuspend.ts`) for the focused pane. Not in MAC_ENTRIES: unbound on macOS.
  {
    id: "agents.toggleSuspend",
    menu: "Agents",
    label: "Suspend / Resume Agent",
    display: "Ctrl+Shift+P",
    combo: combo(true, true, false, "KeyP"),
  },
```
- **lines**: 8 added
- **exec**: mechanical. Exact text.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && grep -c 'id: "agents.toggleSuspend"' src/shortcuts.ts && npx vitest run tests/unit/shortcuts.test.ts tests/unit/ui/shortcutsModal.test.ts`. Expected: `1`, then pass. The allowed-class, duplicate-combo and duplicate-id checks cover the new entry.

### step 5: orchestration module, its tests, and wiring
- **files**: create `gui/src/appAgentSuspend.ts` and `gui/tests/unit/appAgentSuspend.test.ts`; edit `gui/src/main.ts`
- **edit**: Create `appAgentSuspend.ts` with these imports:
  - `invoke` from `@tauri-apps/api/core`
  - `agentTaskTitle` from `./agentText`
  - From `./agentSuspend`: `reconcileSuspended`, `resumeBlockReason`, `resumeFailureText`, `suspendBlockReason`, `suspendDetail`, `suspendedNotice`, `suspendEvents`, `suspendSnapshotReason`, `toMB`, `visibleSuspendedPaneIds`, `type CliAgent`
  - From `./appApi`: `errorMessage`, `invokeOk`, `invokeSafe`, `showErrorNotice`, `showInfoNotice`
  - `requireConnected` from `./appConnectionGuard`
  - `canvas`, `errorNoticesEl`, `overlayRoot` from `./appDom`
  - `appState`, `persistSettings` from `./appState`
  - `keyEvent` from `./appTerminalInput`
  - `type RawSnapshot` from `./appTypes`
  - `saveSettings` from `./settings`
  - `shortcutDisplay` from `./shortcuts`
  - `subscribeSnapshot` from `./snapshotBus`
  - `openConfirmPopover` from `./ui/confirmPopover`
  - `type MenuItemSpec` from `./ui/menu`

  Module state: `const SUBMIT_DELAY_MS = 300; const EXIT_TIMEOUT_MS = 10_000; const exitTimers = new Map<string, number>(); const busy = new Set<string>(); const resuming = new Set<string>();`. No top-level statement may read an import (counterintuitive 6).

  Small helpers, as bullets:
  - `agentInPane(paneId)`: looks the pane up in `appState.snapshot?.agents`.
  - `isSuspended(paneId)`: `visibleSuspendedPaneIds(appState.settings.suspendedAgents, appState.snapshot?.agents ?? []).includes(paneId)`.
  - `liveAgents(): Promise<CliAgent[] | undefined>`: `(await invokeSafe<{ agents: CliAgent[] }>("herdr_cli", { op: { op: "agent_list" } }))?.agents`. `undefined` means that the CLI failed (`invokeSafe` already showed the error). `[]` is a valid answer.
  - `forget(paneId)`:
    1. Clear the pane's timer and delete it from `exitTimers`.
    2. Copy the records and `delete` the pane's entry. Do not use a rest destructure: `noUnusedLocals` is on.
    3. Assign the copy back and call `persistSettings()`.
  - `export function toggleSuspendFocused()`: reads `appState.snapshot?.focused_pane_id`. It returns when that is null, calls `requestResume` when `isSuspended`, and `requestSuspend` otherwise.
  - `export function agentSuspendMenuItem(paneId: string | null): MenuItemSpec`:
    - When `paneId` is suspended: `{id:"agents.resume", label:"Resume Agent", shortcut: shortcutDisplay("agents.toggleSuspend"), onSelect: () => void requestResume(paneId)}`.
    - Otherwise compute `reason = paneId ? suspendSnapshotReason(agentInPane(paneId)) : "No pane"` and return `{id:"agents.suspend", label: reason ? \`Suspend Agent (${reason})\` : "Suspend Agent", shortcut, disabled: reason !== null, onSelect: () => { if (paneId) void requestSuspend(paneId); }}`.

  The functions below, with this exact text:
```ts
/** The pane context menu's item: only for a Claude pane or a suspended pane, so plain shell panes get none. */
export function paneSuspendMenuItem(paneId: string): MenuItemSpec | undefined {
  return agentInPane(paneId)?.agent === "claude" || isSuspended(paneId) ? agentSuspendMenuItem(paneId) : undefined;
}

export async function requestSuspend(paneId: string): Promise<void> {
  if (!requireConnected() || busy.has(paneId)) return;
  if (exitTimers.has(paneId)) {
    showInfoNotice("Claude is already closing in this pane");
    return;
  }
  const quick = suspendSnapshotReason(agentInPane(paneId));
  if (quick) {
    showInfoNotice(quick);
    return;
  }
  busy.add(paneId);
  try {
    const [agents, bytes] = await Promise.all([liveAgents(), invokeSafe<number | null>("agent_private_bytes", { paneId })]);
    if (agents === undefined) return; // CLI failed; [] is a valid answer
    const reason = suspendBlockReason(agents.find((a) => a.pane_id === paneId));
    if (reason) {
      showInfoNotice(reason);
      return;
    }
    const title = agentTaskTitle(agentInPane(paneId)) ?? "Claude";
    const freedMB = toMB(bytes);
    openConfirmPopover(overlayRoot, canvas, {
      titlePrefix: "Suspend ",
      titleName: title,
      titleSuffix: "?",
      detail: suspendDetail(freedMB),
      confirmLabel: "Suspend",
      onConfirm: () => void runSuspend(paneId, title, freedMB),
    });
  } finally {
    busy.delete(paneId);
  }
}

async function runSuspend(paneId: string, title: string, freedMB: number | null): Promise<void> {
  if (busy.has(paneId) || exitTimers.has(paneId)) return;
  busy.add(paneId);
  try {
    // Re-check: Claude can start work while the confirm is open.
    const agents = await liveAgents();
    if (agents === undefined) return; // CLI failed; [] is a valid answer
    const agent = agents.find((a) => a.pane_id === paneId);
    const reason = suspendSnapshotReason(agentInPane(paneId)) ?? suspendBlockReason(agent);
    const sessionId = agent?.agent_session?.value;
    const cwd = agent?.cwd;
    if (reason || !sessionId || !cwd) {
      showInfoNotice(reason ?? "Claude has no session id yet");
      return;
    }
    // Same tick, no await in between: herdr clears the session id when Claude exits (herdr src/terminal/state.rs:551-560).
    exitTimers.set(paneId, window.setTimeout(() => onExitTimeout(paneId), EXIT_TIMEOUT_MS));
    appState.settings.suspendedAgents = {
      ...appState.settings.suspendedAgents,
      [paneId]: { sessionId, cwd, title, suspendedAt: Date.now(), freedMB, exited: false },
    };
    try {
      await saveSettings(appState.settings);
    } catch (err) {
      showErrorNotice(`Not suspended: the session id could not be saved (${errorMessage(err)})`);
      forget(paneId);
      return;
    }
    // onSnapshot forgets the pane when Claude turns working: send nothing more then.
    if (!exitTimers.has(paneId)) return;
    if (!(await invokeOk("send_input", { paneId, events: suspendEvents(keyEvent) }))) {
      forget(paneId);
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, SUBMIT_DELAY_MS));
    if (!exitTimers.has(paneId)) return;
    if (!(await invokeOk("send_input", { paneId, events: [keyEvent("Enter", 0)] }))) forget(paneId);
  } finally {
    busy.delete(paneId);
  }
}

/** The record stays dormant; `reconcileSuspended` drops it after `DORMANT_MS`. */
function onExitTimeout(paneId: string): void {
  exitTimers.delete(paneId);
  if (appState.settings.suspendedAgents[paneId]?.exited !== false) return;
  showErrorNotice(
    "Claude did not exit in 10 s. A dialog in the pane may have taken the keys. Resume shows only if Claude exits within 1 minute.",
  );
}

export async function requestResume(paneId: string): Promise<void> {
  if (!requireConnected()) return;
  if (resuming.has(paneId)) {
    showInfoNotice(`Still resuming ${appState.settings.suspendedAgents[paneId]?.title ?? "Claude"}…`);
    return;
  }
  if (busy.has(paneId)) return;
  busy.add(paneId);
  try {
    const agents = await liveAgents();
    if (agents === undefined) return; // CLI failed; [] is a valid answer
    const record = appState.settings.suspendedAgents[paneId];
    const pane = appState.snapshot?.panes.find((p) => p.pane_id === paneId);
    const reason = resumeBlockReason(record, pane, paneId, agents);
    if (reason || !record) {
      showInfoNotice(reason ?? "No suspended Claude session for this pane");
      return;
    }
    // Sticky until the CLI returns: `showInfoNotice` removes itself after 4 s (appApi.ts:8), and herdr waits up to 60 s.
    const pending = document.createElement("div");
    pending.className = "error-notice info-notice";
    pending.textContent = `Resuming ${record.title}…`;
    errorNoticesEl.appendChild(pending);
    // reconcileSuspended skips the pane until the CLI answers: a Claude that starts and exits again must not take the record with it.
    resuming.add(paneId);
    try {
      await invoke("herdr_cli", { op: { op: "resume_claude", pane_id: paneId, session_id: record.sessionId } });
      forget(paneId);
    } catch (err) {
      showErrorNotice(resumeFailureText(err));
    } finally {
      resuming.delete(paneId);
      pending.remove();
    }
  } finally {
    busy.delete(paneId);
  }
}

function onSnapshot(snapshot: RawSnapshot): void {
  // A starting server sends no panes: it must not drop every record.
  if (snapshot.panes.length === 0) return;
  // A draft after the cursor can turn `/exit` into a prompt (the Ctrl+E limit in `suspendEvents`): a turn starts, and nothing is suspended.
  for (const id of [...exitTimers.keys()]) {
    if (snapshot.agents.some((a) => a.pane_id === id && a.agent_status === "working")) {
      forget(id);
      showErrorNotice("Not suspended: Claude got the text as a prompt and started a turn. Check the pane.");
    }
  }
  const result = reconcileSuspended(appState.settings.suspendedAgents, snapshot.panes, snapshot.agents, Date.now(), resuming);
  if (!result.changed) return;
  appState.settings.suspendedAgents = result.records;
  persistSettings();
  for (const id of result.exited) {
    if (exitTimers.has(id)) showInfoNotice(suspendedNotice(result.records[id]));
  }
  for (const [id, timer] of exitTimers) {
    if (result.records[id]?.exited !== false) {
      window.clearTimeout(timer);
      exitTimers.delete(id);
    }
  }
}

export function wireAgentSuspend(): void {
  subscribeSnapshot(onSnapshot);
}
```

  Create `gui/tests/unit/appAgentSuspend.test.ts`:
  - First line `// @vitest-environment jsdom`.
  - Mocks (follow `tests/unit/usagePopover.test.ts` and `tests/unit/openLocalPath.test.ts`):
    - `@tauri-apps/api/core`: `invoke: (...args) => invoke(...args)` with a hoisted `vi.fn()`.
    - `../../src/appDom`: `{ overlayRoot, canvas, errorNoticesEl }`, each a real `document.createElement(...)`.
    - `../../src/appState`: `{ appState: mocks.appState, persistSettings: vi.fn() }`. `mocks.appState` is `{ snapshot, settings: { suspendedAgents: {} } }`.
    - `../../src/appTerminalInput`: `{ keyEvent: (code, modifiers) => ({ code, modifiers }) }`.
    - `../../src/appConnectionGuard`: `{ requireConnected: () => true }`.
    - `../../src/ui/confirmPopover`: `openConfirmPopover: (_root, _anchor, options) => { queueMicrotask(() => options.onConfirm()); return () => {}; }`. Use a microtask, not a direct call: `requestSuspend` releases `busy` in its `finally`, so a direct call would reach `runSuspend` while `busy` still has the pane, and `runSuspend` would return at once.
    - Keep `appApi`, `settings`, `agentSuspend`, `agentText`, `shortcuts` and `snapshotBus` real. Then the order of `invoke.mock.calls` proves the save order.
  - Setup: call `wireAgentSuspend()` once at module level. In `beforeEach`, call `vi.useFakeTimers()` with the default options (do not pass a `toFake` list that includes `queueMicrotask`), reset `invoke`, set `settings.suspendedAgents = {}`, set `snapshot` to `{ panes: [{ pane_id: P, cwd: "C:\\proj", foreground_cwd: null }], agents: [rawAgent("idle")], focused_pane_id: P }` cast through `unknown` to `RawSnapshot`, and empty `errorNoticesEl`. In `afterEach`, call `vi.useRealTimers()`.
  - Fixtures: `P = "w1:p1"`, `ID` as in step 1, `rawAgent(status)` (a full `RawAgent` for claude in `P`, with title "Fix the build", built like the fixture in `tests/unit/paneClose.test.ts`), and `cliAgent()` (pane `P`, idle, cwd `C:\proj`, session ID).
  - Default `invoke` behaviour: `herdr_cli` with `agent_list` resolves `{ agents: [cliAgent()] }`; `agent_private_bytes` resolves `641_728_512`; everything else resolves `null`.
  - Cases (advance time with `await vi.advanceTimersByTimeAsync(ms)`):
    1. **The record is saved before the first key.** Run `requestSuspend(P)` and advance 400 ms. Expect:
       - The index of the `settings_set` call is lower than the index of the first `send_input` call.
       - `send_input` is called twice, and the second call carries `[{ code: "Enter", modifiers: 0 }]`.
       - The saved record has `sessionId` `ID` and `exited:false`.
       - Then `publishSnapshot` with `agents: []`. The record becomes `exited:true`, and `errorNoticesEl` text contains "Suspended Fix the build. Freed about 612 MB."
    2. **A failed `send_input` forgets the record.** `send_input` rejects `{ code: "x", message: "boom" }`. After 400 ms, `suspendedAgents[P]` is undefined, and the notice text contains "boom".
    3. **A failed agent list stops the suspend.** `herdr_cli` `agent_list` rejects. After 400 ms, there is no `settings_set` call and no `send_input` call.
    4. **An empty agent list still resumes.** Use an exited record for `P` (cwd `C:\proj`), a snapshot with no agents, `agent_list` → `{ agents: [] }`, and `resume_claude` → `null`. Expect `invoke` called with `("herdr_cli", { op: { op: "resume_claude", pane_id: P, session_id: ID } })`, and afterwards `suspendedAgents[P]` is undefined.
    5. **The record survives an in-flight resume and a failure.** Set the same record as case 4, but make `resume_claude` return a deferred promise. While it is pending:
       - `publishSnapshot` with `rawAgent("idle")` in `P`. The record is still there.
       - The notice text contains "Resuming Fix the build…".
       - A second `requestResume(P)` adds "Still resuming Fix the build…".
       Then reject the promise with `{ code: "agent_start_failed", message: "agent process exited before becoming interactive" }` and flush. Expect the record still there, no "Resuming Fix the build…" element left, and notice text that contains "Resume failed: agent process exited before becoming interactive".
    6. **Claude turns working in the exit window.** After case 1's 400 ms, `publishSnapshot` with `rawAgent("working")`. `suspendedAgents[P]` is undefined, and the notice text matches `/got the text as a prompt/`.
    7. **The exit timeout keeps a dormant record.** After case 1's 400 ms, advance 10 000 ms with the agent still in `P`. The notice text matches `/did not exit in 10 s/`, and the record still has `exited:false`.
    8. **`paneSuspendMenuItem`.** It returns `undefined` for `"w9:p1"` (no agent, no record). It returns id `agents.suspend` for `P` with claude. It returns id `agents.resume` for `P` with an exited record and no agent in the snapshot.

  `main.ts`:
  - (a) `import { wireEvents } from "./appEvents";` becomes `import { wireAgentSuspend } from "./appAgentSuspend";\nimport { wireEvents } from "./appEvents";`
  - (b) `  wireUsageRefresh();` becomes `  wireUsageRefresh();\n  wireAgentSuspend();`
- **lines**: about 200 added (module), about 170 added (test), main.ts 2
- **exec**: judgment. New files, async control flow, and a mocked test.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/appAgentSuspend.test.ts tests/unit/agentSuspend.test.ts`. Expected: tsc shows no new errors against the baseline, and all cases pass.

### step 6: Agents menu, context menu and shortcut handler
- **files**: `gui/src/ui/menus.ts`, `gui/tests/unit/ui/menus.test.ts`, `gui/src/appMenuBar.ts`, `gui/src/ui/paneContextMenu.ts`, `gui/tests/unit/ui/paneContextMenu.test.ts`, `gui/src/appTerminalMouse.ts`
- **edit**:
  - menus.ts (a): `  onToggleAgentList(): void;\n  agentSort:` becomes `  onToggleAgentList(): void;\n  /** Suspend Agent or Resume Agent for the focused pane, built when the menu opens (\`appAgentSuspend.ts\`). */\n  agentSuspendItem(): MenuItemSpec;\n  agentSort:`
  - menus.ts (b): `      shortcut: shortcutDisplay("agents.showList"),\n      onSelect: ctx.onToggleAgentList,\n    },` becomes the same three lines followed by `\n    ctx.agentSuspendItem(),`
  - menus.test.ts (a): `import { wireMenuBar, type MenuBarContext } from "../../../src/ui/menus";` becomes `import { allMenus, wireMenuBar, type MenuBarContext } from "../../../src/ui/menus";`
  - menus.test.ts (b): `    onToggleAgentList: noop,` becomes `    onToggleAgentList: noop,\n    agentSuspendItem: () => ({ id: "agents.suspend", label: "Suspend Agent" }),`
  - menus.test.ts (c): append at the end of the file:
```ts

describe("Agents menu", () => {
  it("includes the suspend item from the context", () => {
    const agents = allMenus(fakeContext()).find((menu) => menu.name === "agents");
    expect(agents?.items.map((item) => item.id)).toContain("agents.suspend");
  });
});
```
  - appMenuBar.ts (a): `import { focusAgentSequence, openOrRefreshAgentPopover } from "./appStatusBar";` becomes `import { agentSuspendMenuItem, toggleSuspendFocused } from "./appAgentSuspend";\nimport { focusAgentSequence, openOrRefreshAgentPopover } from "./appStatusBar";`
  - appMenuBar.ts (b): `  agentSort: appState.settings.agentSort,\n  // Finding #15` becomes `  agentSuspendItem: () => agentSuspendMenuItem(focusedPaneId() ?? null),\n  agentSort: appState.settings.agentSort,\n  // Finding #15`
  - appMenuBar.ts (c): `  "agents.showList": () => menuBarContext.onToggleAgentList(),` becomes that line followed by `\n  "agents.toggleSuspend": toggleSuspendFocused,`
  - paneContextMenu.ts (a): `  onTogglePassthrough(): void;\n  onClosePane(): void;\n}` becomes `  onTogglePassthrough(): void;\n  onClosePane(): void;\n  /** Suspend Agent or Resume Agent for this pane (\`appAgentSuspend.ts\`); left out when absent. */\n  suspendItem?: MenuItemSpec;\n}`
  - paneContextMenu.ts (b): `      onSelect: ctx.onTogglePassthrough,\n    },\n    ...closeItems(` becomes `      onSelect: ctx.onTogglePassthrough,\n    },\n    ...(ctx.suspendItem ? [{ ...ctx.suspendItem, separatorBefore: true }] : []),\n    ...closeItems(`
  - paneContextMenu.test.ts: append at the end of the file:
```ts

describe("openPaneContextMenu: suspend item", () => {
  it("shows the suspend item when one is given", () => {
    openPaneContextMenu(root, { left: 0, top: 0 }, fakeCallbacks({ suspendItem: { id: "agents.suspend", label: "Suspend Agent" } }));
    expect(itemLabels()).toContain("Suspend Agent");
  });

  it("has no suspend item for a plain shell pane", () => {
    openPaneContextMenu(root, { left: 0, top: 0 }, fakeCallbacks());
    expect(itemLabels()).not.toContain("Suspend Agent");
  });
});
```
  - appTerminalMouse.ts (a): `import { requestClosePane } from "./paneClose";` becomes `import { paneSuspendMenuItem } from "./appAgentSuspend";\nimport { requestClosePane } from "./paneClose";`
  - appTerminalMouse.ts (b): `      onClosePane: () => requestClosePane(hit.pane_id),\n    },` becomes `      onClosePane: () => requestClosePane(hit.pane_id),\n      suspendItem: paneSuspendMenuItem(hit.pane_id),\n    },`
- **lines**: menus.ts 3, menus.test.ts 9, appMenuBar.ts 3, paneContextMenu.ts 3, paneContextMenu.test.ts 12, appTerminalMouse.ts 2
- **exec**: mechanical. Exact text.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/ui/menus.test.ts tests/unit/ui/paneContextMenu.test.ts`. Expected: pass, including "includes the suspend item from the context" and both suspend-item cases.

### step 7: suspended rows in the agent popover (dirty files, named hunks only)
- **files**: `gui/src/ui/statusbar.ts` (dirty), `gui/src/appStatusBar.ts` (dirty), `gui/tests/unit/ui/agentPopover.test.ts`
- **edit**:
  - statusbar.ts (a): `  colorHex: string | undefined;\n}\n\nexport interface AgentPopoverCallbacks {` becomes `  colorHex: string | undefined;\n  /** A suspended Claude pane (GUI-local, \`agentSuspend.ts\`): hollow dot, "suspended". */\n  suspended?: boolean;\n}\n\nexport interface AgentPopoverCallbacks {`
  - statusbar.ts (b): `  el.appendChild(createStatusDotOrSlot(row.agent_status));` becomes `  const dot = row.suspended ? createStatusDot("idle") : createStatusDotOrSlot(row.agent_status);\n  if (row.suspended) dot.setAttribute("aria-label", "suspended");\n  el.appendChild(dot);`
  - statusbar.ts (c): `  if (ageLabel) {\n    const meta = document.createElement("span");\n    meta.className = "agent-row__meta";\n    meta.textContent = ageLabel;` becomes `  const metaText = row.suspended ? "suspended" : ageLabel;\n  if (metaText) {\n    const meta = document.createElement("span");\n    meta.className = "agent-row__meta";\n    meta.textContent = metaText;`
  - appStatusBar.ts (a): `import { requireConnected } from "./appConnectionGuard";` becomes `import { requireConnected } from "./appConnectionGuard";\nimport { visibleSuspendedPaneIds } from "./agentSuspend";`. Do not anchor on `import { sortAgents } from "./agents";`: the next line (line 7, the `./appApi` import) is a dirty change, and `git add -p` cannot split two hunks that touch. Line 8 is clean and keeps one unchanged line between the hunks. Import order is not linted in this repo.
  - appStatusBar.ts (b): `    return sortAgents(rows as (AgentPopoverRow & AgentRow)[]);` becomes `    return [...sortAgents(rows as (AgentPopoverRow & AgentRow)[]), ...suspendedPopoverRows()];`
  - appStatusBar.ts (c): `  return [...rows].sort((a, b) => order.indexOf(a.pane_id) - order.indexOf(b.pane_id));\n}` becomes `  return [...rows].sort((a, b) => order.indexOf(a.pane_id) - order.indexOf(b.pane_id)).concat(suspendedPopoverRows());\n}\n\n` followed by a new function `suspendedPopoverRows(): AgentPopoverRow[]`. It maps `visibleSuspendedPaneIds(appState.settings.suspendedAgents, snapshot agents)` through `flatMap` and returns `[]` when the pane is missing. Each row is `{pane_id, workspace_id, tab_id, workspace_label: workspaceLabel(..), tab_label: tabLabel(..), agent_status: "idle" as const, agentName: "claude", title: record.title, colorHex: undefined, suspended: true}`. Doc comment: "Suspended panes left `snapshot.agents`; they stay in the list, after the live agents."
  - agentPopover.test.ts: append `describe("suspended rows")`:
    1. Open with `[row({ agent_status: "idle", suspended: true, title: "Fix the build" })]`.
    2. Click `.agent-popover__idle-summary`.
    3. Expect `.agent-row .status-dot--idle` to have `aria-label` `"suspended"`, and `.agent-row__meta` to have text `"suspended"`.
    4. Call `closeActiveOverlay()` and `overlayRoot.remove()`.
- **lines**: statusbar.ts 7, appStatusBar.ts about 25, test about 15
- **exec**: mechanical. Exact anchors; the small new function is fully specified.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/ui/agentPopover.test.ts tests/unit/ui/statusbar.test.ts tests/unit/usagePopover.test.ts`. Expected: pass.

### step 8: wiki and changelog
- **files**: create `gui/llm_wiki/areas/agent-suspend.md`; edit `gui/llm_wiki/map.md`, `code_map.md`, `settings.md`, `areas/keyboard.md`, `CHANGELOG.md`
- **edit**: Write in ASD-STE100 style with `file:line` references.
  - `agent-suspend.md` sections: Purpose, Key files, Flow (suspend and resume), Record lifecycle (`exited`, `DORMANT_MS`, the `resuming` set), Failure reasons, Limits, Not verified.
  - map.md: one route row: "Suspend / Resume a Claude pane, freed MB, Ctrl+Shift+P" pointing to `[[agent-suspend]]`.
  - code_map.md: one row: `src/agentSuspend.ts`, `src/appAgentSuspend.ts`, `src-tauri/src/agent_suspend.rs` pointing to `[[agent-suspend]]`.
  - settings.md: add `suspendedAgents` to Fields, and an Edge: "Rust holds it as `serde_json::Value`; the frontend checks each record."
  - keyboard.md: an Edges line for Ctrl+Shift+P (`agents.toggleSuspend`), the prevent-default PRINT note, "unbound on macOS", and "terminal apps that read CSI-u keys no longer get Ctrl+Shift+P".
  - CHANGELOG.md: a new top entry `## 2026-11-20 - suspend and resume a Claude pane`.
  - Record these limits on the page:
    - Draft lines after the cursor can turn `/exit` into a prompt. The suspend then stops with "Claude got the text as a prompt".
    - The "Switch model?" hazard.
    - Suspended rows sit in the collapsed Idle group.
    - A late exit within 1 minute (`DORMANT_MS`) can resume an old session id if the user ran `/clear` in that minute. After 1 minute the record is dropped, and a later exit offers no Resume.
    - Unbound on macOS.
    - On Windows, herdr submits text typed at the pane's shell prompt together with its start line. Claude does not start, and Resume fails after up to 60 s with `timeout`.
    - The MB figure is private bytes (commit charge), not resident RAM, so it says "about X MB".
    - `pane.move` to another workspace changes the pane id and drops the record.
    - Ctrl+Shift+P no longer reaches terminal apps that read CSI-u keys.
    - A resumed agent shows as `cowbell-<ms hex>` in herdr.
    - Plain shell panes have no context-menu item.
- **lines**: about 70 added
- **exec**: judgment. Prose.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && grep -c "agent-suspend" llm_wiki/map.md llm_wiki/code_map.md`. Expected: `1` for each file.

### step 9: live smoke test (main session, user-gated)
- **files**: none, apart from the result notes in `llm_wiki/areas/agent-suspend.md` (section "Not verified" becomes "Verified <run date>")
- **edit**: none
- **exec**: judgment. Live system, user consent, observation.
- **procedure**:
  1. **Gate.** `tauri-plugin-single-instance` only focuses an already running Cowbell. Ask the user to quit Cowbell before running the dev build; agents keep running in the herdr server. Then run `npm run tauri dev` in a Herdr pane (`pane split --no-focus` → `pane run` → `pane wait-output`).
  2. **Find the target pane.** Check this live on every run, never from an earlier observation.
     - `W=$(herdr workspace list | python -c "import sys,json; ws=[w['workspace_id'] for w in json.load(sys.stdin)['result']['workspaces'] if w['label']=='maestro-desktop']; assert len(ws)==1, ws; print(ws[0])")`. Stop if the assert fails.
     - `herdr pane list --workspace "$W"` must list exactly one pane. That pane is `P`. Stop otherwise.
     - Stop if `P` equals `$HERDR_PANE_ID` (the user's current session).
     - Stop if `herdr agent list` has an entry with `pane_id == P`: an agent already runs there and may be the user's work.
  3. **Start Claude there.**
     - `T=K-$(python -c "import secrets; print(secrets.token_hex(4))")`
     - `herdr agent start smoke --kind claude --pane "$P"`. Stop if it exits non-zero.
     - `herdr agent prompt smoke "Remember the code $T. Reply with exactly OK." --wait`. Stop if it fails.
     - `herdr agent list` must show `agent_session.value` for `P`. Note it as `S`. Also note the title Cowbell will show: `terminal_title_stripped` for `P`, or "Claude" when that is empty or a program path (`agentTaskTitle`, `src/agentText.ts:13-18`).
  4. **Before suspending.**
     - Run `herdr pane process-info --pane "$P"` and note the claude pid.
     - Run `powershell -NoProfile -Command "Get-CimInstance Win32_Process | ? ParentProcessId -eq <pid> | select ProcessId,Name"` and note the MCP children.
  5. **Suspend from P's context menu.**
     - In Cowbell, right-click inside `P`'s terminal. The menu item acts on the clicked pane (`hit.pane_id`, `src/appTerminalMouse.ts:853-877`), never on the focused pane. Do not use Ctrl+Shift+P for this step.
     - If no menu opens, `P` has "Send Right-Clicks to Pane" on, and the click went to Claude (`src/appTerminalMouse.ts:314-318`). Stop.
     - Pick "Suspend Agent". The confirm shows "Frees about N MB". Before the user clicks Suspend, the user must confirm that the title reads "Suspend <title noted in 3>?". If it names anything else, click Cancel and stop.
     - Expect the notice "Suspended … Freed about N MB" within 10 s.
     - Expect no "Claude got the text as a prompt" error. If it shows, record it: `/exit` showed `working` (see Risks).
     - `herdr agent list` has no `P`.
     - `Get-Process -Id <pid>` fails.
     - The children are gone. This proves that `/exit` frees MCP children.
     - `%APPDATA%\herdr-gui\settings.json` has `suspendedAgents.P.exited = true`.
     - Left-click inside `P`. The Agents menu then shows "Resume Agent".
     - The agent popover Idle group shows a hollow dot with the meta text "suspended".
  6. **Resume from P's context menu** ("Resume Agent").
     - The sticky notice "Resuming <title>…" stays until herdr answers.
     - Within about 60 s, `herdr agent list` shows `P` with `agent_session.value` `S`. This is necessary, not sufficient (counterintuitive 11).
     - Memory proof: `herdr agent prompt "$P" "What code did I ask you to remember? Reply with it followed by -RECALLED, nothing else." --wait`, then `herdr agent read "$P" --source recent-unwrapped --lines 40 --format text | grep -c -- "$T-RECALLED"` prints `1` or more.
     - The record is gone from `settings.json`.
     - This proves `--resume` on the pane's shell (pwsh 7 if `terminal_title` names `pwsh.exe`).
  7. **Failure probes.**
     - While Claude works, the Agents menu (with `P` focused) reads "Suspend Agent (Claude is working)".
     - Suspend, then `cd ..` in the pane, then Resume. Expect the folder notice. `cd` back, then Resume. Expect success. This probes `--resume` from a different cwd.
     - Shortcut routing, safely: left-click inside `P` while Claude is idle there, then press Ctrl+Shift+P. Expect the confirm "Suspend <title>?", then click Cancel. If the title names another agent, click Cancel too and record a focus finding.
     - Plain shell: right-click a pane with no agent. The menu has no Suspend or Resume item.
     - Optional (up to 60 s): suspend, type `abc` at `P`'s shell prompt without Enter, then Resume. Expect the sticky notice until the CLI returns, then the `timeout` text. Record what the shell ran.
  8. **Clean up.** Leave the maestro pane as the user wants: keep the smoke Claude, or `/exit` it. Write the measured results (CLI version, freed MB, MCP children freed yes or no, pwsh version, the `/exit` working observation) into the wiki page.
- **verify**: `herdr agent list | grep -c "\"pane_id\":\"$P\""` gives `0` after step 5 and `1` after step 6. Then `herdr agent read "$P" --source recent-unwrapped --lines 40 --format text | grep -c -- "$T-RECALLED"` gives `1` or more.

---

## Overall verify
`cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run && cargo test -p herdr-gui && cargo clippy -p herdr-gui --all-targets -- -D warnings && rustfmt --check --edition 2021 src-tauri/src/agent_suspend.rs`

Judge failures against the step 0 baseline. The live pass is step 9.

## Risks and items not verified
- **Not verified, step 9 covers them:**
  - `/exit` through `send_input` frees the MCP children.
  - `agent start ... -- --resume <id>` on pwsh 7.
  - `--resume` from a different cwd. The plan blocks it up front, so a cwd mismatch never reaches Claude.
  - herdr's CLI may report `agent_start_failed` if Claude never sets `interactive_ready` (herdr `src/cli/agent.rs:451-460`).
  - `/exit` may show `working` for a moment. That would wrongly trigger the "got the text as a prompt" drop: the error shows, the record is forgotten, Claude still exits, and no Resume is offered. Step 9.5 watches for it. If it happens, add a status check that ignores `working` before Enter, or drop the check.
  - On Windows, text typed at the shell prompt is submitted together with herdr's start line plus Enter. This was read from code only (herdr `src/app/agents.rs:201,222`, `src/app/api_helpers.rs:60-67`, `src/pane.rs:3682-3686`). Step 9.7 has an optional probe.
- **Read from code, not run:** `agent_session.value` after a resume comes from the launch args (herdr `src/app/agents.rs:163-164,226-227`). The memory proof does not depend on it.
- **Not run during planning:** tsc, vitest and clippy, so their baseline is unknown (step 0). The Win32 code is checked against the `windows-0.61.3` sources only, not compiled. Whether `PROCESS_QUERY_LIMITED_INFORMATION` alone is enough is decided by step 3 test 8, not by the docs.
- **User decision, not built:** clearing the shell prompt before Resume would remove the typed-text hazard, but it means typing into the user's shell. v1 reports the `timeout` cause instead.
- **Commits:** `appStatusBar.ts`, `ui/statusbar.ts` and `lib.rs` hold unrelated uncommitted work. Any later commit must stage only this feature's hunks (`git add -p`).
- **Inherited limits:**
  - Draft lines after the cursor survive the clear, so `/exit` plus the draft may be sent as a message (the model-switch limit). The `working` check stops the suspend when that happens.
  - There is no input ack from `send_input`.
- **Environment edge:** if only `HERDR_CLIENT_SOCKET_PATH` is set, the CLI may reach a different server than the GUI. This is the same exposure `stop_server` already has.

---

**Change log.**

**Removed (D1):** the pane header chip: old step 8, the chip CSS, the `lastKey` change, the delegated `#terminal-wrap` listener and its imports (`terminalWrapEl`, `focusKeyboardCapture`), and the `paneChrome.ts`/`style.css` deliverables. Also gone: counterintuitive #5, the chip ui-direction bullet, the chip wiki limit, and the single-pane edge case. Steps 9 and 10 became 8 and 9.

**Added:**
- D2: `paneSuspendMenuItem`, so plain shell panes get no context-menu item.
- B1: a code-word memory proof. It asks Claude to recall `K-<hex>` and greps `K-<hex>-RECALLED`, which never appears before the resume. Live `agent read --help` lists `recent-unwrapped` as a source.
- B2: the target pane is resolved by label and must be the only pane in its workspace. There are live stop checks, and suspend runs from P's context menu with a user title check. I ran both lookup one-liners against the live server; they give `w1T` and `w1T:p1`.
- B3: explicit `agents === undefined` returns.
- W1: a corrected typed-text bullet (herdr writes its start line plus Enter), a `timeout` mapping, a sticky "Resuming…" notice, and a "Still resuming" message on a second press.
- W2: a `resuming` set that reconcile skips. Resume deletes the record on success and keeps it on failure.
- W3: I took the age rule, not forget-at-timeout. `DORMANT_MS = 60_000` is checked before the flip, and `isRecord` now needs a number `suspendedAt`. A GUI restart inside the exit window would otherwise leave the record forever.
- W4: `appAgentSuspend.test.ts` with 8 cases, plus verifies that can fail in steps 3, 4, 5 and 6.
- W5: an own-process private-bytes test.
- W6: counterintuitive 10 on the rejected exit methods, the reason for no hard kill, and the "got the text as a prompt" drop.
- N1–N7: the cycle note replaces old #7. The appStatusBar import moved after line 8. `CliAgent.foreground_cwd` and `agentCwd` are removed (live `agent list` has no such key). `PROCESS_VM_READ` is dropped, with a fallback if test 8 fails. The herdr path is cached with `OnceLock`. The `pane.move`, CSI-u and `cowbell-` name notes are in.

**Not verified:**
- the typed-text join, from code only
- `/exit` possibly showing `working`
- `agent_session.value` coming from the launch args, from code only
- Claude's Ctrl+C/Ctrl+D behaviour
- that `PROCESS_VM_READ` is not needed (step 3 test 8 decides)

Nothing was compiled or run except read-only herdr CLI queries.

The step 5 test mock fires the confirm through a microtask; a direct call would hit the `busy` guard. The live `agent list` also has no `title` key; I left the contract's `title?` as it was.