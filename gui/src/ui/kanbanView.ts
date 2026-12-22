// The read-only kanban board over the terminal canvas. DOM only; state lives in `appKanban.ts`.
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

function cardEl(card: Card, column: Column): HTMLElement {
  const node = el("div", "kanban-card");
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
  if (card.progress) meta.appendChild(el("span", "", `${card.progress.done}/${card.progress.total} steps`));
  if (card.tab) meta.appendChild(el("span", "", `tab ${card.tab}`));
  if (card.src) meta.appendChild(el("span", "", card.src));
  if (card.date) meta.appendChild(el("span", "", card.date));
  if (column === "done") meta.appendChild(el("span", "kanban-card__review", "ready for review"));
  if (meta.childElementCount > 0) node.appendChild(meta);
  if (column === "blocked" && card.blocked) node.appendChild(el("span", "kanban-card__why", `⚠ ${card.blocked}`));
  return node;
}

export function renderKanban(host: HTMLElement, model: KanbanViewModel): void {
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
    for (const card of cards) section.appendChild(cardEl(card, column));
    board.appendChild(section);
  }
  host.appendChild(board);
}
