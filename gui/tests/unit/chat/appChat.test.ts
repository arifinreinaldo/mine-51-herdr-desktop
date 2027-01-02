// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneBox } from "../../../src/paneChrome/paneChrome";
import type { ChatCallbacks, ChatView, QueueState } from "../../../src/ui/chatView";

type FakeView = { [K in keyof Omit<ChatView, "el">]: ReturnType<typeof vi.fn> } & { el: HTMLElement; callbacks: ChatCallbacks };

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeSafe: vi.fn(async () => undefined),
  api: vi.fn(async () => undefined),
  showInfoNotice: vi.fn(),
  listAgents: vi.fn(),
  requestResume: vi.fn(async () => true),
  requestExitClaude: vi.fn(),
  release: vi.fn(),
  claimPane: vi.fn((): (() => void) | null => null),
  closeDiff: vi.fn(),
  hideFileViewer: vi.fn(),
  closeKanban: vi.fn(),
  closeFindBar: vi.fn(),
  sendBoxes: { current: (_: PaneBox[]): void => {} },
  views: [] as unknown[],
  /** The tests with the real view set it. */
  realView: { current: null as ((callbacks: ChatCallbacks) => ChatView) | null },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke, Channel: class {} }));
vi.mock("../../../src/appDom", () => {
  const add = (tag: string, focusable = false): HTMLElement => {
    const el = document.body.appendChild(document.createElement(tag));
    if (focusable) el.tabIndex = -1;
    return el;
  };
  const view = (): HTMLElement => Object.assign(add("div", true), { hidden: true });
  return {
    mainEl: add("div"),
    chatLayerEl: add("div"),
    keyboardCapture: add("textarea"),
    terminalWrapEl: add("div"),
    diffViewEl: view(),
    fileViewerEl: view(),
    kanbanViewEl: view(),
  };
});
vi.mock("../../../src/appApi", () => ({ api: mocks.api, invokeSafe: mocks.invokeSafe, showInfoNotice: mocks.showInfoNotice }));
vi.mock("../../../src/appSourceControl", () => ({ closeDiff: mocks.closeDiff }));
vi.mock("../../../src/appFiles", () => ({ hideFileViewer: mocks.hideFileViewer }));
vi.mock("../../../src/appKanban", () => ({ closeKanban: mocks.closeKanban }));
vi.mock("../../../src/ui/findBar", () => ({ closeFindBar: mocks.closeFindBar }));
vi.mock("../../../src/ui/screenshotPanel", () => ({ toDataUrl: async (b: unknown) => `url:${String(b)}` }));
vi.mock("../../../src/kanbanPlan", () => ({ listAgents: mocks.listAgents }));
vi.mock("../../../src/appAgentSuspend", () => ({ claimPane: mocks.claimPane, requestResume: mocks.requestResume, requestExitClaude: mocks.requestExitClaude }));
vi.mock("../../../src/appTerminalMouse", () => ({ clearSelectionOnInput: vi.fn() }));
vi.mock("../../../src/appState", () => ({
  appState: { snapshot: null, lastConnectionStatus: "connected", settings: { suspendedAgents: {}, fontSize: 14 }, chatPanes: new Set<string>(), renderer: null },
  seenDoneTabs: { effectiveStatus: (_: string, status: string) => status },
  statusAge: { ageMs: () => 180_000 },
}));
vi.mock("../../../src/paneChrome/paneChrome", () => ({
  refreshPaneChrome: vi.fn(),
  onPaneBoxes: (listener: (boxes: PaneBox[]) => void) => {
    mocks.sendBoxes.current = listener;
    listener([]);
  },
}));
vi.mock("../../../src/ui/chatView", async (original) => ({
  ...(await original<typeof import("../../../src/ui/chatView")>()),
  createChatView: (callbacks: ChatCallbacks) => {
    if (mocks.realView.current) return mocks.realView.current(callbacks);
    const el = document.createElement("section");
    el.tabIndex = -1;
    el.hidden = true;
    const view = {
      el,
      callbacks,
      setHeader: vi.fn(),
      setFooter: vi.fn(),
      setFacts: vi.fn(),
      setLive: vi.fn(),
      setGit: vi.fn(),
      setQueue: vi.fn(),
      setModel: vi.fn(),
      setStatus: vi.fn(),
      wipe: vi.fn(),
      reveal: vi.fn(),
      showSessions: vi.fn(),
      setItems: vi.fn(),
      openFind: vi.fn(),
      closeFind: vi.fn(),
      pageFailed: vi.fn(),
      // jsdom keeps the focus on a hidden element; a browser moves it to `body`.
      place: vi.fn((box: PaneBox | null) => {
        el.hidden = box === null;
        if (!box && el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      }),
      dispose: vi.fn(() => el.remove()),
      focus: vi.fn(() => el.focus()),
      draft: vi.fn(() => ""),
      setDraft: vi.fn(),
      addFiles: vi.fn(() => true),
      setSending: vi.fn(),
      setLocked: vi.fn(),
      startEdit: vi.fn(),
      endEdit: vi.fn(),
      sent: vi.fn(),
      setNote: vi.fn(),
      setDrop: vi.fn(),
    };
    mocks.views.push(view);
    return view;
  },
}));

import { addFilesToChat, applyChatZoom, findInChat, initChat, showChatDrop, toggleChat } from "../../../src/appChat";
import { chatLayerEl, diffViewEl, fileViewerEl, kanbanViewEl, keyboardCapture, mainEl } from "../../../src/appDom";
import { appState } from "../../../src/appState";
import { sendTextCommit } from "../../../src/appTerminalInput";
import { registerKeyboardCapture } from "../../../src/keyboard/focusCapture";
import { publishSnapshot } from "../../../src/snapshotBus";

// --- Helpers ---

const user = (offset: number, content = `m${offset}`) => ({ offset, entry: { type: "user", message: { role: "user", content } } });
const chunk = (offsets: number[], over: object = {}) => ({
  replace: false,
  more: false,
  end: (offsets[offsets.length - 1] ?? 0) + 1,
  lines: offsets.map((o) => user(o)),
  ...over,
});
const range = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, i) => from + i);
const box = (paneId: string): PaneBox => ({ paneId, left: "0", top: "0", width: "100%", height: "100%", single: true, pillWidth: 0 });
const boxesOf = (...ids: string[]): void => mocks.sendBoxes.current(ids.map(box));

interface World {
  focused: string | null;
  panes: string[];
  agents: Record<string, { status?: string; seq?: number; agent?: string }>;
}
let world: World;
const publish = (over: Partial<World> = {}): void => {
  world = { ...world, ...over };
  const snapshot = {
    focused_pane_id: world.focused,
    panes: world.panes.map((pane_id) => ({ pane_id })),
    agents: Object.entries(world.agents).map(([pane_id, a]) => ({
      pane_id,
      tab_id: "t",
      agent: a.agent ?? "claude",
      agent_status: a.status ?? "idle",
      state_change_seq: a.seq ?? 1,
      title: "Fix the build",
    })),
  };
  appState.snapshot = snapshot as never;
  publishSnapshot(snapshot as never);
};
const session = (paneId: string, value = `s-${paneId}`) => ({
  pane_id: paneId,
  agent: "claude",
  agent_status: "idle",
  cwd: "/p",
  agent_session: { agent: "claude", kind: "id", value },
});
const suspend = (paneId: string): void => {
  appState.settings.suspendedAgents = {
    [paneId]: { sessionId: "s-old", cwd: "/old", title: "Old work", suspendedAt: 1, freedMB: null, exited: true },
  };
};

const views = (): FakeView[] => mocks.views as FakeView[];
const view = (i = 0): FakeView => views()[i];
const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const reads = (): object[] => mocks.invoke.mock.calls.filter(([cmd]) => cmd === "transcript_read").map(([, args]) => args as object);
const drawn = (v = view()): string[] =>
  (v.setItems.mock.lastCall?.[0] as { text?: string }[]).map((item) => item.text ?? "?");
const flags = (v = view()): unknown => v.setItems.mock.lastCall?.[1];
const status = (v = view()): unknown => v.setStatus.mock.lastCall?.[0];
const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>((r) => (resolve = r)), resolve };
};
/** Opens Chat on the focused pane and waits for the first read. */
const open = async (): Promise<void> => {
  toggleChat();
  await settle();
};
const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
};

let ipcAtInit = -1;
let timersAtInit = -1;

beforeAll(() => {
  vi.useFakeTimers();
  registerKeyboardCapture(keyboardCapture);
  initChat();
  ipcAtInit = mocks.invoke.mock.calls.length + mocks.listAgents.mock.calls.length;
  timersAtInit = vi.getTimerCount();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers();
  setHidden(false);
  world = { focused: "p1", panes: ["p1", "p2"], agents: { p1: {}, p2: {} } };
  appState.settings.suspendedAgents = {};
  mocks.invoke.mockImplementation(async () => chunk([]));
  mocks.listAgents.mockImplementation(async () => [session("p1"), session("p2"), session("p3")]);
  publish();
  // Chat opens by default. Most tests start in the terminal, as after a click on "Terminal".
  boxesOf("p1", "p2");
  toggleChat();
  publish({ focused: "p2" });
  toggleChat();
  publish({ focused: "p1" });
  boxesOf("p1");
  keyboardCapture.focus();
  vi.clearAllMocks();
  mocks.views.length = 0;
});

afterEach(async () => {
  document.querySelectorAll(".modal-backdrop, input").forEach((el) => el.remove());
  for (const el of [diffViewEl, fileViewerEl, kanbanViewEl]) el.hidden = true;
  await settle();
  publish({ panes: ["last"], agents: {}, focused: "last" }); // every Chat goes with its pane
  await settle();
  vi.useRealTimers();
});

describe("find", () => {
  it("opens the bar of the focused Chat, but not under another view", async () => {
    await open();
    findInChat();
    expect(view().openFind).toHaveBeenCalledTimes(1);
    kanbanViewEl.hidden = false;
    findInChat();
    expect(view().openFind).toHaveBeenCalledTimes(1);
  });

  it("gives the items of the lines that can match, but not of a line that Chat did not read yet", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([30]));
    await open();
    mocks.invoke.mockReturnValueOnce(deferred<object>().promise); // a read that takes long
    await settle(1500);
    mocks.invoke.mockResolvedValueOnce(chunk([30, 31], { more: true }));
    const found = await view().callbacks.onFind("m3");
    expect(mocks.invoke).toHaveBeenLastCalledWith("transcript_search", { sessionId: "s-p1", query: "m3" });
    expect(found).toMatchObject({ more: true, items: [{ key: "30:user" }] });
  });

  it("drops a page that the user left, in the queue or on its way, and then reads the new lines", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([900]));
    await open();
    const poll = deferred<object>();
    mocks.invoke.mockReturnValueOnce(poll.promise);
    await settle(1500);
    view().callbacks.onFindPage(0);
    view().callbacks.onFindPage(null);
    poll.resolve(chunk([], { end: 901 }));
    await settle();
    expect(reads()).toHaveLength(2);

    const page = deferred<object>();
    mocks.invoke.mockReturnValueOnce(page.promise);
    view().callbacks.onFindPage(0);
    view().callbacks.onFindPage(null);
    publish({ agents: { p1: { status: "working" }, p2: {} } }); // it asks for the new lines
    page.resolve(chunk([0], { newer: true }));
    mocks.invoke.mockImplementation(async (cmd: string) => (cmd === "transcript_read" ? chunk([901]) : undefined));
    await settle();
    expect(drawn()).toEqual(["m900", "m901"]);
    expect(flags()).toMatchObject({ newer: false });
  });

  it("tells the view about a page that failed, and closes the bar when the file was replaced", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([900]));
    await open();
    mocks.invoke.mockRejectedValueOnce({ code: "io_error" });
    view().callbacks.onFindPage(0);
    await settle();
    expect(view().pageFailed).toHaveBeenCalledTimes(1);
    expect(view().closeFind).not.toHaveBeenCalled();
    mocks.invoke.mockResolvedValueOnce(chunk([5], { replace: true }));
    await settle(1500);
    expect(view().closeFind).toHaveBeenCalledTimes(1);
  });

  it("keeps the bar open when the read only jumps forward over many new lines", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([900], { end: 901 }));
    await open();
    mocks.invoke.mockResolvedValueOnce(chunk([5000], { replace: true, more: true }));
    await settle(1500);
    expect(view().closeFind).not.toHaveBeenCalled();
  });

  it("loads the page around a match, also at offset 0 and after the read that runs", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([900, 910], { more: true }));
    await open();
    const poll = deferred<object>();
    mocks.invoke.mockReturnValueOnce(poll.promise);
    await settle(1500);
    view().callbacks.onFindPage(0);
    expect(reads()).toHaveLength(2);
    mocks.invoke.mockResolvedValueOnce(chunk([0, 10], { newer: true, end: 911 }));
    poll.resolve(chunk([], { end: 911 }));
    await settle();
    expect(reads()[2]).toEqual({ sessionId: "s-p1", after: null, before: null, around: 0 });
    expect(drawn()).toEqual(["m0", "m10"]);
    expect(flags()).toMatchObject({ older: false, newer: true });
    await settle(6000);
    expect(reads()).toHaveLength(3); // a window of old lines does not follow the file

    // A page that has the end of the file follows it again.
    mocks.invoke.mockResolvedValueOnce(chunk([900, 910], { more: true, newer: false, end: 911 }));
    view().callbacks.onFindPage(910);
    await settle();
    expect(flags()).toMatchObject({ older: true, newer: false });
    await settle(1500);
    expect(reads()[4]).toEqual({ sessionId: "s-p1", after: 911, before: null });
  });

  it("adds no new lines after a page of old lines", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([900], { more: true }));
    await open();
    const page = deferred<object>();
    mocks.invoke.mockReturnValueOnce(page.promise);
    view().callbacks.onFindPage(0);
    publish({ agents: { p1: { status: "working" }, p2: {} } }); // it asks for the new lines
    page.resolve(chunk([0], { newer: true }));
    await settle();
    expect(reads()).toHaveLength(2);
    expect(drawn()).toEqual(["m0"]);

    publish({ agents: { p1: { status: "blocked" }, p2: {} } });
    mocks.claimPane.mockReturnValueOnce(mocks.release);
    view().callbacks.onAnswer({ dialog: "d" } as never, 1); // it reads too
    await settle();
    expect(mocks.release).toHaveBeenCalled();
    expect(reads()).toHaveLength(2);
  });
});

describe("find with the real view", () => {
  const needle = (offset: number) => user(offset, "needle");
  const el = <T extends HTMLElement>(selector: string): T => chatLayerEl.querySelector<T>(selector)!;
  const shown = (): (string | null)[] => Array.from(chatLayerEl.querySelectorAll(".chat-user__text")).map((n) => n.textContent);
  const count = (): string | null => el(".find-bar__count").textContent;
  const press = (selector: string, key: string): boolean =>
    el(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  /** The lines that the file gets after the first read, and the lines of the search. */
  let added: ReturnType<typeof user>[] = [];
  let found: ReturnType<typeof user>[] = [];
  let page = deferred<object>();

  beforeEach(async () => {
    const real = await vi.importActual<typeof import("../../../src/ui/chatView")>("../../../src/ui/chatView");
    mocks.realView.current = real.createChatView;
    for (const name of ["IntersectionObserver", "ResizeObserver"]) {
      vi.stubGlobal(name, class { observe() {} unobserve() {} disconnect() {} });
    }
    Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0 }) as DOMRect; // jsdom has none
    added = [];
    found = [needle(0), needle(910)];
    page = deferred<object>();
    mocks.invoke.mockImplementation(async (cmd: string, args?: { after?: number | null; around?: number }) => {
      if (cmd === "transcript_search") return chunk([], { lines: found });
      if (cmd !== "transcript_read") return undefined;
      if (args?.around !== undefined) return page.promise;
      const after = args?.after;
      if (after == null) return chunk([], { lines: [user(900), needle(910)], more: true, end: 911 });
      const lines = added.filter((line) => line.offset >= after);
      return chunk([], { lines, end: lines.length > 0 ? lines[lines.length - 1].offset + 1 : after });
    });
    await open();
    findInChat();
    el<HTMLInputElement>(".find-bar__input").value = "needle";
    el(".find-bar__input").dispatchEvent(new Event("input"));
    await settle(250);
  });

  afterEach(() => {
    mocks.realView.current = null;
    vi.unstubAllGlobals();
  });

  const stepToOldPage = (): void => {
    expect(count()).toBe("1/2");
    press(".find-bar__input", "Enter");
    expect(count()).toBe("Loading…");
  };
  const sendOldPage = async (): Promise<void> => {
    page.resolve(chunk([], { lines: [needle(0), user(10)], newer: true, end: 911 }));
    await settle();
  };

  it("goes to an old match", async () => {
    stepToOldPage();
    await sendOldPage();
    expect([count(), shown()]).toEqual(["2/2", ["needle", "m10"]]);
    expect(el(".chat__pill").textContent).toBe("Newest messages");
  });

  it("stays at the newest messages after Esc", async () => {
    stepToOldPage();
    press(".find-bar__input", "Escape");
    await sendOldPage();
    expect(shown()).toEqual(["m900", "needle"]);
    added = [user(911, "later")];
    await settle(1500);
    expect(shown()).toEqual(["m900", "needle", "later"]);
  });

  it("shows a message that the user sends while an old page loads", async () => {
    stepToOldPage();
    const box = el<HTMLTextAreaElement>(".chat__composer textarea");
    box.value = "hello";
    box.dispatchEvent(new Event("input"));
    added = [user(911, "hello")];
    press(".chat__composer textarea", "Enter");
    await settle();
    await sendOldPage();
    expect(shown()).toEqual(["m900", "needle", "hello"]);
  });

  it("finds the newest message before the next poll", async () => {
    added = [needle(911)];
    found = [needle(910), needle(911)];
    findInChat();
    await settle(250);
    expect([count(), shown()]).toEqual(["1/2", ["m900", "needle", "needle"]]);
  });
});

describe("polling", () => {
  it("does no IPC and starts no timer at launch", () => {
    expect([ipcAtInit, timersAtInit]).toEqual([0, 0]);
  });

  it("reads the tail, then only what is new, and stops on close", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([0, 10], { more: true }));
    await open();
    expect(reads()).toEqual([{ sessionId: "s-p1", after: null, before: null }]);
    expect(drawn()).toEqual(["m0", "m10"]);
    expect(flags()).toMatchObject({ older: true, newer: false });
    expect(status()).toBe("ready");

    mocks.invoke.mockResolvedValueOnce(chunk([20]));
    await settle(1500);
    expect(reads()[1]).toEqual({ sessionId: "s-p1", after: 11, before: null });
    expect(drawn()).toEqual(["m0", "m10", "m20"]);

    const draws = view().setItems.mock.calls.length;
    mocks.invoke.mockResolvedValue(chunk([], { end: 21 }));
    await settle(1500);
    expect(view().setItems.mock.calls).toHaveLength(draws); // nothing new: no work

    toggleChat();
    expect(view().dispose).toHaveBeenCalled();
    expect(appState.chatPanes.size).toBe(0);
    await settle(); // jsdom starts a 0 ms timer on each focus call
    expect(vi.getTimerCount()).toBe(0);
    expect(document.activeElement).toBe(keyboardCapture);
  });

  it("replaces all lines when the file was replaced", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([0, 10]));
    await open();
    mocks.invoke.mockResolvedValueOnce(chunk([5], { replace: true }));
    await settle(1500);
    expect(drawn()).toEqual(["m5"]);
  });

  it("waits while the window is hidden, and never reads twice at once", async () => {
    const slow = deferred<object>();
    mocks.invoke.mockReturnValueOnce(slow.promise);
    await open();
    await settle(6000);
    expect(reads()).toHaveLength(1);
    slow.resolve(chunk([0]));
    await settle();
    setHidden(true);
    await settle(6000);
    expect(reads()).toHaveLength(1);
    setHidden(false);
    await settle(1500);
    expect(reads()).toHaveLength(2);
  });

  it("draws nothing from an answer after the close", async () => {
    const slow = deferred<object>();
    mocks.invoke.mockReturnValueOnce(slow.promise);
    await open();
    toggleChat();
    const draws = view().setItems.mock.calls.length;
    slow.resolve(chunk([0]));
    await settle();
    expect(view().setItems.mock.calls).toHaveLength(draws);
  });

  it("keeps only the newest lines of a hidden Chat", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk(range(1000, 1300)));
    await open();
    expect(drawn()).toHaveLength(300);
    boxesOf();
    expect(drawn()).toHaveLength(200);
    expect([drawn()[0], drawn()[199]]).toEqual(["m1100", "m1299"]);
    expect(flags()).toMatchObject({ older: true, newer: false });
  });

  it("keeps the memory bounded in both directions", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk(range(1000, 1590)));
    await open();
    mocks.invoke.mockResolvedValueOnce(chunk(range(1590, 1610)));
    await settle(1500);
    expect(drawn()).toHaveLength(400);
    expect([drawn()[0], drawn()[399]]).toEqual(["m1210", "m1609"]);
    expect(flags()).toMatchObject({ older: true, newer: false });

    for (const [from, before] of [[1010, 1210], [810, 1010]]) {
      mocks.invoke.mockResolvedValueOnce(chunk(range(from, from + 200), { more: true }));
      view().callbacks.onOlder();
      await settle();
      expect(reads()[reads().length - 1]).toEqual({ sessionId: "s-p1", after: null, before });
    }
    expect(drawn()).toHaveLength(600);
    expect([drawn()[0], drawn()[599]]).toEqual(["m810", "m1409"]);
    expect(flags()).toMatchObject({ older: true, newer: true });

    const count = reads().length;
    await settle(6000);
    expect(reads()).toHaveLength(count); // a window of old lines does not follow the file
    mocks.invoke.mockResolvedValueOnce(chunk([1700], { more: true }));
    view().callbacks.onNewest();
    await settle();
    expect(drawn()).toEqual(["m1700"]);
    expect(flags()).toMatchObject({ older: true, newer: false });
    await settle(1500);
    expect(reads()[reads().length - 1]).toMatchObject({ after: 1701 });
  });

  it("runs an older page that was asked for during a poll", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([50], { more: true }));
    await open();
    const poll = deferred<object>();
    mocks.invoke.mockReturnValueOnce(poll.promise);
    await settle(1500);
    view().callbacks.onOlder();
    mocks.invoke.mockResolvedValueOnce(chunk([40]));
    poll.resolve(chunk([60]));
    await settle();
    expect(drawn()).toEqual(["m40", "m50", "m60"]);
  });
});

describe("session", () => {
  it("shows empty without a session id, and lists only on a reason", async () => {
    mocks.listAgents.mockResolvedValue([{ ...session("p1"), agent_session: undefined }]);
    await open();
    expect(status()).toBe("empty");
    await settle(30_000);
    expect(mocks.listAgents).toHaveBeenCalledTimes(1);
    publish(); // the same seq
    await settle();
    expect(mocks.listAgents).toHaveBeenCalledTimes(1);
    publish({ agents: { p1: { seq: 2 } } });
    await settle();
    expect(mocks.listAgents).toHaveBeenCalledTimes(2);
    mocks.listAgents.mockResolvedValue([session("p1")]);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(mocks.listAgents).toHaveBeenCalledTimes(3);
    expect(reads()).toHaveLength(1);
  });

  it("lists again when the agent changed during the call", async () => {
    const slow = deferred<object[]>();
    mocks.listAgents.mockReturnValueOnce(slow.promise);
    await open();
    publish({ agents: { p1: { seq: 2 } } });
    slow.resolve([]);
    await settle();
    expect(mocks.listAgents).toHaveBeenCalledTimes(2);
    expect(reads()).toHaveLength(1);
  });

  it("starts again with a new session, also during a read of the old one", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([0]));
    await open();
    const old = deferred<object>();
    mocks.invoke.mockReturnValueOnce(old.promise);
    await settle(1500);
    mocks.listAgents.mockResolvedValue([session("p1", "s-new")]);
    publish({ agents: { p1: { seq: 2 } } });
    await settle();
    expect(drawn()).toEqual([]);
    expect(status()).toBe("loading");
    mocks.invoke.mockResolvedValueOnce(chunk([7]));
    old.resolve(chunk([99]));
    await settle();
    expect(reads()[2]).toEqual({ sessionId: "s-new", after: null, before: null });
    expect(drawn()).toEqual(["m7"]);
  });

  it("keeps the last session when the agent left or the list fails", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk([0]));
    await open();
    mocks.listAgents.mockRejectedValue(new Error("no cli"));
    window.dispatchEvent(new Event("focus"));
    await settle();
    publish({ agents: {} });
    await settle(1500);
    expect(drawn()).toEqual(["m0"]);
    expect(status()).toBe("ready");
    expect(reads()[1]).toMatchObject({ sessionId: "s-p1" });
  });

  it("tells a missing file from an unreadable one", async () => {
    mocks.invoke.mockRejectedValueOnce({ code: "not_found" });
    await open();
    expect(status()).toBe("empty");
    mocks.invoke.mockRejectedValueOnce({ code: "io_error" });
    await settle(1500);
    expect(status()).toBe("unreadable");
    mocks.invoke.mockResolvedValueOnce(chunk([0, 1], { lines: [{ offset: 0, entry: null }] }));
    await settle(1500);
    expect(status()).toBe("unreadable"); // only unknown content
    mocks.invoke.mockResolvedValueOnce(chunk([5]));
    await settle(1500);
    expect(status()).toBe("ready");
  });

  it("shows unreadable when the list fails without a session", async () => {
    mocks.listAgents.mockRejectedValueOnce(new Error("no cli"));
    await open();
    expect(status()).toBe("unreadable");
  });

  it("reads the images of the session and the files of its folder", async () => {
    await open();
    mocks.invoke.mockResolvedValueOnce("data:x").mockResolvedValueOnce("bytes");
    await view().callbacks.loadImage({ offset: 5, index: 1, name: "a" });
    expect(mocks.invoke).toHaveBeenLastCalledWith("transcript_image", { sessionId: "s-p1", offset: 5, index: 1 });
    expect(await view().callbacks.loadImageFile("a.png")).toBe("url:bytes");
    expect(mocks.invoke).toHaveBeenLastCalledWith("chat_image_file", { root: "/p", path: "a.png" });
    mocks.invoke.mockRejectedValueOnce({ code: "outside_root" });
    await expect(view().callbacks.loadImageFile("/x.png")).rejects.toEqual({ code: "outside_root" });
  });
});

describe("Chat as the first view", () => {
  const show = (agents: World["agents"], focused = "p3"): void => {
    publish({ focused, panes: ["p1", "p2", "p3", "p4"], agents: { p1: {}, p2: {}, ...agents } });
    boxesOf("p3");
  };

  it("opens for a Claude in a pane that shows, and takes the focus from the terminal", async () => {
    show({ p3: {} });
    await settle();
    expect(views()).toHaveLength(1);
    expect(appState.chatPanes.has("p3")).toBe(true);
    expect(reads()).toEqual([{ sessionId: "s-p3", after: null, before: null }]);
    expect(view().focus).toHaveBeenCalled();
  });

  it("does not open in a hidden pane, in a shell, for another agent, or before Claude is ready", async () => {
    show({ p4: {} });
    expect(views()).toHaveLength(0);
    show({ p3: { agent: "codex" } });
    expect(views()).toHaveLength(0);
    show({ p3: { status: "unknown" } });
    expect(views()).toHaveLength(0);
    show({ p3: { status: "blocked" } });
    expect(views()).toHaveLength(0);
    show({ p3: { status: "working", seq: 2 } });
    expect(views()).toHaveLength(1);
  });

  it("comes back after the user answers a question in the terminal", async () => {
    show({ p3: { status: "working" } });
    show({ p3: { status: "blocked", seq: 2 } });
    expect(appState.chatPanes.has("p3")).toBe(true);
    view().callbacks.onTerminal();
    show({ p3: { status: "blocked", seq: 2 } });
    expect(appState.chatPanes.has("p3")).toBe(false);
    show({ p3: { status: "working", seq: 3 } });
    expect(appState.chatPanes.has("p3")).toBe(true);
  });

  it("keeps the terminal that the user chose, until the pane closes", async () => {
    show({ p3: {} });
    toggleChat();
    show({ p3: { status: "working", seq: 2 } });
    boxesOf("p1");
    show({ p3: {} });
    show({}); // Claude ends and starts again
    show({ p3: {} });
    expect(views()).toHaveLength(1);
    expect(appState.chatPanes.has("p3")).toBe(false);
    publish({ panes: ["p1", "p2"], focused: "p1", agents: {} });
    show({ p3: {} });
    expect(views()).toHaveLength(2);
  });

  it("does not take the focus from a text field", () => {
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    show({ p3: {} });
    expect(views()).toHaveLength(1);
    expect(view().focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });
});

describe("toggle", () => {
  it("only works on a Claude pane", () => {
    publish({ agents: { p1: { agent: "codex" } } });
    toggleChat();
    expect(mocks.showInfoNotice).toHaveBeenCalledWith("Chat works in panes that run Claude Code.");
    expect(views()).toHaveLength(0);
  });

  it("does nothing under a dialog", async () => {
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.className = "modal-backdrop";
    toggleChat();
    expect(views()).toHaveLength(0);
    dialog.remove();
    await open();
    document.body.appendChild(dialog);
    toggleChat();
    expect(view().dispose).not.toHaveBeenCalled();
  });

  it("closes what covers the pane, and keeps an open Chat under it", async () => {
    await open();
    const closers = [mocks.closeDiff, mocks.hideFileViewer, mocks.closeKanban, mocks.closeFindBar];
    for (const close of closers) expect(close).toHaveBeenCalledTimes(1);
    expect(mocks.closeDiff).toHaveBeenCalledWith(false);
    for (const cover of [diffViewEl, fileViewerEl, kanbanViewEl]) {
      cover.hidden = false;
      cover.focus();
      toggleChat();
      expect(view().dispose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(view().el);
      cover.hidden = true;
    }
    for (const close of closers) expect(close).toHaveBeenCalledTimes(4);
  });
});

describe("boxes and focus", () => {
  it("blocks no input until the pane has a box", async () => {
    boxesOf();
    await open();
    expect(appState.chatPanes.size).toBe(0);
    expect(document.activeElement).toBe(keyboardCapture);
    sendTextCommit("a");
    expect(mocks.invokeSafe).toHaveBeenCalledTimes(1);
    boxesOf("p1");
    expect(appState.chatPanes).toEqual(new Set(["p1"]));
    expect(document.activeElement).toBe(view().el);
    sendTextCommit("b");
    expect(mocks.invokeSafe).toHaveBeenCalledTimes(1);
  });

  it("sends no text from a composition that the toggle ends", async () => {
    const end = (): void => sendTextCommit("ni");
    keyboardCapture.addEventListener("blur", end);
    await open();
    keyboardCapture.removeEventListener("blur", end);
    expect(document.activeElement).toBe(view().el);
    expect(mocks.invokeSafe).not.toHaveBeenCalled();
  });

  it("gives the focus to the terminal for a popup, and back", async () => {
    await open();
    boxesOf();
    expect(view().el.hidden).toBe(true);
    expect(appState.chatPanes.size).toBe(0);
    expect(document.activeElement).toBe(keyboardCapture);
    const count = reads().length;
    await settle(6000);
    expect(reads()).toHaveLength(count); // a hidden Chat does not poll
    boxesOf("p1");
    expect(document.activeElement).toBe(view().el);
    expect(view().dispose).not.toHaveBeenCalled();
  });

  it("takes the focus that a menu gives to the terminal", async () => {
    await open();
    keyboardCapture.focus();
    expect(document.activeElement).toBe(view().el);
  });

  it("focuses the Chat of the tab that the user switches to", async () => {
    await open();
    boxesOf("p2");
    publish({ focused: "p2" });
    expect(document.activeElement).toBe(keyboardCapture);
    publish({ focused: "p1" }); // the snapshot can come before the boxes
    expect(document.activeElement).toBe(keyboardCapture);
    boxesOf("p1");
    expect(document.activeElement).toBe(view().el);
  });

  it("moves the focus on when a pane with a Chat closes", async () => {
    boxesOf("p1", "p2");
    await open();
    publish({ focused: "p2" });
    await open();
    expect(document.activeElement).toBe(view(1).el);
    publish({ panes: ["p1"], agents: { p1: {} }, focused: "p1" });
    expect(view(1).dispose).toHaveBeenCalled();
    expect(document.activeElement).toBe(view(0).el);
    publish({ panes: ["p3"], agents: {}, focused: "p3" });
    expect(document.activeElement).toBe(keyboardCapture);
    expect(chatLayerEl.childElementCount).toBe(0);
  });

  it("takes no focus while the sidebar drawer is open", async () => {
    await open();
    mainEl.classList.add("sidebar-open");
    view().el.blur();
    boxesOf();
    boxesOf("p1");
    expect(document.activeElement).toBe(document.body);
    mainEl.classList.remove("sidebar-open");
    keyboardCapture.focus();
    expect(document.activeElement).toBe(view().el);
  });

  it("leaves a focused text field alone", async () => {
    const field = document.body.appendChild(document.createElement("input"));
    boxesOf("p1", "p2");
    await open();
    field.focus();
    boxesOf();
    boxesOf("p2", "p1");
    publish({ focused: "p2" });
    publish({ panes: ["p2"], agents: { p2: {} } });
    expect(document.activeElement).toBe(field);
  });

  it("does not take the focus from a selection on each snapshot", async () => {
    await open();
    const inner = view().el.appendChild(document.createElement("button"));
    inner.focus();
    publish();
    boxesOf("p1");
    expect(document.activeElement).toBe(inner);
  });

  it("focuses the pane whose Chat gets a press", async () => {
    boxesOf("p1", "p2");
    await open();
    view().el.dispatchEvent(new Event("pointerdown"));
    expect(mocks.api).not.toHaveBeenCalled();
    publish({ focused: "p2" });
    view().el.dispatchEvent(new Event("pointerdown"));
    expect(mocks.api).toHaveBeenCalledWith("pane.focus", { pane_id: "p1" });
  });
});

describe("terminal switch", () => {
  const tabs = (): HTMLElement[] => Array.from(chatLayerEl.querySelectorAll<HTMLElement>(".chat-corner button"));

  it("shows on each Claude terminal without Chat and opens Chat for its pane", async () => {
    publish({ panes: ["p1", "p2", "p3"], agents: { p1: {}, p2: {}, p3: { agent: "codex" } } });
    boxesOf("p1", "p2", "p3");
    expect(tabs().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Chat", "false"],
      ["Terminal", "true"],
      ["Chat", "false"],
      ["Terminal", "true"],
    ]);
    tabs()[2].click();
    await settle();
    expect(mocks.api).toHaveBeenCalledWith("pane.focus", { pane_id: "p2" });
    expect(appState.chatPanes.has("p2")).toBe(true);
    expect(tabs()).toHaveLength(2);
    view().callbacks.onTerminal();
    expect(tabs()).toHaveLength(4);
    publish({ agents: {} });
    expect(tabs()).toHaveLength(0);
    publish();
    boxesOf();
    expect(tabs()).toHaveLength(0);
  });
});

describe("message box", () => {
  const sends = (): unknown[] => mocks.invoke.mock.calls.filter(([cmd]) => cmd === "herdr_cli").map(([, args]) => args);
  const answer = (send: () => Promise<unknown>): void => {
    mocks.invoke.mockImplementation(async (cmd: string) => (cmd === "herdr_cli" ? send() : chunk([])));
  };

  it("sends once and empties the box", async () => {
    const done = deferred<null>();
    answer(() => done.promise);
    await open();
    view().callbacks.onSend("hello");
    view().callbacks.onSend("hello");
    expect(sends()).toEqual([{ op: { op: "send_claude", pane_id: "p1", text: "hello" } }]);
    expect(view().setSending).toHaveBeenLastCalledWith(true);
    expect(view().sent).not.toHaveBeenCalled();
    done.resolve(null);
    await settle();
    expect(view().setSending).toHaveBeenLastCalledWith(false);
    expect(view().sent.mock.calls).toEqual([["hello"]]);
    expect(view().setNote).not.toHaveBeenCalled();
  });

  it("repairs curly quotes around a file mention only", async () => {
    await open();
    view().callbacks.onSend('@"/a/My (1) [x].jpg” see “this” @“/b c.txt”');
    await settle();
    expect(sends()).toEqual([{ op: { op: "send_claude", pane_id: "p1", text: '@"/a/My (1) [x].jpg" see “this” @"/b c.txt"' } }]);
    expect(view().sent).toHaveBeenCalledWith('@"/a/My (1) [x].jpg” see “this” @“/b c.txt”');
  });

  it("keeps the text when the send fails", async () => {
    await open();
    for (const [code, note] of [
      ["prompt_has_draft", /unsent text/],
      ["prompt_not_sent", /still has text/],
      ["send_unknown", /can't tell/],
      ["constructor", /^Not sent\. Check the terminal/],
    ] as const) {
      answer(() => Promise.reject({ code, message: "x" }));
      view().callbacks.onSend("hello");
      await settle();
      expect(view().setNote).toHaveBeenLastCalledWith(expect.stringMatching(note));
    }
    expect(view().sent).not.toHaveBeenCalled();
  });

  it("keeps an unsent message until the pane closes", async () => {
    await open();
    view().draft.mockReturnValue("half");
    toggleChat();
    await open();
    expect(view(1).setDraft).toHaveBeenLastCalledWith("half");
    view(1).draft.mockReturnValue("half");
    publish({ focused: "p2", panes: ["p2"], agents: { p2: {} } });
    publish({ focused: "p1", panes: ["p1", "p2"], agents: { p1: {}, p2: {} } });
    await open();
    expect(view(2).setDraft).toHaveBeenLastCalledWith("");
  });

  it("handles a Chat that closes during the send", async () => {
    let done = deferred<null>();
    answer(() => done.promise);
    await open();
    view().draft.mockReturnValue("hello");
    view().callbacks.onSend("hello");
    toggleChat();
    await open();
    expect(view(1).setSending).toHaveBeenLastCalledWith(true);
    done.resolve(null);
    await settle();
    expect(view(1).sent).toHaveBeenCalledTimes(1);
    done = deferred<null>();
    answer(() => done.promise.then(() => Promise.reject({ code: "agent_blocked" })));
    await settle(5000); // Claude did not start a turn, so the next message does not wait
    view(1).callbacks.onSend("again");
    toggleChat();
    done.resolve(null);
    await settle();
    expect(mocks.showInfoNotice).toHaveBeenCalledWith(expect.stringMatching(/waits for your answer/));
  });

  it("adds dropped files to the message", async () => {
    expect(addFilesToChat("p1", ["/a"])).toBe(false);
    await open();
    expect(addFilesToChat("p1", ["/a/b-1.txt", "/a/red box.png"])).toBe(true);
    expect(view().addFiles).toHaveBeenCalledWith(["/a/b-1.txt", "/a/red box.png"]);
    view().addFiles.mockReturnValue(false);
    expect(addFilesToChat("p1", ["/a"])).toBe(false);
  });

  it("adds the files of the file dialog, also none", async () => {
    await open();
    mocks.invokeSafe.mockResolvedValueOnce(["/a/b.txt", "/a/c.txt"] as never);
    await view().callbacks.onPickFiles();
    expect(mocks.invokeSafe).toHaveBeenLastCalledWith("pick_files");
    expect(view().addFiles.mock.calls).toEqual([[["/a/b.txt", "/a/c.txt"]]]);
    mocks.invokeSafe.mockResolvedValueOnce([] as never);
    await view().callbacks.onPickFiles();
    expect(view().addFiles).toHaveBeenCalledTimes(1);
    view().addFiles.mockReturnValue(false);
    mocks.invokeSafe.mockResolvedValueOnce(["/a/b.txt"] as never);
    await view().callbacks.onPickFiles();
    expect(mocks.showInfoNotice).toHaveBeenCalledTimes(1);
  });

  it("shows the drop state in the Chat under the pointer only", async () => {
    boxesOf("p1", "p2");
    await open();
    publish({ focused: "p2" });
    await open();
    const drops = (): unknown[] => views().map((v) => v.setDrop.mock.lastCall?.[0]);
    showChatDrop(2, view(1).el);
    expect(drops()).toEqual([0, 2]);
    showChatDrop(2, view(0).el);
    expect(drops()).toEqual([2, 0]);
    showChatDrop(0, null);
    expect(drops()).toEqual([0, 0]);
  });

  it("saves a pasted image as raw bytes, and passes the error on", async () => {
    await open();
    const bytes = new ArrayBuffer(3);
    const image = { arrayBuffer: async () => bytes } as Blob;
    mocks.invoke.mockResolvedValueOnce("/c/pasted-1.png");
    expect(await view().callbacks.savePastedImage(image)).toBe("/c/pasted-1.png");
    expect(mocks.invoke).toHaveBeenLastCalledWith("chat_save_pasted_image", bytes);
    mocks.invoke.mockRejectedValueOnce({ code: "too_large" });
    await expect(view().callbacks.savePastedImage(image)).rejects.toEqual({ code: "too_large" });
    const calls = mocks.invoke.mock.calls.length;
    await expect(view().callbacks.savePastedImage({ size: 20 * 1024 * 1024 + 1 } as Blob)).rejects.toEqual({ code: "too_large" });
    expect(mocks.invoke.mock.calls.length).toBe(calls);
  });

  it("keeps an image in the draft when the Chat closes during the save", async () => {
    await open();
    view().draft.mockReturnValue("look");
    let done = (_: string): void => {};
    mocks.invoke.mockReturnValueOnce(new Promise<string>((resolve) => (done = resolve)));
    const saved = view().callbacks.savePastedImage({ arrayBuffer: async () => new ArrayBuffer(3) } as Blob);
    await settle();
    toggleChat();
    done("/c/red box.png");
    await saved;
    await open();
    expect(view(1).setDraft).toHaveBeenLastCalledWith('look @"/c/red box.png"');
  });

  it("shows a file in its folder, or tells that it is gone", async () => {
    await open();
    mocks.invoke.mockResolvedValueOnce(null);
    view().callbacks.onReveal("src/a.ts");
    await settle();
    expect(mocks.invoke).toHaveBeenLastCalledWith("chat_reveal_file", { root: "/p", path: "src/a.ts" });
    for (const suffix of ["#L10-20", ":12", ":12:3", "'s"]) {
      view().callbacks.onReveal(`src/a.ts${suffix}`);
      expect(mocks.invoke).toHaveBeenLastCalledWith("chat_reveal_file", { root: "/p", path: "src/a.ts" });
    }
    await settle();
    expect(mocks.showInfoNotice).not.toHaveBeenCalled();
    for (const [code, notice] of [
      ["not_found", "Can't find a.ts. It may have moved."],
      ["bad_path", "Can't show a.ts in its folder."],
    ]) {
      mocks.invoke.mockRejectedValueOnce({ code });
      view().callbacks.onReveal("src/a.ts");
      await settle();
      expect(mocks.showInfoNotice).toHaveBeenLastCalledWith(notice);
    }
  });
});

describe("queue", () => {
  const texts = (): string[] =>
    mocks.invoke.mock.calls
      .map(([, a]) => (a as { op?: { op: string; text: string } }).op)
      .flatMap((op) => (op?.op === "send_claude" ? [op.text] : []));
  const status = (value: string, seq = 2): void => publish({ agents: { p1: { status: value, seq } } });
  const shown = () => view(views().length - 1).setQueue.mock.lastCall?.[0] as QueueState;
  const waiting = (): string[] => shown().messages.map((m) => m.text);
  const type = async (...values: string[]): Promise<void> => {
    for (const value of values) {
      view(views().length - 1).callbacks.onSend(value);
      await settle(); // Enter can ask if Claude is ready
    }
  };
  let send: () => Promise<unknown>;
  /** The answer to `claude_ready`. `null`: no answer. */
  let ready: () => unknown;
  let stop: () => Promise<unknown>;
  let set: () => Promise<unknown>;
  let tail: object[];
  const failed = [{ offset: 5, entry: { type: "assistant", isApiErrorMessage: true, message: { content: [] } } }];
  beforeEach(() => {
    tail = [];
    send = async () => null;
    ready = () => "busy";
    mocks.claimPane.mockReset().mockReturnValue(mocks.release);
    stop = async () => ({ returned: false });
    set = async () => null;
    mocks.invoke.mockImplementation(async (cmd: string, args: { op?: { op: string } }) => {
      if (cmd !== "herdr_cli") return chunk([], { lines: tail });
      if (args.op?.op === "claude_ready") return ready();
      if (args.op?.op === "set_claude") return set();
      return args.op?.op === "stop_claude" ? stop() : send();
    });
    status("working");
  });

  it("holds the messages while Claude works, removes one, and sends the rest one by one", async () => {
    await open();
    view().draft.mockReturnValue("create circle");
    await type("create circle", "create square", "create triangle");
    expect(view().setDraft).toHaveBeenCalledWith(""); // out of the box
    await settle(10_000);
    expect(texts()).toEqual([]);
    view().callbacks.onUnqueue(shown().messages[1].id);
    expect(waiting()).toEqual(["create circle", "create triangle"]);
    status("idle");
    await settle(750);
    expect(texts()).toEqual([]);
    await settle(500);
    expect(texts()).toEqual(["create circle"]);
    expect(waiting()).toEqual(["create triangle"]);
    status("working");
    await settle(8000);
    expect(texts()).toHaveLength(1);
    status("done");
    await settle(1250);
    expect(texts()).toEqual(["create circle", "create triangle"]);
    expect(waiting()).toEqual([]);
  });

  it("stops after an API error, until Continue", async () => {
    await open();
    await type("one", "two");
    tail = failed;
    status("idle");
    await settle(5000);
    expect(texts()).toEqual([]);
    expect(shown().error).toMatch(/usage limit/);
    tail = [];
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle(6500);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("sends once, with no pause, when Send now comes during the error check", async () => {
    await open();
    await type("one", "two");
    const read = deferred<object>();
    const others = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation((cmd: string, args: unknown) => (cmd === "transcript_read" ? read.promise : others(cmd, args)));
    status("idle");
    await settle(1250);
    expect(texts()).toEqual([]); // the check waits for the read
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle();
    read.resolve(chunk([], { lines: failed }));
    await settle();
    expect(texts()).toEqual(["one"]);
    expect(shown().error).toBeNull();
  });

  it("holds a message that comes before Claude starts", async () => {
    status("idle");
    await open();
    await type("one");
    await settle();
    await type("two");
    await settle(2000);
    expect(texts()).toEqual(["one"]);
    expect(waiting()).toEqual(["two"]);
    status("working");
    status("idle");
    await settle(1250);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("sends with a closed Chat, and to a pane in another tab", async () => {
    await open();
    await type("one", "two");
    toggleChat();
    boxesOf("p2");
    status("idle");
    await settle(1250);
    expect(texts()).toEqual(["one"]);
    await settle(5250); // no turn started
    expect(texts()).toEqual(["one", "two"]);
    await settle(5250);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends nothing to a blocked, ended or suspended Claude", async () => {
    await open();
    await type("one");
    status("blocked");
    await type("two");
    expect(shown().status).toBe("blocked");
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle(5000);
    publish({ agents: {} });
    await settle(5000);
    suspend("p1");
    publish();
    await settle(5000);
    expect(shown().status).toBeNull();
    expect(texts()).toEqual([]);
    expect(waiting()).toEqual(["one", "two"]);
  });

  it("gives a message to Claude during the turn with Send now", async () => {
    await open();
    await type("one", "two");
    const done = deferred<null>();
    send = () => done.promise;
    const [, two] = shown().messages;
    view().callbacks.onSendNow(two.id);
    view().callbacks.onSendNow(shown().messages[0].id); // one send at a time
    expect(shown().sendingId).toBe(two.id);
    view().callbacks.onUnqueue(two.id);
    expect(waiting()).toEqual(["one", "two"]);
    done.resolve(null);
    await settle();
    expect(texts()).toEqual(["two"]);
    expect(waiting()).toEqual(["one"]);
    expect(view().setNote).toHaveBeenLastCalledWith("Queued. Claude reads it next.", "info");
    status("idle");
    expect(view().setNote).toHaveBeenLastCalledWith("");
  });

  it("stops after a failure, until Send now on the failed message", async () => {
    await open();
    await type("one", "two");
    send = () => Promise.reject({ code: "send_unknown" });
    status("idle");
    await settle(1250);
    expect(texts()).toEqual(["one"]);
    expect(shown().error).toMatch(/can't tell/);
    expect(waiting()).toEqual(["one", "two"]);
    expect(mocks.showInfoNotice).not.toHaveBeenCalled();
    await settle(20_000);
    expect(texts()).toHaveLength(1);
    send = async () => null;
    await type("three");
    await settle();
    await settle(20_000);
    expect(texts()).toEqual(["one"]); // Claude may have it
    expect(waiting()).toEqual(["one", "two", "three"]);
    view().callbacks.onSendNow(shown().messages[1].id);
    await settle(20_000);
    expect(texts()).toEqual(["one", "two"]);
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle(5250);
    expect(texts()).toEqual(["one", "two", "one", "three"]);
  });

  it("goes on after the X of the failed message, without a snapshot", async () => {
    await open();
    await type("one", "two");
    send = () => Promise.reject({ code: "send_unknown" });
    status("idle");
    await settle(1250);
    send = async () => null;
    view().callbacks.onUnqueue(shown().messages[0].id);
    await settle(250);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("gives nothing to a new Claude in the pane", async () => {
    await open();
    await type("one");
    publish({ agents: {} });
    expect(shown().error).toBe("Claude changed. Press Send now to continue.");
    status("idle", 3);
    await settle(20_000);
    expect(texts()).toEqual([]);
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle();
    expect(texts()).toEqual(["one"]);
  });

  it("checks the session before a send, also with a closed Chat", async () => {
    await open();
    await type("one");
    toggleChat();
    mocks.listAgents.mockResolvedValue([session("p1", "s-new")]);
    status("idle");
    await settle(20_000);
    expect(texts()).toEqual([]);
    expect(mocks.showInfoNotice.mock.calls).toEqual([[expect.stringMatching(/Claude changed/)]]);
    await open();
    expect(waiting()).toEqual(["one"]);
  });

  it("goes on when the session is unknown for a moment, or comes late", async () => {
    mocks.listAgents.mockResolvedValue([{ ...session("p1"), agent_session: undefined }]);
    await open();
    await type("one", "two");
    status("idle", 3);
    await settle(1250);
    expect(texts()).toEqual(["one"]);
    mocks.listAgents.mockResolvedValue([session("p1")]);
    status("working", 4);
    await settle();
    status("idle", 5);
    await settle(1250);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("waits while the session check fails, and then tries again", async () => {
    await open();
    await type("one");
    mocks.listAgents.mockRejectedValue(new Error("no cli"));
    status("idle");
    await settle(5000);
    expect(texts()).toEqual([]);
    expect(shown().error).toBeNull();
    mocks.listAgents.mockResolvedValue([session("p1")]);
    await settle(2000);
    expect(texts()).toEqual(["one"]);
  });

  it("gives nothing to a Claude without a session id after Claude was away", async () => {
    await open();
    await type("one");
    publish({ panes: [], agents: {} });
    publish({ agents: {} });
    mocks.listAgents.mockResolvedValue([{ ...session("p1"), agent_session: undefined }]);
    status("idle", 3);
    await settle(20_000);
    expect(texts()).toEqual([]);
    await open(); // the empty snapshot closed the Chat
    expect(shown().error).toMatch(/Claude changed/);
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle();
    expect(texts()).toEqual(["one"]);
  });

  it("goes on after an empty snapshot when the same session shows again", async () => {
    await open();
    await type("one");
    publish({ panes: [], agents: {} });
    status("idle", 3);
    await settle(1250);
    expect(texts()).toEqual(["one"]);
  });

  it("goes on after a suspend and a resume of the same session", async () => {
    await open();
    await type("one");
    suspend("p1");
    appState.settings.suspendedAgents.p1.sessionId = "s-p1";
    publish({ agents: {} });
    await settle(5000);
    appState.settings.suspendedAgents = {};
    publish({ agents: {} }); // the record can go before the agent shows
    status("idle", 3);
    await settle(1250);
    expect(texts()).toEqual(["one"]);
  });

  it("keeps the queue and the drafts over an empty snapshot", async () => {
    await open();
    await type("one");
    view().draft.mockReturnValue("half");
    toggleChat();
    publish({ panes: [], agents: {}, focused: null });
    await settle(5000);
    publish({ panes: ["p1"], agents: { p1: { status: "working", seq: 3 } }, focused: "p1" });
    await open();
    expect(waiting()).toEqual(["one"]);
    expect(shown().error).toBeNull();
    expect(view(1).setDraft).toHaveBeenCalledWith("half");
  });

  it("tells about a failure of a closed Chat, but not of a closed pane", async () => {
    await open();
    await type("one");
    toggleChat();
    send = () => Promise.reject({ code: "prompt_has_draft" });
    status("idle");
    await settle(1250);
    expect(mocks.showInfoNotice).toHaveBeenCalledWith(expect.stringMatching(/stopped.*unsent text/));
    mocks.showInfoNotice.mockClear();
    await open();
    const done = deferred<null>();
    send = () => done.promise.then(() => Promise.reject({ code: "x" }));
    view(1).callbacks.onSendNow(shown().messages[0].id);
    publish({ panes: ["p2"], agents: { p2: {} }, focused: "p2" });
    done.resolve(null);
    await settle();
    expect(mocks.showInfoNotice).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a message that is too long in the box", async () => {
    await open();
    await type("x".repeat(15_001));
    expect(view().setNote).toHaveBeenLastCalledWith(expect.stringMatching(/longer than 15,000/));
    expect(waiting()).toEqual([]);
  });

  const working = async (answer: unknown): Promise<void> => {
    ready = () => answer;
    await settle(1000);
  };

  it("sends one message for each turn while herdr always says working", async () => {
    await open();
    await type("one", "two", "three");
    await settle(5000);
    expect(texts()).toEqual([]);
    ready = () => "ready";
    await settle(20_000); // Claude never shows a turn: 5 seconds between two
    const calls = mocks.invoke.mock.calls.length;
    expect([texts(), calls > 0]).toEqual([["one", "two", "three"], true]);
  });

  it("waits for the end of the turn that a message starts", async () => {
    await open();
    await type("one", "two");
    ready = () => "ready";
    send = async () => {
      ready = () => "busy";
      return null;
    };
    await settle(3500);
    expect(texts()).toEqual(["one"]);
    await settle(60_000);
    expect(texts()).toEqual(["one"]);
    expect(view().setNote).not.toHaveBeenCalledWith("Queued. Claude reads it next.", "info");
    ready = () => "ready";
    await settle(3500);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("does not take no answer for a start", async () => {
    await open();
    await type("one", "two");
    ready = () => "ready";
    send = async () => {
      ready = () => null;
      return null;
    };
    await settle(3500);
    expect(texts()).toEqual(["one"]);
    await working(null);
    await working("ready");
    expect(texts()).toEqual(["one"]); // under 5 seconds
    await settle(5000);
    expect(texts()).toEqual(["one", "two"]);
  });

  it("sends nothing when a turn starts during the session check", async () => {
    await open();
    await type("one");
    const list = deferred<unknown>();
    mocks.listAgents.mockReturnValue(list.promise);
    ready = () => "ready";
    await settle(3500);
    ready = () => "busy";
    list.resolve([session("p1")]);
    await settle(10_000);
    expect(texts()).toEqual([]);
    ready = () => Promise.reject({ code: "herdr_cli_output" });
    await settle(10_000);
    expect(texts()).toEqual([]);
    ready = () => "ready";
    await settle(3500);
    expect(texts()).toEqual(["one"]);
  });

  it("asks once on Enter during working, and then sends or queues", async () => {
    await open();
    ready = () => "ready";
    await type("one");
    expect([texts(), waiting()]).toEqual([["one"], []]);
    expect(view().setLocked.mock.calls.slice(-2)).toEqual([[true], [false]]);
    await type("two"); // Claude did not start yet
    expect([texts(), waiting()]).toEqual([["one"], ["two"]]);
    view().callbacks.onUnqueue(shown().messages[0].id);
    await settle(6000);
    const late = deferred<string>();
    ready = () => late.promise;
    view().callbacks.onSend("three");
    view().callbacks.onSend("three"); // the text is still in the box
    await settle(1400);
    expect([texts(), waiting()]).toEqual([["one"], []]);
    await settle(100);
    late.resolve("ready");
    expect(waiting()).toEqual(["three"]);
    status("idle");
    await settle(1250);
    expect(texts()).toEqual(["one", "three"]);
    status("blocked");
    await type("four");
    expect(waiting()).toEqual(["four"]);
  });

  it("keeps the text when Claude leaves during the question of Enter", async () => {
    await open();
    const late = deferred<string>();
    ready = () => late.promise;
    view().draft.mockReturnValue("one");
    view().setDraft.mockClear();
    view().callbacks.onSend("one");
    publish({ agents: {} });
    late.resolve("ready");
    await settle(2000);
    expect([texts(), waiting(), view().setDraft.mock.calls]).toEqual([[], [], []]);
  });

  it.each(["ready", "idle"])("ends the note about Claude's own queue when Claude is %s", async (end) => {
    await open();
    await type("one");
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle(1000);
    expect(view().setNote).toHaveBeenLastCalledWith("Queued. Claude reads it next.", "info");
    if (end === "idle") status("idle");
    else ready = () => "ready";
    await settle(6000);
    expect(view().setNote).toHaveBeenLastCalledWith("");
  });

  it("asks while the Chat is visible, and not for a closed one without a queue", async () => {
    const asks = (): number => mocks.invoke.mock.calls.filter(([, a]) => (a as { op?: { op: string } }).op?.op === "claude_ready").length;
    ready = () => "ready";
    await open();
    await settle(4500);
    expect(shown().ready).toBe(true);
    toggleChat();
    const before = asks();
    await settle(20_000);
    expect(asks()).toBe(before);
  });

  it("edits a message in its place, and sends nothing before the end", async () => {
    await open();
    await type("one", "two");
    view().callbacks.onEdit(shown().messages[0].id);
    expect([view().startEdit.mock.lastCall, shown().editingId]).toEqual([["one"], shown().messages[0].id]);
    status("idle");
    await settle(20_000);
    expect(texts()).toEqual([]);
    view().callbacks.onSendNow(shown().messages[1].id);
    view().callbacks.onEndEdit("x".repeat(15_001));
    expect([texts(), view().endEdit.mock.calls.length]).toEqual([[], 0]);
    view().callbacks.onEndEdit("ONE");
    expect(waiting()).toEqual(["ONE", "two"]);
    await settle(6500);
    expect(texts()).toEqual(["ONE", "two"]);
  });

  it("ends the edit with the X and with the Chat", async () => {
    await open();
    await type("one", "two", "three");
    view().callbacks.onEdit(shown().messages[0].id);
    view().callbacks.onUnqueue(shown().messages[0].id);
    expect([view().endEdit.mock.calls.length, waiting(), shown().editingId]).toEqual([1, ["two", "three"], null]);
    view().callbacks.onEdit(shown().messages[0].id);
    toggleChat();
    status("idle");
    await settle(1250);
    expect(texts()).toEqual(["two"]);
  });

  describe("model and effort", () => {
    beforeEach(() => status("idle"));
    const sets = (): unknown[] =>
      mocks.invoke.mock.calls.map(([, a]) => (a as { op?: { op: string } }).op).filter((op) => op?.op === "set_claude");
    const label = (): { use: unknown; blocked: string | null; changing: boolean } => view().setModel.mock.lastCall?.[0];
    const reply = (offset: number, model: string, effort: string) => ({ offset, entry: { type: "assistant", effort, message: { model, content: [] } } });

    it("shows what the last reply used, and forgets it with the session", async () => {
      mocks.invoke.mockResolvedValueOnce({ ...chunk([0]), lines: [reply(0, "claude-opus-5-6", "high")] });
      await open();
      expect(label()).toEqual({ use: { model: "Opus 5.6", effort: "high" }, blocked: null, changing: false });
      mocks.listAgents.mockImplementation(async () => [session("p1", "s-new")]);
      publish({ agents: { p1: { seq: 9 }, p2: {} } });
      await settle();
      expect(label().use).toEqual({ model: "", effort: null });
    });

    it("shows a picked effort also when the model is not known", async () => {
      await open();
      expect(label().use).toEqual({ model: "", effort: null });
      view().callbacks.onEffort("high");
      await settle();
      expect(label().use).toEqual({ model: "", effort: "high" });
    });

    it("changes once, and holds the messages until the answer", async () => {
      await open();
      const answer = deferred<unknown>();
      set = () => answer.promise;
      view().callbacks.onModel("claude-sonnet-5-6");
      view().callbacks.onEffort("max");
      expect(sets()).toEqual([{ op: "set_claude", pane_id: "p1", setting: "model", value: "claude-sonnet-5-6" }]);
      expect(label().changing).toBe(true);
      status("blocked"); // "Switch model?", and Rust answers it
      expect(view().setFooter.mock.lastCall?.[0]).toBe("normal");
      status("idle");
      await type("one");
      await settle(5000);
      expect(texts()).toEqual([]);
      answer.resolve(null);
      await settle(5000);
      expect([texts(), label().changing]).toEqual([["one"], false]);
      expect(mocks.release).toHaveBeenCalled();
    });

    it("types nothing into a busy, blocked or missing Claude", async () => {
      await open();
      for (const [value, reason] of [["working", "Wait until Claude finishes."], ["blocked", "Answer Claude first."]] as const) {
        status(value);
        expect(label().blocked).toBe(reason);
        view().callbacks.onEffort("low");
        expect(view().setNote).toHaveBeenLastCalledWith(`Not changed. ${reason}`, undefined);
      }
      publish({ agents: { p2: {} } });
      view().callbacks.onEffort("low");
      expect(sets()).toEqual([]);
    });

    it("shows no permission card for its own question, and keeps a choice of the terminal", async () => {
      await open();
      status("blocked");
      status("idle");
      view().setFooter.mockClear();
      view().callbacks.onModel("claude-sonnet-5-6");
      status("blocked");
      await settle(500); // the answer is here, and the status is old
      expect(view().setFooter.mock.calls.map(([footer]) => footer)).not.toContain("blocked");
      expect(label().changing).toBe(true);
      status("idle", 3);
      await settle(200);
      expect(label()).toMatchObject({ use: { model: "Sonnet 5.6", effort: null }, changing: false });
      view().callbacks.onModel("claude-opus-5-6");
      status("blocked", 4);
      view().callbacks.onTerminal();
      status("idle", 5);
      await settle(3000);
      expect(appState.chatPanes.has("p1")).toBe(false);
    });

    it("shows the new effort at once, also with old messages on the screen", async () => {
      mocks.invoke.mockResolvedValueOnce({ ...chunk([0]), lines: [reply(0, "claude-opus-5-6", "high")] });
      await open();
      mocks.invoke.mockClear();
      view().callbacks.onEffort("max");
      await settle();
      expect(label().use).toEqual({ model: "Opus 5.6", effort: "max" });
    });

    it("says why a change failed", async () => {
      await open();
      for (const [code, text] of [["prompt_has_draft", "unsent text"], ["setting_refused", "did not take"], ["setting_unknown", "can't tell"], ["x", "can't tell"]]) {
        set = () => Promise.reject({ code });
        view().callbacks.onEffort("low");
        await settle();
        expect(view().setNote.mock.lastCall?.[0]).toContain(text);
        expect(label().changing).toBe(false);
      }
    });

    it("waits for another action in the pane", async () => {
      await open();
      mocks.claimPane.mockReturnValueOnce(null);
      view().callbacks.onEffort("low");
      expect(sets()).toEqual([]);
      expect(view().setNote.mock.lastCall?.[0]).toContain("another action");
    });
  });

  describe("stop", () => {
    const stops = (): unknown[] =>
      mocks.invoke.mock.calls.map(([, a]) => (a as { op?: { op: string } }).op).filter((op) => op?.op === "stop_claude");

    it("stops a turn once, and holds the queue until Continue", async () => {
      await open();
      await type("one", "two");
      const answer = deferred<unknown>();
      stop = () => answer.promise;
      view().callbacks.onStop();
      view().callbacks.onStop();
      expect([stops(), shown().stopping]).toEqual([[{ op: "stop_claude", pane_id: "p1", text: null }], true]);
      status("idle"); // before the answer
      await settle(5000);
      view().callbacks.onSendNow(shown().messages[0].id);
      expect(texts()).toEqual([]);
      answer.resolve({ returned: false });
      await settle(20_000);
      expect([texts(), shown().stopping]).toEqual([[], false]);
      expect(shown().error).toBe("You stopped Claude. Press Continue to send the next message.");
      view().callbacks.onSendNow(shown().messages[0].id);
      await settle(6500);
      expect(texts()).toEqual(["one", "two"]);
    });

    it("sends no key to an idle, blocked or missing Claude, or during a send", async () => {
      status("idle");
      await open();
      view().callbacks.onStop();
      status("blocked");
      view().callbacks.onStop();
      publish({ agents: {} });
      view().callbacks.onStop();
      status("idle", 3);
      const done = deferred<null>();
      send = () => done.promise;
      await type("one");
      status("working");
      view().callbacks.onStop();
      expect(stops()).toEqual([]);
      done.resolve(null);
      await settle();
    });

    it("gives a message without an answer back", async () => {
      status("idle");
      await open();
      await type("one");
      stop = async () => ({ returned: true });
      view().callbacks.onStop(); // the snapshot is still idle
      await settle();
      expect(stops()).toEqual([{ op: "stop_claude", pane_id: "p1", text: "one" }]);
      expect(view().setDraft).toHaveBeenLastCalledWith("one");
      view().draft.mockReturnValue("new text");
      await type("two");
      status("working");
      view().callbacks.onStop();
      expect(stops()[1]).toMatchObject({ text: null }); // the box has no place
    });

    it("loses nothing when the box gets a text during the stop", async () => {
      status("idle");
      await open();
      await type("one");
      status("working");
      const answer = deferred<unknown>();
      stop = () => answer.promise;
      view().callbacks.onStop();
      view().draft.mockReturnValue("typed");
      answer.resolve({ returned: true });
      await settle();
      expect([waiting(), shown().error]).toEqual([["one"], expect.stringMatching(/You stopped/)]);
    });

    it("holds the pane for the stop, and sends no key when another action has it", async () => {
      await open();
      mocks.release.mockClear();
      mocks.claimPane.mockReturnValue(null);
      view().callbacks.onStop();
      await settle();
      expect([stops(), view().setNote.mock.lastCall]).toEqual([[], [expect.stringMatching(/another action/), "info"]]);
      mocks.claimPane.mockReturnValue(mocks.release);
      const answer = deferred<null>();
      stop = () => answer.promise.then(() => Promise.reject({ code: "stop_unknown" }));
      view().callbacks.onStop();
      await settle();
      expect([stops().length, mocks.release.mock.calls.length]).toEqual([1, 0]);
      answer.resolve(null);
      await settle();
      expect(mocks.release).toHaveBeenCalledTimes(1);
    });

    it("goes on after a stop while only a background agent runs", async () => {
      await open();
      await type("one", "two");
      ready = () => "free";
      view().callbacks.onStop();
      await settle(2000);
      expect([texts(), shown().ready]).toEqual([[], true]);
      view().callbacks.onSendNow(shown().messages[0].id);
      await settle(1000);
      expect(texts()).toEqual(["one"]);
      expect(view().setNote).not.toHaveBeenCalledWith("Queued. Claude reads it next.", "info");
    });

    it("tells about a failure, and pauses only after a key", async () => {
      await open();
      await type("one");
      const fail = async (code: string): Promise<void> => {
        stop = () => Promise.reject({ code });
        view().callbacks.onStop();
        await settle();
      };
      view().setNote.mockClear();
      await fail("not_working");
      expect([view().setNote.mock.calls, shown().error]).toEqual([[], null]);
      await fail("herdr_cli_output");
      expect([view().setNote.mock.lastCall, shown().error]).toEqual([[expect.stringMatching(/did not stop it/)], null]);
      await fail("stop_unknown");
      expect([view().setNote.mock.lastCall, shown().error]).toEqual([["Claude did not stop. Check the terminal."], expect.stringMatching(/You stopped/)]);
    });
  });
});

describe("turn state", () => {
  const lines = [
    user(0),
    { offset: 10, entry: { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "rm -r build" } }] } } },
  ];
  const READING = "Claude is waiting for your answer";
  const CANT = "Chat can't see the request. Check the terminal.";
  const title = (): unknown => (view().setFooter.mock.lastCall?.[1] as { title: string } | undefined)?.title ?? READING;
  const facts = (): unknown => view().setFacts.mock.lastCall?.[0];
  const status = (value: string): void => publish({ agents: { p1: { status: value } } });

  it("draws again and shows the request when Claude goes from working to blocked", async () => {
    status("working");
    mocks.invoke.mockResolvedValueOnce(chunk([0]));
    await open();
    mocks.invoke.mockResolvedValueOnce(chunk([], { lines: lines.slice(1), end: 11 }));
    status("blocked");
    expect(view().setFooter.mock.lastCall?.[0]).toBe("blocked");
    expect(title()).toBe(READING);
    await settle(); // no wait for the poll
    expect(view().setItems.mock.lastCall?.[0][1]).toMatchObject({ kind: "tool", state: "waiting" });
    expect(title()).toBe("Claude wants to run this command");
    expect(facts()).toBeNull();
    status("working");
    expect(view().setItems.mock.lastCall?.[0][1]).toMatchObject({ state: "running" });
  });

  describe("the options of Claude", () => {
    const rule = "╌".repeat(20);
    const menu = (command: string) => ({
      dialog: ` Bash command\n${rule}\n │ ${command}\n${rule}\n\n Do you want to proceed?\n   1. Yes\n   2. No`,
      options: [{ number: 1, text: "Yes", checked: null }, { number: 2, text: "No", checked: null }],
      submit: null,
    });
    const answer = () => view().setFooter.mock.lastCall?.[2] as { dialog: string; options: { label: string }[] } | null;
    const busy = () => view().setFooter.mock.lastCall?.[3];
    const sent = () => mocks.invoke.mock.calls.map(([, a]) => (a as { op?: { op: string } }).op).filter((op) => op?.op === "answer_claude");
    let shown: object | null;
    let reply: () => Promise<unknown>;
    beforeEach(async () => {
      shown = menu("rm -r build");
      reply = async () => null;
      mocks.invoke.mockImplementation(async (name: string, args: { op?: { op: string } }) => {
        if (name === "transcript_read") return chunk([], { lines, end: 11 });
        return args.op?.op === "claude_menu" ? shown : args.op?.op === "answer_claude" ? reply() : null;
      });
      status("working");
      await open();
      status("blocked");
      await settle();
    });
    const choose = (n: number) => view().callbacks.onAnswer(answer() as never, n);

    it("shows them, and sends the choice with the text that the user saw", async () => {
      expect(answer()?.options.map((o) => o.label)).toEqual(["Yes", "No"]);
      const wait = deferred<null>();
      reply = () => wait.promise;
      choose(2);
      choose(1); // a second choice before the answer
      expect(busy()).toBe(true);
      expect(sent()).toEqual([{ op: "answer_claude", pane_id: "p1", dialog: menu("rm -r build").dialog, number: 2 }]);
      shown = null;
      wait.resolve(null);
      await settle();
      expect([answer(), busy()]).toEqual([null, false]);
    });

    it("shows the command of the screen when it is another one than in the transcript", async () => {
      shown = menu("rm -r src");
      await settle(1500);
      expect(answer()?.dialog).toBe(menu("rm -r src").dialog);
      expect(title()).toBe("Claude asks this in the terminal");
      expect(JSON.stringify(view().setFooter.mock.lastCall?.[1])).toContain("rm -r src");
      expect(JSON.stringify(view().setFooter.mock.lastCall?.[1])).not.toContain("rm -r build");
    });

    it("says when no key went", async () => {
      reply = () => Promise.reject({ code: "menu_changed" });
      choose(1);
      await settle();
      expect(view().setNote.mock.calls.flat()).toContain("Not sent. Claude shows another question now.");
    });

    it("dismisses the question, and then holds the queue", async () => {
      view().callbacks.onSend("next");
      await settle();
      choose(0);
      await settle(1500);
      expect(sent()).toEqual([{ op: "answer_claude", pane_id: "p1", dialog: menu("rm -r build").dialog, number: 0 }]);
      expect((view().setQueue.mock.lastCall?.[0] as { error: string }).error).toMatch(/You stopped Claude/);
    });

    it("sends the waiting message when a failed Dismiss ends after Claude", async () => {
      view().callbacks.onSend("next");
      await settle();
      let fail: (err: unknown) => void = () => {};
      reply = () => new Promise((_, reject) => (fail = reject));
      choose(0);
      await settle();
      expect(sent()).toHaveLength(1);
      status("idle");
      await settle(5000);
      fail({ code: "menu_changed" });
      await settle(5000);
      expect(mocks.invoke.mock.calls.map(([, a]) => (a as { op?: { op: string } }).op?.op)).toContain("send_claude");
    });

    it.each([
      ["menu_changed", null],
      ["answer_unknown", expect.stringMatching(/You stopped Claude/)],
    ])("holds the queue after a Dismiss fails with %s only if the key can have gone", async (code, error) => {
      view().callbacks.onSend("next");
      await settle();
      reply = () => Promise.reject({ code });
      choose(0);
      await settle(1500);
      expect((view().setQueue.mock.lastCall?.[0] as { error: string | null }).error).toEqual(error);
    });
  });

  it("does not name a call from old lines, also when a read was already on its way", async () => {
    status("working");
    mocks.invoke.mockResolvedValueOnce(chunk([], { lines, end: 11 }));
    await open();
    const old = deferred<object>();
    mocks.invoke.mockReturnValueOnce(old.promise);
    await settle(1500);
    const fresh = deferred<object>();
    mocks.invoke.mockReturnValueOnce(fresh.promise);
    status("blocked");
    expect(title()).toBe(READING);
    old.resolve(chunk([], { end: 11 }));
    await settle();
    expect(title()).toBe(READING);
    const done = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } };
    fresh.resolve(chunk([], { lines: [{ offset: 20, entry: done }], end: 21 }));
    await settle();
    expect(title()).toBe(CANT);
  });

  it("says that it cannot see the request after 3 seconds without a good read", async () => {
    status("working");
    await open();
    mocks.invoke.mockRejectedValue({ code: "io_error" });
    status("blocked");
    await settle(2900);
    expect(title()).toBe(READING);
    await settle(100);
    expect(title()).toBe(CANT);
    mocks.invoke.mockResolvedValue(chunk([], { lines, end: 11 }));
    await settle(1500);
    expect(title()).toBe("Claude wants to run this command");
    status("working");
    mocks.invoke.mockReturnValue(new Promise(() => {}));
    status("blocked");
    expect(title()).toBe(READING);
    await settle(3000);
    expect(title()).toBe(CANT);
    status("working");
    status("blocked");
    toggleChat();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reads when Claude stops, and shows no facts before that", async () => {
    status("working");
    mocks.invoke.mockResolvedValueOnce(chunk([], { lines, end: 11 }));
    await open();
    const last = deferred<object>();
    mocks.invoke.mockReturnValueOnce(last.promise);
    status("done");
    expect(facts()).toBeNull();
    const failed = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "Exit code 1", is_error: true }] } };
    last.resolve(chunk([], { lines: [{ offset: 20, entry: failed }], end: 21 }));
    await settle();
    expect(facts()).toMatchObject({ failures: 1, atLeast: false });
    status("idle"); // the user saw it: the same facts, and no flash
    expect(view().setFacts.mock.calls.slice(-2).every(([f]) => f !== null)).toBe(true);
  });
});

describe("header and footer", () => {
  const footer = (): unknown => view().setFooter.mock.lastCall?.[0];

  it("shows the task, the status and the age", async () => {
    publish({ agents: { p1: { status: "working" } } });
    await open();
    expect(view().setHeader).toHaveBeenLastCalledWith("working", "Fix the build", "3m");
  });

  it("shows the name that the user gave the tab, when the pane is alone in it", async () => {
    await open();
    const name = (panes: string[], custom_label: boolean): unknown => {
      const snapshot = { ...appState.snapshot!, panes: panes.map((pane_id) => ({ pane_id, tab_id: "t" })), tabs: [{ tab_id: "t", label: "My tab", custom_label }] };
      appState.snapshot = snapshot as never;
      publishSnapshot(snapshot as never);
      return view().setHeader.mock.lastCall?.[1];
    };
    expect(name(["p1"], true)).toBe("My tab");
    expect(name(["p1"], false)).toBe("Fix the build");
    expect(name(["p1", "p2"], true)).toBe("Fix the build");
  });

  it("follows the state of the pane", async () => {
    await open();
    expect(footer()).toBe("normal");
    publish({ agents: { p1: { status: "blocked" } } });
    expect(footer()).toBe("blocked");
    publish({ agents: {} });
    expect(footer()).toBe("ended");
    view().callbacks.onTerminal();
    expect(view().dispose).toHaveBeenCalled();
    expect(document.activeElement).toBe(keyboardCapture);
  });

  it("opens a suspended pane from its record", async () => {
    suspend("p1");
    publish({ agents: {} });
    await open();
    expect(footer()).toBe("suspended");
    expect(view().setHeader).toHaveBeenLastCalledWith("idle", "Old work", "");
    expect(mocks.listAgents).not.toHaveBeenCalled();
    expect(reads()[0]).toMatchObject({ sessionId: "s-old" });
    view().callbacks.onResume();
    expect(mocks.requestResume).toHaveBeenCalledWith("p1");
  });

  it("sets the text size from the terminal zoom", () => {
    appState.settings.fontSize = 21;
    applyChatZoom();
    expect(chatLayerEl.style.getPropertyValue("--chat-zoom")).toBe("1.5");
    appState.settings.fontSize = 14;
  });
});

describe("git card", () => {
  const shown = (): { kind: string; key: string } | null => view().setGit.mock.lastCall?.[0] ?? null;
  const lines = [
    { offset: 0, entry: { type: "user", message: { role: "user", content: "push" } } },
    { offset: 1, entry: { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "git push" } }] } } },
    {
      offset: 2,
      entry: { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "Exit code 1\n ! [rejected] a -> a (fetch first)" }] } },
    },
  ];

  it("keeps a failed push after the next message, until the user closes it", async () => {
    mocks.invoke.mockResolvedValueOnce({ ...chunk([0]), end: 3, lines });
    await open();
    expect(shown()?.kind).toBe("bad");
    mocks.invoke.mockResolvedValueOnce(chunk([3]));
    await settle(1500);
    expect(shown()?.kind).toBe("bad");
    view().callbacks.onCloseGit(shown()!.key);
    expect(shown()).toBeNull();
  });

  it("asks Claude through the queue, and closes the card", async () => {
    mocks.invoke.mockResolvedValueOnce({ ...chunk([0]), end: 3, lines });
    await open();
    view().callbacks.onFixGit(shown()!.key, "Fix it");
    expect(shown()).toBeNull();
    const queues = view().setQueue.mock.calls.map(([q]) => (q as QueueState).messages.map((m) => m.text));
    expect(queues).toContainEqual(["Fix it"]);
  });
});

describe("live line", () => {
  const shown = (): { kind: string; text: string; total: string } | null => view().setLive.mock.lastCall?.[0] ?? null;
  const still = (): unknown => view().setLive.mock.lastCall?.[1];
  const status = (value: string): void => publish({ agents: { p1: { status: value, seq: 2 } } });
  const stamp = (): string => new Date(Date.now()).toISOString();
  const working = (): object => ({
    ...chunk([0]),
    lines: [
      { offset: 0, entry: { type: "user", timestamp: stamp(), message: { role: "user", content: "go" } } },
      { offset: 1, entry: { type: "assistant", timestamp: stamp(), message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "npm test" } }] } } },
    ],
  });
  const calls = (): number => view().setLive.mock.calls.length;
  const start = async (): Promise<void> => {
    status("working");
    mocks.invoke.mockResolvedValueOnce(working());
    await open();
  };
  afterEach(() => {
    appState.lastConnectionStatus = "connected";
  });

  it("counts each second while the step runs", async () => {
    await start();
    expect(shown()).toMatchObject({ kind: "tool", text: "Running npm test · 0:00", total: "0:00" });
    mocks.invoke.mockImplementation(async () => chunk([], { end: 1 }));
    await settle(1000);
    expect(shown()).toMatchObject({ text: "Running npm test · 0:01", total: "0:01" });
    await settle(1000);
    expect(shown()?.text).toBe("Running npm test · 0:02");
  });

  it("has no running timer in a hidden pane or a hidden window", async () => {
    await start();
    await settle(); // jsdom starts a 0 ms timer on each focus call
    const timers = vi.getTimerCount();
    boxesOf();
    await settle();
    expect(vi.getTimerCount()).toBe(timers - 1); // the live timer
    let count = calls();
    await settle(6000);
    expect(calls()).toBe(count);
    boxesOf("p1");
    await settle();
    setHidden(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(still()).toBe(true);
    count = calls();
    await settle(6000);
    expect(calls()).toBe(count);
    setHidden(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(still()).toBe(false);
    await settle(1000);
    expect(calls()).toBeGreaterThan(count + 1);
  });

  it("shows no step from old lines after a hidden time", async () => {
    await start();
    boxesOf();
    const slow = deferred<object>();
    mocks.invoke.mockReturnValueOnce(slow.promise);
    boxesOf("p1");
    expect(shown()).toMatchObject({ kind: "working", text: "" });
    slow.resolve(chunk([], { end: 1 }));
    await settle();
    expect(shown()?.kind).toBe("tool");
  });

  it("goes from working to waiting to working to finished", async () => {
    await start();
    status("blocked");
    expect(shown()?.kind).toBe("waits");
    status("working");
    await settle();
    status("done");
    await settle();
    expect(shown()).toBeNull(); // the call has no result, so nothing says that it finished
    mocks.invoke.mockResolvedValueOnce(chunk([2], { lines: [{ offset: 2, entry: { type: "assistant", timestamp: stamp(), message: { content: "done" } } }] }));
    await settle(1500);
    expect(shown()?.kind).toBe("finished");
  });

  it("keeps the line while it reads after the turn and after a return", async () => {
    await start();
    const end = deferred<object>();
    mocks.invoke.mockReturnValueOnce(end.promise);
    status("done");
    expect(shown()?.kind).toBe("reading");
    end.resolve(chunk([2], { lines: [{ offset: 2, entry: { type: "user", timestamp: stamp(), message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } } }] }));
    await settle();
    expect(shown()?.kind).toBe("finished");
    boxesOf();
    const again = deferred<object>();
    mocks.invoke.mockReturnValueOnce(again.promise);
    view().setLive.mockClear();
    boxesOf("p1");
    again.resolve(chunk([], { end: 2 }));
    await settle();
    expect(view().setLive.mock.calls.map(([line]) => line?.kind)).not.toContain(undefined);
    expect(shown()?.kind).toBe("finished");
  });

  it("does not stay on Working when the connection to herdr is lost", async () => {
    await start();
    appState.lastConnectionStatus = "disconnected";
    await settle(3000);
    expect(shown()?.kind).toBe("lost");
    expect(vi.getTimerCount()).toBe(1); // only the poll
  });
});

describe("the close button", () => {
  it.each([[true, 1], [false, 0]])("closes the Chat only when Claude exits: %s", async (exits, closed) => {
    publish({ panes: ["p1"], agents: { p1: {} } });
    boxesOf("p1");
    await open();
    // The exit does not end: a question on exit holds it.
    mocks.requestExitClaude.mockImplementation((_: string, onStart: () => void) => {
      if (exits) onStart();
      return new Promise(() => {});
    });
    view().callbacks.onClose();
    await settle();
    expect(mocks.requestExitClaude).toHaveBeenCalledWith("p1", expect.any(Function));
    expect(view().dispose).toHaveBeenCalledTimes(closed);
  });
});

describe("a command that opens a screen", () => {
  let screen: string;
  const ops = (name: string): number => mocks.invoke.mock.calls.filter(([, a]) => (a as { op?: { op: string } })?.op?.op === name).length;
  const terminalButton = (): HTMLElement => Array.from(chatLayerEl.querySelectorAll<HTMLElement>(".chat-corner button")).find((b) => b.textContent === "Terminal")!;
  const send = async (text: string): Promise<void> => {
    view().callbacks.onSend(text);
    await settle();
  };
  const reopened = (): boolean => views().length === 2;
  beforeEach(async () => {
    screen = "prompt";
    publish({ panes: ["p1"], agents: { p1: {} } });
    mocks.invoke.mockImplementation(async (cmd: string, args: { op?: { op: string } }) => {
      if (cmd !== "herdr_cli") return chunk([]);
      return args.op?.op === "claude_screen" ? screen : args.op?.op === "claude_ready" ? "busy" : null;
    });
    boxesOf("p1");
    if (views().length === 0) await open(); // an earlier test can leave the choice of the terminal
    await settle();
  });

  // A watch must end: it would hold the pane in the next test.
  afterEach(async () => {
    publish({ panes: ["last"], agents: {}, focused: "last" });
    await settle(5000);
  });

  it("goes to Terminal, and comes back when the prompt is there again", async () => {
    screen = "screen";
    await send("/resume work");
    expect(chatLayerEl.contains(view().el)).toBe(true);
    await settle(1000);
    expect(view().dispose).toHaveBeenCalled();
    expect(document.activeElement).toBe(keyboardCapture);
    publish({ agents: { p1: { status: "blocked", seq: 2 } } });
    await settle(5000);
    publish({ agents: { p1: { status: "idle", seq: 3 } } });
    expect(reopened()).toBe(false);
    screen = "prompt";
    await settle(1000);
    expect(reopened()).toBe(true);
    const asked = ops("claude_screen");
    await settle(10_000);
    expect(ops("claude_screen")).toBe(asked);
  });

  it.each([["s-old", 1], ["s-p1", 0]])("reveals after /resume only for another session: %s", async (picked, times) => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    mocks.invoke.mockImplementation(async (cmd: string, args: { op?: { op: string } }) => {
      if (cmd !== "herdr_cli") return chunk([], { end: 1, lines: [user(0, "earlier message")] });
      return args.op?.op === "claude_screen" ? screen : null;
    });
    screen = "screen";
    await send("/resume work");
    await settle(1000);
    id = picked;
    screen = "prompt";
    await settle(5000);
    expect(reopened()).toBe(true);
    expect(view(1).reveal).toHaveBeenCalledTimes(times);
  });

  it("lists the sessions for /resume, and a row switches with no screen", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    mocks.invoke.mockImplementation(async (cmd: string, args: { op?: { op: string; text?: string } }) => {
      if (cmd === "transcript_sessions") return [{ id: "s-old", title: "Old", modified: Date.now() }];
      if (cmd !== "herdr_cli") return chunk([], { end: 1, lines: [user(0, "earlier message")] });
      if (args.op?.op === "send_claude") id = "s-old";
      return args.op?.op === "claude_screen" ? "screen" : null;
    });
    await send("/resume");
    await settle();
    expect(ops("send_claude")).toBe(0);
    const [rows, pick] = view().showSessions.mock.calls[0] as [{ id: string }[], (id: string) => void];
    expect(rows.map((r) => r.id)).toEqual(["s-old"]);
    pick("s-old");
    await settle(5000);
    expect(mocks.invoke).toHaveBeenCalledWith("herdr_cli", { op: { op: "send_claude", pane_id: "p1", text: "/resume s-old" } });
    expect(ops("claude_screen")).toBe(0);
    expect(views()).toHaveLength(1);
    expect(view().reveal).toHaveBeenCalledTimes(1);
  });

  it.each(["prompt", "turn"])("stops to check when no screen opens: %s", async (word) => {
    screen = word;
    await send("/context");
    await settle(60_000);
    expect(ops("claude_screen")).toBe(word === "turn" ? 1 : 5);
    expect(view().dispose).not.toHaveBeenCalled();
  });

  it("does not check after a message", async () => {
    await send("hello /resume");
    await settle(10_000);
    expect(ops("claude_screen")).toBe(0);
  });

  it("stays in Terminal when the user picks it during the screen", async () => {
    screen = "screen";
    await send("/config");
    await settle(1000);
    terminalButton().click();
    screen = "prompt";
    await settle(10_000);
    publish();
    expect(reopened()).toBe(false);
    expect(ops("claude_screen")).toBe(1);
  });

  it("stops when the pane or Claude goes away", async () => {
    screen = "screen";
    await send("/config");
    await settle(1000);
    publish({ agents: {} });
    await settle(10_000);
    publish({ agents: { p1: { seq: 2 } } });
    await settle(10_000);
    expect(ops("claude_screen")).toBe(1);
  });

  it("leaves the focus in another text field", async () => {
    screen = "screen";
    await send("/config");
    const search = document.body.appendChild(document.createElement("input"));
    search.focus();
    await settle(1000);
    expect(view().dispose).toHaveBeenCalled();
    expect(document.activeElement).toBe(search);
  });

  it("does not open Chat over the screen after one snapshot without Claude", async () => {
    screen = "screen";
    await send("/config");
    await settle(1000);
    publish({ agents: {} });
    await settle(1000);
    publish({ agents: { p1: { seq: 2 } } });
    await settle(1000);
    expect(reopened()).toBe(false);
    screen = "prompt";
    await settle(1000);
    expect(reopened()).toBe(true);
  });

  it.each(["/clear", "/resume"])("keeps the edit of a queued message open for %s", async (text) => {
    publish({ agents: { p1: { status: "working", seq: 2 } } });
    await send("hello");
    const queued = (): QueueState => view().setQueue.mock.lastCall?.[0] as QueueState;
    view().callbacks.onEdit(queued().messages[0].id);
    view().callbacks.onEndEdit(text);
    await settle();
    expect(queued().messages[0].text).toBe("hello");
    expect(view().endEdit).not.toHaveBeenCalled();
    expect(view().setNote).toHaveBeenLastCalledWith("Wait until Claude finishes.");
  });

  it("reads the skills one time while a read runs", async () => {
    const answer = deferred<unknown[]>();
    mocks.invoke.mockImplementation(async (cmd: string) => (cmd === "chat_slash_commands" ? answer.promise : chunk([])));
    const first = view().callbacks.loadSkills();
    const second = view().callbacks.loadSkills();
    expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === "chat_slash_commands")).toHaveLength(1);
    answer.resolve([]);
    await Promise.all([first, second]);
    void view().callbacks.loadSkills();
    expect(mocks.invoke.mock.calls.filter(([cmd]) => cmd === "chat_slash_commands")).toHaveLength(2);
  });

  it("stops after 10 minutes and stays in Terminal", async () => {
    screen = "screen";
    await send("/config");
    await settle(1000 + 10 * 60 * 1000);
    const asked = ops("claude_screen");
    screen = "prompt";
    await settle(60_000);
    publish();
    expect(ops("claude_screen")).toBe(asked);
    expect(reopened()).toBe(false);
  });

  it("shows the new session after /clear", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    await send("/clear");
    const lists = mocks.listAgents.mock.calls.length;
    await settle(2000);
    id = "s-new";
    await settle(1000);
    expect(reads().at(-1)).toMatchObject({ sessionId: "s-new" });
    await settle(10_000);
    expect(mocks.listAgents.mock.calls.length - lists).toBeLessThanOrEqual(3);
  });

  it("keeps the model of the label after /clear", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    const reply = { offset: 1, entry: { type: "assistant", effort: "high", message: { model: "claude-opus-5-6", content: [] } } };
    mocks.invoke.mockImplementation(async (cmd: string, args: { sessionId?: string; op?: { op: string } }) => {
      if (cmd !== "herdr_cli") return args.sessionId === "s-p1" ? chunk([], { replace: true, end: 2, lines: [reply] }) : chunk([], { end: 1 });
      return args.op?.op === "claude_screen" ? "prompt" : null;
    });
    const use = (): unknown => (view().setModel.mock.lastCall?.[0] as { use: unknown }).use;
    await settle(1500); // the poll reads the reply
    expect(use()).toEqual({ model: "Opus 5.6", effort: "high" });
    await send("/clear");
    id = "s-new";
    await settle(3000);
    expect(reads().at(-1)).toMatchObject({ sessionId: "s-new" });
    expect(use()).toEqual({ model: "Opus 5.6", effort: "high" });
  });

  it("wipes one time for /clear, and shows Cleared", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    mocks.invoke.mockImplementation(async (cmd: string, args?: { after?: number | null }) =>
      cmd === "transcript_read" && id === "s-new" && !args?.after
        ? chunk([], { end: 1, lines: [user(0, "<command-name>/clear</command-name>")] })
        : chunk([], { end: 1 }),
    );
    await send("/clear");
    expect(view().wipe).not.toHaveBeenCalled();
    id = "s-new";
    await settle(3000);
    expect(view().wipe).toHaveBeenCalledTimes(1);
    expect(drawn()).toEqual([]);
    expect(status()).toBe("cleared");
  });

  it("never shows /clear as a message", async () => {
    mocks.listAgents.mockImplementation(async () => [session("p1", "s-new")]);
    mocks.invoke.mockImplementation(async (_cmd: string, args?: { after?: number | null }) =>
      chunk([], { end: 2, lines: args?.after ? [] : [user(0, "<command-name>/clear</command-name>"), user(1, "hello")] }),
    );
    publish({ agents: { p1: { status: "idle", seq: 9 } } });
    await settle(3000);
    expect(JSON.stringify(drawn())).toContain("hello");
    expect(JSON.stringify(drawn())).not.toContain("/clear");
  });

  it("does not wipe for a session change that comes long after /clear", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    await send("/clear");
    await settle(30_000);
    id = "s-new";
    publish({ agents: { p1: { status: "idle", seq: 9 } } });
    await settle(1000);
    expect(reads().at(-1)).toMatchObject({ sessionId: "s-new" });
    expect(view().wipe).not.toHaveBeenCalled();
  });

  it("lists for 5 s after /clear, not longer", async () => {
    const before = mocks.listAgents.mock.calls.length;
    await send("/clear");
    await settle(30_000);
    expect(mocks.listAgents.mock.calls.length - before).toBe(6);
  });

  it.each(["/clear", "/resume", "/config now"])("never queues %s for a busy Claude", async (text) => {
    publish({ agents: { p1: { status: "working", seq: 2 } } });
    await send(text);
    expect(view().setNote).toHaveBeenLastCalledWith("Wait until Claude finishes.");
    expect((view().setQueue.mock.lastCall?.[0] as QueueState).messages).toHaveLength(0);
    expect(ops("send_claude")).toBe(0);
  });

  it("queues another command for a busy Claude", async () => {
    publish({ agents: { p1: { status: "working", seq: 2 } } });
    await send("/compact");
    expect((view().setQueue.mock.lastCall?.[0] as QueueState).messages).toHaveLength(1);
  });

  it("reads the skills of the folder of the pane", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => (cmd === "chat_slash_commands" ? [{ name: "a", description: "b" }] : chunk([])));
    expect(view().callbacks.skills()).toEqual([]);
    await view().callbacks.loadSkills();
    expect(mocks.invoke).toHaveBeenLastCalledWith("chat_slash_commands", { cwd: "/p" });
    expect(view().callbacks.skills()).toEqual([{ name: "a", description: "b" }]);
  });
});
