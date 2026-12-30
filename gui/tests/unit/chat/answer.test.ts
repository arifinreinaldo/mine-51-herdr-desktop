// The screens are real ones of Claude Code 2.1.358.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerOf, type ClaudeMenu } from "../../../src/chat/answer";
import type { ChatItem } from "../../../src/chat/transcript";

const DIR = `${process.cwd()}/src-tauri/tests/fixtures/claude_menu`;

/** As `parse_menu` in Rust gives it. */
function menu(name: string, options: string[], over: Partial<ClaudeMenu> = {}): ClaudeMenu {
  const lines = readFileSync(`${DIR}/${name}.txt`, "utf8").trimEnd().split("\n");
  const top = lines.findIndex((line) => /^─+$/.test(line));
  const first = lines.findIndex((line) => /^[ ❯]*1\. /.test(line));
  const dialog = lines.slice(top + 1, lines.indexOf("", first)).join("\n").replace(/❯/g, " ");
  return { dialog, options: options.map((text, i) => ({ number: i + 1, text, checked: null })), submit: null, ...over };
}

const items = (...calls: [string, unknown][]): ChatItem[] =>
  calls.map(([name, input], i) => ({ kind: "tool", key: String(i), sig: "", time: "", state: "waiting", call: { name, input } }) as unknown as ChatItem);

const COMMAND =
  'mkdir -p alpha && touch alpha/one.txt && echo "a long enough line of text to make the terminal wrap this command over more than one row" > alpha/two.txt';
const YES_NO = ["Yes", "Yes, and switch to auto mode", "No"];

describe("permission", () => {
  const bash = menu("bash", YES_NO);

  it("offers the options of the same command, also when the terminal wraps it", () => {
    const answer = answerOf(items(["Bash", { command: COMMAND }]), bash);
    expect(answer?.options.map((o) => o.label)).toEqual(YES_NO);
    expect(answer?.request.title).toBe("Claude wants to run this command");
  });

  it("offers none for another command: a background agent can ask for it", () => {
    for (const command of ["mkdir -p alpha", `${COMMAND} && ls`, "ls", ""]) {
      expect(answerOf(items(["Bash", { command }]), bash)).toBeNull();
    }
    expect(answerOf(items(["WebFetch", { url: "x" }]), bash)).toBeNull();
    expect(answerOf([], bash)).toBeNull();
    expect(answerOf(items(["Bash", { command: COMMAND }]), null)).toBeNull();
  });

  it("names the one call on the screen when more calls wait", () => {
    const answer = answerOf(items(["Bash", { command: "ls" }], ["Bash", { command: COMMAND }]), bash);
    expect(answer?.request.calls).toHaveLength(1);
    expect(answer?.request.calls[0].parts[0].text).toBe(COMMAND);
  });

  it("checks the path and the text of a file", () => {
    const write = (file_path: string, content: string) => answerOf(items(["Write", { file_path, content }]), menu("write", YES_NO));
    expect(write("/p/hi.md", "hello,\nworld.\n")).not.toBeNull();
    expect(write("/p/not-hi.md", "hello,\nworld.\n")).toBeNull();
    expect(write("/p/hi.md", "hello,\nworld.\nrm")).toBeNull();
    const edit = (file_path: string, old_string: string, new_string: string) =>
      answerOf(items(["Edit", { file_path, old_string, new_string }]), menu("edit", YES_NO));
    expect(edit("/p/hi.md", "hello", "goodbye")).toBeNull(); // only a part of the line: the terminal answers
    expect(edit("/p/hi.md", "hello,", "goodbye,")).not.toBeNull();
    expect(edit("/p/hi.md", "hello,", "other")).toBeNull();
    expect(edit("/p/other.md", "hello,", "goodbye,")).toBeNull();
  });

  it("offers the ways to start a plan, and the terminal for feedback", () => {
    const plan = menu("plan", ["Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change shift+tab to approve with this feedback"]);
    expect(answerOf(items(["ExitPlanMode", { plan: "# P" }]), plan)?.options.map((o) => o.typed)).toEqual([false, false, true]);
    expect(answerOf(items(["ExitPlanMode", { plan: "# P" }]), bash)).toBeNull();
  });
});

describe("question", () => {
  const fruits = { question: "Which fruits?", header: "Fruits", multiSelect: true, options: [{ label: "Apple", description: "sweet" }, { label: "Lime", description: "sour" }] };
  const color = { question: "Which color?", header: "Color", options: [{ label: "Blue", description: "cool" }] };
  const both = items(["AskUserQuestion", { questions: [color, fruits] }]);
  const tabs = menu("tabs", ["Apple sweet", "Lime sour", "Type something else"], { submit: "Next" });

  it("shows only the question on the screen, with the labels of the transcript", () => {
    const answer = answerOf(both, tabs);
    expect(answer?.request.title).toBe("Claude asks (2 of 2)");
    expect(answer?.request.calls[0].parts).toEqual([{ kind: "question", text: "Which fruits?" }]);
    expect(answer?.options.map(({ label, description, typed }) => [label, description, typed])).toEqual([
      ["Apple", "sweet", false],
      ["Lime", "sour", false],
      ["Type something else", "", true],
    ]);
    expect(answer?.submit).toBe("Next");
  });

  it("shows all answers before the end", () => {
    const answer = answerOf(both, menu("review", ["Submit answers", "Cancel"]));
    expect(answer?.request.calls[0].parts.map((p) => p.text)).toEqual(["Color:   Blue", "Fruits:  Lime"]);
    expect(answer?.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
  });

  it("offers none for another question or other options", () => {
    expect(answerOf(items(["AskUserQuestion", { questions: [color] }]), tabs)).toBeNull();
    const other = { ...fruits, options: [{ label: "Pear" }, { label: "Lime" }] };
    expect(answerOf(items(["AskUserQuestion", { questions: [other] }]), tabs)).toBeNull();
  });
});
