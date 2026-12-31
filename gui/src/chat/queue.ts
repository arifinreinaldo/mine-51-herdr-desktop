// The messages that wait in Cowbell for Claude, by pane. Pure: no DOM, no Tauri, and the caller
// gives the clock. `appChat.ts` sends them.
// Claude Code has its own queue, but nothing outside can remove one message from it.

import type { AgentStatus } from "../agents";

/** Claude must be idle for this long before the next message goes. */
export const IDLE_MS = 1000;
/** After a send, Claude has this long to start. Some commands start no turn. */
export const START_MS = 5000;
/** The time between two questions if a working Claude is ready. An answer counts for two of these. */
export const READY_MS = 3000;
/** The same time directly after a send. */
const READY_SOON_MS = 1000;

export const CLAUDE_CHANGED = "Claude changed. Press Send now to continue.";
export const CLAUDE_STOPPED = "You stopped Claude. Press Continue to send the next message.";
export const CLAUDE_FAILED = "Claude stopped with an error or a usage limit. Press Continue to send the next message.";

export interface QueuedMessage {
  id: number;
  text: string;
  /** The reason of its failed send. Claude may have it all the same, so only the user sends it again. */
  failed: string | null;
}

/** `claude_ready` of `src-tauri/src/agent_suspend.rs`. `free`: Claude shows its prompt and no reason for `working`.
 * That is a background agent after a stop, or the short time before a turn draws. */
export type ReadyWord = "ready" | "free" | "busy";
/** Two `free` answers with this time between them are not the start of a turn. */
const FREE_MS = 2000;

/** One question if a working Claude is ready. */
interface Ask {
  /** Directly before a send. */
  isLast: boolean;
  at: number;
  open: boolean;
}

interface PaneQueue {
  messages: QueuedMessage[];
  /** `null`: no Claude, or a suspended one. */
  status: AgentStatus | null;
  /** Since when Claude is idle or done. */
  idleSince: number | null;
  /** The time of the last answer "ready": herdr says `working`, but Claude ended its turn and only a background
   * agent runs. `null` after another answer. */
  readyAt: number | null;
  /** The answers also show that a background agent is the reason. */
  agent: boolean;
  /** The time of the last answer `busy`. `null` after another answer. */
  busyAt: number | null;
  /** The first and the last `free` of a row without another answer. */
  free: { since: number; last: number } | null;
  /** The user stopped Claude from Chat, and no turn started since. */
  stopped: boolean;
  /** The last question. An answer to another one is from before a send or a new status, so it does not count. */
  ask: Ask | null;
  /** The last send. `end` is `null` while it runs. `worked`: Claude started after it.
   * `busy`: the status was `working` before the send, so `working` does not show that Claude started.
   * `text`: `null` after the turn, and when the turn has another message too. */
  sent: { id: number | null; end: number | null; worked: boolean; busy: boolean; text: string | null } | null;
  /** The message that the user edits. No message goes during the edit. */
  editing: number | null;
  /** The session that the messages are for. `null`: not known yet. */
  session: string | null;
  /** Another Claude can be in the pane now. It gets a message only from the user. */
  changed: boolean;
  /** Claude was away, for example suspended. No message goes until the same session shows again. */
  away: boolean;
  /** Why no message goes by itself: the user stopped Claude, or its last turn failed. */
  paused: string | null;
}

/** Why no message goes by itself. */
function errorOf({ messages, changed, paused }: PaneQueue): string | null {
  if (changed) return CLAUDE_CHANGED;
  return messages.find((m) => m.failed !== null)?.failed ?? paused;
}

export function createChatQueue(now: () => number) {
  const panes = new Map<string, PaneQueue>();
  let lastId = 0;

  function get(paneId: string): PaneQueue {
    let pane = panes.get(paneId);
    if (!pane) {
      pane = {
        messages: [],
        status: null,
        idleSince: null,
        readyAt: null,
        agent: false,
        busyAt: null,
        free: null,
        stopped: false,
        ask: null,
        sent: null,
        editing: null,
        session: null,
        changed: false,
        away: false,
        paused: null,
      };
      panes.set(paneId, pane);
    }
    return pane;
  }

  /** Claude did not start yet after the last send. */
  function starting(sent: PaneQueue["sent"]): boolean {
    return sent !== null && !sent.worked && (sent.end === null || now() - sent.end < START_MS);
  }

  /** A stop must not give back a message that Claude answered. */
  function forgetText({ sent }: PaneQueue): void {
    if (sent && sent.end !== null && !starting(sent)) sent.text = null;
  }

  function isReady({ status, readyAt }: PaneQueue): boolean {
    return status === "working" && readyAt !== null && now() - readyAt < 2 * READY_MS;
  }

  /** One `free` answer is no proof, and the last question before a send can only confirm. */
  function isFree(pane: PaneQueue, ask: Ask): boolean {
    const { free, stopped } = pane;
    const row = free && now() - free.last < 2 * READY_MS ? free : null;
    pane.free = { since: row?.since ?? now(), last: now() };
    // One `free` after a stop lets a message go, but it does not show an agent.
    pane.agent = row !== null && ask.at - row.since >= FREE_MS;
    return stopped || (row !== null && (ask.isLast ? isReady(pane) : ask.at - row.since >= FREE_MS));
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
      return pane !== undefined && (pane.messages.length > 0 || starting(pane.sent));
    },
    /** Claude works, but it can take a message now. */
    isReady(paneId: string): boolean {
      const pane = panes.get(paneId);
      return pane !== undefined && isReady(pane);
    },
    /** Claude shows its prompt, and only a background agent runs. */
    background(paneId: string): boolean {
      const pane = panes.get(paneId);
      return pane !== undefined && pane.agent && isReady(pane);
    },
    /** A recent answer says that a turn of Claude runs. */
    busy(paneId: string): boolean {
      const pane = panes.get(paneId);
      return pane?.status === "working" && pane.busyAt !== null && now() - pane.busyAt < 2 * READY_MS;
    },
    /** Starts a question if a working Claude is ready, or gives `null` when nobody needs the answer now.
     * `queue`: for a message that can go by itself. `shown`: also for a Chat on the screen. `now`: directly before a send. */
    ask(paneId: string, reason: "queue" | "shown" | "now"): Ask | null {
      const pane = panes.get(paneId);
      if (pane?.status !== "working" || pane.sent?.end === null) return null;
      if (reason !== "now") {
        const waits = pane.messages.length > 0 && pane.editing === null && errorOf(pane) === null;
        if (!waits && reason === "queue") return null;
        const wait = pane.sent && now() - pane.sent.end < START_MS ? READY_SOON_MS : READY_MS;
        if (pane.ask && (pane.ask.open || now() - pane.ask.at < wait)) return null;
      }
      pane.ask = { isLast: reason === "now", at: now(), open: true };
      return pane.ask;
    },
    /** True: Claude can take a message now. `null`: herdr gave no answer. That does not show that Claude started. */
    answer(paneId: string, ask: Ask, word: ReadyWord | null): boolean {
      const pane = panes.get(paneId);
      if (!pane || pane.ask !== ask) return false;
      ask.open = false;
      if (word === "ready") pane.agent = true;
      pane.busyAt = word === "busy" ? now() : null;
      const ready = word === "ready" || (word === "free" && isFree(pane, ask));
      if (word !== "free") pane.free = null;
      pane.readyAt = ready ? now() : null;
      if (ready) forgetText(pane);
      if (word === "busy") {
        pane.stopped = false;
        if (pane.sent) pane.sent.worked = true;
      }
      return ready;
    },
    editingId: (paneId: string): number | null => panes.get(paneId)?.editing ?? null,
    /** The text of the message, or `null` when Cowbell sends it now. */
    startEdit(paneId: string, id: number): string | null {
      const pane = panes.get(paneId);
      const message = pane?.messages.find((m) => m.id === id);
      if (!pane || !message || (pane.sent?.end === null && pane.sent.id === id)) return null;
      pane.editing = id;
      return message.text;
    },
    /** `text`: the new text at the same place, or `null` for no change. */
    endEdit(paneId: string, text: string | null): void {
      const pane = panes.get(paneId);
      if (!pane) return;
      const { editing } = pane;
      if (text !== null) pane.messages = pane.messages.map((m) => (m.id === editing ? { ...m, text, failed: null } : m));
      pane.editing = null;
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
      if (pane.editing === id) pane.editing = null;
      if (pane.messages.length === 0) Object.assign(pane, { changed: false, paused: null });
    },
    /** The message of the present turn, or `null` when it is not known. */
    turnText(paneId: string): string | null {
      const sent = panes.get(paneId)?.sent;
      return sent && sent.end !== null ? sent.text : null;
    },
    /** The user stops Claude. False: no message waits, or the queue has a pause. */
    pause(paneId: string, reason: string = CLAUDE_STOPPED): boolean {
      const pane = panes.get(paneId);
      if (!pane || pane.paused || pane.messages.length === 0) return false;
      pane.paused = reason;
      return true;
    },
    unpause(paneId: string): void {
      const pane = panes.get(paneId);
      if (pane) pane.paused = null;
    },
    /** Claude stopped, so it does not start the last message. */
    endTurn(paneId: string): void {
      const pane = get(paneId);
      if (pane.sent && pane.sent.end !== null) pane.sent = null;
      // A question from before the end can still say `busy`.
      Object.assign(pane, { stopped: pane.status === "working", free: null, readyAt: null, busyAt: null, ask: null });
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
      if (status !== "working") Object.assign(pane, { readyAt: null, busyAt: null, free: null, stopped: false, ask: null });
      if (status === null) pane.away = true;
      if (status !== "idle" && status !== "done") pane.idleSince = null;
      else pane.idleSince ??= now();
      if (!pane.sent) return;
      if (pane.idleSince !== null) {
        pane.sent.busy = false;
        forgetText(pane);
      } else if (status !== null && !pane.sent.busy) pane.sent.worked = true;
    },
    /** The message to send now without the user, or `null`. */
    due(paneId: string): QueuedMessage | null {
      const pane = panes.get(paneId);
      if (!pane || errorOf(pane) !== null || pane.sent?.end === null || pane.editing !== null) return null;
      const idle = pane.idleSince !== null && now() - pane.idleSince >= IDLE_MS;
      if ((!idle && !isReady(pane)) || starting(pane.sent)) return null;
      return pane.messages[0] ?? null;
    },
    /** `id` is `null` for a message that did not wait here. */
    begin(paneId: string, id: number | null, text: string): void {
      const pane = get(paneId);
      const inTurn = (pane.status === "working" && !isReady(pane)) || starting(pane.sent);
      Object.assign(pane, { changed: false, paused: null });
      if (pane.away) Object.assign(pane, { session: null, away: false }); // the user chose this Claude
      pane.messages = pane.messages.map((m) => (m.id === id ? { ...m, failed: null } : m));
      pane.sent = { id, end: null, worked: false, busy: pane.status === "working", text: inTurn ? null : text };
      Object.assign(pane, { readyAt: null, busyAt: null, free: null, stopped: false, ask: null });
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
