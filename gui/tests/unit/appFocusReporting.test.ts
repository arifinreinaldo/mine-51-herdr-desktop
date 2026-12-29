// @vitest-environment jsdom
//
// Focus reporting (`appFocusReporting.ts`): `blur` and a hidden document both report "unfocused", once.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { wireFocusReporting } from "../../src/appFocusReporting";

const mocks = vi.hoisted(() => ({ invokeSafe: vi.fn(), appState: { windowFocused: false } }));

vi.mock("../../src/appApi", () => ({ invokeSafe: mocks.invokeSafe }));
vi.mock("../../src/appState", () => ({ appState: mocks.appState }));

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("wireFocusReporting", () => {
  beforeAll(() => wireFocusReporting());
  beforeEach(() => {
    window.dispatchEvent(new Event("focus"));
    mocks.invokeSafe.mockClear();
  });

  it.each([
    ["blur", () => window.dispatchEvent(new Event("blur"))],
    ["a hidden document", () => setHidden(true)],
  ])("reports unfocused on %s", (_name, fire) => {
    fire();
    expect(mocks.appState.windowFocused).toBe(false);
    expect(mocks.invokeSafe.mock.calls).toEqual([["set_client_focus", { focused: false }]]);
  });

  it("reports once when both events come", () => {
    window.dispatchEvent(new Event("blur"));
    setHidden(true);
    expect(mocks.invokeSafe).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, [["set_client_focus", { focused: false }], ["set_client_focus", { focused: true }]]],
    [false, [["set_client_focus", { focused: false }]]],
  ])("after a hidden page shows again, follows the real focus (%s)", (hasFocus, calls) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(hasFocus);
    setHidden(true);
    setHidden(false);
    expect(mocks.appState.windowFocused).toBe(hasFocus);
    expect(mocks.invokeSafe.mock.calls).toEqual(calls);
  });

  it("reports nothing when the document becomes visible", () => {
    setHidden(false);
    expect(mocks.appState.windowFocused).toBe(true);
    expect(mocks.invokeSafe).not.toHaveBeenCalled();
  });
});
