// Suspend / Resume of a Claude agent pane: the pure gate and record layer.
// "Suspended" is GUI-local: `AgentStatus` (agents.ts:9) mirrors herdr's wire
// enum and never gets it. A record keeps what herdr forgets when Claude
// exits: herdr clears the session id then (herdr src/terminal/state.rs:551-560).

import type { AgentStatus } from "./agents";
import { agentTaskTitle } from "./agentText";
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
  tab_id?: string;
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
  const detail = typeof message === "string" && message ? message : String(err);
  // herdr: "agent process exited before becoming interactive" (herdr src/cli/agent.rs:457-458). No session in the folder ends Claude at once.
  if (code === "agent_start_failed") {
    return `Resume failed: ${detail}. Claude may have started in the wrong folder: cd to the folder Claude was suspended in, then resume.`;
  }
  return `Resume failed: ${detail}`;
}

/** One row of the Sessions centre (`appSessions.ts`): a live Claude pane or a suspended one. */
export interface SessionRow {
  pane_id: string;
  title: string;
  /** Line 2 of the row: the Claude task title (a suspended row keeps the title it had). */
  detail: string;
  /** herdr's status for a live Claude, or "suspended". */
  status: AgentStatus | "suspended";
  /** About this many MB: read when the centre opens for a live row, the stored `freedMB` for a suspended row. `null` when not known. */
  mb: number | null;
}

/** A renamed tab keeps its name. A default tab (herdr names it by its position: "1", "2") reads "workspace - index".
 * shortcut: a tab the user renamed to digits only reads as a default one, change it if herdr exposes the custom flag. */
export function sessionTabName(workspace: string, tab: string): string {
  return /^\d+$/.test(tab) ? `${workspace} - ${tab}` : tab;
}

/** Every Claude pane in Cowbell, in snapshot pane order, so a row keeps its
 * place when it turns suspended. `tabName` is passed in so this module stays pure. */
export function sessionRows(
  panes: readonly Pick<RawPane, "pane_id" | "workspace_id" | "tab_id">[],
  agents: readonly RawAgent[],
  records: SuspendedAgents,
  liveMB: ReadonlyMap<string, number | null>,
  tabName: (workspaceId: string, tabId: string) => string,
): SessionRow[] {
  const suspended = new Set(visibleSuspendedPaneIds(records, agents));
  return panes.flatMap((pane): SessionRow[] => {
    const agent = agents.find((a) => a.pane_id === pane.pane_id && a.agent === "claude");
    if (!agent && !suspended.has(pane.pane_id)) return [];
    // The row name is the tab's; the Claude task title moves to the meta line (`detail`).
    const base = { pane_id: pane.pane_id, title: tabName(pane.workspace_id, pane.tab_id) };
    if (agent) return [{ ...base, detail: agentTaskTitle(agent) ?? "Claude", status: agent.agent_status, mb: liveMB.get(pane.pane_id) ?? null }];
    const record = records[pane.pane_id];
    // `isRecord` does not check `freedMB`: a hand-edited settings.json may hold anything there.
    return [{ ...base, detail: record.title, status: "suspended", mb: typeof record.freedMB === "number" ? record.freedMB : null }];
  });
}

/** What a tab rename committed in Cowbell does in Claude (`renameTab`, appAgentSuspend.ts):
 * type `/rename` into `paneId`, show `notice`, or nothing (`null`: no Claude in the tab). */
export function renameSyncPlan(
  agents: readonly Pick<RawAgent, "pane_id" | "tab_id" | "agent" | "agent_status">[],
  tabId: string,
): { paneId: string } | { notice: string } | null {
  const claudes = agents.filter((a) => a.tab_id === tabId && a.agent === "claude");
  if (claudes.length === 0) return null;
  if (claudes.length > 1) return { notice: `${claudes.length} Claude sessions in this tab: the name was not synced to the Claude app` };
  // Idle and done both pass, so the seen-done mapping (`seenDoneTabs.effectiveStatus`) would change nothing here.
  const reason = suspendSnapshotReason(claudes[0]);
  return reason ? { notice: `${reason}: the tab name was not synced to the Claude app` } : { paneId: claudes[0].pane_id };
}
