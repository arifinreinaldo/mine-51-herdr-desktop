// Status bar: agent counts, connection indicator, usage item, and their
// popovers (spec phase1.5 §7 "Status bar and popovers").

import { focusKeyboardCapture } from "../keyboard/focusCapture";
import type { HighlightCard } from "../notifications/doneDetector";
import { formatAge } from "../notifications/statusAge";
import {
  formatAsOfLabel,
  formatFiveHourStatusBarLabel,
  formatPct,
  isUsageStale,
  usageColor,
  worstActivePct,
  type UsageState,
} from "../usage";
import { notifyOverlayClosed, openOverlay } from "./overlay";
import { createStatusDot, createStatusDotOrSlot, statusWord, type AgentStatus } from "./statusDot";
import { openUsagePopover, renderUsageMeterInto } from "./usagePopover";

export type { AgentStatus };

export interface AgentCounts {
  working: number;
  blocked: number;
  done: number;
  idle: number;
}

const COUNT_ORDER: readonly (keyof AgentCounts)[] = ["blocked", "done", "working", "idle"]; // blocked first: it needs the user

/** UX pass 1 spec §4 "Honest disconnected state": while the connection is
 * not `connected`, the agent counts show the time of the last snapshot
 * instead of updating live. */
export interface DisconnectedCountsState {
  /** `""` when no snapshot has ever been received yet (finding #8): the dim
   * style still applies, but no "as of" suffix renders -- there is no
   * snapshot time to show one for. */
  asOfLabel: string;
}

/** "as of HH:MM" (local time) -- the counts' suffix while disconnected
 * (spec §4). `epochMs` is `Date.now()`-style. */
export function formatAsOfClock(epochMs: number): string {
  const date = new Date(epochMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `as of ${hh}:${mm}`;
}

export function renderAgentCounts(
  el: HTMLElement,
  counts: AgentCounts,
  onClickGroup: (status: keyof AgentCounts) => void,
  disconnected: DisconnectedCountsState | null = null,
): void {
  el.textContent = "";
  el.classList.toggle("is-disconnected", disconnected !== null);
  for (const key of COUNT_ORDER) {
    const n = counts[key];
    if (n <= 0) continue;
    const item = document.createElement("div");
    item.className = key === "blocked" ? "status-item is-warning" : "status-item";
    item.tabIndex = 0;
    item.appendChild(createStatusDot(key));
    const label = document.createElement("span");
    const word = document.createElement("span");
    word.className = "status-word"; // a narrow window hides it
    word.textContent = ` ${key}`;
    label.append(String(n), word);
    item.title = `${n} ${key}`;
    item.appendChild(label);
    item.addEventListener("click", () => onClickGroup(key));
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onClickGroup(key);
      }
    });
    el.appendChild(item);
  }
  // Finding #8: an empty `asOfLabel` (no snapshot received yet) renders the
  // dim style above with no suffix at all, rather than a misleading "as of"
  // with nothing to date it by.
  if (disconnected && disconnected.asOfLabel) {
    const asOf = document.createElement("span");
    asOf.className = "status-agent-counts__as-of";
    asOf.textContent = disconnected.asOfLabel;
    el.appendChild(asOf);
  }
}

export function renderConnectionStatus(el: HTMLElement, status: string): void {
  el.textContent = "";
  const icon = document.createElement("i");
  icon.className = "codicon codicon-plug";
  el.appendChild(icon);
  const label = document.createElement("span");
  label.textContent = status === "connected" ? "herdr connected" : "reconnecting…";
  label.className = "status-word";
  el.title = label.textContent;
  el.appendChild(label);
}

// ---------------------------------------------------------------------------
// Usage item + popover
// ---------------------------------------------------------------------------

interface UsageItemState {
  usage: UsageState;
  now: number;
  onSetup?: () => void;
  pinned: boolean;
  closePopover: (() => void) | null;
  openTimer: number | undefined;
  closeTimer: number | undefined;
}

/** `renderUsageStatusItem` re-renders the same persistent `#status-usage`
 * element on every usage tick (spec §7, ~every 30s) and every `usage`
 * event; wiring a fresh set of listeners each time (the pre-fix behavior)
 * both leaked listeners and left each call's own `closePopover` variable
 * stale forever after the first close, since nothing reset it -- exactly
 * the "works only once" bug (finding #10). Interactions are wired exactly
 * once per element, keyed by it, and read the latest `usage`/`now` off this
 * mutable state instead. */
const usageItemState = new WeakMap<HTMLElement, UsageItemState>();

function scheduleUsageClose(state: UsageItemState): void {
  if (state.closeTimer !== undefined) return;
  state.closeTimer = window.setTimeout(() => {
    state.closeTimer = undefined;
    if (!state.pinned) state.closePopover?.();
  }, 150);
}

function cancelUsageClose(state: UsageItemState): void {
  if (state.closeTimer !== undefined) {
    window.clearTimeout(state.closeTimer);
    state.closeTimer = undefined;
  }
}

function wireUsageItemInteractions(el: HTMLElement, overlayRoot: HTMLElement, state: UsageItemState): void {
  el.setAttribute("role", "button");
  el.setAttribute("aria-haspopup", "dialog");
  el.setAttribute("aria-expanded", "false");
  const open = (pinned: boolean) => {
    cancelUsageClose(state);
    if (state.closePopover && state.pinned === pinned) return;
    state.closePopover?.(); // before `pinned` is set: its `onClose` resets it
    state.pinned = pinned;
    state.closePopover = openUsagePopover(overlayRoot, el, state.usage, state.now, {
      pinned,
      onSetup: state.onSetup,
      onEnter: () => cancelUsageClose(state),
      onLeave: () => {
        if (!state.pinned) scheduleUsageClose(state);
      },
      onEscape: () => {
        state.closePopover?.();
        el.focus();
      },
      onClose: () => {
        state.closePopover = null;
        state.pinned = false;
        el.setAttribute("aria-expanded", "false");
      },
    });
    el.setAttribute("aria-expanded", "true");
  };
  const toggle = () => {
    if (state.closePopover && state.pinned) state.closePopover();
    else open(true);
  };
  el.addEventListener("mouseenter", () => {
    cancelUsageClose(state);
    if (state.openTimer !== undefined) return;
    state.openTimer = window.setTimeout(() => {
      state.openTimer = undefined;
      // Hover never replaces an open popover, so it cannot unpin one.
      if (!state.closePopover) open(false);
    }, 0);
  });
  el.addEventListener("mouseleave", () => {
    if (state.openTimer !== undefined) {
      window.clearTimeout(state.openTimer);
      state.openTimer = undefined;
    }
    // Finding #10: close 150ms after the pointer leaves the *item*, same as
    // leaving the popover -- cancelled if it lands on the popover instead
    // (that path calls `onEnter` above via the popover's own listener).
    if (state.closePopover) scheduleUsageClose(state);
  });
  el.addEventListener("click", toggle);
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    } else if (event.key === "Escape") {
      // With nothing open, a second Esc gives typing back to the terminal.
      if (state.closePopover) state.closePopover();
      else focusKeyboardCapture();
    }
  });
}

/** Finding #10: wires the interactions exactly once per element (a `WeakMap`
 * keyed by `el`), not on every re-render -- this element is re-rendered on
 * every usage tick (~30s) and every `usage` event. */
function syncUsageItem(
  el: HTMLElement,
  overlayRoot: HTMLElement,
  usage: UsageState,
  now: number,
  onSetup: (() => void) | undefined,
): void {
  const existing = usageItemState.get(el);
  if (existing) {
    existing.usage = usage;
    existing.now = now;
    existing.onSetup = onSetup;
    return;
  }
  const state: UsageItemState = {
    usage,
    now,
    onSetup,
    pinned: false,
    closePopover: null,
    openTimer: undefined,
    closeTimer: undefined,
  };
  usageItemState.set(el, state);
  wireUsageItemInteractions(el, overlayRoot, state);
}

export function renderUsageStatusItem(
  el: HTMLElement,
  overlayRoot: HTMLElement,
  usage: UsageState,
  now: number,
  onSetup?: () => void,
): void {
  el.textContent = "";
  el.classList.remove("is-warning", "is-danger", "is-stale");
  el.removeAttribute("title");
  syncUsageItem(el, overlayRoot, usage, now, onSetup); // every status opens the panel

  if (usage.status === "missing") {
    const label = document.createElement("span");
    label.textContent = "Claude usage: waiting";
    el.appendChild(label);
    return;
  }
  if (usage.status === "invalid") {
    const label = document.createElement("span");
    label.textContent = "Claude usage: unreadable file";
    el.appendChild(label);
    return;
  }

  // `latest` is some other pane's session: its model and context would mislead here.
  const focusedSession = usage.session && usage.session.kind !== "latest" ? usage.session.session : null;

  const modelName = focusedSession?.model.display_name?.trim();
  if (modelName) {
    const model = document.createElement("span");
    model.className = "usage-model";
    model.textContent = modelName;
    el.appendChild(model);
  }

  const icon = document.createElement("i");
  icon.className = "codicon codicon-pulse";
  el.appendChild(icon);

  if (!usage.five_hour) {
    // No rate_limits in the file: say so rather than draw a false 0% meter.
    el.append("5h no data");
    el.title = "No rate limit data from Claude Code yet";
  } else if (usage.five_hour.resets_at < now) {
    el.append("5h — reset");
  } else {
    el.append("5h");
    renderUsageMeterInto(el, "usage-meter", usage.five_hour.used_pct);
    const label = formatFiveHourStatusBarLabel(usage.five_hour, now);
    if (label) el.append(label);
  }

  if (usage.seven_day) {
    const weekly = usage.seven_day.resets_at < now ? "7d — reset" : `7d ${formatPct(usage.seven_day.used_pct)}%`;
    const week = document.createElement("span");
    week.className = "usage-weekly";
    week.textContent = `· ${weekly}`;
    el.appendChild(week);
  }

  const ctxPct = focusedSession?.context.used_pct ?? null;
  if (ctxPct !== null) {
    const ctx = document.createElement("span");
    ctx.className = `usage-ctx is-${usageColor(ctxPct)}`;
    ctx.textContent = `ctx ${formatPct(ctxPct)}%`;
    el.appendChild(ctx);
  }

  if (isUsageStale(usage.captured_at, now)) {
    el.classList.add("is-stale");
    el.title = formatAsOfLabel(usage.captured_at, now) ?? "";
  }

  const worst = worstActivePct(usage, now);
  const color = usageColor(worst);
  if (color === "warning") el.classList.add("is-warning");
  if (color === "danger") el.classList.add("is-danger");
}

// ---------------------------------------------------------------------------
// Agent popover
// ---------------------------------------------------------------------------

export interface AgentPopoverRow {
  pane_id: string;
  workspace_id: string;
  tab_id: string;
  workspace_label: string;
  tab_label: string;
  agent_status: AgentStatus;
  /** `display_agent`, falling back to `name`, never the raw pane id (spec
   * §7 "Never show raw pane ids"). */
  agentName: string;
  /** `title`, falling back to `terminal_title_stripped`, then absent. */
  title: string | null;
  colorHex: string | undefined;
}

export interface AgentPopoverCallbacks {
  onFocusRow(row: AgentPopoverRow): void;
  onToggleSort(): void;
  /** A highlight card's hover state changed: the caller tracks the hovered
   * cards, which keep the auto-opened popover open (`handleDoneTransitions`). */
  onHighlightHoverChange?(paneId: string, hovering: boolean): void;
  /** A highlight card's dismiss button was clicked: the caller drops that card. */
  onDismissHighlight?(paneId: string): void;
  /** The header's pin toggle was clicked (UX pass 1 spec §3). The caller
   * owns the persisted `agentListPinned` setting; this popover only reads
   * `options.pinned` back to decide its own auto-hide/outside-click
   * behaviour. */
  onTogglePin?(): void;
  /** Fired from inside `dispose()` itself, so it runs no matter how the
   * popover closed (finding #11 "closer reset so Ctrl+Shift+A always
   * toggles" -- the same stale-closer bug as finding #10's usage popover). */
  onClose?(): void;
  /** Only used while `options.pinned` -- forwarded to `openOverlay`'s
   * `onSupersededReopen` (finding #5): reopens the pinned list once
   * whatever bumped it (a menu, a hover popover, a confirm) itself finishes
   * closing, instead of leaving the pinned list gone for good. */
  onSupersededReopen?(): void;
}

/** UX pass 1 spec §2 "Agent list rows (popover), line 2": `<agent> ·
 * <status word> <age>[ · <title>]`, e.g. "claude · blocked 12m · Review
 * migration plan". `ageLabel` of `""` (age not known yet) omits the
 * trailing age, never showing "blocked " with a dangling space. */
export function formatAgentRowLine2(
  agentName: string,
  status: AgentStatus,
  ageLabel: string,
  title: string | null,
): string {
  const statusPart = ageLabel ? `${statusWord(status)} ${ageLabel}` : statusWord(status);
  const parts = [agentName, statusPart];
  if (title) parts.push(title);
  return parts.join(" · ");
}

function buildAgentRowEl(row: AgentPopoverRow, ageLabel: string, callbacks: AgentPopoverCallbacks): HTMLElement {
  const el = document.createElement("div");
  el.className = "agent-row";
  el.tabIndex = 0;
  el.dataset.paneId = row.pane_id;
  el.dataset.status = row.agent_status;
  el.title = `${formatAgentRowLine2(row.agentName, row.agent_status, ageLabel, row.title)} · ${row.workspace_label} · ${row.tab_label}`;

  el.appendChild(createStatusDotOrSlot(row.agent_status));

  const main = document.createElement("span");
  main.className = "agent-row__main";
  main.textContent = row.title ?? row.agentName;
  el.appendChild(main);

  const ws = document.createElement("span");
  ws.className = "agent-row__ws";
  if (row.colorHex) ws.style.setProperty("--ws-chip", row.colorHex);
  ws.textContent = row.workspace_label;
  el.appendChild(ws);

  if (ageLabel) {
    const meta = document.createElement("span");
    meta.className = "agent-row__meta";
    meta.textContent = ageLabel;
    el.appendChild(meta);
  }

  el.addEventListener("click", () => callbacks.onFocusRow(row));
  el.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      callbacks.onFocusRow(row);
    }
  });
  return el;
}

/** UX pass 1 spec §3 "Blocked and done first": the popover's rows (below
 * the highlight cards) grouped as Needs You (blocked, oldest first), Done
 * (newest first), Working, then Idle. `unknown`-status rows fall in with
 * Idle -- herdr's agent-count model has no separate bucket for them
 * either. Within Needs You/Done, rows are re-ordered by age; Working/Idle
 * keep whatever relative order the caller's `rows` were already in
 * (priority or server order). */
export interface GroupedAgentRows {
  needsYou: AgentPopoverRow[];
  done: AgentPopoverRow[];
  working: AgentPopoverRow[];
  idle: AgentPopoverRow[];
}

export function groupAgentRows(
  rows: readonly AgentPopoverRow[],
  ageMsFor: (paneId: string) => number | undefined,
): GroupedAgentRows {
  const needsYou = rows.filter((r) => r.agent_status === "blocked");
  const done = rows.filter((r) => r.agent_status === "done");
  const working = rows.filter((r) => r.agent_status === "working");
  const idle = rows.filter((r) => r.agent_status === "idle" || r.agent_status === "unknown");
  // Oldest (largest age) first.
  needsYou.sort((a, b) => (ageMsFor(b.pane_id) ?? 0) - (ageMsFor(a.pane_id) ?? 0));
  // Newest (smallest age) first.
  done.sort((a, b) => (ageMsFor(a.pane_id) ?? 0) - (ageMsFor(b.pane_id) ?? 0));
  return { needsYou, done, working, idle };
}

const AGENT_GROUP_SECTIONS: readonly [label: string, key: keyof GroupedAgentRows][] = [
  ["Needs you", "needsYou"],
  ["Done", "done"],
  ["Working", "working"],
  ["Idle", "idle"],
];

export interface OpenAgentPopoverOptions {
  sortMode: "priority" | "server_order";
  highlightCards: readonly HighlightCard[];
  highlightRowFor: (paneId: string) => AgentPopoverRow | undefined;
  /** UX pass 1 spec §3 "Pinnable agent list": while pinned, the popover
   * doesn't auto-hide and doesn't close on an outside click (both enforced
   * by the caller/this module respectively). Defaults to `false`. */
  pinned?: boolean;
  /** True when the popover opened itself on a done transition. Like a pinned
   * list, it must not claim an Esc typed outside it: Esc belongs to the agent
   * in the terminal. Defaults to `false`. */
  autoOpened?: boolean;
  /** Feeds each row's age label (spec §2) and the Needs You/Done ordering
   * (spec §3). Defaults to "always unknown" so callers that don't care
   * about ages (most tests) don't need to supply one. */
  ageMsFor?: (paneId: string) => number | undefined;
  /** Opening element (the status bar's agent counts): the popover sits above
   * its left edge. Without it the popover keeps a fixed bottom-left place. */
  anchor?: HTMLElement;
}

/** Finding #2 "refresh": keyed by the popover's own root element, so
 * `refreshOpenAgentPopover` can rebuild an already-open popover's content
 * in place without holding onto the closure `openAgentPopover` returns
 * (the caller only ever kept the `dispose` function, per `AgentCounts`'s
 * existing `agentPopoverCloser: (() => void) | null` shape -- adding a
 * second return value would have meant threading a new type through every
 * call site instead of just this one lookup). */
const agentPopoverRefreshers = new WeakMap<
  HTMLElement,
  (rows: readonly AgentPopoverRow[], options: OpenAgentPopoverOptions, callbacks: AgentPopoverCallbacks) => void
>();

/** Opens the agent popover, anchored bottom-left (spec §7 "Agent popover").
 * `highlightCards` render first, as "DONE · <age>" cards; the remaining
 * `rows` (already sorted by the caller) render below them, skipping any
 * pane already shown as a highlight card. */
export function openAgentPopover(
  overlayRoot: HTMLElement,
  rows: readonly AgentPopoverRow[],
  options: OpenAgentPopoverOptions,
  callbacks: AgentPopoverCallbacks,
): () => void {
  const popover = document.createElement("div");
  popover.className = "popover-layer agent-popover";
  popover.tabIndex = -1; // a click on a blank part or a button keeps the focus inside, so the close can return it
  if (options.anchor) {
    const anchorRect = options.anchor.getBoundingClientRect();
    const rootRect = overlayRoot.getBoundingClientRect();
    popover.style.left = `${anchorRect.left - rootRect.left}px`;
    popover.style.bottom = `${rootRect.bottom - anchorRect.top + 4}px`;
  } else {
    popover.style.left = "6px";
    popover.style.bottom = "30px";
  }

  // UX pass 1 spec §3: pin state is only ever set by the initial `open`
  // call and by a full close+reopen (the caller's own `onTogglePin`
  // handler) -- never by `refresh` (finding #2's periodic/snapshot content
  // refresh never changes pinning) -- so it's fixed for this popover
  // instance's whole lifetime.
  const pinned = options.pinned ?? false;
  // Finding #11 "arrow keys + Enter navigate rows": rebuilt by
  // `renderContent` below (including on a `refresh`) -- a `let`, not a
  // `const`, so `onKeydown`'s closure (defined once, after the first
  // render) always sees the *current* rows, not the ones open the popover
  // built.
  let rowEls: HTMLElement[] = [];
  // Outside `renderContent`, so a refresh keeps the Idle group as the user left it.
  let idleExpanded = false;
  let lastRender: [readonly AgentPopoverRow[], OpenAgentPopoverOptions, AgentPopoverCallbacks] | null = null;

  function renderContent(
    currentRows: readonly AgentPopoverRow[],
    currentOptions: OpenAgentPopoverOptions,
    currentCallbacks: AgentPopoverCallbacks,
  ): void {
    lastRender = [currentRows, currentOptions, currentCallbacks];
    const ageMsFor = currentOptions.ageMsFor ?? (() => undefined);
    popover.textContent = "";
    const nextRowEls: HTMLElement[] = [];

    const header = document.createElement("div");
    header.className = "agent-popover__header";
    header.append("AGENTS");
    const sort = document.createElement("span");
    sort.className = "agent-popover__sort";
    sort.textContent = currentOptions.sortMode === "priority" ? "priority ▾" : "server order ▾";
    sort.addEventListener("click", currentCallbacks.onToggleSort);
    header.appendChild(sort);
    // UX pass 1 spec §3 "Pinnable agent list".
    const pinBtn = document.createElement("button");
    pinBtn.className = "agent-popover__pin";
    pinBtn.setAttribute("aria-label", pinned ? "Unpin agent list" : "Pin agent list");
    pinBtn.setAttribute("aria-pressed", String(pinned));
    const pinIcon = document.createElement("i");
    pinIcon.className = `codicon codicon-${pinned ? "pinned" : "pin"}`;
    pinBtn.appendChild(pinIcon);
    pinBtn.addEventListener("click", () => currentCallbacks.onTogglePin?.());
    header.appendChild(pinBtn);
    popover.appendChild(header);

    const highlightedPaneIds = new Set(currentOptions.highlightCards.map((c) => c.transition.pane_id));
    const now = Date.now();
    for (const card of currentOptions.highlightCards) {
      const row = currentOptions.highlightRowFor(card.transition.pane_id);
      if (!row) continue;
      // Empty age: the "DONE · <age>" label below takes the meta slot.
      const el = buildAgentRowEl(row, "", currentCallbacks);
      el.classList.add("is-highlight");
      const doneLabel = document.createElement("span");
      doneLabel.className = "agent-row__done-label";
      // The age is the push time, not `statusAge`, which resets on reconnect.
      doneLabel.textContent = `${card.transition.agent_status === "blocked" ? "NEEDS YOU" : "DONE"} · ${formatAge(now - card.firedAt)}`;
      el.appendChild(doneLabel);
      const dismiss = document.createElement("button");
      dismiss.className = "agent-row__dismiss";
      dismiss.setAttribute("aria-label", "Dismiss");
      const dismissIcon = document.createElement("i");
      dismissIcon.className = "codicon codicon-close";
      dismiss.appendChild(dismissIcon);
      dismiss.addEventListener("click", (event) => {
        event.stopPropagation();
        currentCallbacks.onDismissHighlight?.(row.pane_id);
      });
      // The row's Enter handler must not also focus the agent.
      dismiss.addEventListener("keydown", (event) => event.stopPropagation());
      el.appendChild(dismiss);
      // Only highlight cards report hover: a hovered card keeps the
      // auto-opened popover open.
      el.addEventListener("mouseenter", () => currentCallbacks.onHighlightHoverChange?.(row.pane_id, true));
      el.addEventListener("mouseleave", () => currentCallbacks.onHighlightHoverChange?.(row.pane_id, false));
      popover.appendChild(el);
      nextRowEls.push(el);
    }

    // UX pass 1 spec §3 "Blocked and done first": grouped sections below the
    // highlight cards, each with a small header naming its count. Empty
    // groups render no header.
    const remaining = currentRows.filter((row) => !highlightedPaneIds.has(row.pane_id));
    const grouped = groupAgentRows(remaining, ageMsFor);
    for (const [label, key] of AGENT_GROUP_SECTIONS) {
      const groupRows = grouped[key];
      if (groupRows.length === 0) continue;
      if (key === "idle") {
        // Idle (and unknown) agents are no news: one summary row, rows on demand.
        const summary = document.createElement("div");
        summary.className = "agent-popover__idle-summary";
        summary.setAttribute("role", "button");
        summary.tabIndex = 0;
        summary.setAttribute("aria-expanded", String(idleExpanded));
        const chevron = document.createElement("i");
        chevron.className = `codicon codicon-chevron-${idleExpanded ? "down" : "right"}`;
        summary.append(chevron, `${groupRows.length} idle`);
        const toggle = () => {
          idleExpanded = !idleExpanded;
          if (lastRender) renderContent(...lastRender);
          popover.querySelector<HTMLElement>(".agent-popover__idle-summary")?.focus();
        };
        summary.addEventListener("click", toggle);
        summary.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggle();
          }
        });
        popover.appendChild(summary);
        nextRowEls.push(summary);
        if (!idleExpanded) continue;
      } else {
        const groupHeader = document.createElement("div");
        groupHeader.className = "agent-popover__group-header";
        groupHeader.textContent = `${label} (${groupRows.length})`;
        popover.appendChild(groupHeader);
      }
      for (const row of groupRows) {
        const el = buildAgentRowEl(row, formatAge(ageMsFor(row.pane_id)), currentCallbacks);
        popover.appendChild(el);
        nextRowEls.push(el);
      }
    }

    if (currentOptions.highlightCards.length > 0 && currentOptions.autoOpened && !pinned) {
      const footer = document.createElement("div");
      footer.className = "agent-popover__footer";
      footer.textContent = "auto-hides in 8s · hover to keep open";
      popover.appendChild(footer);
    }

    rowEls = nextRowEls;
  }

  renderContent(rows, options, callbacks);

  // Finding #11 "arrow keys + Enter navigate rows": Enter was already
  // per-row (`buildAgentRowEl`); Up/Down move focus between rows here.
  const onKeydown = (event: KeyboardEvent) => {
    const focusInsidePopover = popover.contains(document.activeElement);
    if (event.key === "Escape") {
      // Finding #3: a pinned list must never swallow an Esc typed outside
      // it (e.g. in the terminal) -- only close on Esc here when focus is
      // actually inside the popover, or it isn't pinned at all. (The
      // central router's own Esc-closes-overlay rule is separately gated
      // for the same reason, via `openOverlay`'s `escapableFromOutside`
      // below.)
      if (!focusInsidePopover && (pinned || options.autoOpened)) return;
      event.preventDefault();
      dispose();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    // Finding #3: Arrow keys navigate rows only when focus is already
    // inside the popover -- otherwise they must not intercept arrow keys
    // typed elsewhere (e.g. the sidebar, or a future terminal binding).
    if (!focusInsidePopover) return;
    const activeIndex = rowEls.indexOf(document.activeElement as HTMLElement);
    if (activeIndex === -1 && rowEls.length > 0) {
      event.preventDefault();
      rowEls[0].focus();
      return;
    }
    if (rowEls.length === 0) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    rowEls[(activeIndex + delta + rowEls.length) % rowEls.length].focus();
  };
  document.addEventListener("keydown", onKeydown, true);
  const onOutsideClick = (event: MouseEvent) => {
    // UX pass 1 spec §3: pinned, this popover "does not close on an
    // outside click." Esc (above) and the pin toggle/status-bar counts
    // (the caller's own click handler) still close it.
    if (pinned) return;
    if (!popover.contains(event.target as Node)) dispose();
  };
  window.setTimeout(() => document.addEventListener("mousedown", onOutsideClick), 0);

  overlayRoot.appendChild(popover);
  agentPopoverRefreshers.set(popover, renderContent);

  function dispose(): void {
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("mousedown", onOutsideClick);
    // Read first: `remove` blurs to body. A list that opened by itself never takes the focus of the commit box or a dialog.
    // The status count that opened a list is rebuilt by a snapshot, so the focus of a user-opened list can be on body.
    const active = document.activeElement;
    const held = popover.contains(active) || (!options.autoOpened && (active === document.body || !!options.anchor?.contains(active)));
    popover.remove();
    notifyOverlayClosed(dispose);
    if (held) focusKeyboardCapture();
    callbacks.onClose?.();
  }
  // Finding #3 (escapableFromOutside)/#5 (onSupersededReopen): only a
  // *pinned* popover opts out of the central router's outside-Esc close and
  // asks to be reopened once whatever superseded it later closes.
  openOverlay(dispose, {
    escapableFromOutside: !pinned && !options.autoOpened,
    onSupersededReopen: pinned ? callbacks.onSupersededReopen : undefined,
  });
  return dispose;
}

/** Finding #2 "refresh": rebuilds the given open popover's rows/groupings
 * in place (fresh ages, snapshot-driven changes) *without* disposing or
 * reopening it -- unlike a fresh `openAgentPopover` call, this never calls
 * `focusKeyboardCapture()` and is a no-op while the user's keyboard focus
 * is already inside the popover (a row, the sort/pin control), so a
 * background refresh (the 30s tick, or a new snapshot) can never steal
 * focus mid-navigation. Returns `true` when it actually found an open
 * popover to refresh. */
export function refreshOpenAgentPopover(
  overlayRoot: HTMLElement,
  rows: readonly AgentPopoverRow[],
  options: OpenAgentPopoverOptions,
  callbacks: AgentPopoverCallbacks,
): boolean {
  const popover = overlayRoot.querySelector<HTMLElement>(".agent-popover");
  if (!popover) return false;
  const active = document.activeElement;
  if (active !== popover && popover.contains(active)) return false; // focus on the list itself has no place to lose
  const refresh = agentPopoverRefreshers.get(popover);
  if (!refresh) return false;
  refresh(rows, options, callbacks);
  return true;
}
