import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScreenWatch, type ScreenWord } from "../../../src/chat/screenWatch";

describe("screenWatch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const watch = (words: (ScreenWord | null)[]) => {
    const hooks = {
      ask: vi.fn(async () => (words.length > 1 ? words.shift()! : words[0])),
      alive: vi.fn(() => true),
      show: vi.fn(() => true),
      back: vi.fn(),
      stay: vi.fn(),
    };
    const screens = createScreenWatch(hooks);
    screens.start("p1");
    return { screens, hooks };
  };

  it("waits for a late screen, and comes back also when a turn runs", async () => {
    const { screens, hooks } = watch(["prompt", null, "screen", "screen", null, "turn"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(hooks.show).toHaveBeenCalledTimes(1);
    expect(screens.isOpen("p1")).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hooks.back).toHaveBeenCalledTimes(1);
    expect(hooks.ask).toHaveBeenCalledTimes(6);
    expect(screens.has("p1")).toBe(false);
  });

  it("holds on through 3 checks without the Claude, not more", async () => {
    const { screens, hooks } = watch(["screen"]);
    await vi.advanceTimersByTimeAsync(1000);
    hooks.alive.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(screens.isOpen("p1")).toBe(true);
    hooks.alive.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(1000);
    hooks.alive.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(screens.has("p1")).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(screens.has("p1")).toBe(false);
  });

  it("ends when there is nothing to switch", async () => {
    const { screens, hooks } = watch(["screen"]);
    hooks.show.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hooks.ask).toHaveBeenCalledTimes(1);
    expect(screens.has("p1")).toBe(false);
  });

  it("drops the answer of a question that was cancelled", async () => {
    const { screens, hooks } = watch(["screen"]);
    let answer!: (word: ScreenWord) => void;
    hooks.ask.mockImplementationOnce(() => new Promise<ScreenWord>((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(1000);
    screens.cancel("p1");
    answer("screen");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hooks.show).not.toHaveBeenCalled();
    expect(hooks.ask).toHaveBeenCalledTimes(1);
  });
});
