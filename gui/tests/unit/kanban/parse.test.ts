import { describe, expect, it } from "vitest";
import { parseBoard, placeCards, type Card, type PlanSummary } from "../../../src/kanban/parse";

const line = "- [ ] Fix a — b — id:k7f3 · plan:approved · 3/7 · tab:w6:t3 · src:remember · 2026-12-22 <!-- id:k7f3 -->";

const format = (c: Card): string => {
  const fields = [
    `id:${c.id}`,
    c.plan && `plan:${c.plan}`,
    c.progress && `${c.progress.done}/${c.progress.total}`,
    c.tab && `tab:${c.tab}`,
    c.src && `src:${c.src}`,
    c.date,
    c.blocked && `blocked:${c.blocked}`,
    ...c.extra,
  ].filter(Boolean);
  return `- [${c.checked ? "x" : " "}] ${c.title} — ${fields.join(" · ")} <!-- id:${c.id} -->`;
};

const plan = (over: Partial<PlanSummary>): PlanSummary => ({
  id: "a",
  status: "running",
  blocked: null,
  session: null,
  steps_done: 1,
  steps_total: 3,
  ...over,
});

const todo = parseBoard("## Todo\n- [ ] A — id:a <!-- id:a -->\n");
const doing = parseBoard("## Doing\n- [ ] A — id:a · tab:w1:t1 <!-- id:a -->\n");

describe("parseBoard", () => {
  it("reads the headers, the six columns and the card fields", () => {
    const board = parseBoard(
      `# Kanban\n\nChecked: 2026-12-22 19:00\nChanged: never\nError: claude failed\n\n## Todo\n${line}\nsome note\n\n## Other\n- [ ] lost\n## Finished\n- [x] Old\n`,
    );
    expect([board.checked, board.changed, board.error]).toEqual(["2026-12-22 19:00", "never", "claude failed"]);
    expect(board.columns.todo).toEqual([
      {
        id: "k7f3",
        title: "Fix a — b",
        checked: false,
        plan: "approved",
        progress: { done: 3, total: 7 },
        tab: "w6:t3",
        src: "remember",
        date: "2026-12-22",
        blocked: null,
        session: null,
        extra: [],
      },
    ]);
    expect(board.columns.finished).toMatchObject([{ title: "Old", checked: true, id: null }]);
    expect(board.columns.doing).toEqual([]);
  });

  it("round-trips every card field", () => {
    const [card] = parseBoard(`## Todo\n${line.replace("2026-12-22 ", "2026-12-22 · blocked:why: now · new:field ")}`).columns.todo;
    expect(card.blocked).toBe("why: now");
    expect(card.extra).toEqual(["new:field"]);
    expect(parseBoard(`## Todo\n${format(card)}`).columns.todo).toEqual([card]);
  });

  it("accepts CRLF and an empty file", () => {
    expect(parseBoard("## Todo\r\n- [ ] A\r\n").columns.todo).toMatchObject([{ title: "A" }]);
    expect(parseBoard("").columns.todo).toEqual([]);
  });
});

describe("placeCards", () => {
  it("gives the card the session of its plan file", () => {
    expect(placeCards(doing, [plan({ session: "s-1" })], new Set()).doing[0].session).toBe("s-1");
  });

  it("takes the progress from the plan file", () => {
    expect(placeCards(doing, [plan({})], new Set()).doing[0].progress).toEqual({ done: 1, total: 3 });
  });

  it("shows a card as blocked from the plan or from the herdr tab", () => {
    const byPlan = placeCards(doing, [plan({ status: "blocked", blocked: "needs permission" })], new Set());
    expect(byPlan.blocked[0].blocked).toBe("needs permission");
    expect(placeCards(doing, [], new Set(["a"])).blocked).toHaveLength(1);
  });

  it("shows a card as done only when the plan is done and every step is ticked", () => {
    expect(placeCards(doing, [plan({ status: "done", steps_done: 3 })], new Set()).done).toHaveLength(1);
    expect(placeCards(doing, [plan({ status: "done" })], new Set()).doing).toHaveLength(1);
  });

  it("returns a blocked card to doing when the plan runs again", () => {
    const blocked = parseBoard("## Blocked\n- [ ] A — id:a <!-- id:a -->\n");
    expect(placeCards(blocked, [plan({})], new Set()).doing).toHaveLength(1);
  });

  it("shows a Todo card as planned when its plan file has steps", () => {
    for (const status of ["draft", "approved"]) {
      const out = placeCards(todo, [plan({ status, steps_done: 0 })], new Set());
      expect(out.todo).toEqual([]);
      expect(out.planned).toMatchObject([{ id: "a", plan: status }]);
    }
    expect(placeCards(todo, [plan({ status: "draft", steps_done: 0, steps_total: 0 })], new Set()).todo).toHaveLength(1);
    expect(placeCards(todo, [], new Set()).todo).toHaveLength(1);
  });

  it("follows the plan of a card that runs, from Todo and from Planned", () => {
    const planned = parseBoard("## Planned\n- [ ] A — id:a · plan:approved <!-- id:a -->\n");
    for (const board of [todo, planned]) {
      expect(placeCards(board, [plan({})], new Set()).doing).toHaveLength(1);
      expect(placeCards(board, [plan({ status: "blocked" })], new Set()).blocked).toHaveLength(1);
      expect(placeCards(board, [plan({ status: "done", steps_done: 3 })], new Set()).done).toHaveLength(1);
    }
    expect(placeCards(planned, [plan({ status: "approved" })], new Set()).planned).toHaveLength(1);
  });

  it("shows a card with a finished plan in Finished from every column, also when its agent waits", () => {
    for (const column of ["todo", "planned", "doing", "blocked", "done"] as const) {
      const board = parseBoard(`## ${column}\n- [ ] A — id:a · blocked:why <!-- id:a -->\n`);
      for (const waiting of [new Set<string>(), new Set(["a"])]) {
        const out = placeCards(board, [plan({ status: "finished" })], waiting);
        expect(out.finished).toMatchObject([{ id: "a", blocked: null }]);
        expect(Object.values(out).flat()).toHaveLength(1);
      }
    }
  });

  it("never moves a card out of Done and Finished", () => {
    for (const column of ["done", "finished"] as const) {
      const board = parseBoard(`## ${column}\n- [x] A — id:a <!-- id:a -->\n`);
      expect(placeCards(board, [plan({})], new Set())[column]).toHaveLength(1);
    }
  });
});
