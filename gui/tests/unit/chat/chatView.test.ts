// @vitest-environment jsdom
import type { Answer } from "../../../src/chat/answer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/appApi", () => ({ invokeSafe: vi.fn() }));
vi.mock("../../../src/paneActions", () => ({ writeToClipboard: vi.fn(async () => true) }));
vi.mock("../../../src/keyboard/focusCapture", () => ({ focusKeyboardCapture: vi.fn() }));

import type { GitCard } from "../../../src/chat/gitCard";
import { liveState, type LiveState } from "../../../src/chat/live";
import { modelUse } from "../../../src/chat/model";
import { turnFacts } from "../../../src/chat/turn";
import { parseTranscript, type ChatImage, type ChatItem } from "../../../src/chat/transcript";
import { writeToClipboard } from "../../../src/paneActions";
import type { PaneBox } from "../../../src/paneChrome/paneChrome";
import { createChatView, type ChatCallbacks, type ChatView, type QueueState } from "../../../src/ui/chatView";

type Content = ChatItem extends infer T ? (T extends ChatItem ? Omit<T, "key" | "sig" | "time"> : never) : never;

const HTML = '<img src="x" onerror="alert(1)"><b>x</b>';
const NATURAL = { width: 1600, height: 1000 };
const BOX: PaneBox = { paneId: "p1", left: "0", top: "0", width: "100%", height: "100%", single: true, pillWidth: 0 };

/** The last observer of each kind belongs to the view under test. */
let showTiles: (entries: { target: Element; isIntersecting: boolean }[]) => void;
let resize: () => void;
let tileWidth = 100;
let decoded: string[] = [];
let decode: () => Promise<void>;
let drawImage: ReturnType<typeof vi.fn>;

let view: ChatView;
let callbacks: { [K in keyof ChatCallbacks]: ReturnType<typeof vi.fn> };

const item = (key: string, content: Content, sig = key, time = ""): ChatItem => ({ key, sig, time, ...content }) as ChatItem;
const text = (key: string, markdown = key): ChatItem => item(key, { kind: "text", markdown });
const tool = (key: string, over: Partial<Omit<Extract<ChatItem, { kind: "tool" }>, "key" | "sig" | "time">> = {}, sig = key): ChatItem =>
  item(
    key,
    { kind: "tool", call: { name: "Bash", input: { command: "ls" } }, verb: "Ran", detail: "ls", description: "", input: "ls", output: "a\n", state: "ok", exitCode: null, seconds: 6, command: true, ...over },
    sig,
  );
const image = (index: number): ChatImage => ({ offset: 0, index, name: `shot${index}.png` });
const images = (count: number, key = "g"): ChatItem =>
  item(key, { kind: "images", images: Array.from({ length: count }, (_, i) => image(i)) }, `${key}${count}`);

const all = (selector: string): HTMLElement[] => Array.from(view.el.querySelectorAll<HTMLElement>(selector));
const one = (selector: string): HTMLElement => {
  const found = all(selector);
  expect(found, selector).toHaveLength(1);
  return found[0];
};
const setQueue = (over: Partial<QueueState> = {}): void =>
  view.setQueue({ messages: [], sendingId: null, error: null, status: "idle", ready: false, editingId: null, stopping: false, ...over });
const field = (): HTMLTextAreaElement => one(".chat__composer textarea") as HTMLTextAreaElement;
const press = (target: Element, key: string, over: KeyboardEventInit = {}): boolean =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...over }));
const show = (...items: ChatItem[]): void => view.setItems(items, { older: false, newer: false });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const enter = (...targets: Element[]): void => showTiles(targets.map((target) => ({ target, isIntersecting: true })));
const leave = (...targets: Element[]): void => showTiles(targets.map((target) => ({ target, isIntersecting: false })));
const canvasOf = (tile: Element): HTMLCanvasElement => tile.querySelector("canvas")!;
/** jsdom has no `animate`. This gives the text of each node that moves during `run`. */
const moved = (run: () => void): (string | null)[] => {
  const nodes: (string | null)[] = [];
  HTMLElement.prototype.animate = function (this: HTMLElement) {
    nodes.push(this.textContent);
    return {} as Animation;
  };
  try {
    run();
  } finally {
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  }
  return nodes;
};

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof showTiles) {
        showTiles = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("devicePixelRatio", 2);
  drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
  tileWidth = 100;
  decoded = [];
  decode = () => Promise.resolve();
  HTMLImageElement.prototype.decode = function () {
    decoded.push(this.getAttribute("src") ?? "");
    return decode();
  };
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockImplementation(() => NATURAL.width);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockImplementation(() => NATURAL.height);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => tileWidth);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => tileWidth * (10 / 16));

  callbacks = {
    onTerminal: vi.fn(),
    onClose: vi.fn(),
    onAnswer: vi.fn(),
    onResume: vi.fn(),
    onOlder: vi.fn(),
    onNewest: vi.fn(),
    onFind: vi.fn(async () => ({ items: [], more: false })),
    onFindPage: vi.fn(),
    onSend: vi.fn(),
    onCloseGit: vi.fn(),
    onFixGit: vi.fn(),
    onSendNow: vi.fn(),
    onUnqueue: vi.fn(),
    onStop: vi.fn(),
    onEdit: vi.fn(),
    onEndEdit: vi.fn(),
    loadImage: vi.fn((i: ChatImage) => Promise.resolve(`data:${i.name}`)),
    loadImageFile: vi.fn((path: string) => Promise.resolve(`data:${path}`)),
    savePastedImage: vi.fn((image: Blob) => Promise.resolve(`/c/${(image as File).name}`)),
    onReveal: vi.fn(),
    onPickFiles: vi.fn(async () => {}),
    onModel: vi.fn(),
    onEffort: vi.fn(),
    recentCommands: vi.fn(() => []),
    skills: vi.fn(() => []),
    loadSkills: vi.fn(async () => {}),
    onCommandUsed: vi.fn(),
  };
  view = createChatView(callbacks);
  document.body.append(view.el);
  view.setStatus("ready");
  view.place(BOX);
});

afterEach(() => {
  view.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("items", () => {
  it("keeps the nodes of unchanged items and adds only new ones", () => {
    show(text("b"), text("c"));
    const [b, c] = all(".chat-text");
    const insert = vi.spyOn(Node.prototype, "insertBefore");
    show(text("a"), text("b"), text("c"), text("d"));
    expect(insert).toHaveBeenCalledTimes(2);
    expect(all(".chat-text").map((n) => n.textContent)).toEqual(["a", "b", "c", "d"]);
    expect(all(".chat-text").slice(1, 3)).toEqual([b, c]);
    show(text("c"));
    expect(all(".chat-text")).toEqual([c]);
  });

  it("fades in the rows that come after the rows on the screen, but no first draw, older page or long read", () => {
    expect(moved(() => show(text("b"), text("c")))).toEqual([]);
    expect(moved(() => show(text("a"), text("b"), text("c"), text("d")))).toEqual(["d"]);
    const many = Array.from({ length: 13 }, (_, i) => text(`e${i}`));
    expect(moved(() => show(text("a"), text("b"), text("c"), text("d"), ...many))).toEqual([]);
  });

  it("keeps the open state of a row, and starts a diff closed", async () => {
    show(tool("t", { state: "running" }), text("x"));
    const row = one("details") as HTMLDetailsElement;
    expect(row.open).toBe(false);
    row.open = true;
    show(tool("t", {}, "t2"), text("x"));
    const next = one("details") as HTMLDetailsElement;
    expect(next).not.toBe(row);
    expect(next.open).toBe(true);
    expect(view.el.querySelector(".chat__column")?.lastElementChild?.textContent).toBe("x");
    const diff: Content = { kind: "diff", call: { name: "Edit", input: {} }, verb: "Edited", path: "/a.ts", diff: "@@ -1,1 +1,1 @@\n-a\n+b", added: 1, removed: 1 };
    show(tool("t", { state: "failed", output: "boom" }, "t3"), text("x"));
    expect((one(".chat-failed > details") as HTMLDetailsElement).open).toBe(true);
    show(item("t", diff, "t4"), text("x"));
    expect((one("details") as HTMLDetailsElement).open).toBe(true);
    show(item("d", diff));
    expect((one("details") as HTMLDetailsElement).open).toBe(false);
    expect(all(".diff-row")).toHaveLength(3);
  });

  it("builds the body of a tool row on the first opening", async () => {
    show(tool("t", { output: Array(30).fill("line").join("\n") }));
    const row = one("details") as HTMLDetailsElement;
    expect(row.childElementCount).toBe(1);
    row.open = true;
    row.dispatchEvent(new Event("toggle"));
    row.dispatchEvent(new Event("toggle"));
    expect(all(".chat-tool__body")).toHaveLength(1);
    expect(all("pre")[0].textContent).toBe("ls");
    expect(one(".chat-short__more span").textContent).toBe("Showing 16 of 30 lines");
  });

  it("tells the state of a command", () => {
    const state = (over: Parameters<typeof tool>[1]): string => {
      show(tool("t", over, JSON.stringify(over)));
      return one(".chat-tool__state").textContent ?? "";
    };
    expect(state({})).toBe("Exit 0 in 6 s");
    expect(state({ seconds: null })).toBe("Exit 0");
    expect(state({ state: "failed", exitCode: 2 })).toBe("Failed, exit code 2");
    expect(state({ state: "failed" })).toBe("Failed");
    expect(state({ state: "running" })).toBe("Running");
    expect(state({ state: "stopped" })).toBe("Stopped");
    expect(state({ state: "waiting" })).toBe("Waiting");
    expect(state({ state: "refused" })).toBe("You refused");
    expect(state({ state: "none" })).toBe("");
    expect(state({ command: false })).toBe("");
  });

  it("shows notes and unknown content", () => {
    show(
      item("a", { kind: "note", note: "stopped" }),
      item("b", { kind: "note", note: "compacted" }),
      item("c", { kind: "unknown" }),
    );
    expect(all(".chat__column > :not(.chat__older)").map((n) => n.textContent)).toEqual([
      "You stopped Claude here.",
      "Claude shortened the chat here",
      "Cowbell can't show this part of the chat yet.",
    ]);
  });

  it("shows a note for an item that fails and keeps the rest", () => {
    show(item("a", { kind: "text", markdown: null as unknown as string }), text("b", "after"));
    expect(all(".chat__column > :not(.chat__older)").map((n) => n.textContent)).toEqual([
      "Cowbell can't show this part of the chat yet.",
      "after",
    ]);
  });

  it("keeps HTML as text in every field", () => {
    view.setHeader("working", HTML, HTML);
    show(
      item("u", { kind: "user", text: HTML, images: [{ ...image(0), name: HTML }] }),
      text("m", HTML),
      tool("t", { verb: HTML, detail: HTML, input: HTML, output: HTML }),
      item("d", { kind: "diff", call: { name: "Edit", input: {} }, verb: HTML, path: HTML, diff: `@@ -1,1 +1,1 @@\n+${HTML}`, added: 1, removed: 0 }),
    );
    all("details").forEach((d) => d.dispatchEvent(new Event("toggle")));
    (all("details")[0] as HTMLDetailsElement).open = true;
    all("details")[0].dispatchEvent(new Event("toggle"));
    expect(all("img, b")).toEqual([]);
    expect(one(".chat-user__text").textContent).toBe(HTML);
    expect(all(".chat-tool__body pre").map((n) => n.textContent)).toEqual([HTML, HTML]);
    show(tool("f", { state: "failed", output: HTML, description: HTML, detail: HTML }));
    const kinds = ["code", "text", "option", "warning", "plan"] as const;
    view.setFooter("blocked", { title: HTML, calls: [{ title: HTML, parts: kinds.map((kind) => ({ kind, text: HTML, label: HTML })) }] });
    setQueue({ messages: [{ id: 1, text: HTML, failed: HTML }], sendingId: null, error: HTML, status: "idle" });
    expect(all("img, b")).toEqual([]);
    expect(one(".chat-request__code").textContent).toBe(HTML);
    expect(one(".chat__queue-text").textContent).toBe(HTML);
  });
});

describe("find", () => {
  let marks: Map<string, { ranges: Range[] }>;
  const field = (): HTMLInputElement => one(".find-bar__input") as HTMLInputElement;
  const count = (): string | null => one(".find-bar__count").textContent;
  const current = (): string | undefined => marks.get("fv-find-current")?.ranges[0].toString();
  const type = (query: string): void => {
    field().value = query;
    field().dispatchEvent(new Event("input"));
  };
  /** `found`: what the whole session has for the query. */
  const search = async (query: string, ...found: ChatItem[]): Promise<void> => {
    callbacks.onFind.mockResolvedValueOnce({ items: found, more: false });
    type(query);
    await vi.advanceTimersByTimeAsync(250);
  };
  const diff = (key: string, lines: readonly string[]): ChatItem =>
    item(key, { kind: "diff", call: { name: "Edit", input: {} }, verb: "Edited", path: "/a.ts", diff: ["@@ -0,0 +1,30 @@", ...lines].join("\n"), added: 30, removed: 0 });
  const long = (last: string): string[] => [...Array.from({ length: 29 }, (_, i) => `+${i}`), `+${last}`];

  beforeEach(() => {
    vi.useFakeTimers();
    marks = new Map();
    vi.stubGlobal("CSS", { highlights: marks });
    vi.stubGlobal(
      "Highlight",
      class {
        ranges: Range[];
        constructor(...ranges: Range[]) {
          this.ranges = ranges;
        }
      },
    );
    Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0 }) as DOMRect; // jsdom has none
  });

  it("finds the text that Chat shows, not the text of the file", async () => {
    const message = text("10:0", "**un**likely [docs](https://x.y/hidden)\n\n- one\n\n```ts\nconst a = 1;\n```");
    show(message);
    view.openFind();
    expect(document.activeElement).toBe(field());
    await search("Unlikely docs", message);
    expect(callbacks.onFind).toHaveBeenLastCalledWith("Unlikely docs");
    expect([count(), current()]).toEqual(["1/1", "unlikely docs"]);
    await search("const a", message);
    expect([count(), current()]).toEqual(["1/1", "const a"]);
    for (const query of ["hidden", "**", "docs one", "Copy"]) {
      await search(query, message);
      expect([query, count(), current()]).toEqual([query, "0/0", undefined]);
    }
  });

  it("starts at the newest match, and Enter goes to the older ones", async () => {
    const items = [text("10:0", "cat cat"), item("20:user", { kind: "user", text: "a cat", images: [] })];
    show(...items);
    view.openFind();
    await search("cat", ...items);
    const at = (): unknown => [count(), marks.get("fv-find-current")?.ranges[0].startOffset];
    expect(at()).toEqual(["1/3", 2]);
    expect(marks.get("fv-find")?.ranges).toHaveLength(3);
    press(field(), "Enter");
    expect(at()).toEqual(["2/3", 4]);
    press(field(), "Enter");
    expect(at()).toEqual(["3/3", 0]);
    press(field(), "Enter", { shiftKey: true });
    expect(at()).toEqual(["2/3", 4]);
    // Up goes to an older match, as Enter does. Down goes back.
    one('.find-bar [aria-label^="Previous match"]').click();
    expect(at()).toEqual(["3/3", 0]);
    press(field(), "ArrowDown");
    expect(at()).toEqual(["2/3", 4]);
    one('.find-bar [aria-label^="Next match"]').click();
    expect(at()).toEqual(["1/3", 2]);
    press(field(), "ArrowUp");
    expect(at()).toEqual(["2/3", 4]);
  });

  it("opens the part that hides a match, and does not search the output of a command", async () => {
    const command = [...Array(29).fill("echo"), "needle"].join("\n");
    const output = Array(30).fill("needle").join("\n");
    const items = [tool("10:0", { input: command, detail: command, output }), diff("20:0", long("needle"))];
    show(...items);
    view.openFind();
    await search("needle", ...items);
    expect([count(), current()]).toEqual(["1/2", "needle"]);
    expect(all("details").map((node) => (node as HTMLDetailsElement).open)).toEqual([false, true]);
    press(field(), "Enter");
    expect([count(), current()]).toEqual(["2/2", "needle"]);
    expect(one(".chat-tool__command").textContent).toBe(command);
    expect(one(".chat-tool .chat-short__more span").textContent).toBe("Showing 16 of 30 lines"); // the output
    await search("@@", ...items); // the head of a hunk is not a line of the file
    expect(count()).toBe("0/0");
  });

  it("marks a match again after the user opens its row or all of its lines", async () => {
    const items = [tool("10:0", { input: "needle" }), text("20:0", ["```", ...Array(29).fill("x"), "needle", "```"].join("\n")), text("30:0", "needle")];
    show(...items);
    view.openFind();
    await search("needle", ...items);
    const marked = (): number | undefined => marks.get("fv-find")?.ranges.length;
    expect([count(), marked()]).toEqual(["1/3", 1]);
    const row = one("details") as HTMLDetailsElement;
    row.open = true;
    row.dispatchEvent(new Event("toggle"));
    await vi.advanceTimersByTimeAsync(0);
    expect(marked()).toBe(2);
    one(".chat-short__more button").click();
    await vi.advanceTimersByTimeAsync(0);
    expect(marked()).toBe(3);
  });

  it("puts the match in the middle, and a long line of code too", async () => {
    Range.prototype.getBoundingClientRect = () => ({ top: 500, left: 400 }) as DOMRect;
    const message = text("10:0", "```\nneedle\n```");
    show(message);
    view.openFind();
    await search("needle", message);
    expect(one(".chat__log").scrollTop).toBe(500 - 62.5 / 2); // the log is 62.5 px high and 100 px wide
    expect(one(".chat-code__body").scrollLeft).toBe(400 - 50);
  });

  it("gives the time back during a long search, and stops when the query changes", async () => {
    const items = [text("10:0", "cat"), text("20:0", "cat"), text("30:0", "cat")];
    show(...items);
    view.openFind();
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 20)); // each row takes too long
    callbacks.onFind.mockResolvedValueOnce({ items, more: false });
    type("cat");
    await vi.advanceTimersByTimeAsync(249);
    await vi.advanceTimersToNextTimerAsync();
    expect(count()).toBe("Searching…");
    await search("dog");
    expect(count()).toBe("0/0");
    await search("cat", ...items);
    await vi.advanceTimersByTimeAsync(10);
    expect(count()).toBe("1/3");
    clock.mockRestore();
  });

  it("asks once for the page of a match outside the lines, and goes there when it comes", async () => {
    view.setItems([text("500:0", "new")], { older: true, newer: false });
    view.openFind();
    await search("needle", text("100:0", "needle"));
    expect(callbacks.onFindPage.mock.calls).toEqual([[100]]);
    expect(count()).toBe("Loading…");
    view.setItems([text("500:0", "new"), text("600:0", "newer")], { older: true, newer: false });
    expect(callbacks.onFindPage).toHaveBeenCalledTimes(1);
    view.pageFailed();
    expect(count()).toBe("Can't load");
    press(field(), "Enter");
    expect(count()).toBe("Loading…");
    expect(callbacks.onFindPage.mock.calls).toEqual([[100], [100]]);
    view.setItems([text("90:0", "a"), text("100:0", "needle"), text("110:0", "b")], { older: true, newer: true });
    expect([count(), current()]).toEqual(["1/1", "needle"]);
  });

  it("drops the page of a match that the user left", async () => {
    const wait = async (): Promise<void> => {
      view.setItems([text("500:0", "new")], { older: true, newer: false });
      view.openFind();
      await search("needle", text("100:0", "needle"));
      expect(callbacks.onFindPage).toHaveBeenLastCalledWith(100);
    };
    for (const leave of [() => press(field(), "Escape"), () => type("other"), () => view.sent(""), () => view.place(null)]) {
      await wait();
      leave();
      expect(callbacks.onFindPage).toHaveBeenLastCalledWith(null);
    }
  });

  it("does not come back to a match after the user went to the newest messages", async () => {
    view.setItems([text("500:0", "new")], { older: true, newer: true });
    view.openFind();
    await search("needle", text("100:0", "needle"));
    const place = vi.spyOn(Range.prototype, "getBoundingClientRect");
    one(".chat__pill").click();
    expect(count()).toBe("1/1");
    view.setItems([text("100:0", "needle")], { older: true, newer: true });
    expect(place).not.toHaveBeenCalled(); // no scroll to the match
  });

  it("drops a match that Chat does not show", async () => {
    show(text("500:0", "clear"));
    view.openFind();
    await search("clear", item("0:user", { kind: "user", text: "/clear", images: [] }), text("500:0", "clear"));
    press(field(), "Enter");
    expect([count(), current()]).toEqual(["1/1", "clear"]);
    expect(callbacks.onFindPage).not.toHaveBeenCalled();
  });

  it("asks for the page of the next match after one that Chat does not show", async () => {
    const tail = text("500:0", "clear");
    view.setItems([tail], { older: true, newer: false });
    view.openFind();
    await search("clear", item("0:user", { kind: "user", text: "/clear", images: [] }), tail);
    press(field(), "Enter");
    expect(callbacks.onFindPage.mock.calls).toEqual([[0]]);
    view.setItems([text("10:0", "first")], { older: false, newer: true }); // the page has the line, but not as a row
    expect(callbacks.onFindPage).toHaveBeenLastCalledWith(500);
    view.setItems([tail], { older: true, newer: false });
    expect([count(), current()]).toEqual(["1/1", "clear"]);
  });

  it("drops the answer to an older query, and tells a failure", async () => {
    show(text("10:0", "one two"));
    view.openFind();
    let late!: (value: object) => void;
    callbacks.onFind.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    type("one");
    await vi.advanceTimersByTimeAsync(250);
    await search("two", text("10:0", "one two"));
    late({ items: [text("10:0", "one two")], more: true });
    await vi.advanceTimersByTimeAsync(0);
    expect([count(), current()]).toEqual(["1/1", "two"]);
    callbacks.onFind.mockRejectedValueOnce({ code: "io_error" });
    type("x");
    await vi.advanceTimersByTimeAsync(250);
    expect(count()).toBe("Can't search");
  });

  it("closes with Esc, and when the Chat leaves the screen or changes its session", async () => {
    const open = async (): Promise<void> => {
      show(text("10:0", "needle"));
      view.openFind();
      await search("needle", text("10:0", "needle"));
      expect(current()).toBe("needle");
    };
    const isClosed = (): void => expect([all(".find-bar").length, marks.size]).toEqual([0, 0]);
    await open();
    press(field(), "Escape");
    isClosed();
    expect(document.activeElement).toBe(one(".chat__composer textarea"));
    await open();
    show();
    isClosed();
    await open();
    view.place(null);
    isClosed();
    view.openFind(); // hidden
    isClosed();
  });
});

describe("readable rows", () => {
  const shows = (selector: string): string[] => all(selector).map((n) => n.textContent ?? "");

  it("shows the command in the row, and the description in the title and the open row", () => {
    show(tool("t", { detail: "npm test", description: "Run tests" }));
    expect(one(".chat-detail").textContent).toBe("npm test");
    expect(one(".chat-detail").title).toBe("Run tests\nnpm test");
    expect(one("summary").lastElementChild).toBe(one(".chat-tool__state"));
    one("details").dispatchEvent(new Event("toggle"));
    (one("details") as HTMLDetailsElement).open = true;
    one("details").dispatchEvent(new Event("toggle"));
    expect(one(".chat-tool__description").textContent).toBe("Run tests");
  });

  it("shows the last 3 lines of a failure outside the closed row", () => {
    show(tool("t", { state: "failed", output: "Exit code 1\na\nb\n\nc\n  \nd\n" }));
    expect(shows(".chat-error > div")).toEqual(["b", "c", "d"]);
    expect(one(".chat-error").closest("details")).toBeNull();
    show(tool("t", { state: "failed", output: "Exit code 1\n" }, "t2"));
    expect(all(".chat-error")).toEqual([]);
    show(tool("t", { state: "refused", output: "no" }, "t3"));
    expect(all(".chat-error")).toEqual([]);
  });

  it("marks remarks and the answer without a new node", () => {
    const items = [text("r"), tool("t"), text("a")];
    view.setItems(items, { older: false, newer: false, live: true });
    const nodes = all(".chat-text");
    expect(nodes.map((n) => n.className)).toEqual(["chat-text is-remark", "chat-text"]);
    show(...items);
    expect(all(".chat-text")).toEqual(nodes);
    expect(nodes[1].className).toBe("chat-text is-answer");
    view.setItems([...items, tool("t2")], { older: false, newer: false, live: true });
    expect(nodes[1].className).toBe("chat-text is-remark");
  });
});

describe("request", () => {
  const code = (value: string) => ({ kind: "code" as const, text: value });
  it("shows one request with its title, and keeps the node on the same request", () => {
    const long = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
    const title = "Claude wants to run this command";
    const request = { title, calls: [{ title, parts: [code(long)] }] };
    view.setFooter("blocked", { title: "Not seen", calls: [] });
    expect(one(".chat__footer-text").textContent).toBe("Not seen");
    view.setFooter("blocked", request);
    expect(all(".chat-request__title")).toEqual([]); // not two times
    expect(one(".chat__footer-title").textContent).toBe(request.title);
    expect(one(".chat-request__code").textContent).toBe(long); // never cut
    const node = one(".chat-request");
    view.setFooter("blocked", { ...request });
    expect(one(".chat-request")).toBe(node);
    Object.defineProperty(one(".chat-request"), "scrollHeight", { value: 500 });
    resize();
    expect(one(".chat-request__more").textContent).toBe("Scroll to see all of it ↓");
    one(".chat__footer .btn").click();
    expect(callbacks.onTerminal).toHaveBeenCalledTimes(1);
    view.setFooter("normal");
    expect(one(".chat__footer").hidden).toBe(true);
  });

  describe("options", () => {
    it("dismisses only a question that shows its options", () => {
      show(answer());
      now += 500;
      one(".chat-request__bar [data-choice='0']").click();
      expect(callbacks.onAnswer.mock.lastCall?.[1]).toBe(0);
      show(null);
      expect(all(".chat-request__bar [data-choice]")).toEqual([]);
    });

    const request = { title: "Claude asks", calls: [{ title: "Claude asks", parts: [{ kind: "text" as const, text: "Which?" }] }] };
    const opt = (number: number, label: string, checked: boolean | null = null, typed = false) => ({ number, label, description: "", checked, typed });
    const answer = (over: Partial<Answer> = {}): Answer => ({ request, options: [opt(1, HTML), opt(2, "Blue"), opt(3, "Type something else", null, true)], submit: null, key: "q1", dialog: "d", ...over });
    const show = (a: Answer | null, busy = false) => view.setFooter("blocked", request, a, busy);
    const choices = () => all(".chat-answer [data-choice]");
    let now = 0;
    beforeEach(() => {
      now = 1000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
    });
    afterEach(() => vi.mocked(performance.now).mockRestore());

    it("sends the number of the option, and opens a box for a typed one", () => {
      const a = answer();
      show(a);
      now += 500;
      expect(all(".chat-answer__label")[0].textContent).toBe(HTML);
      choices()[1].click();
      expect(callbacks.onAnswer.mock.calls).toEqual([[a, 2]]);
      choices()[2].click();
      expect(callbacks.onTerminal).not.toHaveBeenCalled();
      const input = (one(".chat-answer__input") as HTMLInputElement);
      input.value = " dark green ";
      input.dispatchEvent(new Event("input"));
      // A new footer keeps the box and its text.
      show(answer(), true);
      show(answer());
      expect((one(".chat-answer__input") as HTMLInputElement).value).toBe(" dark green ");
      (one(".chat-answer__write") as HTMLFormElement).requestSubmit();
      expect(callbacks.onAnswer.mock.calls[1]).toEqual([answer(), 3, "dark green"]);
      show(answer({ key: "q2" }));
      expect(all(".chat-answer__input")).toHaveLength(0);
    });

    it("takes no click on a question that just came, or while an answer is on its way", () => {
      show(answer());
      choices()[0].click();
      now += 500;
      show(answer({ key: "q2" }));
      choices()[0].click(); // the second click of a double click
      show(answer({ key: "q2" }), true);
      now += 500;
      choices()[0].click();
      expect(callbacks.onAnswer).not.toHaveBeenCalled();
      show(answer({ key: "q2" }));
      choices()[0].click();
      expect(callbacks.onAnswer).toHaveBeenCalledTimes(1);
    });

    it("keeps the focus on a checkbox, but not on an option of the next question", () => {
      const boxes = (checked: boolean) => answer({ options: [opt(1, "Apple", checked), opt(2, "Lime", false)], submit: "Next" });
      show(boxes(false));
      now += 500;
      choices()[0].focus();
      show(boxes(true));
      expect(document.activeElement).toBe(choices()[0]);
      expect(choices()[0].getAttribute("aria-checked")).toBe("true");
      one(".chat-request__bar [data-choice=submit]").click();
      expect(callbacks.onAnswer.mock.lastCall?.[1]).toBeNull();
      show(answer({ key: "q2" }));
      expect(document.activeElement).toBe(one(".chat-request"));
      show(null);
      expect(choices()).toEqual([]);
    });
  });

  it("names each of two requests", () => {
    const calls = [
      { title: "A", parts: [code("a")] },
      { title: "B", parts: [{ ...code("b"), label: "Old text" }] },
    ];
    view.setFooter("blocked", { title: "One of", calls });
    expect(one(".chat__footer-title").textContent).toBe("One of");
    expect(all(".chat-request__title").map((n) => n.textContent)).toEqual(["A", "B"]);
    expect(one(".chat-request__label").textContent).toBe("Old text");
  });
});

describe("queue", () => {
  const messages = ["create circle", "create square", "create triangle"].map((value, id) => ({ id, text: value, failed: null as string | null }));
  const queue = (over: Partial<Parameters<ChatView["setQueue"]>[0]> = {}): void =>
    setQueue({ messages, status: "working", ...over });
  const removers = (): HTMLElement[] => all('.chat__queue [aria-label^="Remove"]');
  const title = (): string[] => all(".chat__queue-title span").map((n) => n.textContent ?? "");
  const rows = (): string[] => all(".chat__queue-row").map((n) => n.textContent ?? "");

  it("removes the middle one and moves the focus to the next X, then to the box", () => {
    queue();
    expect(title()).toEqual(["3 queued", "Sends when Claude finishes"]);
    expect(removers()[1].getAttribute("aria-label")).toBe("Remove from queue: create square");
    let left = messages;
    callbacks.onUnqueue.mockImplementation((id: number) => queue({ messages: (left = left.filter((m) => m.id !== id)) }));
    removers()[1].click();
    expect(all(".chat__queue-text").map((n) => n.textContent)).toEqual(["create circle", "create triangle"]);
    expect(document.activeElement).toBe(removers()[1]);
    removers()[1].click();
    expect(document.activeElement).toBe(one(".chat__composer textarea"));
    removers()[0].click();
    expect(one(".chat__queue").hidden).toBe(true);
  });

  it("moves only a message that is new in the queue", () => {
    queue({ messages: messages.slice(0, 2) });
    expect(moved(() => queue({ sendingId: 0 }))).toEqual(["create triangleSend now"]);
  });

  it("shows each state", () => {
    queue({ sendingId: 0, status: "idle" });
    expect(rows()[0]).toBe("create circleSending");
    expect(removers()).toHaveLength(2);
    expect((all(".chat__queue .chat-link") as HTMLButtonElement[]).every((b) => b.disabled)).toBe(true);
    queue({ status: "blocked" });
    expect(title()[1]).toBe("Waits for your answer");
    expect([all(".chat__queue .chat-link").length, removers().length]).toEqual([0, 3]);
    queue({ status: null });
    expect(title()[1]).toBe("Stopped");
    expect([all(".chat__queue .chat-link").length, removers().length]).toEqual([0, 3]);
    queue({ status: "idle", error: "Not sent." });
    expect(title()[1]).toBe("Stopped");
    expect(one(".chat__queue").lastElementChild?.textContent).toBe("Not sent.");
    queue({ status: "idle", error: "Not sent.", messages: messages.map((m, i) => ({ ...m, failed: i === 1 ? "Not sent." : null })) });
    expect(one(".chat__queue-row.is-failed").textContent).toContain("create square"); // the X of this one starts the queue
    all(".chat__queue-row .chat-link")[1].click();
    expect(callbacks.onSendNow).toHaveBeenCalledWith(1);
  });

  it("does not move the focus to the X of another message when one goes", () => {
    queue();
    removers()[0].focus();
    queue({ sendingId: 0 });
    expect(document.activeElement).toBe(one(".chat__composer textarea"));
    removers()[1].focus();
    queue({ messages: messages.slice(1) });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove from queue: create triangle");
  });

  it("keeps the draft", () => {
    view.setDraft("half");
    queue();
    queue({ sendingId: 0 });
    view.setFooter("blocked");
    expect(view.draft()).toBe("half");
  });
});

describe("files", () => {
  const box = (): HTMLTextAreaElement => one(".chat__composer textarea") as HTMLTextAreaElement;
  const names = (): string[] => all(".chat-chip__name").map((n) => n.textContent ?? "");
  const removers = (): HTMLElement[] => all(".chat-chip .icon-btn");
  const note = (): string => one(".chat__note").textContent ?? "";
  const sendButton = (): HTMLButtonElement => one(".chat__actions .btn") as HTMLButtonElement;
  const png = (name: string): File => new File(["x"], name, { type: "image/png" });
  /** Gives true for a normal paste. */
  const paste = (text: string, ...files: File[]): boolean => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { files, getData: () => text } });
    return box().dispatchEvent(event);
  };

  it("shows the draft as text and chips, and gives the same draft back", () => {
    const draft = 'see @src/x.ts first @/a/b.txt @"/a/red box.png"';
    view.setDraft(draft);
    expect([box().value, names()]).toEqual(["see @src/x.ts first", ["b.txt", "red box.png"]]);
    expect(all(".chat-chip").map((n) => n.title)).toEqual(["/a/b.txt", "/a/red box.png"]);
    expect(view.draft()).toBe(draft);
    sendButton().click();
    expect(callbacks.onSend).toHaveBeenLastCalledWith(draft);
    view.setSending(true);
    view.setSending(false);
    view.setNote("Not sent."); // a failed send
    expect([view.draft(), names().length]).toEqual([draft, 2]);
    all(".chat-chip__name")[1].click();
    expect(callbacks.onReveal).toHaveBeenCalledWith("/a/red box.png");
  });

  it("sends only chips, and keeps what the user adds during the send", () => {
    expect(one(".chat-chips").hidden).toBe(true);
    view.addFiles(["/a/b.txt", "/a/b.txt"]);
    expect(document.activeElement).toBe(box());
    expect([sendButton().disabled, view.draft()]).toEqual([false, "@/a/b.txt"]);
    box().value = "and this";
    view.addFiles(["/a/c.txt"]);
    view.sent("@/a/b.txt");
    expect(view.draft()).toBe("and this @/a/c.txt");
  });

  it("keeps the reason of a failed send when an image is ready", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no")));
    paste("", png("p1.png"));
    view.setNote("Not sent.");
    await flush();
    expect([note(), names()]).toEqual(["Not sent.", ["p1.png"]]);
  });

  it("does not make a chip of a path that the user types during a send", () => {
    view.setDraft("hi @/a/b.txt");
    sendButton().click();
    box().value = "hi, look at @src/ma";
    view.sent("hi @/a/b.txt");
    expect([box().value, names()]).toEqual([", look at @src/ma", []]);
  });

  it("removes a chip with its X or with Backspace in an empty box", () => {
    view.addFiles(["/a/1.txt", "/a/2.txt", "/a/3.txt"]);
    expect(removers()[1].getAttribute("aria-label")).toBe("Remove 2.txt");
    removers()[1].click();
    expect(names()).toEqual(["1.txt", "3.txt"]);
    expect(document.activeElement).toBe(removers()[1]);
    removers()[1].click();
    expect(document.activeElement).toBe(box());
    const back = (init = {}): boolean => box().dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true, ...init }));
    view.setDraft("a @/a/1.txt");
    back();
    box().value = "";
    back({ repeat: true }); // the key that emptied the box
    expect(names()).toEqual(["1.txt"]);
    back();
    expect([names(), one(".chat-chips").hidden, sendButton().disabled]).toEqual([[], true, true]);
  });

  it("adds pasted images as chips, and Send waits for them", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 40, height: 20, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:thumb");
    view.setDraft("look");
    expect(paste("", png("p1.png"), png("p2.png"))).toBe(false);
    expect([note(), sendButton().disabled]).toEqual(["Adding the image", true]);
    box().dispatchEvent(new Event("input"));
    box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(note()).toBe("Adding the image");
    expect(callbacks.onSend).not.toHaveBeenCalled();
    await flush();
    expect([note(), sendButton().disabled, view.draft()]).toEqual(["", false, "look @/c/p1.png @/c/p2.png"]);
    expect(all(".chat-chip__thumb").map((n) => n.getAttribute("src"))).toEqual(["data:thumb", "data:thumb"]);
  });

  it("adds an image file that Finder copied with its name or path as text", async () => {
    expect(paste("p1.png", png("p1.png"))).toBe(false);
    expect(paste("/a/p1.png\r/a/p2.png", png("p1.png"), png("p2.png"))).toBe(false);
  });

  it("leaves a paste of text alone, also with an image", async () => {
    expect(paste("hello")).toBe(true);
    expect(paste("hello", png("p.png"))).toBe(true);
    expect(paste("p.png\nnotes", png("p.png"))).toBe(true);
    expect(paste("", new File(["x"], "a.pdf", { type: "application/pdf" }))).toBe(true);
    await flush();
    expect(callbacks.savePastedImage).not.toHaveBeenCalled();
    expect(names()).toEqual([]);
  });

  it("tells why an image does not go in, and keeps the text and the other image", async () => {
    view.setDraft("look");
    callbacks.savePastedImage.mockRejectedValueOnce({ code: "too_large" });
    paste("", png("big.png"), png("p3.png"));
    await flush();
    expect(note()).toBe("Can't add this image. The limit is 20 MB and 50 megapixels.");
    expect(view.draft()).toBe("look @/c/p3.png");
    expect(all(".chat-chip .codicon-file")).toHaveLength(1); // no picture could be made
  });

  it("shows the name and the folder in a tile, and keeps the focus of a tile that stays", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no")));
    view.addFiles(["/work/docs/a.txt", "C:\\work\\b.txt", "/cache/chat-images/pasted-20260101-100000-1.png"]);
    expect(all(".chat-chip__from").map((n) => n.textContent)).toEqual(["docs", "work", "Pasted image"]);
    const remover = removers()[0];
    remover.focus();
    paste("", png("p1.png"));
    await flush();
    expect(names()).toHaveLength(4);
    expect(document.activeElement).toBe(remover);
    view.setDraft('@"C:\\work\\b.txt" @/work/docs/a.txt @/x/c.txt'); // another order
    expect(names()).toEqual(["b.txt", "a.txt", "c.txt"]);
    expect(removers()[1]).toBe(remover);
  });

  it("opens the file dialog once at a time", async () => {
    let close = (): void => {};
    callbacks.onPickFiles.mockImplementation(() => new Promise<void>((resolve) => (close = resolve)));
    const add = one('[aria-label="Add files"]');
    add.click();
    add.click();
    expect(callbacks.onPickFiles).toHaveBeenCalledTimes(1);
    close();
    await flush();
    add.click();
    expect(callbacks.onPickFiles).toHaveBeenCalledTimes(2);
  });

  it("shows the number of files over the box", () => {
    const drop = one(".chat__drop");
    expect(drop.hidden).toBe(true);
    view.setDrop(2);
    expect([drop.hidden, drop.textContent]).toEqual([false, "Drop to add 2 files"]);
    view.setDrop(1);
    expect(drop.textContent).toBe("Drop to add 1 file");
    view.setDrop(0);
    expect(drop.hidden).toBe(true);
    view.setFooter("suspended"); // the box is gone, and the drop state with it
    view.setDrop(2);
    expect(drop.closest("[hidden]")).toBe(one(".chat__composer"));
  });

  it("shows names in the queue", () => {
    const text = 'fix @"/a/red box.png" and @/a/b.txt';
    setQueue({ messages: [{ id: 1, text, failed: null }], sendingId: null, error: null, status: "working" });
    const label = one(".chat__queue-text");
    expect([label.textContent, label.title]).toEqual(["fix red box.png and b.txt", text]);
    expect(one('.chat__queue [aria-label^="Remove"]').getAttribute("aria-label")).toBe("Remove from queue: fix red box.png and b.txt");
  });

  it("shows a mention in a sent message as a link", () => {
    show(item("u", { kind: "user", text: 'see @"/a/<b>x</b> 1.png", then ask a@b.com or @kim.', images: [image(0)] }));
    const link = one(".chat-user__text button");
    expect([link.textContent, link.title]).toEqual(["b> 1.png", "/a/<b>x</b> 1.png"]);
    expect(one(".chat-user__text").textContent).toBe("see b> 1.png, then ask a@b.com or @kim.");
    expect(all(".chat-user .chat-tile")).toHaveLength(1);
    link.click();
    expect(callbacks.onReveal).toHaveBeenCalledWith("/a/<b>x</b> 1.png");
  });

  it("builds a bounded number of links", () => {
    const text = "@/a ".repeat(5000);
    show(item("u", { kind: "user", text, images: [] }));
    expect(all(".chat-user__text button")).toHaveLength(200);
    expect(one(".chat-user__text").textContent).toBe("a ".repeat(200) + "@/a ".repeat(4800));
  });
});

describe("send button and the line under the box", () => {
  const button = (): HTMLButtonElement => one(".chat__send") as HTMLButtonElement;
  const send = (): unknown[] => [button().getAttribute("aria-label"), button().disabled, button().classList.contains("is-wide")];
  const line = (): string[] => all(".chat__foot span").map((n) => n.textContent ?? "");
  const queue = (status: "idle" | "working" | "blocked", count = 0): void =>
    setQueue({ messages: Array.from({ length: count }, (_, id) => ({ id, text: "x", failed: null })), sendingId: null, error: null, status });
  const SEND = "Return to send, Shift-Return for a new line";

  it("tells what Return does in each state", () => {
    queue("idle");
    expect([send(), line()]).toEqual([["Send", true, false], ["", ""]]);
    view.setDraft("hi");
    expect([send(), line()]).toEqual([["Send", false, false], ["", SEND]]);
    queue("working");
    expect([send(), line()]).toEqual([["Queue", false, true], ["", "Return to queue"]]);
    queue("blocked");
    expect([send(), line()]).toEqual([["Queue", false, true], ["Messages wait until you answer", "Return to queue"]]);
    queue("idle", 1); // another message goes first
    expect([send(), line()]).toEqual([["Queue", false, true], ["", "Return to queue"]]);
    view.setDraft("");
    expect([send(), line()]).toEqual([["Queue", true, false], ["", "Ctrl+Enter to send the next message now"]]);
    queue("idle");
    view.addFiles(["/a/b.txt"]);
    expect([send(), line()]).toEqual([["Send", false, false], ["", SEND]]);
    view.setSending(true);
    expect([button().textContent, ...send()]).toEqual(["Sending", "Sending", true, true]);
    view.setFooter("suspended");
    expect(one(".chat__foot").hidden).toBe(true);
  });

  it("marks an error, but not a hint", () => {
    const isError = (): boolean => one(".chat__note").classList.contains("is-error");
    view.setNote("Not sent.");
    expect(isError()).toBe(true);
    view.setNote("Queued.", "info");
    expect(isError()).toBe(false);
    view.setNote("");
    expect(isError()).toBe(false);
  });

  it("has the queue, then the request, then the box, then the line", () => {
    const parts = Array.from(view.el.children, (n) => n.classList[0]);
    expect(parts).toEqual(["chat__header", "chat__body", "chat__facts", "chat-git", "chat__live", "chat__queue", "chat__footer", "chat__composer", "chat__foot", "shot-sr", "shot-sr", "chat-slash"]);
  });
});

describe("message rows", () => {
  const at = (day: number, hour: number, minute = 0): string => new Date(2026, 0, day, hour, minute).toISOString();
  const said = (key: string, time: string): ChatItem => item(key, { kind: "text", markdown: key }, key, time);
  const asked = (key: string, time: string): ChatItem => item(key, { kind: "user", text: key, images: [] }, key, time);
  const heads = (): string[] => all(".chat-head").map((n) => n.textContent ?? "");
  const days = (): string[] => all(".chat-day").map((n) => n.textContent ?? "");
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 10, 12));
  });

  it("shows a head on a user message and on the first item of Claude after it", () => {
    show(asked("a", at(10, 9, 5)), said("b", at(10, 14, 31)), said("c", at(10, 14, 32)), asked("d", ""), tool("e"));
    expect(heads()).toEqual(["YYou09:05", "CClaude14:31", "YYou", "CClaude"]);
    expect(all(".chat-head__time")[1].title).toContain("2026");
    expect(all(".chat-user .chat-head")).toHaveLength(2);
    expect(all(".chat-head")[1].nextElementSibling?.textContent).toBe("b");
  });

  it("shows a line for each day", () => {
    show(said("a", at(2, 9)), said("b", at(9, 9)), said("c", at(9, 23, 59)), tool("t"), said("d", at(10, 0, 1)), said("e", "no date"));
    expect(days()).toEqual([expect.stringContaining("2026"), "Yesterday", "Today"]);
    expect(all(".chat-day")[2].nextElementSibling?.textContent).toBe("d");
  });

  it("moves the marks for an older page, and keeps the nodes of the items", () => {
    show(said("b", at(10, 9)), said("c", at(10, 10)));
    const old = all(".chat-text");
    expect([heads(), days()]).toEqual([[], ["Today"]]);
    show(asked("a", at(10, 8)), said("b", at(10, 9)), said("c", at(10, 10)));
    expect(all(".chat-text")).toEqual(old);
    expect([heads(), days()]).toEqual([["YYou08:00", "CClaude09:00"], ["Today"]]);
    expect(one(".chat-day").nextElementSibling?.className).toBe("chat-user");
  });

  it("copies the raw text of a message, and shows a check for a moment", async () => {
    show(item("u", { kind: "user", text: "see @/a/b.txt", images: [] }), text("m", "**bold** <b>x</b>"), tool("t"));
    const copies = all(".chat-tools button:not(.chat-reply)");
    expect(copies.map((n) => n.getAttribute("aria-label"))).toEqual(["Copy message", "Copy message"]);
    for (const copy of copies) copy.click();
    await flush();
    expect(vi.mocked(writeToClipboard).mock.calls).toEqual([["see @/a/b.txt"], ["**bold** <b>x</b>"]]);
    expect(copies[1].querySelector(".codicon-check")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1600);
    expect(copies[1].querySelector(".codicon-copy")).not.toBeNull();
    vi.mocked(writeToClipboard).mockResolvedValueOnce(false);
    copies[1].click();
    await flush();
    expect(copies[1].getAttribute("aria-label")).toBe("Couldn't copy");
  });
});

describe("edit of a queued message", () => {
  const messages = ["one", "two"].map((text, id) => ({ id, text, failed: null }));
  const click = (label: string): void => one(`[aria-label="${label}"]`).click();
  const title = (): string => one(".chat__queue-state").textContent ?? "";

  it("puts the message in the box, and brings the draft back", () => {
    setQueue({ messages });
    click("Edit: two");
    expect(callbacks.onEdit).toHaveBeenCalledWith(1);
    view.setDraft("half @/a/b.txt");
    view.startEdit("two @/c/d.png");
    setQueue({ messages, editingId: 1 });
    expect([field().value, one(".chat-chip").title, document.activeElement]).toEqual(["two", "/c/d.png", field()]);
    expect([one(".chat__edit").hidden, one(".chat__send").textContent, title()]).toEqual([false, "Save", "Waits for your edit"]);
    expect(one(".chat__queue-sending").textContent).toBe("Editing");
    expect(all('[aria-label^="Edit:"], .chat__queue .chat-link')).toEqual([]);
    expect(view.draft()).toBe("half @/a/b.txt"); // a Chat that closes now keeps this
    field().value = "three";
    press(field(), "Enter");
    expect(callbacks.onEndEdit).toHaveBeenLastCalledWith("three @/c/d.png");
    expect(callbacks.onSend).not.toHaveBeenCalled();
    press(field(), "Escape");
    expect(callbacks.onEndEdit).toHaveBeenLastCalledWith(null);
    view.endEdit();
    expect([view.draft(), one(".chat__edit").hidden]).toEqual(["half @/a/b.txt", true]);
    press(field(), "Escape");
    expect(callbacks.onEndEdit).toHaveBeenCalledTimes(2);
  });

  it("does not save an empty text, also with a quote", () => {
    view.startEdit("Replying to your message from 14:31:\n> x\n\ntwo");
    expect(one(".chat-quote").hidden).toBe(false);
    field().value = " ";
    field().dispatchEvent(new Event("input"));
    press(field(), "Enter");
    expect(callbacks.onEndEdit).not.toHaveBeenCalled();
    view.endEdit();
    expect([one(".chat-quote").hidden, view.draft()]).toEqual([true, ""]);
  });

  it("takes a message that goes during the edit out of the draft, not out of the edit", () => {
    view.setDraft("hello");
    press(field(), "Enter");
    view.startEdit("hello two");
    view.sent("hello");
    expect([field().value, view.draft()]).toEqual(["hello two", ""]);
  });

  it("adds a late image to the draft that it was for", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => Promise.reject(new Error("no"))));
    let done!: (path: string) => void;
    callbacks.savePastedImage.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    const paste = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: { files: [new File(["x"], "a.png", { type: "image/png" })], getData: () => "" },
    });
    field().dispatchEvent(paste);
    view.startEdit("two");
    done("/c/a.png");
    await flush();
    expect(all(".chat-chip")).toEqual([]);
    view.endEdit();
    expect(view.draft()).toBe("@/c/a.png");
  });
});

describe("reply", () => {
  const time = new Date(2026, 0, 10, 14, 31).toISOString();
  const FORM = "Replying to your message from 14:31:\n> first\n>\n> see (at)README.md\n\n";
  const claude = (key: string, markdown: string): ChatItem => item(key, { kind: "text", markdown }, key, time);
  const mine = (key: string, value: string): ChatItem => item(key, { kind: "user", text: value, images: [] }, key, time);
  const card = (): (string | null)[] => all(".chat-quote__text > span").map((n) => n.textContent);

  it("quotes a message in the box, and sends the quote before the text", () => {
    show(claude("a", "first\n\nsee @README.md"));
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    one(".chat-reply").dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    one(".chat-reply").click();
    expect([card(), document.activeElement]).toEqual([["Reply to Claude, 14:31", "first"], field()]);
    press(field(), "Enter");
    expect(callbacks.onSend).not.toHaveBeenCalled(); // a quote alone is no message
    field().value = "why?";
    press(field(), "Escape");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenCalledWith(`${FORM}why?`);
    view.sent(`${FORM}why?`);
    expect([view.draft(), one(".chat-quote").hidden]).toEqual(["", true]);
    view.setDraft(`${FORM}why? @/a/b.txt`);
    expect([card()[1], field().value, one(".chat-chip").title]).toEqual(["first", "why?", "/a/b.txt"]);
    one('[aria-label="Remove the quote"]').click();
    expect(view.draft()).toBe("why? @/a/b.txt");
  });

  it("quotes only the selection inside the message", () => {
    show(mine("u", "one two three"), claude("a", "other"));
    const node = one(".chat-user__text").firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 4, node, 7);
    all(".chat-reply")[0].click();
    expect(card()).toEqual(["Reply to your message, 14:31", "two"]);
    all(".chat-reply")[1].click(); // the selection is in another message
    expect(card()).toEqual(["Reply to Claude, 14:31", "other"]);
  });

  describe("the right-click menu", () => {
    const menuItems = () => Array.from(document.querySelectorAll<HTMLElement>(".menu .menu-item"));
    const labels = () => menuItems().map((n) => n.textContent);
    const rightClick = (target: Element, between = () => {}): void => {
      target.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true }));
      between();
      target.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    };
    const select = (from: number, to: number): void => {
      const node = one(".chat-user__text").firstChild!;
      window.getSelection()!.setBaseAndExtent(node, from, node, to);
    };

    it("replies to the whole message, also when WebKit selects the word under the pointer", () => {
      show(mine("u", "one two three"));
      rightClick(one(".chat-user__text"), () => select(4, 7));
      expect(labels()).toEqual(["Reply", "Copy Message"]);
      menuItems()[0].click();
      expect([card(), document.activeElement, menuItems().length]).toEqual([["Reply to your message, 14:31", "one two three"], field(), 0]);
    });

    it("offers the selection that the user made", async () => {
      show(mine("u", "one two three"), claude("a", "**other**"));
      select(4, 7);
      rightClick(one(".chat-user__text"));
      expect(labels()).toEqual(["Reply to Selection", "Copy Selection", "Copy Message"]);
      menuItems()[1].click();
      rightClick(one(".chat-text"));
      expect(labels()).toEqual(["Reply", "Copy Message"]);
      menuItems()[1].click();
      expect(vi.mocked(writeToClipboard).mock.calls.slice(-2)).toEqual([["two"], ["**other**"]]);
      select(0, 3);
      rightClick(one(".chat-user__text"));
      menuItems()[0].click();
      expect(card()[1]).toBe("one");
    });
  });

  it("keeps a new quote during a send, without the sent text", () => {
    show(claude("a", "one"), claude("b", "two"));
    all(".chat-reply")[0].click();
    field().value = "why?";
    press(field(), "Enter");
    const sent = callbacks.onSend.mock.lastCall![0] as string;
    all(".chat-reply")[1].click();
    view.sent(sent);
    expect([card()[1], field().value]).toEqual(["two", ""]);
  });

  it("shows a sent quote as a card, and goes to one message only", () => {
    show(claude("a", "**first** part"), claude("b", "second"), mine("u", "Replying to your message from 14:31:\n> first part\n\n<b>why</b>?"));
    expect(one(".chat-user__text").textContent).toBe("<b>why</b>?");
    const quote = one(".chat-user .chat-quote__text");
    expect(quote.title).toBe("first part");
    quote.click();
    expect(all(".is-found")).toEqual([all(".chat-text")[0]]);
    show(claude("c", "first part"), claude("d", "first part"), mine("v", "Replying to your message from 14:31:\n> first part\n\nx"));
    one(".chat-user .chat-quote__text").click();
    expect(all(".is-found")).toEqual([]);
  });

  it("shows only the text of the user in the queue", () => {
    setQueue({ messages: [{ id: 1, text: `${FORM}why?`, failed: null }] });
    expect(one(".chat__queue-text").textContent).toBe("why?");
    expect(all(".chat__queue-row > .codicon-reply")).toHaveLength(1);
  });
});

describe("stop", () => {
  const stopButton = (): HTMLButtonElement => one(".chat__stop") as HTMLButtonElement;
  const ctrlC = (target: Element, over: KeyboardEventInit = {}): boolean => press(target, "c", { code: "KeyC", ctrlKey: true, ...over });

  it("shows the button during a turn only", () => {
    const shows = (over: Partial<QueueState>): boolean => {
      setQueue(over);
      return !stopButton().hidden;
    };
    expect([shows({}), shows({ status: "blocked" }), shows({ status: null }), shows({ status: "working", ready: true })]).toEqual([false, false, false, false]);
    expect(shows({ status: "working" })).toBe(true);
    expect(stopButton().title).toBe("Stop (Ctrl+C)");
    stopButton().click();
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);
    setQueue({ status: "working", stopping: true });
    expect([stopButton().textContent, stopButton().disabled]).toEqual(["Stopping", true]);
  });

  it("takes the key in the whole Chat, one time, and leaves a selection to the copy", () => {
    expect(ctrlC(field())).toBe(false); // the page does nothing else with it
    ctrlC(view.el);
    expect(callbacks.onStop).toHaveBeenCalledTimes(2);
    ctrlC(field(), { repeat: true });
    ctrlC(field(), { shiftKey: true });
    field().value = "some text";
    field().focus();
    field().setSelectionRange(0, 4);
    expect(ctrlC(field())).toBe(true);
    field().setSelectionRange(4, 4);
    show(text("a", "words"));
    window.getSelection()!.selectAllChildren(one(".chat-text"));
    expect(ctrlC(view.el)).toBe(true);
    expect(callbacks.onStop).toHaveBeenCalledTimes(2);
  });
});

describe("a queue that waits", () => {
  const messages = [{ id: 7, text: "one", failed: null }];

  it("sends while only a background agent runs", () => {
    view.setDraft("hi");
    setQueue({ status: "working", ready: true });
    expect([one(".chat__foot span:first-child").textContent, one(".chat__send").title]).toEqual(["", "Send"]);
  });

  it("has Continue only when it stopped", () => {
    const go = (): HTMLElement | undefined => all(".chat__queue-title .chat-link")[0];
    setQueue({ messages, status: "working" });
    expect(go()).toBeUndefined();
    setQueue({ messages, error: "why" });
    expect(one(".chat__queue-state.is-stopped").textContent).toBe("Stopped");
    go()!.click();
    expect(callbacks.onSendNow).toHaveBeenCalledWith(7);
    setQueue({ messages, error: "why", status: "blocked" });
    expect(go()).toBeUndefined();
  });

  it("sends the next message with the key, only from an empty box", () => {
    const two = [...messages, { id: 8, text: "two", failed: null }];
    const key = (target: Element, over: KeyboardEventInit = {}): boolean => press(target, "Enter", { ctrlKey: true, ...over });
    const hint = (): string | null => one(".chat__keys").textContent;
    setQueue({ messages: two, status: "working" });
    expect(hint()).toBe("Ctrl+Enter to send the next message now");
    expect(key(field())).toBe(false);
    key(view.el);
    expect(callbacks.onSendNow.mock.calls).toEqual([[7], [7]]);
    key(field(), { repeat: true });
    key(field(), { shiftKey: true });
    key(field(), { ctrlKey: false });
    for (const over of [{ sendingId: 7 }, { status: "blocked" as const }, { status: null }, { stopping: true }, { editingId: 7 }]) {
      setQueue({ messages: two, status: "working", ...over });
      key(field());
    }
    setQueue({ status: "working" });
    key(field());
    expect(callbacks.onSendNow).toHaveBeenCalledTimes(2);
    setQueue({ messages: two, status: "working" });
    view.setDraft("three"); // a text goes to the queue, as with Enter
    expect(hint()).toBe("Return to queue");
    key(field());
    expect(callbacks.onSend).toHaveBeenCalledWith("three");
    expect(callbacks.onSendNow).toHaveBeenCalledTimes(2);
  });

  it("sends nothing while Cowbell asks", () => {
    view.setDraft("hi");
    view.setLocked(true);
    press(field(), "Enter");
    expect([callbacks.onSend.mock.calls.length, field().readOnly]).toEqual([0, true]);
    view.setLocked(false);
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);
  });
});

describe("images", () => {
  it("sizes the gallery by the number of images", () => {
    for (const [count, size] of [[1, "160px"], [3, "140px"], [5, "100px"], [10, "72px"]] as const) {
      show(images(count));
      expect(one(".chat-gallery").style.getPropertyValue("--tile")).toBe(size);
    }
  });

  it("shows 20 of 25 images until the click on +5", () => {
    show(images(25));
    expect(all(".chat-tile")).toHaveLength(20);
    const more = one(".chat-gallery__more");
    expect(more.textContent).toBe("+5");
    more.click();
    expect(all(".chat-tile")).toHaveLength(25);
    expect(all(".chat-gallery__more")).toEqual([]);
    expect(all(".chat-tile")[24].getAttribute("aria-label")).toBe("Enlarge image 25 of 25");
  });

  it("draws a tile once, keeps it on a scroll, and frees it when the Chat hides", async () => {
    show(images(3));
    await flush();
    expect(callbacks.loadImage).not.toHaveBeenCalled();
    const [tile] = all(".chat-tile");
    enter(tile);
    enter(tile);
    await flush();
    expect(callbacks.loadImage).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect([canvasOf(tile).width, canvasOf(tile).height]).toEqual([200, 125]); // 100 x 62.5 at DPR 2
    const source = drawImage.mock.calls[0][0] as HTMLImageElement;
    expect(source.hasAttribute("src")).toBe(false);
    leave(tile);
    enter(tile);
    await flush();
    expect([canvasOf(tile).width, drawImage.mock.calls.length]).toEqual([200, 1]);
    view.place(null);
    leave(tile);
    expect([canvasOf(tile).width, canvasOf(tile).height]).toEqual([0, 0]);
    enter(tile);
    await flush();
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  it("loads one image at a time and skips a tile that left", async () => {
    show(images(3));
    let finish = (): void => {};
    decode = () => new Promise((resolve) => (finish = resolve));
    const tiles = all(".chat-tile");
    enter(...tiles);
    await flush();
    expect(callbacks.loadImage).toHaveBeenCalledTimes(1);
    leave(tiles[1]);
    finish();
    await flush();
    expect(callbacks.loadImage.mock.calls.map(([i]) => i.index)).toEqual([0, 2]);
    show();
    finish();
    await flush();
    expect(drawImage).toHaveBeenCalledTimes(1);
  });

  it("draws again when a tile grows, not when it shrinks", async () => {
    vi.useFakeTimers();
    show(images(3));
    enter(all(".chat-tile")[0]);
    await flush();
    const resizeTo = async (width: number): Promise<void> => {
      tileWidth = width;
      resize();
      await vi.advanceTimersByTimeAsync(200);
      await flush();
    };
    await resizeTo(120);
    await resizeTo(60);
    expect(drawImage).toHaveBeenCalledTimes(1);
    await resizeTo(200);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(canvasOf(all(".chat-tile")[0]).width).toBe(400);
    await resizeTo(900); // 1800 px are more than the image has
    expect(canvasOf(all(".chat-tile")[0]).width).toBe(NATURAL.width);
    await resizeTo(2000);
    expect(drawImage).toHaveBeenCalledTimes(3);
  });

  it("shows a failed tile and goes on with the next", async () => {
    show(images(3));
    callbacks.loadImage.mockRejectedValueOnce({ code: "too_large" });
    const [first, second] = all(".chat-tile") as HTMLButtonElement[];
    enter(first, second);
    await flush();
    expect(first.textContent).toBe("Can't show this image");
    expect(first.disabled).toBe(true);
    expect(canvasOf(second).width).toBe(200);
  });

  it("gives a single image a caption with its size", async () => {
    show(images(1));
    expect(one("figcaption span").textContent).toBe("shot0.png");
    enter(one(".chat-tile"));
    await flush();
    expect(one("figcaption span").textContent).toBe("shot0.png · 1600 × 1000");
  });

  it("enlarges with the full size and drops it on close", async () => {
    show(images(3));
    all(".chat-tile")[1].click();
    const modal = document.querySelector(".chat-image-modal")!;
    expect(modal.querySelector("h2")?.textContent).toBe("shot1.png");
    await flush();
    const full = modal.querySelector("img")!;
    expect(full.getAttribute("src")).toBe("data:shot1.png");
    modal.querySelector<HTMLButtonElement>(".btn")!.click();
    expect(document.querySelector(".chat-image-modal")).toBeNull();
    expect(full.hasAttribute("src")).toBe(false);
  });

  describe("in a wide window", () => {
    let wide = true;
    const modal = (): Element | null => document.querySelector(".chat-image-modal");
    beforeEach(() => {
      wide = true;
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: wide && query === "(min-width: 1500px)" }));
      view.place(BOX);
      show(images(3));
    });

    it("shows the full size beside the chat, and Close drops it", async () => {
      all(".chat-tile")[1].click();
      await flush();
      expect(modal()).toBeNull();
      expect(view.el.classList.contains("has-preview")).toBe(true);
      expect(one(".chat-preview__name").textContent).toBe("shot1.png");
      const first = one(".chat-preview img");
      expect(first.getAttribute("src")).toBe("data:shot1.png");
      all(".chat-tile")[2].click(); // the next image takes its place
      await flush();
      expect(first.hasAttribute("src")).toBe(false);
      const second = one(".chat-preview img");
      expect(second.getAttribute("src")).toBe("data:shot2.png");
      one(".chat-preview .btn").click();
      expect(second.hasAttribute("src")).toBe(false);
      expect(view.el.classList.contains("has-preview")).toBe(false);
      expect(all(".chat-preview img")).toEqual([]);
    });

    it("drops the image with the chat, also while it loads", async () => {
      all(".chat-tile")[0].click();
      const loading = one(".chat-preview img");
      show();
      await flush();
      expect(loading.hasAttribute("src")).toBe(false);
      expect(view.el.classList.contains("has-preview")).toBe(false);
    });

    it("uses the dialog in a split, and in a narrower window", () => {
      view.place({ ...BOX, single: false });
      all(".chat-tile")[0].click();
      expect(modal()).not.toBeNull();
      modal()!.querySelector<HTMLButtonElement>(".btn")!.click();
      view.place(BOX);
      wide = false;
      all(".chat-tile")[0].click();
      expect(modal()).not.toBeNull();
      expect(view.el.classList.contains("has-preview")).toBe(false);
      modal()!.querySelector<HTMLButtonElement>(".btn")!.click();
    });
  });

  it("does not load an image into a closed dialog", async () => {
    show(images(3));
    all(".chat-tile")[0].click();
    const full = document.querySelector<HTMLImageElement>(".chat-image-modal img")!;
    document.querySelector<HTMLButtonElement>(".chat-image-modal .btn")!.click();
    await flush();
    expect(full.hasAttribute("src")).toBe(false);
  });

  it("previews a mentioned image only after the click", async () => {
    show(text("m", "See `build/after.png`."));
    expect(callbacks.loadImageFile).not.toHaveBeenCalled();
    one(".chat-mention .chat-link").click();
    expect(one("figcaption span").textContent).toBe("Loading after.png");
    enter(one(".chat-tile"));
    await flush();
    expect(callbacks.loadImageFile).toHaveBeenCalledWith("build/after.png");
    expect(one("figcaption span").textContent).toBe("after.png · 1600 × 1000");
  });

  it("tells why a mentioned image does not show", async () => {
    const reasons: [string, string[]][] = [
      ["not_found", ["Can't find after.png", "Claude named it build/after.png."]],
      ["outside_root", ["Cowbell only previews images in this project."]],
      ["too_large", ["Can't show this image"]],
    ];
    for (const [code, lines] of reasons) {
      show();
      show(text("m", "See build/after.png"));
      callbacks.loadImageFile.mockRejectedValueOnce({ code, message: "" });
      one(".chat-mention .chat-link").click();
      enter(one(".chat-tile"));
      await flush();
      expect(all(".chat-mention span").map((n) => n.textContent)).toEqual(lines);
    }
  });
});

describe("scroll place", () => {
  let scrollTop = 0;
  /** Each item is 100 px high in a log of 300 px. */
  const layout = (): void => {
    const log = one(".chat__log");
    const items = (): HTMLElement[] => all(".chat-text");
    Object.defineProperties(log, {
      clientHeight: { configurable: true, get: () => 300 },
      scrollHeight: { configurable: true, get: () => items().length * 100 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, items().length * 100 - 300));
        },
      },
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const index = items().indexOf(this as HTMLElement);
      return { top: index < 0 ? 0 : index * 100 - scrollTop } as DOMRect;
    });
  };
  const range = (from: number, to: number): ChatItem[] =>
    Array.from({ length: to - from }, (_, i) => text(`m${from + i}`));
  const scrollTo = (value: number): void => {
    one(".chat__log").scrollTop = value;
    one(".chat__log").dispatchEvent(new Event("scroll"));
  };

  it("keeps a match near the end in place, and follows again after Find closes", async () => {
    vi.useFakeTimers();
    Range.prototype.getBoundingClientRect = () => ({ top: 150, left: 0 }) as DOMRect; // the middle: no scroll
    const find = async (): Promise<void> => {
      view.openFind();
      const field = one(".find-bar__input") as HTMLInputElement;
      callbacks.onFind.mockResolvedValueOnce({ items: range(0, 10), more: false });
      field.value = "m9";
      field.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(250);
    };
    show(...range(0, 10));
    await find();
    press(one(".find-bar__input"), "Escape");
    show(...range(0, 12));
    expect(scrollTop).toBe(900);

    await find();
    scrollTo(900); // the event of the scroll to the match
    show(...range(0, 14));
    expect(scrollTop).toBe(900);
  });

  beforeEach(() => {
    scrollTop = 0;
    layout();
  });

  it("follows the end while the user is there", () => {
    show(...range(0, 10));
    expect(scrollTop).toBe(700);
    show(...range(0, 12));
    expect(scrollTop).toBe(900);
    expect(one(".chat__pill").hidden).toBe(true);
  });

  it("keeps the place and counts new messages", () => {
    show(...range(10, 20));
    scrollTo(350);
    show(...range(10, 21));
    expect(scrollTop).toBe(350);
    expect(one(".chat__pill").textContent).toBe("1 new message");
    show(...range(10, 24));
    expect(one(".chat__pill").textContent).toBe("4 new messages");
    view.setItems(range(5, 24), { older: true, newer: false }); // older lines are not new
    expect(scrollTop).toBe(850);
    expect(one(".chat__pill").textContent).toBe("4 new messages");
    one(".chat__pill").click();
    expect(scrollTop).toBe(1600);
    expect(one(".chat__pill").hidden).toBe(true);
    expect(callbacks.onNewest).not.toHaveBeenCalled();
  });

  it("keeps the place when the day line above the first message goes", () => {
    const time = new Date().toISOString();
    const items = (from: number, to: number): ChatItem[] => range(from, to).map((m) => ({ ...m, time }));
    show(...items(10, 20));
    // A day line takes 40 px.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("chat__log")) return { top: 0 } as DOMRect;
      const rows = all(".chat-day, .chat-text");
      const above = rows.slice(0, Math.max(0, rows.indexOf(this as HTMLElement)));
      return { top: above.reduce((sum, n) => sum + (n.classList.contains("chat-day") ? 40 : 100), 0) - scrollTop } as DOMRect;
    });
    scrollTo(0);
    const first = all(".chat-text")[0];
    show(...items(5, 20));
    expect(all(".chat-text")[5]).toBe(first);
    expect(first.getBoundingClientRect().top).toBe(40);
  });

  it("counts no new messages when a page of old ones reaches the end", () => {
    view.setItems(range(10, 20), { older: true, newer: true });
    scrollTo(350);
    view.setItems(range(15, 30), { older: true, newer: false });
    expect(one(".chat__pill").hidden).toBe(true);
  });

  it("clears the count when the user scrolls to the end", () => {
    show(...range(0, 10));
    scrollTo(100);
    show(...range(0, 11));
    scrollTo(780);
    expect(one(".chat__pill").hidden).toBe(true);
  });

  it("asks for older and newest lines", () => {
    view.setItems(range(0, 10), { older: true, newer: true });
    one(".chat__older").click();
    expect(callbacks.onOlder).toHaveBeenCalledTimes(1);
    expect(one(".chat__pill").textContent).toBe("Newest messages");
    one(".chat__pill").click();
    expect(callbacks.onNewest).toHaveBeenCalledTimes(1);
    show(...range(0, 10));
    expect(one(".chat__older").hidden).toBe(true);
    expect(scrollTop).toBe(700);
  });

  it("shows the facts, and goes to their rows", () => {
    const facts = { atLeast: false, files: 1, firstEdit: "m0", failures: 2, lastFailure: "m2", answer: "m4" };
    show(...range(0, 10));
    const labels = (): string[] => all(".chat-fact").filter((n) => !n.hidden).map((n) => n.textContent ?? "");
    expect(one(".chat__facts").hidden).toBe(true);
    view.setFacts(facts);
    expect(labels()).toEqual(["1 file edited here", "2 failures not fixed", "Start of answer ↑"]);
    all(".chat-fact")[2].click();
    expect(scrollTop).toBe(388);
    expect(labels()).toHaveLength(2); // it is in view now
    show(...range(0, 12));
    expect(scrollTop).toBe(388);
    all(".chat-fact")[1].click();
    expect(scrollTop).toBe(188);
    view.setFacts({ ...facts, atLeast: true });
    expect(labels()[0]).toBe("At least 1 file edited here");
    view.setFacts({ ...facts, files: 0, failures: 0 });
    expect(one(".chat__facts").hidden).toBe(true);
    scrollTo(700);
    expect(one(".chat__facts").hidden).toBe(false);
    view.setFacts(null);
    expect(one(".chat__facts").hidden).toBe(true);
  });

  it("stays at the end when the facts line makes the log lower", () => {
    show(...range(0, 10));
    Object.defineProperty(one(".chat__log"), "clientHeight", { configurable: true, get: () => (one(".chat__facts").hidden ? 300 : 260) });
    scrollTop = 660; // the end was 40 px higher
    view.setFacts({ atLeast: false, files: 1, firstEdit: "m0", failures: 0, lastFailure: null, answer: null });
    expect(scrollTop).toBe(700);
  });

  it("scrolls with the keys while the view has the focus", () => {
    show(...range(0, 10));
    view.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    expect(scrollTop).toBe(660);
    view.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
    expect(scrollTop).toBe(0);
  });
});

describe("frame", () => {
  it("places and hides the view", () => {
    view.place({ ...BOX, left: "10px", width: "300px", pillWidth: 82 });
    expect([view.el.style.left, view.el.style.width]).toEqual(["10px", "300px"]);
    expect(view.el.style.getPropertyValue("--chat-pill")).toBe("82px");
    expect(view.el.hidden).toBe(false);
    view.place(null);
    expect(view.el.hidden).toBe(true);
  });

  it("shows the header", () => {
    view.setHeader("blocked", "Fix the build", "3m");
    expect(one(".chat__title").textContent).toBe("Fix the build");
    expect(one(".chat__word").textContent).toBe("blocked");
    expect(one(".chat__age").textContent).toBe("3m");
    expect(all(".status-dot--blocked")).toHaveLength(1);
    all(".chat__switch button")[1].click();
    expect(callbacks.onTerminal).toHaveBeenCalledTimes(1);
  });

  it("shows each footer with its action", () => {
    const cases = [
      ["blocked", "Claude is waiting for your answer", "Answer in Terminal", "onTerminal"],
      ["suspended", "Suspended to save memory. The chat is safe. Resume to continue.", "Resume", "onResume"],
      ["ended", "Claude has exited. You can still read and copy this chat.", "Open Terminal", "onTerminal"],
    ] as const;
    for (const [footer, copy, label, callback] of cases) {
      view.setFooter(footer);
      callbacks[callback].mockClear();
      expect(one(".chat__footer-text").textContent).toBe(copy);
      expect(one(".chat__footer button").textContent).toBe(label);
      one(".chat__footer button").click();
      expect(callbacks[callback]).toHaveBeenCalledTimes(1);
    }
  });

  it("sends with Enter, but not with Shift, a repeat, an IME or an empty box", () => {
    view.setFooter("normal");
    const box = one(".chat__composer textarea") as HTMLTextAreaElement;
    const press = (init: KeyboardEventInit): boolean => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
    press({});
    view.setDraft("  \n");
    press({});
    expect((one(".chat__actions .btn") as HTMLButtonElement).disabled).toBe(true);
    view.setDraft("hello");
    expect(press({ shiftKey: true })).toBe(true); // the new line is the default action
    press({ repeat: true });
    press({ isComposing: true });
    press({ keyCode: 229 });
    expect(callbacks.onSend).not.toHaveBeenCalled();
    expect(press({})).toBe(false);
    expect(callbacks.onSend.mock.calls).toEqual([["hello"]]);
    view.setSending(true);
    press({});
    one(".chat__actions .btn").click();
    expect(callbacks.onSend).toHaveBeenCalledTimes(1);
    view.setSending(false);
    view.setNote("Not sent.");
    expect([view.draft(), one(".chat__note").textContent]).toEqual(["hello", "Not sent."]);
    view.setDraft("hello and more"); // typed during the send
    view.sent("hello");
    expect([view.draft(), one(".chat__note").textContent]).toEqual([" and more", ""]);
    view.sent("not in the box");
    expect(view.draft()).toBe(" and more");
  });

  it("closes the model menu with the view and with the message box", () => {
    const menu = (): Element | null => document.querySelector(".chat-models");
    const open = (): void => {
      view.setModel({ use: { model: "Opus 5.6", effort: "low" }, blocked: null, changing: false });
      one(".chat__model").click();
      expect(menu()).not.toBeNull();
    };
    open();
    view.place(null);
    expect(menu()).toBeNull();
    view.setModel({ use: { model: "Opus 5.6", effort: "max" }, blocked: null, changing: false });
    expect(menu()).toBeNull();
    view.place(BOX);
    open();
    view.setFooter("ended");
    expect(menu()).toBeNull();
    view.setFooter("normal");
    open();
    view.dispose();
    expect(menu()).toBeNull();
  });

  it("keeps the text and the focus over another footer", () => {
    view.focus();
    const box = one(".chat__composer textarea") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box);
    view.setDraft("half");
    view.setFooter("blocked"); // a message can wait in the queue
    expect([one(".chat__composer").hidden, one(".chat__footer").hidden]).toEqual([false, false]);
    expect(document.activeElement).toBe(box);
    view.setFooter("suspended");
    expect([one(".chat__composer").hidden, one(".chat__footer").hidden]).toEqual([true, false]);
    expect(document.activeElement).toBe(view.el);
    expect(view.addFiles(["/a/b"])).toBe(false);
    view.setFooter("normal");
    expect(document.activeElement).toBe(box);
    expect(view.draft()).toBe("half");
  });

  it("puts a path that cannot be a mention at the cursor, and takes the keys typed on the messages", () => {
    const box = one(".chat__composer textarea") as HTMLTextAreaElement;
    view.setDraft("see this");
    box.setSelectionRange(3, 3);
    expect(view.addFiles(['/a/"q".txt', "/a/b.txt"])).toBe(true);
    expect(view.draft()).toBe('see /a/"q".txt  this @/a/b.txt');
    view.el.focus();
    view.el.dispatchEvent(new KeyboardEvent("keydown", { key: "c", metaKey: true }));
    expect(document.activeElement).toBe(view.el);
    view.el.dispatchEvent(new KeyboardEvent("keydown", { key: "h" }));
    expect(document.activeElement).toBe(box);
  });

  it("shows each status in place of the log", () => {
    const cases = [
      ["empty", "Nothing here yet", "Your messages and the answers show here."],
      ["loading", "Opening the chat", "The newest messages show first."],
      ["unreadable", "Cowbell can't read this chat", "Claude Code may have changed its file format. The terminal still works."],
    ] as const;
    for (const [status, title, copy] of cases) {
      view.setStatus(status);
      expect(one(".chat__state strong").textContent).toBe(title);
      expect(one(".chat__state span").textContent).toBe(copy);
      expect(one(".chat__log").hidden).toBe(true);
    }
    one(".chat__state button").click();
    expect(callbacks.onTerminal).toHaveBeenCalledTimes(1);
    view.setStatus("ready");
    expect(one(".chat__log").hidden).toBe(false);
    expect(one(".chat__state").hidden).toBe(true);
  });

  it("stops loading after dispose", async () => {
    show(images(3));
    enter(...all(".chat-tile"));
    view.dispose();
    await flush();
    expect(drawImage).not.toHaveBeenCalled();
    expect(view.el.isConnected).toBe(false);
  });
});

describe("git card", () => {
  const card = (over: Partial<GitCard> = {}): GitCard => ({ key: "1:0", kind: "run", title: "Pushing", detail: "", steps: [{ label: "Push", state: "run" }], error: "", time: "0:01", ...over });

  it("changes only the time while the step runs, so its motion goes on", () => {
    view.setGit(card(), true);
    const spin = one(".chat-git__spin");
    view.setGit(card({ time: "0:02" }), true);
    expect(one(".chat-git__spin")).toBe(spin);
    expect([one(".chat-git__time").textContent, one(".chat-git__say").textContent]).toEqual(["0:02", "Pushing"]);
  });

  it("draws the tick once, and only after the work was on the screen", () => {
    const ok = card({ kind: "ok", title: "Pushed", steps: [] });
    view.setGit(ok, true);
    expect(all(".chat-git__mark.is-new")).toHaveLength(0);
    view.setGit(card(), true);
    view.setGit(ok, true);
    expect(all(".chat-git__mark.is-new")).toHaveLength(1);
    view.setGit(null, true);
    expect([one(".chat-git").hidden, one(".chat-git__say").textContent]).toEqual([true, ""]);
  });

  it("shows an error as text, with its two actions", () => {
    const bad = card({ kind: "bad", title: "Push failed. Your commit is safe on this computer.", error: HTML });
    view.setGit(bad, true);
    expect(one(".chat-git__error").textContent).toBe(HTML);
    expect(all(".chat-git img, .chat-git b")).toEqual([]);
    const [ask, close] = all(".chat-git button");
    ask.click();
    expect(callbacks.onFixGit).toHaveBeenCalledWith("1:0", "Push failed. Find the cause and fix it, then try again. Do not force push.");
    close.click();
    expect(callbacks.onCloseGit).toHaveBeenCalledWith("1:0");
    view.setGit(bad, false);
    expect(all(".chat-git button").map((b) => b.textContent)).toEqual(["Close"]);
  });

  it("goes to the question that a push waits for", () => {
    view.setFooter("blocked", { title: "Run?", calls: [{ title: "Run?", parts: [{ kind: "code", text: "git push" }] }] });
    view.setGit(card({ kind: "wait" }), false);
    one(".chat-git button").click();
    expect(document.activeElement).toBe(one(".chat-request"));
  });
});

describe("live line", () => {
  const state = (over: Partial<LiveState> = {}): LiveState => ({ kind: "tool", label: "Working", text: "Running ls · 0:01", total: "0:05", step: "1", ...over });
  const parts = (): (string | null)[] => ["label", "step", "total"].map((p) => one(`.chat__live-${p}`).textContent);
  const said = (): string => one(".chat__live-say").textContent ?? "";

  it("draws each state with its mark, and keeps markup as text", () => {
    view.setLive(state({ text: HTML }), false);
    expect(parts()).toEqual(["Working", HTML, "0:05"]);
    expect(all(".chat__live img, .chat__live b")).toEqual([]);
    expect(all(".chat__live-mark svg")).toHaveLength(1);
    view.setLive(state({ kind: "waits", label: "Waits for your answer", text: "", total: "" }), false);
    expect(all(".chat__live-mark i")).toHaveLength(1);
    view.setLive(state({ kind: "finished", label: "Finished" }), false);
    expect(one(".chat__live-mark").textContent).toBe("✓");
    view.setLive(state({ kind: "lost" }), false);
    expect(one(".chat__live-mark").textContent).toBe("?");
    view.setLive(null, false);
    expect([one(".chat__live").hidden, said()]).toEqual([true, ""]);
  });

  it("says a new state once, not each second or step", () => {
    view.setLive(state(), false);
    expect(said()).toBe("Working");
    const node = one(".chat__live-say").firstChild;
    view.setLive(state({ text: "Running ls · 0:02" }), false);
    view.setLive(state({ text: "Reading a.ts · 0:00", step: "2" }), false);
    expect(one(".chat__live-say").firstChild).toBe(node);
    view.setLive(state({ kind: "background", text: "Background agent running", step: "" }), false);
    expect(said()).toBe("Background agent running");
  });

  it("gives only a new step a new node, and is still in a hidden window", () => {
    view.setLive(state(), false);
    const step = one(".chat__live-step");
    view.setLive(state({ text: "Running ls · 0:02" }), false);
    expect(one(".chat__live-step")).toBe(step);
    view.setLive(state({ step: "2" }), true);
    expect(one(".chat__live-step")).not.toBe(step);
    expect(one(".chat__live").classList.contains("is-still")).toBe(true);
    view.setLive(state({ step: "2" }), false);
    expect(one(".chat__live").classList.contains("is-still")).toBe(false);
  });
});

describe("live line mark", () => {
  const state = (kind: LiveState["kind"], label = "Working"): LiveState => ({ kind, label, text: "", total: "", step: "" });

  it("stays the same node while the same mark moves", () => {
    view.setLive(state("tool"), false);
    const mark = one(".chat__live-mark svg");
    for (const kind of ["working", "quiet", "background", "tool"] as const) {
      view.setLive(state(kind), false);
      expect(one(".chat__live-mark svg")).toBe(mark);
    }
  });

  it("says nothing new for a read", () => {
    view.setLive(state("finished", "Finished"), false);
    view.setLive(state("reading", ""), false);
    expect([one(".chat__live").hidden, one(".chat__live-say").textContent]).toEqual([false, "Finished"]);
  });
});

describe("the / menu", () => {
  const skills = [
    { name: "release-notes", description: "Write the notes" },
    { name: "evil", description: HTML },
  ];
  const menu = (): HTMLElement => one(".chat-slash");
  const names = (): string[] => all(".chat-slash__name").map((n) => n.textContent ?? "");
  const markedName = (): string | null | undefined => menu().querySelector('[aria-selected="true"] .chat-slash__name')?.textContent;
  const type = (value: string): void => {
    field().focus();
    field().value = value;
    field().setSelectionRange(value.length, value.length);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  };
  beforeEach(() => {
    callbacks.skills.mockImplementation(() => skills);
    view.place(BOX);
  });

  it("opens only for one word that starts with /, with the caret in it", () => {
    expect(menu().hidden).toBe(true);
    type("/");
    expect(menu().hidden).toBe(false);
    expect(field().getAttribute("role")).toBe("combobox");
    expect(field().getAttribute("aria-expanded")).toBe("true");
    expect(menu().getAttribute("role")).toBe("listbox");
    for (const value of ["", "a /", "/re ", "/re\n", " /re"]) {
      type(value);
      expect(menu().hidden, JSON.stringify(value)).toBe(true);
      type("/");
    }
    field().setSelectionRange(0, 0);
    field().dispatchEvent(new Event("keyup"));
    expect(menu().hidden).toBe(true);
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });

  it("loads once for each open, and shows the new list", async () => {
    let list: typeof skills = [];
    callbacks.skills.mockImplementation(() => list);
    callbacks.loadSkills.mockImplementation(async () => {
      await Promise.resolve();
      list = skills;
    });
    type("/");
    expect(names()).not.toContain("/release-notes");
    type("/r");
    await flush();
    expect(callbacks.loadSkills).toHaveBeenCalledTimes(1);
    expect(names()).toContain("/release-notes");
  });

  it("moves with the arrows, joins the ends, and names the marked row", () => {
    type("/re");
    expect(markedName()).toBe("/resume");
    press(field(), "ArrowUp");
    expect(markedName()).toBe("/release-notes");
    press(field(), "ArrowDown");
    expect(markedName()).toBe("/resume");
    expect(document.getElementById(field().getAttribute("aria-activedescendant") ?? "")?.textContent).toContain("/resume");
  });

  it("fills in the name with Tab, and runs the marked row with Enter", () => {
    type("/rel");
    press(field(), "Tab");
    expect(field().value).toBe("/release-notes ");
    expect(menu().hidden).toBe(true);
    expect(callbacks.onSend).not.toHaveBeenCalled();
    type("/comp");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith("/compact");
    expect(callbacks.onCommandUsed).toHaveBeenCalledWith("compact");
    expect(menu().hidden).toBe(true);
  });

  it("runs a row with a click, and keeps the focus in the box", () => {
    type("/");
    const row = all(".chat-slash__row")[0];
    expect(row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
    row.click();
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith("/clear");
    expect(document.activeElement).toBe(field());
  });

  it("closes with Esc until the text changes, and does not stop Claude", () => {
    type("/re");
    const outside = vi.fn();
    view.el.addEventListener("keydown", outside);
    press(field(), "Escape");
    expect(menu().hidden).toBe(true);
    expect(outside).not.toHaveBeenCalled();
    expect(callbacks.onStop).not.toHaveBeenCalled();
    field().dispatchEvent(new Event("keyup"));
    expect(menu().hidden).toBe(true);
    type("/res");
    expect(menu().hidden).toBe(false);
  });

  it("runs a full name with Enter while the menu is closed", () => {
    type("/resume");
    press(field(), "Escape");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith("/resume");
  });

  it("sends the text as today with no match", () => {
    type("/xyz");
    expect(menu().textContent).toBe("No command found");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith("/xyz");
    expect(callbacks.onCommandUsed).not.toHaveBeenCalled();
  });

  it("does nothing with a key of an IME input", () => {
    type("/re");
    for (const over of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ["ArrowDown", "Tab", "Enter", "Escape"]) press(field(), key, over);
    }
    expect(menu().hidden).toBe(false);
    expect(markedName()).toBe("/resume");
    expect(field().value).toBe("/re");
    expect(callbacks.onSend).not.toHaveBeenCalled();
  });

  it("keeps the quote in the box, and sends files only with a command that can take them", () => {
    view.setDraft("Replying to your message from 14:31:\n> hi\n\n/review @/a/b.txt");
    type("/review");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenLastCalledWith("/review @/a/b.txt");
    type("/resume");
    press(field(), "Enter");
    expect(callbacks.onSend).toHaveBeenLastCalledWith("/resume");
    view.sent("/resume");
    expect(view.draft()).toContain("> hi");
    expect(view.draft()).toContain("@/a/b.txt");
  });

  it("opens the model menu for /model and /effort, and sends nothing", () => {
    view.setModel({ use: { model: "Opus 5.6", effort: "medium" }, blocked: null, changing: false });
    type("/model");
    press(field(), "Enter");
    expect(document.querySelector(".chat-models")).not.toBeNull();
    expect(field().value).toBe("");
    type("/effort");
    press(field(), "Enter");
    expect(document.activeElement?.textContent).toBe("Medium");
    expect(callbacks.onSend).not.toHaveBeenCalled();
    view.setModel({ use: null, blocked: null, changing: false });
  });

  it("says to wait on the rows that do not go to a busy Claude", () => {
    setQueue({ status: "working" });
    type("/");
    const tag = (name: string): string | undefined =>
      all(".chat-slash__row").find((r) => r.querySelector(".chat-slash__name")?.textContent === name)?.querySelector(".chat-slash__tag")?.textContent ?? undefined;
    expect(tag("/clear")).toBe("Wait until Claude finishes");
    expect(tag("/resume")).toBe("Wait until Claude finishes");
    expect(tag("/compact")).toBeUndefined();
    expect(tag("/model")).toBe("Menu");
    setQueue();
    expect(tag("/clear")).toBeUndefined();
    expect(tag("/resume")).toBe("Opens Terminal");
  });

  it("marks the full name when the list comes, unless the user moved", async () => {
    let list: typeof skills = [];
    callbacks.skills.mockImplementation(() => list);
    callbacks.loadSkills.mockImplementation(async () => {
      await Promise.resolve();
      list = [{ name: "plug", description: "" }];
    });
    type("/plug");
    expect(markedName()).toBe("/plugin");
    await flush();
    expect(markedName()).toBe("/plug");
    press(field(), "ArrowDown");
    setQueue({ status: "working" });
    expect(markedName()).toBe("/plugin");
  });

  it("does not open during the edit of a queued message", () => {
    view.startEdit("/re");
    type("/re");
    expect(menu().hidden).toBe(true);
    view.endEdit();
  });

  it("shows a skill as text only", () => {
    type("/evil");
    expect(menu().querySelector("img, b")).toBeNull();
    expect(menu().textContent).toContain(HTML);
  });
});

describe("lines of Claude Code without a turn", () => {
  // The shape after `slim`: `the_page_gets_the_context_report_and_an_unknown_command` in `transcript.rs`.
  const command = "<command-name>/context</command-name>\n   <command-message>context</command-message>";
  const report = "## Context Usage\n\n| Category | Tokens |\n|---|---|\n| Free | 1 |";
  const at = (s: number): string => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
  const entries = [
    { type: "user", timestamp: at(0), message: { role: "user", content: "fix it" } },
    { type: "assistant", timestamp: at(30), effort: "high", message: { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: "done" }] } },
    // The turn ends with a step and no text, so the report must not count as its answer.
    { type: "assistant", timestamp: at(30), effort: "high", message: { role: "assistant", model: "claude-opus-5-6", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", timestamp: at(30), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a" }] } },
    { type: "system", timestamp: at(90), subtype: "local_command", content: command },
    { type: "user", timestamp: at(90), isMeta: true, message: { role: "user", content: report } },
    { type: "system", timestamp: at(95), subtype: "informational", content: "Unknown command: /nosuch" },
  ];
  const lines = entries.map((entry, offset) => ({ offset, entry }));

  it("shows the command, the report and the note", () => {
    const items = parseTranscript(lines, false);
    show(...items);
    expect(all(".chat-user__text").map((n) => n.textContent)).toEqual(["fix it", "/context"]);
    expect(view.el.querySelector(".chat-text table")).not.toBeNull();
    expect(all(".chat-note").map((n) => n.textContent)).toEqual(["Unknown command: /nosuch"]);
  });

  it("does not make a turn of them", () => {
    const items = parseTranscript(lines, false);
    const before = parseTranscript(lines.slice(0, 4), false);
    expect(turnFacts(items)).toEqual(turnFacts(before));
    expect(modelUse(lines)).toEqual({ model: "Opus 5.6", effort: "high" });
    const live = (of: typeof items, n: number) =>
      liveState({ connected: true, footer: "normal", status: "idle", items: of, lines: lines.slice(0, n), current: true, reading: false, previous: null, ready: false, background: false, busy: false, workingSince: null, now: 0 });
    expect(live(items, lines.length)).toEqual(live(before, 4));
    expect(live(items, lines.length)?.text).toBe("Worked for 0:30");
  });
});

describe("the session list", () => {
  it("picks a row with the arrows and Enter, and shows titles as text", () => {
    const chat = createChatView(callbacks);
    document.body.append(chat.el);
    chat.place({ left: "0", top: "0", width: "100%", height: "100%", single: true, pillWidth: 0 } as never);
    const pick = vi.fn();
    chat.showSessions([{ id: "a", title: "<b>A</b>", age: "1m" }, { id: "b", title: "B", age: "2h" }], pick);
    expect(document.querySelector(".chat-sessions b")).toBeNull();
    for (const key of ["ArrowDown", "Enter"]) document.dispatchEvent(new KeyboardEvent("keydown", { key }));
    expect(pick).toHaveBeenCalledWith("b");
    chat.showSessions([], pick);
    expect(document.querySelector(".chat-sessions")?.textContent).toContain("No earlier sessions");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".chat-sessions")).toBeNull();
    chat.dispose();
  });
});

describe("a change of a setting", () => {
  it("shows the final card of an old change, with the label and the value", () => {
    show(item("s", { kind: "note", note: "setting", label: "Effort", value: "Max", level: 5 }, "s", "2020-01-01T00:00:00Z"));
    const card = one(".switch-card");
    expect(card.getAttribute("aria-label")).toBe("Effort set: Max. Everything it has");
    expect(one(".switch-card__name").textContent).toBe("Max");
    expect(card.classList.contains("is-live")).toBe(false);
  });
});
