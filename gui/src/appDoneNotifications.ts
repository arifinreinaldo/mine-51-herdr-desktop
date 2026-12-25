import { agentDisplayName, agentTaskTitle } from "./agentText";
// Agent-done transition detection wiring: the in-app highlight-card path
// (window focused) and the desktop-toast path (window unfocused) -- spec
// §7, finding #16 extraction from `main.ts`.

import { invokeSafe } from "./appApi";
import { bounceDock } from "./macShell";
import { openOrRefreshAgentPopover } from "./appStatusBar";
import { tabLabel, workspaceLabel } from "./appLookups";
import { appState, doneToastDedup, highlightCards, hoveredHighlightPaneIds, seenDoneTabs } from "./appState";
import { isHighlightCardStale, shouldAlert, type AgentForDetection } from "./notifications/doneDetector";
import { playCowbell } from "./notifications/cowbellSound";
import { isOverlayOpen } from "./ui/overlay";

let autoHideTimer: number | undefined;
let pendingShow = false; // an alert that no list showed yet

/** The tab in front of the user: the focused tab while the window has focus, else null. */
function frontTabId(): string | null {
  return appState.windowFocused ? (appState.snapshot?.focused_tab_id ?? null) : null;
}

/** Drops cards whose pane is gone, whose agent left the card's status, or whose tab is in front. */
export function pruneHighlightCards(): void {
  const agents = new Map((appState.snapshot?.agents ?? []).map((a) => [a.pane_id, a]));
  const front = frontTabId();
  highlightCards.prune((card) => isHighlightCardStale(card, agents.get(card.transition.pane_id), front));
  const live = new Set(highlightCards.list().map((c) => c.transition.pane_id));
  for (const id of hoveredHighlightPaneIds) {
    if (!live.has(id)) hoveredHighlightPaneIds.delete(id); // a removed card fires no mouseleave
  }
  if (appState.agentPopoverCloser) pendingShow = false; // an open list shows every card
}

export function toDetectionAgents(): AgentForDetection[] {
  return (appState.snapshot?.agents ?? []).map((a) => ({
    pane_id: a.pane_id,
    workspace_id: a.workspace_id,
    tab_id: a.tab_id,
    agent_status: a.agent_status,
    state_change_seq: a.state_change_seq,
  }));
}

/** Finding #9 "toast content": `agent = display_agent ?? name ?? "agent"`;
 * `title = title ?? terminal_title_stripped ?? ""`. Looked up from the
 * current snapshot's full `RawAgent` by pane id, since `AgentForDetection`
 * (the diff/highlight-card shape) only carries the fields the detector
 * itself needs. */
function agentDisplayInfo(paneId: string): { agentName: string; title: string } {
  const agent = appState.snapshot?.agents.find((a) => a.pane_id === paneId);
  return {
    agentName: agentDisplayName(agent),
    title: agentTaskTitle(agent) ?? "",
  };
}

/** Shows the agent list for an alert that no list showed yet: each alert opens the list once, so a closed list does not
 * open again on the next window focus. It never replaces an open dialog, menu or popover (the card, the count and the
 * sound stay, and a later window focus shows the list). It does not change a list that the user opened or pinned. */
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
  window.clearTimeout(autoHideTimer); // one timer: a later transition restarts the 8s
  autoHideTimer = window.setTimeout(() => {
    // Cards stay until visited or dismissed; only the auto-opened popover hides. Pinned, or a card under the pointer, keeps it open.
    if (appState.settings.agentListPinned) return;
    const hovered = highlightCards.list().some((c) => hoveredHighlightPaneIds.has(c.transition.pane_id));
    if (!hovered && appState.agentPopoverAutoOpened) appState.agentPopoverCloser?.();
  }, 8100);
}

/** Done and blocked transitions from `doneDetector.diff`: sound and a card, then the auto-opened popover (window focused) or a desktop toast (unfocused). */
export function handleDoneTransitions(all: AgentForDetection[]): void {
  // A done in a tab the user is already looking at (window focused, tab in
  // front) is seen at once: no card, no popover, and it counts as idle.
  const transitions = all.filter((t) => shouldAlert(t, appState.settings.blockedAlerts, frontTabId(), (tabId) => seenDoneTabs.isSeen(tabId)));
  if (transitions.length === 0) return;
  playCowbell();
  const now = Date.now();
  for (const t of transitions) highlightCards.push(t, now);
  pendingShow = true;

  if (appState.windowFocused) {
    autoOpenAgentList();
  } else {
    bounceDock();
    for (const t of transitions) {
      const needsYou = t.agent_status === "blocked";
      // P1 #13: the dedup key here is the same one `handleSemanticNotification`
      // below checks, so whichever source (this snapshot diff, or a
      // `SemanticNotification`) sees this exact transition first wins.
      // A blocked has only this source, so it skips the dedup.
      if (!needsYou && !doneToastDedup.shouldShow(t.pane_id, t.state_change_seq)) continue;
      const { agentName, title } = agentDisplayInfo(t.pane_id);
      void invokeSafe("notify_agent_done", {
        workspace: workspaceLabel(t.workspace_id),
        tab: tabLabel(t.tab_id),
        agent: agentName,
        title,
        needsYou,
      });
    }
  }
}

/** Raw `ServerMessage::SemanticNotification` payload shape (JSON field names
 * verbatim, no `rename_all` on the Rust side -- `gui/crates/herdr-wire/src/
 * server.rs:344-363`). */
export interface RawSemanticNotification {
  kind: "NeedsAttention" | "Finished" | "UpdateInstalled" | "Custom";
  title: string;
  body: string | null;
  agent: string | null;
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
}

/** `ServerMessage::SemanticNotification` (P1 #13): a second source for the
 * same done desktop-toast the snapshot detector already drives above,
 * de-duplicated against it by pane id and `state_change_seq`
 * (`doneToastDedup`). Only `kind: "Finished"` maps to the done toast; other
 * kinds aren't this item's concern. `NeedsAttention` stays ignored: the seq
 * read here is the last snapshot's, often the one before the transition, so
 * it cannot dedupe against the snapshot path. The snapshot diff alone drives
 * the blocked alert. Only relevant while the window is
 * unfocused -- while focused, the snapshot-driven in-app highlight card
 * already covers it, and this never opens a second one. */
export function handleSemanticNotification(notification: RawSemanticNotification): void {
  if (notification.kind !== "Finished" || appState.windowFocused) return;
  const paneId = notification.pane_id;
  if (!paneId) return;
  const agent = appState.snapshot?.agents.find((a) => a.pane_id === paneId);
  const seq = agent?.state_change_seq ?? 0;
  if (!doneToastDedup.shouldShow(paneId, seq)) return;
  playCowbell();
  void invokeSafe("notify_agent_done", {
    workspace: workspaceLabel(notification.workspace_id ?? ""),
    tab: tabLabel(notification.tab_id ?? ""),
    agent: notification.agent ?? agentDisplayInfo(paneId).agentName,
    title: notification.body ?? notification.title,
  });
}
