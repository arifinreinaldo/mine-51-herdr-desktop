// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliAgent } from "../../../src/agentSuspend";
import { parseBoard, emptyColumns, type PlanSummary } from "../../../src/kanban/parse";
import { findCard, openCardClaude, planCard, runCard, showCard, showPlan, waitingCardIds } from "../../../src/kanbanPlan";
import { renderKanban } from "../../../src/ui/kanbanView";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  notices: null as unknown as HTMLElement,
  listed: [] as object[], // the answer of `herdr agent list`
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
  const done = action(c, "/proj", "w1", []);
  await vi.runAllTimersAsync();
  await done;
};
// `agent_list` only reads, so it is not in the calls.
const calls = (cmd: string) => mocks.invoke.mock.calls.filter((c) => c[0] === cmd && c[1].op?.op !== "agent_list").map((c) => c[1]);
const openTab = (agents: object[]) =>
  Object.assign(mocks.appState.snapshot, {
    tabs: [{ tab_id: "w1:t4", workspace_id: "w1", label: "E1 Items" }],
    panes: [{ tab_id: "w1:t4", pane_id: "w1:p4" }],
    agents,
  });
const claude = (agent_status: string) => ({ tab_id: "w1:t4", pane_id: "w1:p4", agent: "claude", agent_status });
const cliAgent = (pane_id: string, tab_id: string, session: string): CliAgent => ({
  pane_id,
  tab_id,
  agent: "claude",
  agent_status: "working",
  agent_session: { agent: "claude", kind: "id", value: session },
});
const focused = (tab_id: string) => [{ method: "tab.focus", params: { tab_id } }];

beforeEach(() => {
  vi.useFakeTimers();
  mocks.notices.textContent = "";
  mocks.listed = [];
  Object.assign(mocks.appState.snapshot, { tabs: [], agents: [], panes: [] });
  cli = async () => null;
  mocks.invoke.mockReset().mockImplementation(async (cmd: string, args: { op?: { op?: string } }) => {
    if (cmd === "api") return { root_pane: { pane_id: "w1:p9" } };
    return args.op?.op === "agent_list" ? { agents: mocks.listed } : cli();
  });
});

describe("planCard", () => {
  it("opens one tab in the project folder and sends the card, also on a double click", async () => {
    const first = planCard(card, "/proj", "w1", []);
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
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "api") throw { message: "no" };
      return { agents: [] };
    });
    await run();
    expect(calls("api")).toHaveLength(1);
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("starts nothing in a matching tab, with or without a Claude", async () => {
    for (const agents of [[], ...["idle", "done", "working", "blocked"].map((status) => [claude(status)])]) {
      openTab(agents); // the tab has a pane, so a start would reach it
      await run();
    }
    mocks.listed = [cliAgent("w1:p7", "w1:t7", "s-1")];
    await run(planCard, { ...card, session: "s-1" });
    expect(calls("api")).toEqual([...Array(5).fill(focused("w1:t4")[0]), ...focused("w1:t7")]);
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("never resumes a saved session: without a matching tab it plans in a new one", async () => {
    await run(planCard, { ...card, session: "s-1" });
    expect(calls("herdr_cli")).toEqual([{ op: { op: "plan_card", pane_id: "w1:p9", card_id: "k1", title: "E1 Items" } }]);
  });
});

describe("runCard", () => {
  const sent = (over: object) => [{ op: { op: "run_card", pane_id: "w1:p4", card_id: "k1", title: "E1 Items", session_id: null, ...over } }];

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
    mocks.listed = [cliAgent("w1:p7", "w1:t7", "s-1")];
    await run(showCard, { ...planned, session: "s-1" });
    expect(calls("api")).toEqual(focused("w1:t7"));
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("resumes a closed session in a new tab, and starts a new Claude only when the session is gone", async () => {
    const ops = () => calls("herdr_cli");
    const resumed = sent({ reuse: false, pane_id: "w1:p9", session_id: "s-1" })[0];
    await run(showCard, { ...planned, session: "s-1" });
    expect(ops()).toEqual([resumed]);
    for (const [code, sends] of [["agent_start_failed", 2], ["agent_not_ready", 1]] as const) {
      mocks.invoke.mockClear();
      let failed = false;
      cli = async () => {
        if (failed) return null;
        failed = true;
        throw { code, message: "x" };
      };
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

describe("showPlan", () => {
  it("opens a tab where Claude shows the plan, and reopens a saved session with no prompt", async () => {
    await run(showPlan);
    expect(calls("herdr_cli")).toEqual([{ op: { op: "summarize_card", pane_id: "w1:p9", card_id: "k1", title: "E1 Items" } }]);
    mocks.invoke.mockClear();
    await run(showPlan, { ...planned, session: "s-1" });
    expect(calls("herdr_cli")).toEqual([{ op: { op: "resume_claude", pane_id: "w1:p9", card_id: "k1", title: "E1 Items", session_id: "s-1" } }]);
  });
});

describe("openCardClaude", () => {
  const resumed = (pane_id: string) => [{ op: { op: "resume_claude", session_id: "s-1", pane_id, card_id: "k1", title: "E1 Items" } }];
  const saved = { ...card, session: "s-1" };

  it("only focuses a live Claude", async () => {
    for (const status of ["idle", "done", "working", "blocked"]) {
      openTab([claude(status)]);
      await run(openCardClaude);
    }
    expect(calls("api")).toEqual(Array(4).fill(focused("w1:t4")[0]));
    expect(calls("herdr_cli")).toEqual([]);
  });

  it("opens the saved session of a closed Claude in a new tab, without a prompt", async () => {
    await run(openCardClaude, saved);
    expect(calls("api")).toMatchObject([{ method: "tab.create" }]);
    expect(calls("herdr_cli")).toEqual(resumed("w1:p9"));
  });

  it("opens the saved session in the tab of the card", async () => {
    openTab([]);
    await run(openCardClaude, saved);
    expect(calls("api")).toEqual(focused("w1:t4"));
    expect(calls("herdr_cli")).toEqual(resumed("w1:p4"));
  });

  it("starts nothing without a saved session", async () => {
    // No `run` here: it fires all timers, and they remove the notice.
    await openCardClaude(card, "/proj", "w1", []);
    openTab([]);
    await openCardClaude(card, "/proj", "w1", []);
    expect(calls("api")).toEqual(focused("w1:t4"));
    expect(calls("herdr_cli")).toEqual([]);
    expect(mocks.notices.textContent).toContain("Nothing was started");
  });

  it("starts no new Claude when the saved session does not open", async () => {
    cli = () => Promise.reject({ code: "agent_start_failed", message: "gone" });
    const done = openCardClaude(saved, "/proj", "w1", []);
    await vi.advanceTimersByTimeAsync(1000); // the shell startup wait; the notice stays
    await done;
    expect(calls("herdr_cli")).toEqual(resumed("w1:p9"));
    expect(mocks.notices.textContent).toContain("The Claude of this card did not open: gone");
  });
});

describe("findCard and waitingCardIds", () => {
  const plan = (id: string, session: string): PlanSummary => ({ id, session, status: null, blocked: null, steps_done: 0, steps_total: 0 });
  const board = parseBoard("## Doing\n- [ ] E1 Items — id:k1 <!-- id:k1 -->\n");

  it("takes the session before the tab name", () => {
    openTab([claude("idle")]);
    const other = cliAgent("w1:p7", "w1:t7", "s-1");
    expect(findCard({ ...card, session: "s-1" }, "w1", [other], [])).toEqual({ tabId: "w1:t7", claude: other });
  });

  it("matches the tab name in the workspace of the board only", () => {
    openTab([claude("idle")]);
    expect(findCard(card, "w1", [], []).tabId).toBe("w1:t4");
    expect(findCard(card, "w2", [], [])).toEqual({});
  });

  it("skips a Claude that has the session of another card", () => {
    openTab([claude("idle")]);
    const agents = [cliAgent("w1:p4", "w1:t4", "s-2")];
    expect(findCard(card, "w1", agents, [plan("k2", "s-2")])).toEqual({});
    expect(findCard(card, "w1", agents, [plan("k1", "s-2")]).tabId).toBe("w1:t4");
  });

  it("gives the id of a card whose Claude waits, found by tab name or by session", () => {
    openTab([claude("working")]);
    expect(waitingCardIds(board, [], "w1", [])).toEqual(new Set());
    openTab([claude("blocked")]);
    expect(waitingCardIds(board, [], "w1", [])).toEqual(new Set(["k1"]));
    mocks.appState.snapshot.tabs = [];
    expect(waitingCardIds(board, [plan("k1", "s-1")], "w1", [cliAgent("w1:p4", "w1:t4", "s-1")])).toEqual(new Set(["k1"]));
  });
});

describe("renderKanban", () => {
  const spies = () => ({ onPlan: vi.fn(), onRun: vi.fn(), onShow: vi.fn(), onOpen: vi.fn(), onSummary: vi.fn(), onFinish: vi.fn() });
  const boardOf = (over: Partial<ReturnType<typeof emptyColumns>>) => {
    const host = document.createElement("div");
    const actions = spies();
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns: { ...emptyColumns(), ...over } }, actions);
    return { host, actions };
  };

  it("opens the Claude from a Blocked or a Done card", () => {
    const { host, actions } = boardOf({ blocked: [card], done: [card] });
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    buttons.forEach((b) => b.click());
    expect(actions.onOpen).toHaveBeenCalledTimes(2);
    for (const start of [actions.onPlan, actions.onRun, actions.onShow]) expect(start).not.toHaveBeenCalled();
  });

  it("makes no button of a Finished card or a card without an id", () => {
    const noId = { ...card, id: null };
    const { host } = boardOf({ finished: [card], planned: [noId], todo: [noId], doing: [noId], blocked: [noId], done: [noId] });
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("finishes a Done card on a drop in Finished or on Shift+→, and does not open it", () => {
    const { host, actions } = boardOf({ done: [card] });
    const node = host.querySelector("button") as HTMLElement;
    const target = host.querySelector(".kanban__col--finished") as HTMLElement;
    target.getBoundingClientRect = () => ({ left: 200, right: 300, top: 0, bottom: 400 }) as DOMRect;
    const at = (type: string, clientX: number) => node.dispatchEvent(new MouseEvent(type, { clientX, clientY: 10, button: 0 }));
    at("pointerdown", 100);
    at("pointermove", 250);
    at("pointerup", 250);
    node.click();
    expect(actions.onFinish).toHaveBeenCalledTimes(1);
    node.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true }));
    expect(actions.onFinish).toHaveBeenCalledTimes(2);
    expect(actions.onOpen).not.toHaveBeenCalled();
  });

  it("runs a Planned card on a drop in Doing only, and a drag is not a click", () => {
    const host = document.createElement("div");
    const actions = spies();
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
    expect(actions.onSummary).not.toHaveBeenCalled();
    drag(250);
    expect(actions.onRun).toHaveBeenCalledTimes(1);
    expect(actions.onSummary).not.toHaveBeenCalled();
    drag(102);
    expect(actions.onSummary).toHaveBeenCalledTimes(1);
    expect(actions.onRun).toHaveBeenCalledTimes(1);
    expect(actions.onPlan).not.toHaveBeenCalled();
  });

  it("makes a Todo card and a Doing card with an id a button", () => {
    const host = document.createElement("div");
    const [onPlan, onShow] = [vi.fn(), vi.fn()];
    const columns = { ...emptyColumns(), todo: [card, { ...card, id: null }], doing: [card] };
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns }, { ...spies(), onPlan, onShow });
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    buttons[0].click();
    expect(onPlan).toHaveBeenCalledWith(card);
    buttons[1].click();
    expect(onShow).toHaveBeenCalledWith(card);
  });

  it("makes each Planned card a button", () => {
    const host = document.createElement("div");
    const columns = { ...emptyColumns(), planned: [{ ...card, plan: "draft" }, { ...card, plan: "approved" }] };
    const onSummary = vi.fn();
    renderKanban(host, { kind: "board", project: "p", checked: null, error: null, columns }, { ...spies(), onSummary });
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    buttons.forEach((button) => button.click());
    expect(onSummary).toHaveBeenCalledTimes(2);
  });
});
