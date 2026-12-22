import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playCowbell, resetCowbellForTest } from "../../../src/notifications/cowbellSound";

let plays = 0;
let created: string[] = [];

class FakeAudio {
  currentTime = 5;
  constructor(url: string) {
    created.push(url);
  }
  play(): Promise<void> {
    plays++;
    return Promise.resolve();
  }
}

describe("playCowbell", () => {
  beforeEach(() => {
    plays = 0;
    created = [];
    resetCowbellForTest();
    vi.stubGlobal("Audio", FakeAudio);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("plays the bundled clip from the start", () => {
    playCowbell(10_000);
    expect(plays).toBe(1);
    expect(created).toEqual(["/done-sound.ogg"]);
  });

  it("plays once for a burst of calls and loads the clip once", () => {
    playCowbell(10_000);
    playCowbell(10_500);
    expect(plays).toBe(1);
    playCowbell(11_600);
    expect(plays).toBe(2);
    expect(created).toHaveLength(1);
  });

  it("does not throw when audio is unavailable or refused", () => {
    vi.stubGlobal("Audio", undefined);
    expect(() => playCowbell(10_000)).not.toThrow();
    vi.stubGlobal("Audio", class { currentTime = 0; play(): Promise<void> { return Promise.reject(new Error("blocked")); } });
    resetCowbellForTest();
    expect(() => playCowbell(20_000)).not.toThrow();
  });
});
