// Pure model of `kanban/kanban.md`. The card line format is in `kanban/AGENTS.md`:
// `- [ ] Title — id:k7f3 · plan:approved · 3/7 · tab:w6:t3 · src:remember · 2026-12-22 <!-- id:k7f3 -->`
// Unknown lines and unknown card fields are kept or skipped, never an error.

export const COLUMNS = ["todo", "planned", "doing", "blocked", "done", "finished"] as const;
export type Column = (typeof COLUMNS)[number];

export interface Card {
  id: string | null;
  title: string;
  checked: boolean;
  plan: string | null;
  progress: { done: number; total: number } | null;
  tab: string | null;
  src: string | null;
  date: string | null;
  /** The reason of a blocked card. */
  blocked: string | null;
  /** The Claude session of the plan file. Never in the card line. */
  session: string | null;
  extra: string[];
}

export interface Board {
  checked: string | null;
  changed: string | null;
  error: string | null;
  columns: Record<Column, Card[]>;
}

/** What `kanban_read` returns for one plan file. */
export interface PlanSummary {
  id: string;
  status: string | null;
  blocked: string | null;
  session: string | null;
  steps_done: number;
  steps_total: number;
}

export function emptyColumns(): Record<Column, Card[]> {
  return { todo: [], planned: [], doing: [], blocked: [], done: [], finished: [] };
}

function parseCard(line: string): Card | null {
  const m = /^- \[([ xX])\] (.*?)(?:\s*<!--\s*id:([\w-]+)\s*-->)?\s*$/.exec(line);
  if (!m) return null;
  const card: Card = {
    id: m[3] ?? null,
    title: m[2],
    checked: m[1] !== " ",
    plan: null,
    progress: null,
    tab: null,
    src: null,
    date: null,
    blocked: null,
    session: null,
    extra: [],
  };
  // The last " — id:" starts the fields: a title may hold a dash of its own.
  const at = m[2].lastIndexOf(" — id:");
  if (at < 0) return card;
  card.title = m[2].slice(0, at);
  for (const field of m[2].slice(at + 3).split(" · ")) {
    const steps = /^(\d+)\/(\d+)$/.exec(field);
    const pair = /^(id|plan|tab|src|blocked):\s*(.+)$/.exec(field);
    if (steps) card.progress = { done: Number(steps[1]), total: Number(steps[2]) };
    else if (/^\d{4}-\d{2}-\d{2}$/.test(field)) card.date = field;
    else if (!pair) card.extra.push(field);
    else if (pair[1] === "id") card.id ??= pair[2];
    else card[pair[1] as "plan" | "tab" | "src" | "blocked"] = pair[2];
  }
  return card;
}

export function parseBoard(md: string): Board {
  const board: Board = { checked: null, changed: null, error: null, columns: emptyColumns() };
  let column: Column | null = null;
  let inHeader = true;
  for (const line of md.split(/\r?\n/)) {
    const heading = /^##\s+(.*?)\s*$/.exec(line);
    if (heading) {
      inHeader = false;
      const name = heading[1].toLowerCase();
      column = COLUMNS.find((c) => c === name) ?? null;
      continue;
    }
    if (inHeader) {
      const header = /^(Checked|Changed|Error):\s*(.*)$/.exec(line);
      if (header) board[header[1].toLowerCase() as "checked" | "changed" | "error"] = header[2].trim() || null;
      continue;
    }
    if (!column) continue;
    const card = parseCard(line);
    if (card) board.columns[column].push(card);
  }
  return board;
}

/**
 * The columns the board shows. An agent reports through its plan file, and herdr reports an agent that waits
 * (blockedIds: card ids); neither edits `kanban.md`. So a card that is not in Done or Finished shows where those
 * two signals put it. A Todo card with a written plan shows in Planned. The file does not change.
 */
export function placeCards(board: Board, plans: readonly PlanSummary[], blockedIds: ReadonlySet<string>): Record<Column, Card[]> {
  const byId = new Map(plans.map((p) => [p.id, p]));
  const out = emptyColumns();
  for (const column of COLUMNS) {
    for (const card of board.columns[column]) {
      const plan = card.id === null ? undefined : byId.get(card.id);
      const progress = plan && plan.steps_total > 0 ? { done: plan.steps_done, total: plan.steps_total } : card.progress;
      let to: Column = column;
      let blocked = card.blocked;
      let planState = card.plan;
      if (plan?.status === "finished") {
        to = "finished"; // the user accepted the work (`kanban_finish`)
        blocked = null;
      } else if (column !== "done" && column !== "finished") {
        const waits = card.id !== null && blockedIds.has(card.id);
        if (waits || plan?.status === "blocked") {
          to = "blocked";
          blocked = plan?.blocked ?? blocked ?? (waits ? "the agent waits for you" : null);
        } else if (plan?.status === "done" && plan.steps_done === plan.steps_total) {
          to = "done";
          blocked = null;
        } else if (plan?.status === "running") {
          to = "doing";
          blocked = null;
        } else if (column === "todo" && plan && plan.steps_total > 0 && (plan.status === "draft" || plan.status === "approved")) {
          to = "planned";
          planState = plan.status;
        }
      }
      out[to].push({ ...card, plan: planState, progress, blocked, session: plan?.session ?? null });
    }
  }
  return out;
}
