// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clampZoom, createZoomImage, zoomScroll, type ZoomImage } from "../../../src/ui/zoomImage";

describe("zoom math", () => {
  it("keeps the zoom between fit and 8 times fit", () => {
    expect([0.2, 3, 50, NaN].map(clampZoom)).toEqual([1, 3, 8, 1]);
  });

  it("keeps the point under the pointer", () => {
    // Box 400, image 400 to 800: the point at 100 is at 200 now.
    expect(zoomScroll(400, 400, 800, 0, 100)).toBe(100);
    expect(zoomScroll(400, 800, 1600, 100, 100)).toBe(300);
    expect(zoomScroll(400, 1600, 800, 300, 100)).toBe(100);
    // A centered image of 200 px starts at 100.
    expect(zoomScroll(400, 200, 800, 0, 200)).toBe(200);
  });

  it("stays inside the image", () => {
    expect(zoomScroll(400, 400, 400, 0, 100)).toBe(0);
    expect(zoomScroll(400, 200, 300, 0, 0)).toBe(0);
    expect(zoomScroll(400, 200, 800, 0, 400)).toBe(400);
    expect(zoomScroll(400, 0, 800, 0, 200)).toBe(200);
  });
});

describe("createZoomImage", () => {
  let zoom: ZoomImage;
  const level = (): string => zoom.tools.querySelector(".chat-zoom__level")!.textContent!;
  const fire = (type: string, init: object = {}): Event => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: 100, clientY: 50, ...init });
    zoom.stage.dispatchEvent(event);
    return event;
  };

  beforeEach(async () => {
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(400);
    zoom = createZoomImage("a.png", async () => "data:x");
    vi.spyOn(zoom.stage, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 400, height: 200 } as DOMRect);
    await Promise.resolve();
  });
  afterEach(() => vi.restoreAllMocks());

  it("zooms with a WebKit pinch from its start, at the pointer", () => {
    expect(level()).toBe("100%");
    expect(fire("gesturestart", { scale: 1 }).defaultPrevented).toBe(true);
    expect(fire("gesturechange", { scale: 1.5 }).defaultPrevented).toBe(true);
    fire("gesturechange", { scale: 2 });
    expect(level()).toBe("200%"); // not 1.5 x 2
    expect(zoom.stage.querySelector("img")!.style.width).toBe("800px");
    expect([zoom.stage.scrollLeft, zoom.stage.scrollTop]).toEqual([100, 50]);
    fire("gesturestart", { scale: 1 });
    fire("gesturechange", { scale: 2 });
    expect(level()).toBe("400%");
    fire("gesturechange", { scale: 0.01 });
    expect(level()).toBe("100%");
  });

  it("zooms with Ctrl and the wheel, and leaves the plain wheel to the box", () => {
    expect(fire("wheel", { deltaY: -10, ctrlKey: false }).defaultPrevented).toBe(false);
    expect(level()).toBe("100%");
    expect(fire("wheel", { deltaY: -10, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(level()).toBe("111%");
  });

  it("zooms with a double click, the buttons and the keys", () => {
    fire("dblclick");
    expect(level()).toBe("250%");
    fire("dblclick");
    expect(level()).toBe("100%");
    const [out, fit, into] = Array.from(zoom.tools.querySelectorAll("button"));
    into.click();
    expect(level()).toBe("125%");
    out.click();
    expect(level()).toBe("100%");
    const key = (name: string, init: KeyboardEventInit = {}): boolean => {
      const event = new KeyboardEvent("keydown", { key: name, cancelable: true, ...init });
      zoom.onKeydown(event);
      return event.defaultPrevented;
    };
    expect([key("+"), key("+", { metaKey: true }), key("a")]).toEqual([true, false, false]);
    expect(level()).toBe("125%");
    key("0");
    expect(level()).toBe("100%");
    into.click();
    fit.click();
    expect(level()).toBe("100%");
  });

  it("does nothing before the image is there", () => {
    const slow = createZoomImage("b.png", () => new Promise(() => {}));
    slow.tools.querySelectorAll("button")[2].click();
    expect(slow.tools.textContent).toBe("100%");
    slow.drop();
  });
});
