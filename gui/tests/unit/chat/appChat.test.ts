// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneBox } from "../../../src/paneChrome/paneChrome";
import type { ChatCallbacks, ChatView } from "../../../src/ui/chatView";

type FakeView = { [K in keyof Omit<ChatView, "el">]: ReturnType<typeof vi.fn> } & { el: HTMLElement; callbacks: ChatCallbacks };

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeSafe: vi.fn(async () => undefined),
  api: vi.fn(async () => undefined),
  showInfoNotice: vi.fn(),
  listAgents: vi.fn(),
  requestResume: vi.fn(async () => true),
  closeDiff: vi.fn(),
  hideFileViewer: vi.fn(),
  closeKanban: vi.fn(),
  closeFindBar: vi.fn(),
  sendBoxes: { current: (_: PaneBox[]): void => {} },
  views: [] as unknown[],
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
    chatBtn: add("button"),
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
vi.mock("../../../src/appAgentSuspend", () => ({ requestResume: mocks.requestResume }));
vi.mock("../../../src/appTerminalMouse", () => ({ clearSelectionOnInput: vi.fn() }));
vi.mock("../../../src/appState", () => ({
  appState: { snapshot: null, settings: { suspendedAgents: {}, fontSize: 14 }, chatPanes: new Set<string>(), renderer: null },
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
    const el = document.createElement("section");
    el.tabIndex = -1;
    el.hidden = true;
    const view = {
      el,
      callbacks,
      setHeader: vi.fn(),
      setFooter: vi.fn(),
      setStatus: vi.fn(),
      setItems: vi.fn(),
      // jsdom keeps the focus on a hidden element; a browser moves it to `body`.
      place: vi.fn((box: PaneBox | null) => {
        el.hidden = box === null;
        if (!box && el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      }),
      dispose: vi.fn(() => el.remove()),
      focus: vi.fn(() => el.focus()),
      draft: vi.fn(() => ""),
      setDraft: vi.fn(),
      insert: vi.fn(() => true),
      setSending: vi.fn(),
      sent: vi.fn(),
      setNote: vi.fn(),
    };
    mocks.views.push(view);
    return view;
  },
}));

import { addFilesToChat, applyChatZoom, initChat, toggleChat } from "../../../src/appChat";
import { chatBtn, chatLayerEl, diffViewEl, fileViewerEl, kanbanViewEl, keyboardCapture, mainEl } from "../../../src/appDom";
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
  mocks.listAgents.mockImplementation(async () => [session("p1"), session("p2")]);
  publish();
  boxesOf("p1");
  keyboardCapture.focus();
  vi.clearAllMocks();
  mocks.views.length = 0;
});

afterEach(async () => {
  document.querySelectorAll(".modal-backdrop, input").forEach((el) => el.remove());
  for (const el of [diffViewEl, fileViewerEl, kanbanViewEl]) el.hidden = true;
  await settle();
  publish({ panes: [], agents: {}, focused: null }); // every Chat goes with its pane
  await settle();
  vi.useRealTimers();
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
    expect(flags()).toEqual({ older: true, newer: false });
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

  it("keeps the memory bounded in both directions", async () => {
    mocks.invoke.mockResolvedValueOnce(chunk(range(1000, 1590)));
    await open();
    mocks.invoke.mockResolvedValueOnce(chunk(range(1590, 1610)));
    await settle(1500);
    expect(drawn()).toHaveLength(400);
    expect([drawn()[0], drawn()[399]]).toEqual(["m1210", "m1609"]);
    expect(flags()).toEqual({ older: true, newer: false });

    for (const [from, before] of [[1010, 1210], [810, 1010]]) {
      mocks.invoke.mockResolvedValueOnce(chunk(range(from, from + 200), { more: true }));
      view().callbacks.onOlder();
      await settle();
      expect(reads()[reads().length - 1]).toEqual({ sessionId: "s-p1", after: null, before });
    }
    expect(drawn()).toHaveLength(600);
    expect([drawn()[0], drawn()[599]]).toEqual(["m810", "m1409"]);
    expect(flags()).toEqual({ older: true, newer: true });

    const count = reads().length;
    await settle(6000);
    expect(reads()).toHaveLength(count); // a window of old lines does not follow the file
    mocks.invoke.mockResolvedValueOnce(chunk([1700], { more: true }));
    view().callbacks.onNewest();
    await settle();
    expect(drawn()).toEqual(["m1700"]);
    expect(flags()).toEqual({ older: true, newer: false });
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

describe("toggle", () => {
  it("only works on a Claude pane", () => {
    publish({ agents: { p1: { agent: "codex" } } });
    expect(chatBtn.hidden).toBe(true);
    toggleChat();
    expect(mocks.showInfoNotice).toHaveBeenCalledWith("Chat works in panes that run Claude Code.");
    expect(views()).toHaveLength(0);
    publish({ agents: { p1: {} } });
    expect(chatBtn.hidden).toBe(false);
  });

  it("shows the state on the button", async () => {
    chatBtn.click();
    expect(chatBtn.getAttribute("aria-pressed")).toBe("true");
    publish({ focused: "p2" });
    expect(chatBtn.getAttribute("aria-pressed")).toBe("false");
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

  it("says that a message waits while Claude works", async () => {
    publish({ agents: { p1: { status: "working" } } });
    await open();
    view().callbacks.onSend("next");
    await settle();
    expect(view().setNote).toHaveBeenLastCalledWith("Queued. Claude reads it next.");
    publish({ agents: { p1: { status: "idle", seq: 2 } } });
    expect(view().setNote).toHaveBeenLastCalledWith("");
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

  it("keeps the reason of a failed send when Claude stops, and adds no late queue note", async () => {
    publish({ agents: { p1: { status: "working" } } });
    await open();
    answer(() => Promise.reject({ code: "prompt_has_draft" }));
    view().callbacks.onSend("hello");
    await settle();
    publish({ agents: { p1: { status: "idle", seq: 2 } } });
    expect(view().setNote).toHaveBeenLastCalledWith(expect.stringMatching(/unsent text/));
    publish({ agents: { p1: { status: "working", seq: 3 } } });
    const done = deferred<null>();
    answer(() => done.promise);
    view().setNote.mockClear();
    view().callbacks.onSend("hello");
    publish({ agents: { p1: { status: "idle", seq: 4 } } });
    done.resolve(null);
    await settle();
    expect(view().setNote).not.toHaveBeenCalled();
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
    view(1).callbacks.onSend("again");
    toggleChat();
    done.resolve(null);
    await settle();
    expect(mocks.showInfoNotice).toHaveBeenCalledWith(expect.stringMatching(/waits for your answer/));
  });

  it("adds dropped files as mentions", async () => {
    expect(addFilesToChat("p1", ["/a"])).toBe(false);
    await open();
    expect(addFilesToChat("p1", ["/a/b-1.txt", "/a/red box.png", "C:\\x\\y.md", '/a/"q".txt'])).toBe(true);
    expect(view().insert).toHaveBeenCalledWith('@/a/b-1.txt @"/a/red box.png" @C:\\x\\y.md /a/"q".txt');
    view().insert.mockReturnValue(false);
    expect(addFilesToChat("p1", ["/a"])).toBe(false);
  });
});

describe("header and footer", () => {
  const footer = (): unknown => view().setFooter.mock.lastCall?.[0];

  it("shows the task, the status and the age", async () => {
    publish({ agents: { p1: { status: "working" } } });
    await open();
    expect(view().setHeader).toHaveBeenLastCalledWith("working", "Fix the build", "3m");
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
