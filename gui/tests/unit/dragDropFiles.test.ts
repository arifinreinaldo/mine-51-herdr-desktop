// @vitest-environment jsdom
//
// jsdom, not the default "node" environment: `dragDropFiles.ts` imports
// `appApi.ts`/`appDom.ts`'s top-level `document.getElementById(...)`
// lookups.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addFilesToChat: vi.fn(),
  showChatDrop: vi.fn(),
  api: vi.fn(),
  invokeSafe: vi.fn(),
  showInfoNotice: vi.fn(),
  drop: { current: (_: unknown): void => {} },
}));
vi.mock("../../src/appChat", () => ({ addFilesToChat: mocks.addFilesToChat, showChatDrop: mocks.showChatDrop }));
vi.mock("../../src/appApi", () => ({ api: mocks.api, invokeSafe: mocks.invokeSafe, showInfoNotice: mocks.showInfoNotice }));
vi.mock("../../src/appDom", () => ({ canvas: document.createElement("canvas") }));
vi.mock("../../src/appState", () => ({
  appState: { renderer: { getCellSizeDevicePx: () => ({ width: 10, height: 10 }) }, chatPanes: new Set(["chat"]) },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: (listener: typeof mocks.drop.current) => (mocks.drop.current = listener) }),
}));

import { pathsToPasteText, quotePathForPowerShell, wireDragDropFiles } from "../../src/dragDropFiles";

describe("a drop", () => {
  const drop = async (paneId: string): Promise<void> => {
    mocks.invokeSafe.mockImplementation(async (cmd: string) => (cmd === "pane_mouse_hit" ? { pane_id: paneId } : undefined));
    wireDragDropFiles();
    mocks.drop.current({ payload: { type: "drop", paths: ["/a b"], position: { x: 5, y: 5 } } });
    await vi.waitFor(() => expect(mocks.api.mock.calls.length + mocks.showInfoNotice.mock.calls.length).toBe(1));
  };
  const input = (): unknown[] => mocks.invokeSafe.mock.calls.filter(([cmd]) => cmd === "send_input");
  beforeEach(() => vi.clearAllMocks());

  it("goes to the terminal of a pane without Chat", async () => {
    await drop("term");
    expect(input()).toEqual([["send_input", { paneId: "term", events: [{ Paste: "'/a b'" }] }]]);
    expect(mocks.addFilesToChat).not.toHaveBeenCalled();
  });

  it("goes to the message box of a pane with Chat, never to its terminal", async () => {
    mocks.addFilesToChat.mockReturnValue(true);
    await drop("chat");
    expect(mocks.addFilesToChat).toHaveBeenCalledWith("chat", ["/a b"]);
    expect(mocks.api).toHaveBeenCalledWith("pane.focus", { pane_id: "chat" });
    mocks.api.mockClear();
    mocks.addFilesToChat.mockReturnValue(false);
    await drop("chat");
    expect(mocks.showInfoNotice).toHaveBeenCalledTimes(1);
    expect(input()).toEqual([]);
  });
});

describe("files over the window", () => {
  it("shows them in the Chat at the pointer, until leave, drop or Escape", () => {
    const under = document.createElement("div");
    const elementFromPoint = vi.fn(() => under);
    Object.assign(document, { elementFromPoint });
    vi.stubGlobal("devicePixelRatio", 2);
    vi.clearAllMocks();
    wireDragDropFiles();
    const send = (type: string, paths?: string[]): void => mocks.drop.current({ payload: { type, paths, position: { x: 20, y: 40 } } });
    const last = (): unknown => mocks.showChatDrop.mock.lastCall;
    send("enter", ["/a", "/b"]);
    send("over");
    expect(elementFromPoint).toHaveBeenLastCalledWith(10, 20);
    expect(last()).toEqual([2, under]);
    send("leave");
    expect(last()).toEqual([0, null]);
    send("over");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(last()).toEqual([0, null]);
    send("over");
    send("drop", []);
    expect(last()).toEqual([0, null]);
    vi.unstubAllGlobals();
  });
});

describe("quotePathForPowerShell", () => {
  it("wraps a plain path in single quotes", () => {
    expect(quotePathForPowerShell("C:\\Users\\me\\file.txt")).toBe("'C:\\Users\\me\\file.txt'");
  });

  it("doubles an embedded single quote", () => {
    expect(quotePathForPowerShell("C:\\it's a folder\\file.txt")).toBe("'C:\\it''s a folder\\file.txt'");
  });

  it("leaves $ and backticks untouched (not special inside single quotes)", () => {
    expect(quotePathForPowerShell("C:\\$env\\`backtick")).toBe("'C:\\$env\\`backtick'");
  });

  it("quotes a path containing spaces", () => {
    expect(quotePathForPowerShell("C:\\My Documents\\file.txt")).toBe("'C:\\My Documents\\file.txt'");
  });
});

describe("pathsToPasteText", () => {
  it("joins multiple quoted paths with a single space", () => {
    expect(pathsToPasteText(["a.txt", "b.txt"])).toBe("'a.txt' 'b.txt'");
  });

  it("is empty for no paths", () => {
    expect(pathsToPasteText([])).toBe("");
  });
});
