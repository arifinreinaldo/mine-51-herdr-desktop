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
  /** A Planned card was moved to Doing. */
  onRun: (card: Card) => void;
  /** A click on a Doing card. */
  onShow: (card: Card) => void;
  /** A click on a draft, Blocked or Done card. It sends no prompt. */
  onOpen: (card: Card) => void;
  /** A Done card was moved to Finished. */
  onFinish: (card: Card) => void;
}

const DRAG_START_PX = 5;

/** Drag to the next column, or Shift+→. Pointer capture, not HTML5 drag: see `tabs.ts`. */
function wireMove(node: HTMLElement, card: Card, to: Column, onMove: (card: Card) => void): void {
  let from: { x: number; y: number } | null = null;
  let dragged = false;
  const target = () => node.closest(".kanban__board")?.querySelector<HTMLElement>(`.kanban__col--${to}`) ?? null;
  const isOver = (event: PointerEvent): boolean => {
    const r = target()?.getBoundingClientRect();
    return !!r && event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
  };
  const reset = () => {
    from = null;
    node.style.transform = "";
    node.classList.remove("kanban-card--dragging");
    target()?.classList.remove("kanban__col--drop");
  };
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragged = false;
    from = { x: event.clientX, y: event.clientY };
    node.setPointerCapture?.(event.pointerId);
  });
  node.addEventListener("pointermove", (event) => {
    if (!from) return;
    const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
    if (!dragged && Math.hypot(dx, dy) < DRAG_START_PX) return;
    dragged = true;
    node.classList.add("kanban-card--dragging");
    node.style.transform = `translate(${dx}px, ${dy}px)`;
    target()?.classList.toggle("kanban__col--drop", isOver(event));
  });
  node.addEventListener("pointerup", (event) => {
    const drop = from !== null && dragged && isOver(event);
    reset();
    if (drop) onMove(card);
  });
  node.addEventListener("pointercancel", reset);
  // The click that follows a drag must not open the card.
  node.addEventListener("click", (event) => dragged && event.stopImmediatePropagation(), true);
  node.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" || !event.shiftKey || event.repeat) return;
    event.preventDefault();
    onMove(card);
  });
}

interface CardUse {
  run: (card: Card) => void;
  hint: string;
}

/** The click of a card. An approved plan and a Finished card have none. */
function clickOf(column: Column, isDraft: boolean, a: KanbanActions): CardUse | null {
  if (column === "todo") return { run: a.onPlan, hint: "Click: go to the tab of this card. Without one, open a tab and start Claude to plan this card (uses tokens)" };
  if (column === "doing") return { run: a.onShow, hint: "Click: go to the Claude of this card. If it is closed, resume it and continue the plan (uses tokens)" };
  if (isDraft || column === "blocked" || column === "done") return { run: a.onOpen, hint: "Click: go to the Claude of this card. If it is closed, open its session again. No prompt is sent" };
  return null;
}

/** The move of a card to the next column. */
function moveOf(column: Column, a: KanbanActions): (CardUse & { to: Column }) | null {
  if (column === "planned") return { to: "doing", run: a.onRun, hint: "Drag to Doing (or Shift+→): approve and run the plan (uses tokens)" };
  if (column === "done") return { to: "finished", run: a.onFinish, hint: "Drag to Finished (or Shift+→): accept the work" };
  return null;
}

function cardEl(card: Card, column: Column, actions: KanbanActions): HTMLElement {
  const isDraft = column === "planned" && card.plan === "draft"; // the user did not approve it yet
  const click = card.id === null ? null : clickOf(column, isDraft, actions);
  const move = card.id === null ? null : moveOf(column, actions);
  const node = el(click ? "button" : "div", "kanban-card");
  if (click || move) node.title = [click?.hint, move?.hint].filter(Boolean).join(". ");
  if (move) {
    wireMove(node, card, move.to, move.run); // before the click listener: it stops the click after a drag
    node.classList.add("kanban-card--movable");
    if (!click) node.tabIndex = 0;
  }
  if (click) {
    node.setAttribute("type", "button");
    node.addEventListener("click", () => click.run(card));
  }
  node.appendChild(el("span", "kanban-card__title", card.title));
  if (card.progress) {
    const bar = el("span", "kanban-card__bar");
    const fill = el("i", "");
    const { done, total } = card.progress;
    fill.style.width = `${total > 0 ? Math.min(100, (done / total) * 100) : 0}%`;
    bar.appendChild(fill);
    node.appendChild(bar);
  }
  const meta = el("span", "kanban-card__meta");
  if (isDraft) meta.appendChild(el("span", "", "draft"));
  if (card.progress) meta.appendChild(el("span", "", `${card.progress.done}/${card.progress.total} steps`));
  if (card.tab) meta.appendChild(el("span", "", `tab ${card.tab}`));
  if (card.src) meta.appendChild(el("span", "", card.src));
  if (card.date) meta.appendChild(el("span", "", card.date));
  if (column === "done") meta.appendChild(el("span", "kanban-card__review", "ready for review"));
  if (meta.childElementCount > 0) node.appendChild(meta);
  if (column === "blocked" && card.blocked) node.appendChild(el("span", "kanban-card__why", `⚠ ${card.blocked}`));
  return node;
}

export function renderKanban(host: HTMLElement, model: KanbanViewModel, actions: KanbanActions): void {
  host.textContent = "";
  if (model.kind !== "board") {
    const note = el("div", "kanban__empty");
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
  for (const column of COLUMNS) {
    const cards = model.columns[column];
    const section = el("section", `kanban__col kanban__col--${column}`);
    section.setAttribute("aria-label", TITLES[column]);
    const heading = el("h4", "", TITLES[column]);
    heading.appendChild(el("span", "kanban__count", String(cards.length)));
    section.appendChild(heading);
    for (const card of cards) section.appendChild(cardEl(card, column, actions));
    board.appendChild(section);
  }
  host.appendChild(board);
}
