// The usage popover: one tile for each plan limit, then the cost split by project. `ui/statusbar.ts` owns when it opens; this module owns what it shows.

import { focusKeyboardCapture } from "../keyboard/focusCapture";
import {
  formatAsOfLabel,
  formatCost,
  formatPct,
  formatReset,
  isUsageStale,
  RESET_SOON_S,
  USAGE_WARN_PCT,
  type UsageState,
  type UsageWindow,
} from "../usage";
import {
  loadUsageHistory,
  summarizeCost,
  type CostLoad,
  type CostPeriod,
  type HistoryReply,
} from "../usageHistory";
import { notifyOverlayClosed, openOverlay } from "./overlay";

const PERIODS: readonly [CostPeriod, string, string][] = [
  [1, "Today", "Today"],
  [7, "7d", "7 days"],
  [30, "30d", "30 days"],
];
const TOP_PROJECTS = 3;
/** The countdown moves in an open popover too. */
const REPAINT_MS = 30_000;

// Both live for the app run: a reopen shows the last reply at once and keeps the chosen period.
let lastReply: HistoryReply | null = null;
let period: CostPeriod = 30;

export interface UsagePopoverOptions {
  /** Pinned takes the focus, ignores pointer-out and closes on an outside mousedown. */
  pinned: boolean;
  onSetup?(): void;
  onEnter?(): void;
  onLeave?(): void;
  onEscape?(): void;
  /** Fired from inside `dispose()`, so it runs no matter how the popover closed. */
  onClose?(): void;
}

export function renderUsageMeterInto(container: HTMLElement, className: string, pct: number): HTMLElement {
  const meter = document.createElement("span");
  meter.className = className;
  const fill = document.createElement("i");
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  meter.appendChild(fill);
  container.appendChild(meter);
  return meter;
}

function add<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  className: string,
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.appendChild(node);
  return node;
}

/** One plan limit. The number is the reading, so there is no bar. Returns the repaint for a later `now`. */
function addLimitTile(tiles: HTMLElement, key: "five_hour" | "seven_day", window: UsageWindow): (now: number) => void {
  const tile = add(tiles, "div", "");
  const title = add(tile, "span", "");
  const number = add(tile, "b", "");
  const line = add(tile, "span", "");
  tile.setAttribute("role", "meter");
  tile.setAttribute("aria-valuemin", "0");
  tile.setAttribute("aria-valuemax", "100");
  return (now) => {
    const name = key === "five_hour" ? "5-hour" : "Weekly";
    const over = window.resets_at < now;
    const pct = over ? 0 : window.used_pct;
    const value = over ? "--" : `${formatPct(pct)}%`;
    const reset = over ? "reset" : `resets ${formatReset(key, window, now)}`;
    tile.className = pct >= USAGE_WARN_PCT ? "usage-popover__tile is-warning" : "usage-popover__tile";
    title.textContent = pct >= 100 ? `${name} limit reached` : name;
    number.textContent = value;
    line.textContent = reset;
    line.className = !over && window.resets_at - now < RESET_SOON_S ? "is-soon" : "";
    tile.setAttribute("aria-valuenow", String(pct));
    tile.setAttribute("aria-valuetext", `${value}, ${reset}`);
    tile.setAttribute("aria-label", `${name} used`);
  };
}

function renderCostBody(body: HTMLElement, load: CostLoad, onRetry: () => void): void {
  if (load.state === "loading") {
    add(body, "div", "usage-popover__strip");
    add(body, "div", "usage-popover__hint", "Reading transcripts. The first read is slow.").setAttribute("role", "status");
    return;
  }
  if (load.state === "error") {
    const alert = add(body, "div", "");
    alert.setAttribute("role", "alert");
    add(alert, "div", "usage-popover__error", load.message);
    add(alert, "div", "usage-popover__hint", "Limits are still live. Saved totals are kept.");
    const retry = add(alert, "button", "btn", "Retry");
    retry.type = "button";
    retry.addEventListener("click", onRetry);
    return;
  }

  const { projects, unpriced, hasAnyData } = load.summary;
  if (!hasAnyData) {
    add(body, "div", "usage-popover__hint", "Projects appear after your first Claude session.");
    return;
  }
  if (projects.length === 0) add(body, "div", "usage-popover__hint", "No Claude cost in this period.");
  const rest = projects.slice(TOP_PROJECTS);
  const parts = projects.slice(0, TOP_PROJECTS).map(({ name, path, usd }) => ({ name, title: path ?? name, usd, more: false }));
  if (rest.length > 0) parts.push({ name: `${rest.length} more`, title: "", usd: rest.reduce((sum, p) => sum + p.usd, 0), more: true });
  if (parts.length > 0) {
    const strip = add(body, "div", "usage-popover__strip"); // each part's share of the total; the rows below say it in text
    strip.setAttribute("aria-hidden", "true");
    const segments = parts.map(({ usd, more }) => {
      const segment = add(strip, "i", more ? "is-more" : "");
      segment.style.flexGrow = String(usd);
      return segment;
    });
    parts.forEach(({ name, title, usd, more }, i) => {
      const row = add(body, "div", more ? "usage-popover__row is-more" : "usage-popover__row");
      add(row, "i", "");
      add(row, "span", "usage-popover__name", name).title = title;
      add(row, "span", "usage-popover__amount", formatCost(usd));
      const dim = (on: boolean) => segments.forEach((s, j) => s.classList.toggle("is-dim", on && j !== i));
      row.addEventListener("mouseenter", () => dim(true));
      row.addEventListener("mouseleave", () => dim(false));
    });
  }
  if (unpriced > 0) {
    add(body, "div", "usage-popover__hint", `${unpriced} message${unpriced === 1 ? "" : "s"} not priced (unknown model)`);
  }
}

export function openUsagePopover(
  overlayRoot: HTMLElement,
  anchor: HTMLElement,
  usage: UsageState,
  now: number,
  options: UsagePopoverOptions,
): () => void {
  const rootRect = overlayRoot.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  const popover = document.createElement("div");
  popover.className = "popover-layer usage-popover";
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "Claude usage");
  popover.tabIndex = -1;
  popover.style.right = `${rootRect.right - anchorRect.right}px`;
  popover.style.bottom = `${rootRect.bottom - anchorRect.top}px`;

  const limits: ((now: number) => void)[] = [];
  const openedAt = Date.now();
  const paintLimits = (): void => {
    const at = now + Math.floor((Date.now() - openedAt) / 1000);
    limits.forEach((paint) => paint(at));
  };

  if (usage.status === "ok" && (usage.five_hour || usage.seven_day)) {
    const stale = isUsageStale(usage.captured_at, now);
    const tiles = add(popover, "div", stale ? "usage-popover__tiles is-stale" : "usage-popover__tiles");
    if (usage.five_hour) limits.push(addLimitTile(tiles, "five_hour", usage.five_hour));
    if (usage.seven_day) limits.push(addLimitTile(tiles, "seven_day", usage.seven_day));
    paintLimits();
    if (stale) add(popover, "div", "usage-popover__hint", `Limits ${formatAsOfLabel(usage.captured_at, now)}`);
  } else {
    const tile = add(add(popover, "div", "usage-popover__tiles"), "div", "usage-popover__tile");
    add(tile, "div", "", usage.status === "invalid" ? "Limit data is unreadable" : "No limit data yet");
    add(tile, "span", "", "It arrives after Claude's next reply.");
    if (options.onSetup && usage.status !== "ok") {
      const setup = add(tile, "button", "btn btn--primary", "Set up usage tap");
      setup.type = "button";
      setup.addEventListener("click", () => {
        dispose();
        options.onSetup?.();
      });
    }
  }

  // Cost by project
  const costHeader = add(popover, "div", "usage-popover__header");
  const total = add(costHeader, "b", "");
  const estimate = add(costHeader, "span", "", "est. cost");
  estimate.title = "Estimate from local Claude transcripts, not your bill";
  const group = add(costHeader, "div", "usage-popover__period");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Cost period");
  const costBody = add(popover, "div", "usage-popover__cost");

  let reply = lastReply;
  let failure: string | null = null;

  const paintCost = (): void => {
    const state: CostLoad =
      failure !== null
        ? { state: "error", message: failure }
        : reply
          ? { state: "ready", summary: summarizeCost(reply, period, Date.now()) }
          : { state: "loading" };
    total.textContent = state.state === "ready" ? formatCost(state.summary.totalUsd) : "";
    costBody.textContent = "";
    renderCostBody(costBody, state, retry);
  };

  const load = (): void => {
    loadUsageHistory().then(
      (fresh) => {
        lastReply = reply = fresh;
        if (popover.isConnected) paintCost();
      },
      (error: unknown) => {
        const message = (error as { message?: unknown } | null)?.message;
        failure = typeof message === "string" ? message : String(error);
        if (popover.isConnected) paintCost();
      },
    );
  };

  function retry(): void {
    const hadFocus = popover.contains(document.activeElement);
    reply = null;
    failure = null;
    paintCost();
    if (hadFocus) popover.focus(); // the repaint removed the focused button; keep Esc and Tab inside
    load();
  }

  const buttons = PERIODS.map(([value, label, name]) => {
    const button = add(group, "button", "", label);
    button.type = "button";
    button.setAttribute("aria-label", name);
    button.setAttribute("aria-pressed", String(value === period));
    button.addEventListener("click", () => {
      period = value;
      buttons.forEach((other, i) => other.setAttribute("aria-pressed", String(PERIODS[i][0] === period)));
      paintCost();
    });
    return button;
  });

  popover.addEventListener("mouseenter", () => options.onEnter?.());
  popover.addEventListener("mouseleave", () => options.onLeave?.());
  popover.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    options.onEscape?.();
  });

  const onOutsideMousedown = (event: MouseEvent): void => {
    const target = event.target as Node;
    if (!popover.contains(target) && !anchor.contains(target)) dispose();
  };
  let outsideTimer: number | undefined;
  const repaintTimer = window.setInterval(paintLimits, REPAINT_MS);

  function dispose(): void {
    window.clearTimeout(outsideTimer);
    window.clearInterval(repaintTimer);
    document.removeEventListener("mousedown", onOutsideMousedown);
    popover.remove();
    notifyOverlayClosed(dispose);
    focusKeyboardCapture(); // finding #3: popover close returns focus to the terminal
    options.onClose?.();
  }

  paintCost();
  overlayRoot.appendChild(popover);
  // A pinned popover must not swallow an Esc typed in the terminal.
  openOverlay(dispose, { escapableFromOutside: !options.pinned });
  if (options.pinned) {
    popover.focus(); // after `openOverlay`: closing the previous overlay moves focus to the terminal
    outsideTimer = window.setTimeout(() => document.addEventListener("mousedown", onOutsideMousedown), 0);
  }
  load();
  return dispose;
}
