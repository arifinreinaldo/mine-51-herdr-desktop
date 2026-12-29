import { describe, expect, it } from "vitest";
import { workspaceCodes } from "../../../src/workspace/codes";

describe("workspaceCodes", () => {
  it.each([
    [["Field App"], ["FA"]],
    [["mine-51-herdr"], ["M5"]],
    [["herdr"], ["HE"]],
    [["  x "], ["X"]],
    [["🐄 farm"], ["FA"]],
    [["🐄"], ["🐄"]],
    [["", " "], ["?", "?2"]],
    [["ßa"], ["SA"]],
  ])("%j gives %j", (labels, codes) => expect(workspaceCodes(labels)).toEqual(codes));

  it("keeps the first character on a clash", () => {
    expect(workspaceCodes(["Storefront API", "Sales App", "Sa"])).toEqual(["SA", "SL", "S2"]);
  });

  it("gives equal labels different codes while it can", () => {
    const codes = workspaceCodes(Array(9).fill("a"));
    expect(new Set(codes).size).toBe(9);
    expect(workspaceCodes(Array(12).fill("a"))).toHaveLength(12);
  });
});
