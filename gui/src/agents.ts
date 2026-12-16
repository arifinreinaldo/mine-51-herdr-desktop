// Sidebar agent list ordering (spec §6 "Sidebar"): "Agents list sorted by
// priority: Blocked > Working > Done > Idle > Unknown, then by
// state_change_seq descending (most recent first)."
//
// Field names match the wire JSON verbatim (`ClientShellAgent`,
// `src/protocol/wire.rs:1075-1093`) since this operates directly on the
// parsed `ClientShellSnapshot` JSON -- no camelCase remapping layer.

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";

export interface AgentRow {
  pane_id: string;
  workspace_id: string;
  tab_id: string;
  agent_status: AgentStatus;
  state_change_seq: number;
}

/** Lower sorts first. Matches spec §6's Blocked > Working > Done > Idle > Unknown. */
export const AGENT_STATUS_PRIORITY: Record<AgentStatus, number> = {
  blocked: 0,
  working: 1,
  done: 2,
  idle: 3,
  unknown: 4,
};

/**
 * Sorts agents by status priority, then by `state_change_seq` descending
 * (most recently changed first) within the same status. Stubbed:
 * ordering logic is left for the implementer.
 */
export function sortAgents<T extends AgentRow>(agents: T[]): T[] {
  return [...agents].sort((a, b) => {
    const priorityDiff =
      AGENT_STATUS_PRIORITY[a.agent_status] - AGENT_STATUS_PRIORITY[b.agent_status];
    if (priorityDiff !== 0) return priorityDiff;
    return b.state_change_seq - a.state_change_seq;
  });
}

/** Larger than any real age: an unknown age sorts as the oldest. */
const UNKNOWN_AGE_MS = Number.MAX_SAFE_INTEGER;

/**
 * "Jump to Next Needing Attention": blocked agents, then done agents, each oldest first.
 * An unknown age counts as oldest: the agent was in that status before Cowbell saw a change (`statusAge.ts`).
 * Ties keep the input order (pass `agent_order`). Pass effective statuses: a seen done counts as idle.
 * Returns the candidate after `focusedPaneId`, wrapping round; the first candidate when the focused pane is not one;
 * `undefined` when there is none, or the only one is already focused.
 */
export function nextAttentionTarget<T extends AgentRow>(agents: readonly T[], focusedPaneId: string | null, ageMsFor: (paneId: string) => number | undefined): T | undefined {
  const age = (agent: T) => ageMsFor(agent.pane_id) ?? UNKNOWN_AGE_MS;
  const oldestFirst = (status: AgentStatus) => agents.filter((a) => a.agent_status === status).sort((a, b) => age(b) - age(a));
  const candidates = [...oldestFirst("blocked"), ...oldestFirst("done")];
  if (candidates.length === 0) return undefined;
  // findIndex gives -1 when focus is not a candidate: -1 + 1 = 0, the first.
  const next = candidates[(candidates.findIndex((a) => a.pane_id === focusedPaneId) + 1) % candidates.length];
  return next.pane_id === focusedPaneId ? undefined : next;
}
