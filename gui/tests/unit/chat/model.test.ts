import { describe, expect, it } from "vitest";
import { hasEffort, modelGroups, modelUse } from "../../../src/chat/model";

const reply = (model: unknown, effort?: unknown, over: object = {}) => ({ offset: 0, entry: { type: "assistant", effort, message: { model }, ...over } });
const output = (text: string) => ({ offset: 0, entry: { type: "user", message: { content: `<local-command-stdout>${text}</local-command-stdout>` } } });
const user = (content: unknown) => ({ offset: 0, entry: { type: "user", message: { content } } });

describe("modelUse", () => {
  it("takes the last reply", () => {
    expect(modelUse([reply("claude-haiku-5-5", "medium"), reply("claude-opus-5-6", "xhigh"), user("hi")])).toEqual({ model: "Opus 5.6", effort: "xhigh" });
  });

  it("reads each form of a model id", () => {
    const label = (id: string) => modelUse([reply(id)])?.model;
    expect(label("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
    expect(label("claude-opus-5")).toBe("Opus 5");
    expect(label("claude-fable-6-1[1m]")).toBe("Fable 6.1");
    for (const id of ["<synthetic>", "", "gpt-5", "claude-opus"]) expect(label(id)).toBeUndefined();
  });

  it("ignores wrong shapes and the replies of a subagent", () => {
    const main = reply("claude-opus-5-6", "high");
    const lines = [main, { offset: 0, entry: null }, reply(5, 7), reply("claude-haiku-5-5", "low", { isSidechain: true }), user(null), user([])];
    expect(modelUse(lines)).toEqual({ model: "Opus 5.6", effort: "high" });
    expect(modelUse([reply("claude-opus-5-6", "turbo")])).toEqual({ model: "Opus 5.6", effort: null });
    expect(modelUse([])).toBeNull();
  });

  it("follows /model and /effort before the next reply", () => {
    const lines = [reply("claude-haiku-5-5", "medium"), output("Set model to `Sonnet 5.6` and saved as your default for new sessions")];
    expect(modelUse(lines)).toEqual({ model: "Sonnet 5.6", effort: null });
    lines.push(output("Set effort level to max (this session only): Maximum capability"));
    expect(modelUse(lines)).toEqual({ model: "Sonnet 5.6", effort: "max" });
    lines.push(output("Kept model as `Sonnet 5.6`"));
    expect(modelUse(lines)?.effort).toBe("max");
  });

  it("keeps an /effort answer that comes before a line names the model", () => {
    expect(modelUse([output("Set effort level to low (this session only)")])).toEqual({ model: "", effort: "low" });
  });

  it("does not believe a message that only looks like an answer", () => {
    expect(modelUse([reply("claude-opus-5-6", "low"), user("Set model to `Haiku 4.5`")])).toEqual({ model: "Opus 5.6", effort: "low" });
  });
});

it("offers the newest model of each family first", () => {
  const { newest, older } = modelGroups();
  expect(newest.map((m) => m.label)).toEqual(["Opus 5.6", "Sonnet 5.6", "Haiku 5.5", "Fable 5.2"]);
  expect(older.map((m) => m.label)).toContain("Opus 5.5");
});

it("knows the model without effort levels", () => {
  expect([hasEffort("Haiku 4.5"), hasEffort("Haiku 5.5")]).toEqual([false, true]);
});
