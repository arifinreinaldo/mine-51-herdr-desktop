// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeSafe: vi.fn() }));
vi.mock("../../../src/appApi", () => ({ api: vi.fn(), invokeSafe: mocks.invokeSafe }));
vi.mock("../../../src/appDom", () => ({ terminalWrapEl: document.body.appendChild(document.createElement("div")) }));
vi.mock("../../../src/appState", () => ({
  appState: { renderer: {}, snapshot: { tabs: [{ focused: true, zoomed: false }] }, grid: { width: 0, height: 0, cells: [] } },
}));
vi.mock("../../../src/paneClose", () => ({ requestClosePane: vi.fn() }));
vi.mock("../../../src/mouse/overlayGeometry", () => ({
  paneOverlayOrigin: () => ({ originLeft: 8, originTop: 8, cellWidthCss: 10, cellHeightCss: 20 }),
}));

import { appState } from "../../../src/appState";
import { onPaneBoxes, refreshPaneChrome } from "../../../src/paneChrome/paneChrome";

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const single = [{ pane_id: "a", rect: rect(0, 0, 80, 24), inner_rect: rect(0, 0, 79, 24), scrollbar_rect: rect(79, 0, 1, 24), focused: true }];
const split = [
  { pane_id: "a", rect: rect(0, 0, 40, 24), inner_rect: rect(1, 1, 37, 22), scrollbar_rect: rect(38, 1, 1, 22), focused: true },
  { pane_id: "b", rect: rect(40, 0, 40, 24), inner_rect: rect(41, 1, 38, 22), scrollbar_rect: null, focused: false },
];

const layout = async (panes: unknown): Promise<void> => {
  mocks.invokeSafe.mockResolvedValueOnce(panes);
  refreshPaneChrome();
  await new Promise((resolve) => setTimeout(resolve));
};

describe("onPaneBoxes", () => {
  const listener = vi.fn();
  beforeEach(() => listener.mockClear());

  it("gives the last boxes at once, then only changes", async () => {
    await layout(split);
    onPaneBoxes(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.lastCall?.[0]).toEqual([
      { paneId: "a", left: "18px", top: "28px", width: "380px", height: "440px", single: false, pillWidth: 0 },
      { paneId: "b", left: "418px", top: "28px", width: "380px", height: "440px", single: false, pillWidth: 0 },
    ]);
    await layout(split);
    expect(listener).toHaveBeenCalledTimes(1);
    await layout([]);
    expect(listener).toHaveBeenLastCalledWith([]);
    await layout([]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("fills the wrap for a single pane, and tells the width of the zoom buttons", async () => {
    onPaneBoxes(listener);
    await layout(single);
    const filled = { paneId: "a", left: "0", top: "0", width: "100%", height: "100%", single: true };
    expect(listener.mock.lastCall?.[0]).toEqual([{ ...filled, pillWidth: 0 }]);
    appState.snapshot!.tabs[0].zoomed = true;
    await layout(single);
    const [zoomed] = listener.mock.lastCall?.[0] ?? [];
    expect(zoomed).toEqual({ ...filled, pillWidth: expect.any(Number) });
    expect(zoomed.pillWidth).toBeGreaterThan(100);
  });
});
