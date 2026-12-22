// The usage popover answers two questions: will I hit my plan limit, and which project
// costs the most. `ui/statusbar.ts` owns when it opens; this module owns what it shows.

import { focusKeyboardCapture } from "../keyboard/focusCapture";
import {
  fiveHourFullAtNow,
  formatAsOfLabel,
  formatCost,
  formatFiveHourPopoverRow,
  formatWeeklyPopoverRow,
  limitAnswer,
  type UsageState,
  type UsageWindow,
} from "../usage";
import {
  costAnswer,
  loadUsageHistory,
  summarizeCost,
  type CostLoad,
  type CostPeriod,
  type HistoryReply,
} from "../usageHistory";
import { notifyOverlayClosed, openOverlay } from "./overlay";

const PERIODS: readonly [CostPeriod, string][] = [
  [1, "Today"],
  [7, "7 days"],
  [30, "30 days"],
];
const TOP_PROJECTS = 5;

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

/** A label/value row and its meter. A window past its reset draws an empty meter. */
function addLimitRow(
  section: HTMLElement,
  label: string,
  value: string | null,
  window: UsageWindow,
  now: number,
): HTMLElement {
  const row = add(section, "div", "usage-popover__row");
  add(row, "span", "", label);
  add(row, "span", "", value ?? "");
  const pct = window.resets_at < now ? 0 : window.used_pct;
  const meter = renderUsageMeterInto(section, "usage-popover__bar", pct);
  meter.setAttribute("role", "meter");
  meter.setAttribute("aria-valuemin", "0");
  meter.setAttribute("aria-valuemax", "100");
  meter.setAttribute("aria-valuenow", String(pct));
  meter.setAttribute("aria-label", `${label} used`);
  return meter;
}

function renderCostBody(body: HTMLElement, load: CostLoad, onRetry: () => void): void {
  if (load.state === "loading") {
    const status = add(body, "div", "usage-popover__hint");
    status.setAttribute("role", "status");
    add(status, "div", "", "Reading Claude transcripts…");
    add(status, "div", "", "The first read takes longest.");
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
  for (const project of projects.slice(0, TOP_PROJECTS)) {
    const row = add(body, "div", "usage-popover__row");
    add(row, "span", "usage-popover__name", project.name).title = project.path ?? project.name;
    add(row, "span", "usage-popover__amount", formatCost(project.usd));
    renderUsageMeterInto(body, "usage-popover__bar", (project.usd / projects[0].usd) * 100);
  }
  const rest = projects.slice(TOP_PROJECTS);
  if (rest.length > 0) {
    const row = add(body, "div", "usage-popover__row");
    add(row, "span", "", `${rest.length} more project${rest.length === 1 ? "" : "s"}`);
    add(row, "span", "usage-popover__amount", formatCost(rest.reduce((sum, p) => sum + p.usd, 0)));
  }
  if (projects.length > 0 || unpriced > 0) {
    const note = unpriced > 0 ? ` ${unpriced} message(s) unpriced (unknown model).` : "";
    add(body, "div", "usage-popover__foot", `Estimate from local Claude transcripts, not your bill.${note}`);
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

  const answer = limitAnswer(usage, fiveHourFullAtNow(usage.five_hour, usage.captured_at, now), now);
  const answers = add(popover, "div", "usage-popover__answers");
  add(answers, "div", answer.hit ? "usage-popover__answer is-hit" : "usage-popover__answer", answer.text);
  const costAnswerEl = add(answers, "div", "usage-popover__answer");

  // Will I hit my limit?
  const limits = add(popover, "div", "usage-popover__section");
  const limitsHeader = add(limits, "div", "usage-popover__header");
  add(limitsHeader, "b", "", "Will I hit my limit?");
  const asOf = formatAsOfLabel(usage.captured_at, now);
  if (asOf) add(limitsHeader, "span", "", asOf);
  if (usage.status === "ok" && (usage.five_hour || usage.seven_day)) {
    if (usage.five_hour) {
      const meter = addLimitRow(limits, "5-hour", formatFiveHourPopoverRow(usage.five_hour, now), usage.five_hour, now);
      if (fiveHourFullAtNow(usage.five_hour, usage.captured_at, now) !== null) {
        const mark = add(meter, "u", "");
        mark.setAttribute("aria-hidden", "true");
        mark.style.left = `${usage.five_hour.used_pct}%`;
      }
    }
    if (usage.seven_day) {
      addLimitRow(limits, "Weekly", formatWeeklyPopoverRow(usage.seven_day, now), usage.seven_day, now);
    }
  } else {
    add(limits, "div", "usage-popover__hint", "Claude's statusline sends it after a reply.");
    if (options.onSetup && usage.status !== "ok") {
      const setup = add(limits, "button", "btn btn--primary", "Set up usage tap");
      setup.type = "button";
      setup.addEventListener("click", () => {
        dispose();
        options.onSetup?.();
      });
    }
  }

  // Cost by project
  const cost = add(popover, "div", "usage-popover__section");
  const costHeader = add(cost, "div", "usage-popover__header");
  add(costHeader, "b", "", "Cost by project");
  const group = add(costHeader, "div", "usage-popover__period");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Cost period");
  const costBody = add(cost, "div", "");

  let reply = lastReply;
  let failure: string | null = null;

  const paintCost = (): void => {
    const state: CostLoad =
      failure !== null
        ? { state: "error", message: failure }
        : reply
          ? { state: "ready", summary: summarizeCost(reply, period, Date.now()) }
          : { state: "loading" };
    costAnswerEl.textContent = costAnswer(state, period);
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

  const buttons = PERIODS.map(([value, label]) => {
    const button = add(group, "button", "", label);
    button.type = "button";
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

  function dispose(): void {
    window.clearTimeout(outsideTimer);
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
