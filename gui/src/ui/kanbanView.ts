// The kanban board over the terminal canvas. DOM only; state lives in `appKanban.ts`.
// Card text comes from notes and agent tab names and is untrusted, so all text uses `textContent`.

import { COLUMNS, type Card, type Column } from "../kanban/parse";

const TITLES: Record<Column, string> = {
  todo: "Todo",
  planned: "Planned",
  doing: "Doing",
  blocked: "Blocked",
  done: "Done",
  finished: "Finished",
};

export type KanbanViewModel =
  | { kind: "loading" }
  | { kind: "noWorkspace" }
  | { kind: "noBoard"; project: string }
  | { kind: "error"; message: string }
  | { kind: "board"; project: string; checked: string | null; error: string | null; columns: Record<Column, Card[]> };

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface KanbanActions {
  /** A click on a Todo card. */
  onPlan: (card: Card) => void;
  /** A click on a Planned card. */
  onSummary: (card: Card) => void | Promise<void>;
  /** A Planned card was moved to Doing. */
  onRun: (card: Card) => void;
  /** A click on a Doing card. */
  onShow: (card: Card) => void;
  /** A click on a draft, Blocked or Done card. It sends no prompt. */
  onOpen: (card: Card) => void;
  /** A Done card was moved to Finished. The card stays where the user dropped it until this ends. */
  onFinish: (card: Card) => Promise<void>;
}

const DRAG_START_PX = 5;
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
const MOVE_MS = 280;
const HOME_MS = 200;

/** jsdom has no `animate`, and with reduced motion only the tint of a moved card stays. */
function glide(node: HTMLElement, from: string, ms: number): void {
  if (!node.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  node.animate([{ transform: from }, { transform: "none" }], { duration: ms, easing: EASE });
}

/** The user holds a card. A render now would remove it from under the pointer. */
export function isCardHeld(host: HTMLElement): boolean {
  return host.querySelector(".kanban-card--held") !== null;
}

/** Drag to the next column, or Shift+→. Pointer capture, not HTML5 drag: see `tabs.ts`. */
function wireMove(node: HTMLElement, card: Card, { to, run, drop }: CardMove): void {
  let from: { x: number; y: number } | null = null;
  let dragged = false;
  const target = () => node.closest(".kanban__board")?.querySelector<HTMLElement>(`.kanban__col--${to}`) ?? null;
  const isOver = (event: PointerEvent): boolean => {
    const r = target()?.getBoundingClientRect();
    return !!r && event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
  };
  const release = () => {
    from = null;
    node.classList.remove("kanban-card--held", "kanban-card--dragging");
    target()?.classList.remove("kanban__col--target", "kanban__col--drop");
  };
  const goHome = () => {
    const at = node.style.transform;
    node.style.transform = "";
    if (at !== "" && node.isConnected) glide(node, at, HOME_MS);
  };
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragged = false;
    from = { x: event.clientX, y: event.clientY };
    node.classList.add("kanban-card--held");
    node.setPointerCapture?.(event.pointerId);
  });
  node.addEventListener("pointermove", (event) => {
    if (!from) return;
    const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
    if (!dragged && Math.hypot(dx, dy) < DRAG_START_PX) return;
    dragged = true;
    node.classList.add("kanban-card--dragging");
    node.style.transform = `translate(${dx}px, ${dy}px) scale(1.02)`;
    const lane = target();
    if (lane) lane.dataset.drop = drop;
    lane?.classList.add("kanban__col--target");
    lane?.classList.toggle("kanban__col--drop", isOver(event));
  });
  node.addEventListener("pointerup", (event) => {
    const dropped = from !== null && dragged && isOver(event);
    release();
    // After a move, the next render takes the card from here to its new column.
    if (dropped) void Promise.resolve(run(card)).finally(goHome);
    else goHome();
  });
  node.addEventListener("pointercancel", () => {
    release();
    goHome();
  });
  // The click that follows a drag must not open the card.
  node.addEventListener("click", (event) => dragged && event.stopImmediatePropagation(), true);
  node.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" || !event.shiftKey || event.repeat) return;
    event.preventDefault();
    void run(card);
  });
}

interface CardUse {
  run: (card: Card) => void | Promise<void>;
  hint: string;
}

interface CardMove extends CardUse {
  to: Column;
  /** Shows in the target column during a drag. */
  drop: string;
}

/** The click of a card. A Finished card has none. */
function clickOf(column: Column, a: KanbanActions): CardUse | null {
  if (column === "todo") return { run: a.onPlan, hint: "Click: go to the tab of this card. Without one, open a tab and start Claude to plan this card (uses tokens)" };
  if (column === "doing") return { run: a.onShow, hint: "Click: go to the Claude of this card. If it is closed, resume it and continue the plan (uses tokens)" };
  if (column === "planned") return { run: a.onSummary, hint: "Click: go to the Claude of this card. Without one, open a tab where Claude shows the plan (uses tokens)" };
  if (column === "blocked" || column === "done") return { run: a.onOpen, hint: "Click: go to the Claude of this card. If it is closed, open its session again. No prompt is sent" };
  return null;
}

/** The move of a card to the next column. */
function moveOf(column: Column, a: KanbanActions): CardMove | null {
  if (column === "planned") return { to: "doing", drop: "Run plan (uses tokens)", run: a.onRun, hint: "Drag to Doing (or Shift+→): approve and run the plan (uses tokens)" };
  if (column === "done") return { to: "finished", drop: "Accept", run: a.onFinish, hint: "Drag to Finished (or Shift+→): accept the work" };
  return null;
}

/** "29 Dec", with the year only when it is another one. */
function shortDate(iso: string): string {
  const date = new Date(`${iso}T00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year });
}

function cardEl(card: Card, column: Column, actions: KanbanActions): HTMLElement {
  const isDraft = column === "planned" && card.plan === "draft"; // the user did not approve it yet
  const click = card.id === null ? null : clickOf(column, actions);
  const move = card.id === null ? null : moveOf(column, actions);
  const node = el(click ? "button" : "div", "kanban-card");
  if (card.id !== null) node.dataset.card = card.id;
  if (click || move) node.title = [click?.hint, move?.hint].filter(Boolean).join(". ");
  if (move) {
    wireMove(node, card, move); // before the click listener: it stops the click after a drag
    node.classList.add("kanban-card--movable");
    if (!click) node.tabIndex = 0;
  }
  if (click) {
    node.setAttribute("type", "button");
    node.addEventListener("click", () => click.run(card));
  }
  node.appendChild(el("span", "kanban-card__title", card.title));
  if (column === "blocked" && card.blocked) {
    const why = el("span", "kanban-card__why");
    why.append(el("i", "codicon codicon-warning"), el("span", "", card.blocked));
    node.appendChild(why);
  }
  // A full or an empty bar tells nothing that the column does not.
  const { done, total } = card.progress ?? { done: 0, total: 0 };
  if (done > 0 && done < total) {
    const bar = el("span", "kanban-card__bar");
    const fill = el("i", "");
    fill.style.transform = `scaleX(${done / total})`;
    bar.appendChild(fill);
    node.appendChild(bar);
  }
  const meta = el("span", "kanban-card__meta");
  if (isDraft) meta.appendChild(el("span", "", "draft"));
  const settled = (column === "done" || column === "finished") && done === total;
  if (card.progress && !settled) meta.appendChild(el("span", "", `${done}/${total} steps`));
  if (card.tab) meta.appendChild(el("span", "", `tab ${card.tab}`));
  if (card.src) meta.appendChild(el("span", "", card.src));
  if (card.date) {
    const date = el("time", "kanban-card__date", shortDate(card.date));
    date.setAttribute("datetime", card.date);
    meta.appendChild(date);
  }
  if (meta.childElementCount > 0) node.appendChild(meta);
  return node;
}

interface Before {
  rect: DOMRect;
  column: Element | null;
  fill: string;
}

const cardsIn = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLElement>(".kanban-card[data-card]"));
const fillOf = (node: HTMLElement) => node.querySelector<HTMLElement>(".kanban-card__bar i");
const laneOf = (node: HTMLElement) => node.closest<HTMLElement>(".kanban__col");

/**
 * Each change builds the board again. This takes a card from its old place to its new one, and marks a card that
 * changed its column. A board that opens has no old places, so nothing moves.
 */
function moveFrom(host: HTMLElement, before: ReadonlyMap<string, Before>): void {
  // All places first: a read after an animation starts would force a new layout for each card.
  const now = cardsIn(host).map((node) => ({ node, rect: node.getBoundingClientRect(), old: before.get(node.dataset.card!) }));
  for (const { node, rect, old } of now) {
    if (!old) continue;
    const [dx, dy] = [old.rect.left - rect.left, old.rect.top - rect.top];
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) glide(node, `translate(${dx}px, ${dy}px)`, MOVE_MS);
    if (laneOf(node)?.className !== old.column?.className) node.classList.add("kanban-card--moved");
    const fill = fillOf(node);
    if (fill && old.fill !== "" && old.fill !== fill.style.transform && fill.animate) {
      fill.animate([{ transform: old.fill }, { transform: fill.style.transform }], { duration: MOVE_MS, easing: EASE });
    }
  }
}

export function renderKanban(host: HTMLElement, model: KanbanViewModel, actions: KanbanActions): void {
  const before = new Map<string, Before>();
  for (const node of cardsIn(host)) {
    before.set(node.dataset.card!, { rect: node.getBoundingClientRect(), column: laneOf(node), fill: fillOf(node)?.style.transform ?? "" });
  }
  const focused = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.card : undefined;
  const { scrollTop, scrollLeft } = host;
  host.textContent = "";
  if (model.kind !== "board") {
    const note = el("div", `kanban__empty kanban__empty--${model.kind}`);
    if (model.kind === "loading") note.textContent = "Loading…";
    else if (model.kind === "noWorkspace") note.textContent = "No folder";
    else if (model.kind === "error") note.textContent = model.message;
    else {
      note.appendChild(el("strong", "", `Create board for ${model.project}`));
      note.appendChild(el("span", "", "Run this command in a Claude pane of the project:"));
      note.appendChild(el("code", "", "/kanban init"));
    }
    host.appendChild(note);
    return;
  }
  const header = el("div", "kanban__header");
  header.appendChild(el("span", "kanban__project", model.project));
  if (model.checked) header.appendChild(el("span", "", `Checked ${model.checked}`));
  if (model.error) header.appendChild(el("span", "kanban__error", `Refresh failed: ${model.error}`));
  host.appendChild(header);

  const board = el("div", "kanban__board");
  // An empty column stays a place to drop a card, but gives its width to the others.
  board.style.gridTemplateColumns = COLUMNS.map((c) => (model.columns[c].length > 0 ? "minmax(168px, 1fr)" : "minmax(112px, 0.45fr)")).join(" ");
  for (const column of COLUMNS) {
    const cards = model.columns[column];
    const section = el("section", `kanban__col kanban__col--${column}`);
    section.setAttribute("aria-label", TITLES[column]);
    const heading = el("h4", "", TITLES[column]);
    const toReview = column === "done" && cards.length > 0;
    heading.appendChild(el("span", "kanban__count", toReview ? `${cards.length} to review` : String(cards.length)));
    section.appendChild(heading);
    for (const card of cards) section.appendChild(cardEl(card, column, actions));
    board.appendChild(section);
  }
  host.appendChild(board);
  host.scrollTo?.(scrollLeft, scrollTop);
  if (focused !== undefined) cardsIn(host).find((node) => node.dataset.card === focused)?.focus({ preventScroll: true });
  moveFrom(host, before);
}
