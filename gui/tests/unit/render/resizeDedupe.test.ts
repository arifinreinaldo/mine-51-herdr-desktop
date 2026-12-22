// @vitest-environment jsdom
//
// A resize that changes neither the grid size nor the cell metrics must not
// call `onResize`: the server answers every resize with a full repaint.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalRenderer } from "../../../src/render/renderer";

function fakeContext() {
  const ctx: Record<string, unknown> = {
    measureText: () => ({ width: 8, fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3 }),
  };
  return new Proxy(ctx, {
    get: (target, key) => (key in target ? target[key as string] : () => undefined),
    set: (target, key, value) => {
      target[key as string] = value;
      return true;
    },
  });
}

describe("measureAndResize dedupe", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return fakeContext();
        }
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => fakeContext() as unknown as CanvasRenderingContext2D,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends a size only when cols, rows or cell metrics change", () => {
    let width = 400;
    const wrap = document.createElement("div");
    wrap.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 200 }) as DOMRect;
    const canvas = document.createElement("canvas");
    wrap.appendChild(canvas);
    const theme = { ansi: Array(16).fill("#808080"), foreground: "#cccccc", background: "#000000", cursor: "#fff" };
    const onResize = vi.fn();
    const renderer = new TerminalRenderer(canvas, wrap, theme, onResize);

    renderer.measureAndResize();
    const first = onResize.mock.calls.length;
    expect(first).toBeGreaterThan(0);

    renderer.measureAndResize(); // same layout
    expect(onResize).toHaveBeenCalledTimes(first);

    width = 800; // more columns
    renderer.measureAndResize();
    expect(onResize).toHaveBeenCalledTimes(first + 1);

    renderer.setFontSize(renderer.getFontSizePx() + 2); // new cell metrics
    expect(onResize).toHaveBeenCalledTimes(first + 2);
  });
});
