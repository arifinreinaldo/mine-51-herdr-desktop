// Agent-done and agent-blocked transition detection and in-app highlight
// stacking (spec phase1.5 §7 "Done notification").
//
// "Detection: diff consecutive snapshots per `pane_id`. A notification
// fires when `agent_status` becomes `done` or `blocked` from any other
// status with a higher `state_change_seq`. The baseline resets on a `boot_id` change, on
// a `connection-status` other than connected, and on the `sync_state`
// replay. Never fire from a baseline. Ignore agents whose pane has
// disappeared." "Several transitions within 8s stack as highlight cards,
// up to 3."

import type { AgentStatus } from "../agents";

export interface AgentForDetection {
  pane_id: string;
  workspace_id: string;
  tab_id: string;
  agent_status: AgentStatus;
  state_change_seq: number;
}

/**
 * Tracks the last-seen agent list (by `pane_id`) and reports which agents
 * just transitioned to `done` or `blocked`. `resetBaseline` re-anchors without ever
 * reporting a transition (boot_id change / disconnect / `sync_state`
 * replay); `diff` is the normal per-snapshot path.
 */
export class DoneTransitionDetector {
  private baseline: Map<string, AgentForDetection> | null = null;

  /**
   * Discards the baseline outright (finding #8): the *next* `diff()` call
   * then has no baseline to compare against, so -- per `diff()`'s own
   * "never fires with no baseline yet" rule -- that next snapshot only
   * re-seeds the baseline; it can never itself report a transition, no
   * matter how much the agents in it differ from whatever was true before
   * the reset. Call sites: a `boot_id` change, a `connection-status` other
   * than `connected`, and before the `sync_state` replay.
   *
   * The previous implementation took the *current* agents and used them
   * directly as the new baseline, which is subtly wrong: it made the very
   * next `diff()` call able to fire immediately if that seed snapshot's
   * status differs from the one after it, defeating "never fire from a
   * baseline" for exactly the snapshot right after a reset.
   */
  resetBaseline(): void {
    this.baseline = null;
  }

  /**
   * Diffs `agents` against the stored baseline, then updates the baseline
   * to `agents`. Returns the agents that transitioned to `done` or `blocked`
   * from a different status at a strictly higher `state_change_seq`. Returns `[]`
   * (never fires) when there is no baseline yet -- the very first snapshot
   * this detector ever sees.
   */
  diff(agents: readonly AgentForDetection[]): AgentForDetection[] {
    const transitions: AgentForDetection[] = [];
    if (this.baseline) {
      const baseline = this.baseline;
      for (const agent of agents) {
        const prev = baseline.get(agent.pane_id);
        // Done and blocked are the two statuses that need the user. Blocked to blocked never fires.
        if (
          prev !== undefined &&
          prev.agent_status !== agent.agent_status &&
          (agent.agent_status === "done" || agent.agent_status === "blocked") &&
          agent.state_change_seq > prev.state_change_seq
        ) {
          transitions.push(agent);
        }
      }
    }
    this.baseline = toBaselineMap(agents);
    return transitions;
  }
}

function toBaselineMap(agents: readonly AgentForDetection[]): Map<string, AgentForDetection> {
  return new Map(agents.map((agent) => [agent.pane_id, agent]));
}

/**
 * Terminal-parity spec P1 #13 "Bell and notifications": `ServerMessage::
 * SemanticNotification` is a second source for the same done toast this
 * detector's own `diff()` already drives -- whichever arrives first (the
 * next snapshot, or a `SemanticNotification{kind: Finished}`) must win, the
 * other must be suppressed. Keyed by `pane_id:state_change_seq`, so a
 * genuinely new transition (a higher `state_change_seq`) is never
 * suppressed by an older one already shown.
 */
export class DoneToastDedup {
  private shown = new Set<string>();

  /** Returns `true` (and marks it shown) the first time this exact
   * `pane_id`/`seq` pair is seen; `false` on every later call for the same
   * pair. */
  shouldShow(paneId: string, seq: number): boolean {
    const key = `${paneId}:${seq}`;
    if (this.shown.has(key)) return false;
    this.shown.add(key);
    return true;
  }
}

// ---------------------------------------------------------------------------
// In-app highlight card stacking
// ---------------------------------------------------------------------------

export interface HighlightCard {
  transition: AgentForDetection;
  /** `Date.now()`-style epoch ms when this card was pushed: the card's age label. */
  firedAt: number;
}

const DEFAULT_MAX_CARDS = 3;

/**
 * Newest-first stack of highlight cards, capped at `maxCards` (spec:
 * "stack as highlight cards, up to 3"), one card per pane. There is no
 * timeout: a card stays until `prune` removes it or the user dismisses it.
 */
export class HighlightCardStack {
  private cards: HighlightCard[] = [];

  constructor(private readonly maxCards: number = DEFAULT_MAX_CARDS) {}

  push(transition: AgentForDetection, now: number): void {
    const next = [{ transition, firedAt: now }, ...this.cards.filter((c) => c.transition.pane_id !== transition.pane_id)];
    // Blocked first, newest first inside each (the sort is stable).
    next.sort((a, b) => Number(b.transition.agent_status === "blocked") - Number(a.transition.agent_status === "blocked"));
    this.cards = next.slice(0, this.maxCards);
  }

  /** Removes every card for which `isStale` returns true. */
  prune(isStale: (card: HighlightCard) => boolean): void {
    this.cards = this.cards.filter((card) => !isStale(card));
  }

  list(): readonly HighlightCard[] {
    return this.cards;
  }
}

/** Whether a `diff` transition alerts. A done alerts unless the user saw its tab. A blocked alerts when `blockedAlerts` is on and its tab is not in front (`frontTabId`, null while the window is unfocused). */
export function shouldAlert(t: AgentForDetection, blockedAlerts: boolean, frontTabId: string | null, isSeenDone: (tabId: string) => boolean): boolean {
  if (t.agent_status === "blocked") return blockedAlerts && t.tab_id !== frontTabId;
  return !isSeenDone(t.tab_id);
}

/** A card is stale when its pane is gone, its agent left the status the card was raised for, or its tab is in front of the user (`frontTabId`: the focused tab while the window has focus, else null). */
export function isHighlightCardStale(card: HighlightCard, agent: { agent_status: AgentStatus; tab_id: string } | undefined, frontTabId: string | null): boolean {
  return agent === undefined || agent.agent_status !== card.transition.agent_status || agent.tab_id === frontTabId;
}
