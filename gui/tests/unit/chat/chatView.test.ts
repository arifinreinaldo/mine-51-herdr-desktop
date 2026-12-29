// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/appApi", () => ({ invokeSafe: vi.fn() }));
vi.mock("../../../src/paneActions", () => ({ writeToClipboard: vi.fn() }));
vi.mock("../../../src/keyboard/focusCapture", () => ({ focusKeyboardCapture: vi.fn() }));

import type { ChatImage, ChatItem } from "../../../src/chat/transcript";
import type { PaneBox } from "../../../src/paneChrome/paneChrome";
import { createChatView, type ChatCallbacks, type ChatView } from "../../../src/ui/chatView";

type Content = ChatItem extends infer T ? (T extends ChatItem ? Omit<T, "key" | "sig"> : never) : never;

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

const item = (key: string, content: Content, sig = key): ChatItem => ({ key, sig, ...content }) as ChatItem;
const text = (key: string, markdown = key): ChatItem => item(key, { kind: "text", markdown });
const tool = (key: string, over: Partial<Extract<ChatItem, { kind: "tool" }>> = {}, sig = key): ChatItem =>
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
const show = (...items: ChatItem[]): void => view.setItems(items, { older: false, newer: false });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const enter = (...targets: Element[]): void => showTiles(targets.map((target) => ({ target, isIntersecting: true })));
const leave = (...targets: Element[]): void => showTiles(targets.map((target) => ({ target, isIntersecting: false })));
const canvasOf = (tile: Element): HTMLCanvasElement => tile.querySelector("canvas")!;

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
    onResume: vi.fn(),
    onOlder: vi.fn(),
    onNewest: vi.fn(),
    onSend: vi.fn(),
    onSendNow: vi.fn(),
    onUnqueue: vi.fn(),
    loadImage: vi.fn((i: ChatImage) => Promise.resolve(`data:${i.name}`)),
    loadImageFile: vi.fn((path: string) => Promise.resolve(`data:${path}`)),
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
    view.setQueue({ messages: [{ id: 1, text: HTML, failed: HTML }], sendingId: null, error: HTML, status: "idle" });
    expect(all("img, b")).toEqual([]);
    expect(one(".chat-request__code").textContent).toBe(HTML);
    expect(one(".chat__queue-text").textContent).toBe(HTML);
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
    view.setQueue({ messages, sendingId: null, error: null, status: "working", ...over });
  const removers = (): HTMLElement[] => all(".chat__queue .icon-btn");
  const title = (): string[] => all(".chat__queue-title span").map((n) => n.textContent ?? "");
  const rows = (): string[] => all(".chat__queue-row").map((n) => n.textContent ?? "");

  it("removes the middle one and moves the focus to the next X, then to the box", () => {
    queue();
    expect(title()).toEqual(["Queue: 3", "Sends one by one"]);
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
    all(".chat__queue .chat-link")[1].click();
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

  it("draws a tile once at its own size, and frees it when it leaves", async () => {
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
    one(".chat__actions .icon-btn").click();
    expect(callbacks.onTerminal).toHaveBeenCalledTimes(1);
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
    expect(view.insert("@/a")).toBe(false);
    view.setFooter("normal");
    expect(document.activeElement).toBe(box);
    expect(view.draft()).toBe("half");
  });

  it("adds a file at the cursor and takes the keys typed on the messages", () => {
    const box = one(".chat__composer textarea") as HTMLTextAreaElement;
    view.setDraft("see this");
    box.setSelectionRange(3, 3);
    expect(view.insert("@/a.txt")).toBe(true);
    expect(view.draft()).toBe("see @/a.txt  this");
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
