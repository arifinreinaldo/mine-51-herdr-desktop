// @vitest-environment jsdom
//
// The wiring of the board (`appKanban.ts`): which action a click on each card runs. The actions share one type, so tsc
// does not notice a swap, and a swap can start a paid run.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  planCard: vi.fn(async () => {}),
  runCard: vi.fn(async () => {}),
  showCard: vi.fn(async () => {}),
  openCardClaude: vi.fn(async () => {}),
  showPlan: vi.fn(async () => {}),
  kanbanRead: vi.fn(),
  kanbanFinish: vi.fn(async () => {}),
}));

vi.mock("../../../src/appDom", () => {
  const add = (tag: string) => document.body.appendChild(document.createElement(tag));
  const view = add("div");
  view.hidden = true;
  view.tabIndex = -1;
  return {
    kanbanViewEl: view,
    kanbanBtn: add("button"),
    kanbanBadgeEl: add("span"),
    diffViewEl: Object.assign(add("div"), { hidden: true }),
    fileViewerEl: Object.assign(add("div"), { hidden: true }),
    keyboardCapture: add("textarea"),
    tabListEl: add("div"),
  };
});
vi.mock("../../../src/appApi", () => ({ errorMessage: String, showErrorNotice: vi.fn() }));
vi.mock("../../../src/appSourceControl", () => ({ closeDiff: vi.fn() }));
vi.mock("../../../src/appFiles", () => ({ hideFileViewer: vi.fn() }));
vi.mock("../../../src/appState", () => ({ appState: { snapshot: null } }));
vi.mock("../../../src/kanban/kanbanApi", () => ({ kanbanRead: mocks.kanbanRead, kanbanFinish: mocks.kanbanFinish }));
vi.mock("../../../src/kanbanPlan", () => ({
  planCard: mocks.planCard,
  runCard: mocks.runCard,
  showCard: mocks.showCard,
  openCardClaude: mocks.openCardClaude,
  showPlan: mocks.showPlan,
  listAgents: vi.fn(async () => []),
  waitingCardIds: () => new Set<string>(),
}));

import { kanbanBadgeEl, kanbanBtn, kanbanViewEl } from "../../../src/appDom";
import { initKanban } from "../../../src/appKanban";
import { publishSnapshot } from "../../../src/snapshotBus";

const line = (id: string) => `- [ ] ${id} — id:${id} <!-- id:${id} -->`;
const plan = (id: string, status: string) => ({ id, status, blocked: null, session: "s-1", steps_done: 1, steps_total: 1 });
const actions = ["planCard", "runCard", "showCard", "openCardClaude", "showPlan", "kanbanFinish"] as const;

const card = (id: string) => Array.from(kanbanViewEl.querySelectorAll<HTMLElement>(".kanban-card")).find((el) => el.textContent?.includes(id))!;
const ran = () => actions.filter((name) => mocks[name].mock.calls.length > 0);

beforeAll(async () => {
  mocks.kanbanRead.mockResolvedValue({
    md: `# Kanban\n\n## Todo\n${line("idea")}\n${line("draft")}\n\n## Planned\n${line("ready")}\n\n## Doing\n${line("work")}\n${line("stuck")}\n${line("ended")}\n`,
    plans: [plan("draft", "draft"), plan("ready", "approved"), plan("work", "running"), plan("stuck", "blocked"), plan("ended", "done")],
  });
  initKanban();
  publishSnapshot({ workspaces: [{ workspace_id: "w1", focused: true, new_workspace_cwd: "/p" }], focused_tab_id: "w1:t1", agents: [], tabs: [], panes: [] } as never);
});

beforeEach(async () => {
  for (const name of actions) mocks[name].mockClear();
  if (kanbanViewEl.hidden) kanbanBtn.click();
  await vi.waitFor(() => expect(card("ended")).toBeDefined());
});

describe("a card click", () => {
  it.each([
    ["idea", "planCard"],
    ["draft", "showPlan"],
    ["work", "showCard"],
    ["stuck", "openCardClaude"],
    ["ended", "openCardClaude"],
  ])("on %s runs only %s", (id, action) => {
    card(id).click();
    expect(ran()).toEqual([action]);
  });

  it("shows the plan of an approved card", () => {
    card("ready").click();
    expect(ran()).toEqual(["showPlan"]);
  });
});

describe("Shift+Right", () => {
  it.each([
    ["ready", "runCard"],
    ["ended", "kanbanFinish"],
  ])("on %s runs only %s", (id, action) => {
    card(id).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    expect(ran()).toEqual([action]);
  });
});

it("draws nothing while the user holds a card", () => {
  const snapshot = (root: string) => publishSnapshot({ workspaces: [{ workspace_id: "w1", focused: true, new_workspace_cwd: root }], focused_tab_id: "w1:t1", agents: [], tabs: [], panes: [] } as never);
  const held = card("ready");
  held.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
  snapshot("/q"); // another board: "Loading" would replace the card
  expect(held.isConnected).toBe(true);
  held.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  snapshot("/p");
  expect(held.isConnected).toBe(false);
});

it("keeps the badge while the board of another workspace loads", async () => {
  await vi.waitFor(() => expect(kanbanBadgeEl.hidden).toBe(false));
  publishSnapshot({ workspaces: [{ workspace_id: "w2", focused: true, new_workspace_cwd: "/r" }], focused_tab_id: "w2:t1", agents: [], tabs: [], panes: [] } as never);
  expect(kanbanViewEl.textContent).toBe("Loading…");
  expect(kanbanBadgeEl.hidden).toBe(false);
});
