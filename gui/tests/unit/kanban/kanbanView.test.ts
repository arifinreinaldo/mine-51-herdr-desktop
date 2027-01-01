// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyColumns, type Card, type Column } from "../../../src/kanban/parse";
import { isCardHeld, renderKanban } from "../../../src/ui/kanbanView";

const card = (id: string, over: Partial<Card> = {}): Card => ({ id, title: id, checked: false, plan: null, progress: null, tab: null, src: null, date: null, blocked: null, session: null, extra: [], ...over });
let host: HTMLElement;
const actions = { onPlan: vi.fn(), onRun: vi.fn(), onShow: vi.fn(), onOpen: vi.fn(), onSummary: vi.fn(), onFinish: vi.fn(async () => {}) };
const draw = (cards: Partial<Record<Column, Card[]>>) =>
  renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns: { ...emptyColumns(), ...cards } }, actions);
const node = (id: string) => host.querySelector<HTMLElement>(`[data-card="${id}"]`)!;
const moved = () => Array.from(host.querySelectorAll<HTMLElement>(".kanban-card--moved")).map((n) => n.dataset.card);

beforeEach(() => {
  document.body.replaceChildren((host = document.createElement("div")));
});

describe("a render after a change", () => {
  it("marks only a card that changed its column, and none when the board opens", () => {
    draw({ planned: [card("a"), card("b")], doing: [card("c")] });
    expect(moved()).toEqual([]);
    draw({ planned: [card("b")], doing: [card("c"), card("a")] });
    expect(moved()).toEqual(["a"]);
    draw({ planned: [card("b")], doing: [card("c"), card("a"), card("new")] });
    expect(moved()).toEqual([]);
  });

  it("keeps the focus on the same card", () => {
    draw({ doing: [card("a"), card("b")] });
    node("b").focus();
    draw({ blocked: [card("b", { blocked: "why" })], doing: [card("a")] });
    expect(document.activeElement).toBe(node("b"));
  });
});

it("marks the loading note, so the style can wait before it shows", () => {
  renderKanban(host, { kind: "loading" }, actions);
  expect(host.querySelector(".kanban__empty--loading")?.textContent).toBe("Loading…");
  renderKanban(host, { kind: "noWorkspace" }, actions);
  expect(host.querySelector(".kanban__empty--loading")).toBeNull();
});

it("knows when the user holds a card", () => {
  draw({ planned: [card("a")] });
  node("a").dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
  expect(isCardHeld(host)).toBe(true);
  node("a").dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  expect(isCardHeld(host)).toBe(false);
});

it("shows a bar only for a part of the steps", () => {
  const progress = (done: number) => ({ progress: { done, total: 4 } });
  draw({ doing: [card("none", progress(0)), card("part", progress(1))], done: [card("all", progress(4))] });
  expect(["none", "part", "all"].map((id) => node(id).querySelector(".kanban-card__bar") !== null)).toEqual([false, true, false]);
  expect(node("part").textContent).toContain("1/4 steps");
  expect(node("all").textContent).toBe("all");
});
