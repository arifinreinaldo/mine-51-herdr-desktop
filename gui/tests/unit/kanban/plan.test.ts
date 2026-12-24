// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseBoard, emptyColumns } from "../../../src/kanban/parse";
import { planCard, runCard, showCard } from "../../../src/kanbanPlan";
import { renderKanban } from "../../../src/ui/kanbanView";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  notices: null as unknown as HTMLElement,
  appState: { snapshot: { tabs: [] as { tab_id: string; workspace_id: string; label: string }[], agents: [] as object[], panes: [] as object[] } },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => mocks.invoke(...args) }));
vi.mock("../../../src/appDom", () => ({ errorNoticesEl: (mocks.notices = document.createElement("div")) }));
vi.mock("../../../src/appState", () => ({ appState: mocks.appState }));
vi.mock("../../../src/appConnectionGuard", () => ({ requireConnected: () => true }));

const card = parseBoard("## Todo\n- [ ] E1 Items — id:k1 <!-- id:k1 -->\n").columns.todo[0];
const planned = { ...card, progress: { done: 1, total: 3 } };
let cli: () => Promise<unknown>;

const run = async (action = planCard, c = action === planCard ? card : planned) => {
  const done = action(c, "/proj", "w1");
  await vi.runAllTimersAsync();
  await done;
};
const calls = (cmd: string) => mocks.invoke.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

beforeEach(() => {
  vi.useFakeTimers();
  mocks.notices.textContent = "";
  Object.assign(mocks.appState.snapshot, { tabs: [], agents: [], panes: [] });
  cli = async () => null;
  mocks.invoke.mockReset().mockImplementation(async (cmd: string) => (cmd === "api" ? { root_pane: { pane_id: "w1:p9" } } : cli()));
});

describe("planCard", () => {
  it("opens one tab in the project folder and sends the card, also on a double click", async () => {
    const first = planCard(card, "/proj", "w1");
    await run();
    await first;
    expect(calls("api")).toEqual([{ method: "tab.create", params: { workspace_id: "w1", cwd: "/proj", label: "E1 Items", focus: true } }]);
    expect(calls("herdr_cli")).toEqual([{ op: { op: "plan_card", pane_id: "w1:p9", card_id: "k1", title: "E1 Items" } }]);
  });

  it("focuses the tab that is already open for the card, in the same workspace only", async () => {
    mocks.appState.snapshot.tabs = [
      { tab_id: "w2:t1", workspace_id: "w2", label: "E1 Items" },
      { tab_id: "w1:t4", workspace_id: "w1", label: "E1 Items" },
    ];
    await run();
    expect(calls("api")).toEqual([{ method: "tab.focus", params: { tab_id: "w1:t4" } }]);
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("tries again while the shell starts, and stops at another error", async () => {
    const errors = [{ code: "agent_pane_busy", message: "busy" }, { code: "agent_not_ready", message: "trust" }];
    cli = () => Promise.reject(errors.shift());
    await run();
    expect(calls("herdr_cli")).toHaveLength(2);
  });

  it("starts nothing when the tab was not created", async () => {
    mocks.invoke.mockRejectedValue({ message: "no" });
    await run();
    expect(calls("herdr_cli")).toEqual([]);
  });
});

describe("runCard", () => {
  const sent = (over: object) => [{ op: { op: "run_card", pane_id: "w1:p4", card_id: "k1", title: "E1 Items", session_id: null, ...over } }];
  const openTab = (agents: object[]) =>
    Object.assign(mocks.appState.snapshot, {
      tabs: [{ tab_id: "w1:t4", workspace_id: "w1", label: "E1 Items" }],
      panes: [{ tab_id: "w1:t4", pane_id: "w1:p4" }],
      agents,
    });
  const claude = (agent_status: string) => ({ tab_id: "w1:t4", pane_id: "w1:p4", agent: "claude", agent_status });

  it("uses the idle planning session", async () => {
    openTab([claude("idle")]);
    await run(runCard);
    expect(calls("api")).toEqual([{ method: "tab.focus", params: { tab_id: "w1:t4" } }]);
    expect(calls("herdr_cli")).toEqual(sent({ reuse: true }));
  });

  it("sends nothing to a busy Claude", async () => {
    for (const status of ["working", "blocked"]) {
      openTab([claude(status)]);
      await run(runCard);
    }
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("shows the Claude of a Doing card and sends it nothing, also when it is idle", async () => {
    for (const status of ["idle", "working", "blocked"]) {
      openTab([claude(status)]);
      await run(showCard);
    }
    expect(calls("api")).toHaveLength(3);
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("finds a renamed tab by the session of the plan file", async () => {
    cli = async () => ({ agents: [{ pane_id: "w1:p7", tab_id: "w1:t7", agent: "claude", agent_status: "working", agent_session: { value: "s-1" } }] });
    await run(showCard, { ...planned, session: "s-1" });
    expect(calls("api")).toEqual([{ method: "tab.focus", params: { tab_id: "w1:t7" } }]);
    expect(calls("herdr_cli")).toEqual([{ op: { op: "agent_list" } }]);
  });

  it("resumes a closed session in a new tab, and starts a new Claude only when the session is gone", async () => {
    const ops = () => calls("herdr_cli").slice(1);
    const resumed = sent({ reuse: false, pane_id: "w1:p9", session_id: "s-1" })[0];
    cli = async () => ({ agents: [] });
    await run(showCard, { ...planned, session: "s-1" });
    expect(ops()).toEqual([resumed]);
    for (const [code, sends] of [["agent_start_failed", 2], ["agent_not_ready", 1]] as const) {
      mocks.invoke.mockClear();
      const answers = [Promise.resolve({ agents: [] }), () => Promise.reject({ code, message: "x" })] as const;
      let n = 0;
      cli = () => (n++ === 0 ? answers[0] : n === 2 ? answers[1]() : Promise.resolve(null));
      await run(showCard, { ...planned, session: "s-1" });
      expect(ops()).toHaveLength(sends);
    }
  });

  it("starts nothing for a card without a plan file", async () => {
    await run(showCard, card);
    await run(runCard, card);
    expect(calls("api")).toEqual([]);
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("starts Claude in an open tab without one, and in a new tab", async () => {
    openTab([]);
    await run(runCard);
    expect(calls("herdr_cli")).toEqual(sent({ reuse: false }));
    mocks.appState.snapshot.tabs = [];
    await run(runCard);
    expect(calls("herdr_cli")[1]).toEqual(sent({ reuse: false, pane_id: "w1:p9" })[0]);
  });
});

describe("renderKanban", () => {
  it("runs a Planned card on a drop in Doing only, and a drag is not a click", () => {
    const host = document.createElement("div");
    const actions = { onPlan: vi.fn(), onRun: vi.fn(), onShow: vi.fn() };
    const columns = { ...emptyColumns(), planned: [{ ...card, plan: "draft" }] };
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns }, actions);
    const node = host.querySelector("button") as HTMLElement;
    const doing = host.querySelector(".kanban__col--doing") as HTMLElement;
    doing.getBoundingClientRect = () => ({ left: 200, right: 300, top: 0, bottom: 400 }) as DOMRect;
    const drag = (x: number) => {
      const at = (type: string, clientX: number) => node.dispatchEvent(new MouseEvent(type, { clientX, clientY: 10, button: 0 }));
      at("pointerdown", 100);
      at("pointermove", x);
      at("pointerup", x);
      node.click();
    };
    drag(150);
    expect(actions.onRun).not.toHaveBeenCalled();
    expect(actions.onPlan).not.toHaveBeenCalled();
    drag(250);
    expect(actions.onRun).toHaveBeenCalledTimes(1);
    expect(actions.onPlan).not.toHaveBeenCalled();
    drag(102);
    expect(actions.onPlan).toHaveBeenCalledTimes(1);
    expect(actions.onRun).toHaveBeenCalledTimes(1);
  });

  it("makes a Todo card and a Doing card with an id a button", () => {
    const host = document.createElement("div");
    const [onPlan, onShow] = [vi.fn(), vi.fn()];
    const columns = { ...emptyColumns(), todo: [card, { ...card, id: null }], doing: [card] };
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns }, { onPlan, onRun: vi.fn(), onShow });
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    buttons[0].click();
    expect(onPlan).toHaveBeenCalledWith(card);
    buttons[1].click();
    expect(onShow).toHaveBeenCalledWith(card);
  });

  it("keeps a draft plan clickable, but not an approved one", () => {
    const host = document.createElement("div");
    const columns = { ...emptyColumns(), planned: [{ ...card, plan: "draft" }, { ...card, plan: "approved" }] };
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns }, { onPlan: vi.fn(), onRun: vi.fn(), onShow: vi.fn() });
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(host.querySelector("button")?.textContent).toContain("draft");
  });
});
