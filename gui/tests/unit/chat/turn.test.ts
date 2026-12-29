import { describe, expect, it } from "vitest";
import type { ChatItem, ToolState } from "../../../src/chat/transcript";
import { CANT_SEE, pendingRequests, textRoles, turnFacts } from "../../../src/chat/turn";

const base = (key: string) => ({ key, sig: key, time: "" });
const user = (key = "u"): ChatItem => ({ ...base(key), kind: "user", text: "do", images: [] });
const text = (key: string, markdown = key): ChatItem => ({ ...base(key), kind: "text", markdown });
const tool = (key: string, state: ToolState, name = "Bash", input: unknown = { command: key }): ChatItem => ({
  ...base(key),
  kind: "tool",
  call: { name, input },
  verb: name,
  detail: "",
  description: "",
  input: "",
  output: "",
  state,
  exitCode: null,
  seconds: null,
  command: name === "Bash",
});
const diff = (key: string, path: string, input: unknown = {}): ChatItem => ({
  ...base(key),
  kind: "diff",
  call: { name: "Edit", input },
  verb: "Edited",
  path,
  diff: "",
  added: 1,
  removed: 0,
});

describe("pendingRequests", () => {
  const ask = (name: string, input: unknown) => pendingRequests([user(), tool("t", "waiting", name, input)]).calls[0];

  it("shows the whole command first, then the words of Claude", () => {
    expect(ask("Bash", { command: "a\nb", description: "Save", dangerouslyDisableSandbox: true })).toEqual({
      title: "Claude wants to run this command",
      parts: [
        { kind: "warning", text: "Outside the sandbox" },
        { kind: "code", text: "a\nb" },
        { kind: "text", text: 'Claude says: "Save"' },
      ],
    });
  });

  it("shows edits, questions and plans", () => {
    expect(ask("Edit", { file_path: "/a", old_string: "x", new_string: "", replace_all: true }).parts).toEqual([
      { kind: "warning", text: "Replaces each match in the file" },
      { kind: "code", text: "/a" },
      { kind: "code", label: "Old text", text: "x" },
      { kind: "code", label: "New text", text: "" },
    ]);
    expect(ask("Write", { file_path: "/a", content: "x" }).parts[1]).toEqual({ kind: "code", label: "New text", text: "x" });
    const questions = [{ question: "Which?", options: [{ label: "A", description: "first" }, "B", { odd: 1 }] }, { question: "And?" }];
    expect(ask("AskUserQuestion", { questions })).toEqual({
      title: "Claude asks",
      parts: [
        { kind: "text", text: "Which?" },
        { kind: "option", text: "A: first" },
        { kind: "option", text: "B" },
        { kind: "option", text: '{\n  "odd": 1\n}' },
        { kind: "text", text: "And?" },
      ],
    });
    expect(ask("ExitPlanMode", { plan: "# P" }).parts).toEqual([{ kind: "plan", text: "# P" }]);
  });

  it("shows JSON for another tool and for an unknown shape", () => {
    const json = (name: string, input: unknown): void =>
      expect(ask(name, input)).toEqual({ title: `Claude wants to use ${name}`, parts: [{ kind: "code", text: JSON.stringify(input, null, 2) ?? "" }] });
    json("WebFetch", { url: "u" });
    for (const name of ["Bash", "Edit", "Write", "AskUserQuestion", "ExitPlanMode"]) {
      for (const input of [null, 3, [], {}, { command: 1, file_path: "/a", questions: [{}], plan: 2 }]) json(name, input);
    }
  });

  it("takes only waiting calls after the last user message, and no lone subagent", () => {
    const agent = tool("g", "waiting", "Agent");
    const none = { title: CANT_SEE, calls: [] };
    expect(pendingRequests([])).toEqual(none);
    expect(pendingRequests([tool("old", "waiting"), user(), tool("t", "ok")])).toEqual(none);
    expect(pendingRequests([user(), agent, tool("k", "waiting", "Task")])).toEqual(none);
    expect(pendingRequests([user(), tool("t", "waiting")]).title).toBe("Claude wants to run this command");
    expect(pendingRequests([user(), tool("t", "waiting"), tool("t2", "waiting")]).title).toBe("Claude waits on one of these");
  });

  it("does not name one call as the request while a subagent runs", () => {
    const { title, calls } = pendingRequests([user(), tool("g", "waiting", "Agent"), tool("t", "waiting")]);
    expect(title).toBe("Claude or a subagent waits. This may be the request:");
    expect(calls.map((c) => c.title)).toEqual(["Claude wants to run this command", "Claude wants to use Agent"]);
    expect(pendingRequests([user(), tool("g", "ok", "Agent"), tool("t", "waiting")]).title).toBe("Claude wants to run this command");
  });

  it("shows each input key that the card does not show", () => {
    const extra = (name: string, input: unknown): unknown[] =>
      ask(name, input).parts.flatMap((p) => (p.label === "Also in the request" ? [JSON.parse(p.text)] : []));
    expect(extra("Bash", { command: "x", description: "d" })).toEqual([]);
    expect(extra("Bash", { command: "x", description: 3, run_in_background: true, timeout: 5 })).toEqual([
      { description: 3, run_in_background: true, timeout: 5 },
    ]);
    expect(extra("Bash", { command: "x", dangerouslyDisableSandbox: "yes" })).toEqual([{ dangerouslyDisableSandbox: "yes" }]);
    expect(extra("Edit", { file_path: "/a", old_string: "x", new_string: "y", new_key: null })).toEqual([{ new_key: null }]);
    expect(extra("Write", { file_path: "/a", content: "y", mode: 1 })).toEqual([{ mode: 1 }]);
    expect(extra("ExitPlanMode", { plan: "p", allowedPrompts: [{ tool: "Bash" }] })).toEqual([{ allowedPrompts: [{ tool: "Bash" }] }]);
    const options = [{ label: "A", description: "a", preview: "p" }];
    const questions = [{ question: "Q?", header: "H", multiSelect: true, options }, { question: "R?", options: 3 }];
    expect(extra("AskUserQuestion", { questions, metadata: 1 })).toEqual([
      { preview: "p" },
      { header: "H", multiSelect: true },
      { options: 3 },
      { metadata: 1 },
    ]);
  });
});

describe("turnFacts", () => {
  it("counts the files, the open failures and the answer of the last turn", () => {
    const items = [
      user("u1"),
      tool("old", "failed"),
      user("u2"),
      diff("d1", "/a"),
      diff("d2", "/b"),
      diff("d3", "/a"),
      tool("f1", "failed", "Bash", { command: "npm test", description: "Test" }),
      tool("f2", "failed", "Bash", { command: "lint" }),
      tool("no", "refused"),
      tool("f3", "ok", "Bash", { command: "npm test", description: "Again" }),
      text("a1"),
      text("a2"),
    ];
    expect(turnFacts(items)).toEqual({ atLeast: false, files: 2, firstEdit: "d1", failures: 1, lastFailure: "f2", answer: "a1" });
    expect(turnFacts(items.slice(3)).atLeast).toBe(true);
  });

  it("does not count a success before the failure, and knows an edit that works later", () => {
    const lint = { command: "lint" };
    expect(turnFacts([user(), tool("a", "ok", "Bash", lint), tool("b", "failed", "Bash", lint)])).toMatchObject({ failures: 1, answer: null });
    expect(turnFacts([user(), tool("e", "failed", "Edit", { file_path: "/a" }), diff("d", "/a", { file_path: "/a" })]).failures).toBe(0);
  });
});

describe("textRoles", () => {
  const role = (markdown: string, next: ChatItem): string | undefined => textRoles([user(), text("t", markdown), next], true).get("t");

  it("dims only a short text of one paragraph before a finished step", () => {
    expect(role("I look first.", tool("x", "ok"))).toBe("remark");
    expect(role("I look first.", diff("x", "/a"))).toBe("remark");
    expect(role("It failed?", tool("x", "failed"))).toBe("remark");
    for (const state of ["waiting", "running", "none"] as const) expect(role("I look first.", tool("x", state))).toBeUndefined();
    for (const long of ["a\n\nb", "- a\n- b", "- a", "# a", "x".repeat(200)]) expect(role(long, tool("x", "ok"))).toBeUndefined();
    expect(role("a", text("b"))).toBeUndefined();
  });

  it("marks the answer of each turn, but not while Claude works", () => {
    const items = [user("u1"), text("r"), tool("t", "ok"), text("a"), text("b"), user("u2"), tool("t2", "ok"), text("c")];
    const at = (live: boolean): string[] => [...textRoles(items, live)].map(([key, value]) => `${key}:${value}`);
    expect(at(true)).toEqual(["r:remark", "a:answer", "b:answer"]);
    expect(at(false)).toEqual(["r:remark", "a:answer", "b:answer", "c:answer"]);
  });
});
