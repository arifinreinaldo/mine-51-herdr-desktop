// The messages that wait in Cowbell for Claude, by pane. Pure: no DOM, no Tauri, and the caller
// gives the clock. `appChat.ts` sends them.
// Claude Code has its own queue, but nothing outside can remove one message from it.

import type { AgentStatus } from "../agents";

/** Claude must be idle for this long before the next message goes. */
export const IDLE_MS = 1000;
/** After a send, Claude has this long to start. Some commands start no turn. */
export const START_MS = 5000;

export const CLAUDE_CHANGED = "Claude changed. Press Send now to continue.";

export interface QueuedMessage {
  id: number;
  text: string;
  /** The reason of its failed send. Claude may have it all the same, so only the user sends it again. */
  failed: string | null;
}

interface PaneQueue {
  messages: QueuedMessage[];
  /** `null`: no Claude, or a suspended one. */
  status: AgentStatus | null;
  /** Since when Claude is idle or done. */
  idleSince: number | null;
  /** The last send. `end` is `null` while it runs. `worked`: Claude started after it. */
  sent: { id: number | null; end: number | null; worked: boolean } | null;
  /** The session that the messages are for. `null`: not known yet. */
  session: string | null;
  /** Another Claude can be in the pane now. It gets a message only from the user. */
  changed: boolean;
  /** Claude was away, for example suspended. No message goes until the same session shows again. */
  away: boolean;
}

/** Why no message goes by itself. */
function errorOf({ messages, changed }: PaneQueue): string | null {
  return changed ? CLAUDE_CHANGED : (messages.find((m) => m.failed !== null)?.failed ?? null);
}

export function createChatQueue(now: () => number) {
  const panes = new Map<string, PaneQueue>();
  let lastId = 0;

  function get(paneId: string): PaneQueue {
    let pane = panes.get(paneId);
    if (!pane) {
      pane = { messages: [], status: null, idleSince: null, sent: null, session: null, changed: false, away: false };
      panes.set(paneId, pane);
    }
    return pane;
  }

  /** Claude did not start yet after the last send. */
  function starting({ sent }: PaneQueue): boolean {
    return sent !== null && !sent.worked && (sent.end === null || now() - sent.end < START_MS);
  }

  /** True: the queue stops now. */
  function change(pane: PaneQueue): boolean {
    if (pane.changed || pane.messages.length === 0) return false;
    pane.changed = true;
    return true;
  }

  return {
    panes: (): string[] => Array.from(panes.keys()),
    messages: (paneId: string): readonly QueuedMessage[] => panes.get(paneId)?.messages ?? [],
    error(paneId: string): string | null {
      const pane = panes.get(paneId);
      return pane ? errorOf(pane) : null;
    },
    /** The message of the send that runs now. */
    sendingId(paneId: string): number | null {
      const sent = panes.get(paneId)?.sent;
      return sent && sent.end === null ? sent.id : null;
    },
    /** A new message must wait behind another one. */
    holds(paneId: string): boolean {
      const pane = panes.get(paneId);
      return pane !== undefined && (pane.messages.length > 0 || starting(pane));
    },
    /** A message can still go without the user, so the timer must run. */
    active: (): boolean => Array.from(panes.values()).some((p) => p.messages.length > 0 && errorOf(p) === null),

    /** A new message does not start a stopped queue. `session`: `null` when it is not known. */
    add(paneId: string, text: string, session: string | null): void {
      const pane = get(paneId);
      if (pane.messages.length === 0) Object.assign(pane, { session, away: false });
      pane.messages.push({ id: ++lastId, text, failed: null });
    },
    remove(paneId: string, id: number): void {
      const pane = panes.get(paneId);
      if (!pane || (pane.sent?.end === null && pane.sent.id === id)) return;
      pane.messages = pane.messages.filter((m) => m.id !== id);
      if (pane.messages.length === 0) pane.changed = false;
    },
    /** Claude is gone from the pane, and it is not suspended. True: the queue stops now. */
    claudeLeft(paneId: string): boolean {
      const pane = panes.get(paneId);
      // No status before: Claude was suspended, and its record can go before the agent shows again.
      return pane !== undefined && pane.status !== null && change(pane);
    },
    /** The session in the pane. `null`: unknown for now. True: the queue stops now. */
    setSession(paneId: string, session: string | null): boolean {
      const pane = panes.get(paneId);
      if (!pane || session === null) return false;
      if (session === pane.session) {
        pane.away = false;
        return false;
      }
      const other = pane.session !== null || pane.away;
      Object.assign(pane, { session, away: false });
      return other && change(pane);
    },
    /** Before a send: Claude was away, and nothing shows that it is the same one. True: the queue stops now. */
    stopIfAway(paneId: string): boolean {
      const pane = panes.get(paneId);
      return pane !== undefined && pane.away && change(pane);
    },
    setStatus(paneId: string, status: AgentStatus | null): void {
      const pane = get(paneId);
      pane.status = status;
      if (status === null) pane.away = true;
      if (status !== "idle" && status !== "done") pane.idleSince = null;
      else pane.idleSince ??= now();
      if (pane.sent && (status === "working" || status === "blocked")) pane.sent.worked = true;
    },
    /** The message to send now without the user, or `null`. */
    due(paneId: string): QueuedMessage | null {
      const pane = panes.get(paneId);
      if (!pane || errorOf(pane) !== null || pane.sent?.end === null) return null;
      if (pane.idleSince === null || now() - pane.idleSince < IDLE_MS || starting(pane)) return null;
      return pane.messages[0] ?? null;
    },
    /** `id` is `null` for a message that did not wait here. */
    begin(paneId: string, id: number | null): void {
      const pane = get(paneId);
      pane.changed = false;
      if (pane.away) Object.assign(pane, { session: null, away: false }); // the user chose this Claude
      pane.messages = pane.messages.map((m) => (m.id === id ? { ...m, failed: null } : m));
      pane.sent = { id, end: null, worked: pane.status === "working" };
    },
    end(paneId: string, error: string | null): void {
      const pane = panes.get(paneId);
      if (!pane?.sent) return; // the pane closed
      const { id } = pane.sent;
      if (error !== null) {
        pane.sent = null;
        pane.messages = pane.messages.map((m) => (m.id === id ? { ...m, failed: error } : m));
        return;
      }
      pane.sent.end = now();
      pane.messages = pane.messages.filter((m) => m.id !== id);
      if (pane.messages.length === 0) pane.changed = false;
    },
    /** Drops the queues of closed panes. */
    keep(isOpen: (paneId: string) => boolean): void {
      for (const paneId of Array.from(panes.keys())) if (!isOpen(paneId)) panes.delete(paneId);
    },
  };
}
