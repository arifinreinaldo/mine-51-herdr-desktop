// After a "/" command: does Claude open a screen of its own, and when does its prompt come back?
// Pure: no DOM, no Tauri. `appChat.ts` switches the views.

/** `ClaudeRules::screen` of `src-tauri/src/agent_suspend.rs`. */
export type ScreenWord = "prompt" | "turn" | "screen";

export const CHECK_EVERY_MS = 1000;
/** A screen opens in this many checks, or the command has none. */
const OPEN_CHECKS = 5;
export const GIVE_UP_MS = 10 * 60 * 1000;
/** A snapshot can lack the Claude for a moment. */
const MISSES = 3;

export interface ScreenHooks {
  /** `null`: herdr gave no answer. */
  ask(paneId: string): Promise<ScreenWord | null>;
  /** The pane still has its Claude. */
  alive(paneId: string): boolean;
  /** A screen is open. False: nothing to switch, so the watch ends. */
  show(paneId: string): boolean;
  /** The prompt is there again. */
  back(paneId: string): void;
  /** The screen is still open after `GIVE_UP_MS`. */
  stay(paneId: string): void;
}

interface Watch {
  /** When the screen showed, or `null` before. */
  since: number | null;
  checks: number;
  /** The checks in a row without the Claude in the pane. */
  missed: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export function createScreenWatch(hooks: ScreenHooks) {
  const watches = new Map<string, Watch>();

  function cancel(paneId: string): void {
    clearTimeout(watches.get(paneId)?.timer);
    watches.delete(paneId);
  }

  function schedule(paneId: string, watch: Watch): void {
    watch.timer = setTimeout(() => void check(paneId, watch), CHECK_EVERY_MS);
  }

  /** True: the Claude is not in the pane now. After more than `MISSES` checks, the watch ends. */
  function gone(paneId: string, watch: Watch): boolean {
    if (hooks.alive(paneId)) {
      watch.missed = 0;
      return false;
    }
    if (++watch.missed > MISSES) cancel(paneId);
    else schedule(paneId, watch);
    return true;
  }

  async function check(paneId: string, watch: Watch): Promise<void> {
    if (gone(paneId, watch)) return;
    const word = await hooks.ask(paneId);
    // Cancelled or new during the question.
    if (watches.get(paneId) !== watch) return;
    if (gone(paneId, watch)) return;
    if (watch.since === null) {
      if (word === "screen") {
        if (!hooks.show(paneId)) return cancel(paneId);
        watch.since = Date.now();
      } else if (word === "turn" || ++watch.checks >= OPEN_CHECKS) return cancel(paneId);
    } else if (word === "prompt" || word === "turn") {
      // A turn can only run after the screen closed.
      cancel(paneId);
      return hooks.back(paneId);
    } else if (Date.now() - watch.since >= GIVE_UP_MS) {
      cancel(paneId);
      return hooks.stay(paneId);
    }
    schedule(paneId, watch);
  }

  return {
    cancel,
    /** Call it after a command went to Claude. */
    start(paneId: string): void {
      cancel(paneId);
      const watch: Watch = { since: null, checks: 0, missed: 0, timer: undefined };
      watches.set(paneId, watch);
      schedule(paneId, watch);
    },
    /** A command waits for its screen, or its screen is open. No queued message goes then. */
    has: (paneId: string): boolean => watches.has(paneId),
    /** The screen is open. */
    isOpen: (paneId: string): boolean => (watches.get(paneId)?.since ?? null) !== null,
  };
}
