import { describe, expect, it } from "vitest";
import { pendingRequests, textRoles, turnFacts } from "../../../src/chat/turn";
import { parseTranscript, type ChatItem, type TranscriptLine } from "../../../src/chat/transcript";

type Obj = Record<string, unknown>;

const T0 = "2026-01-01T10:00:00.000Z";
const T6 = "2026-01-01T10:00:06.200Z";

/** Each entry gets the offset 0, 100, 200, ... */
const at = (...entries: (Obj | null)[]): TranscriptLine[] => entries.map((entry, i) => ({ offset: i * 100, entry }));
const parse = (...entries: (Obj | null)[]): ChatItem[] => parseTranscript(at(...entries), false);
const kinds = (items: ChatItem[]): string[] => items.map((item) => item.kind);

const user = (content: unknown, over: Obj = {}): Obj => ({ type: "user", message: { role: "user", content }, ...over });
const says = (...content: unknown[]): Obj => ({ type: "assistant", timestamp: T0, message: { role: "assistant", content } });
const text = (value: string): Obj => ({ type: "text", text: value });
const use = (id: string, name: string, input: unknown = {}): Obj => says({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, over: Obj = {}, block: Obj = {}): Obj =>
  user([{ type: "tool_result", tool_use_id: id, content, ...block }], { timestamp: T6, ...over });
const image = (index: number): Obj => ({ type: "image", source: { media_type: "image/png", index } });

const only = <K extends ChatItem["kind"]>(items: ChatItem[], kind: K): Extract<ChatItem, { kind: K }> => {
  const found = items.filter((item) => item.kind === kind);
  expect(found).toHaveLength(1);
  return found[0] as Extract<ChatItem, { kind: K }>;
};
const tool = (...entries: Obj[]) => only(parse(...entries), "tool");

describe("parseTranscript", () => {
  it("pairs a result with its tool_use, also when the older line loads later", () => {
    const lines = at(use("t1", "Bash", { command: "ls" }), result("t1", "a.txt"));
    expect(parseTranscript(lines.slice(1), false)).toEqual([]);
    expect(only(parseTranscript(lines, false), "tool")).toMatchObject({ output: "a.txt", state: "ok" });
  });

  it("keeps the key and changes the sig when a result comes", () => {
    const lines = at(says(text("hi")), use("t1", "Bash"), result("t1", ""));
    const before = parseTranscript(lines.slice(0, 2), true);
    const after = parseTranscript(lines, true);
    expect(before.map((i) => i.key)).toEqual(after.map((i) => i.key));
    expect(after[0].sig).toBe(before[0].sig);
    expect(after[1].sig).not.toBe(before[1].sig);
    expect(before[1].key).toBe("100:0");
  });

  it("gives every item its own key", () => {
    const items = parse(
      user([text("a"), image(0), text("[Request interrupted by user]")]),
      use("t1", "Read"),
      result("t1", [image(0)]),
      says(text("b"), text("c")),
    );
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it("shows user text, images and commands, and hides what no person wrote", () => {
    expect(only(parse(user("a\n b <b>")), "user").text).toBe("a\n b <b>");
    expect(only(parse(user([text("look"), image(0), image(1)])), "user")).toMatchObject({
      text: "look",
      images: [
        { offset: 0, index: 0, name: "Image" },
        { offset: 0, index: 1, name: "Image" },
      ],
    });
    expect(only(parse(user("hi", { origin: { kind: "human" } })), "user").text).toBe("hi");
    for (const kind of ["peer", "task-notification"]) expect(parse(user("hi", { origin: { kind } }))).toEqual([]);
    expect(parse(user("[Request interrupted by user for tool use]"))).toMatchObject([{ kind: "note", note: "stopped" }]);
    const command = "<command-message>x</command-message>\n<command-name>/plan</command-name>\n<command-args>the app</command-args>";
    expect(only(parse(user(command)), "user").text).toBe("/plan the app");
    expect(only(parse(user("<command-name>/clear</command-name>")), "user").text).toBe("/clear");
    expect(parse(user("<local-command-stdout></local-command-stdout>"), user("  "))).toEqual([]);
  });

  it("shows notices, command results and hook messages as short notes outside a turn", () => {
    const hook = (content: string): Obj => ({ type: "attachment", attachment: { type: "hook_system_message", hookEvent: "Stop", content } });
    const system = (subtype: string, content: string): Obj => ({ type: "system", subtype, content });
    const out = (value: string): string => `<local-command-stdout>${value}</local-command-stdout>`;
    const items = parse(
      user(out("ok")), system("local_command", out("Renamed")), system("local_command", out("\u001b[1mgrid")),
      system("informational", `a\n${"x".repeat(400)}`), system("scheduled_task_fire", "woke"),
      hook("took 5 s"), hook("took 61 s"), hook("lint failed"),
    );
    expect(items.map((item) => (item.kind === "note" && item.note === "info" ? item.text : "?"))).toEqual(
      ["ok", "Renamed", `a ${"x".repeat(298)}…`, "woke", "Stop hook: took 5 s", "Stop hook: lint failed"]);
    expect(items.every((item) => item.local)).toBe(true);
  });

  it("gives one item for /clear: a SessionStart hook message and an empty output stay hidden", () => {
    const hook = { type: "attachment", attachment: { type: "hook_system_message", hookEvent: "SessionStart", content: "ready" } };
    const items = parse(hook, user("<command-name>/clear</command-name>"), user("<local-command-stdout></local-command-stdout>"));
    expect(items).toHaveLength(1);
  });

  it("shows a message typed while Claude works", () => {
    const queued = (over: Obj): Obj => ({
      type: "attachment",
      attachment: { type: "queued_command", commandMode: "prompt", prompt: "also this", ...over },
    });
    expect(only(parse(queued({})), "user").text).toBe("also this");
    expect(only(parse(queued({ prompt: [text("list")] })), "user").text).toBe("list");
    const hidden = [{ isMeta: true }, { commandMode: "task-notification" }, { origin: { kind: "peer" } }];
    for (const over of hidden) expect(parse(queued(over))).toEqual([]);
  });

  it("adds a mentioned image to its message", () => {
    const file = (over: Obj = {}): Obj => ({
      type: "attachment",
      attachment: { type: "file", filename: "/a b/c.png" },
      message: { content: [{ type: "image", source: { media_type: "image/png", index: 0 } }] },
      ...over,
    });
    const typed = { type: "user", message: { role: "user", content: '@"/a b/c.png" colour?' } };
    const [one] = parse(typed);
    const items = parse(typed, file(), file({ message: 3 }));
    expect(items).toMatchObject([{ kind: "user", images: [{ index: 0, name: "c.png" }] }]);
    expect(items[0].sig).not.toBe(one.sig); // the view builds the row again
    const note = { type: "attachment", attachment: { type: "hook_system_message", hookEvent: "UserPromptSubmit", content: "note" } };
    expect(parse(typed, note, file())).toMatchObject([{ kind: "user", images: [{ name: "c.png" }] }, { kind: "note" }]);
    expect(parse(file())).toMatchObject([{ kind: "images", images: [{ name: "c.png" }] }]);
  });

  it("builds a diff from the patch", () => {
    const patch = [
      { oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: [" a", "-b", "+c", "+d"] },
      { oldStart: 9, oldLines: 1, newStart: 10, newLines: 0, lines: ["-e"] },
    ];
    const item = only(
      parse(
        use("t1", "Edit", { file_path: "/p/a.ts" }),
        result("t1", "ok", { toolUseResult: { filePath: "/p/a.ts", structuredPatch: patch } }),
      ),
      "diff",
    );
    expect(item).toMatchObject({ verb: "Edited", path: "/p/a.ts", added: 2, removed: 2 });
    expect(item.diff).toBe("@@ -3,2 +3,3 @@\n a\n-b\n+c\n+d\n@@ -9,1 +10,0 @@\n-e");
  });

  it("builds a diff for a created file from the input", () => {
    const item = only(
      parse(
        use("t1", "Write", { file_path: "/p/n.ts", content: "a\n\nb\n" }),
        result("t1", "ok", { toolUseResult: { type: "create", filePath: "/p/n.ts", structuredPatch: [] } }),
      ),
      "diff",
    );
    expect(item).toMatchObject({ verb: "Created", added: 3, removed: 0, diff: "@@ -0,0 +1,3 @@\n+a\n+\n+b" });
  });

  it("shows a tool row for a failed edit and for an edit without a patch", () => {
    const edit = use("t1", "Edit", { file_path: "/p/a.ts" });
    const failed = tool(edit, result("t1", "<tool_use_error>No match</tool_use_error>", {}, { is_error: true }));
    expect(failed).toMatchObject({ verb: "Edited", state: "failed", output: "No match", exitCode: null });
    expect(tool(edit, result("t1", "ok")).state).toBe("ok");
  });

  it("names each tool", () => {
    const label = (name: string, input: Obj = {}): string[] => {
      const { verb, detail } = tool(use("t", name, input));
      return [verb, detail];
    };
    expect(label("Read", { file_path: "/a" })).toEqual(["Read", "/a"]);
    expect(label("Write", { file_path: "/a" })).toEqual(["Edited", "/a"]);
    expect(label("Bash", { command: "ls", description: "List" })).toEqual(["Ran", "ls"]);
    expect(label("Bash", { command: "ls" })).toEqual(["Ran", "ls"]);
    expect(label("Agent", { description: "Look" })).toEqual(["Agent", "Look"]);
    expect(label("Skill", { skill: "poo" })).toEqual(["Skill", "poo"]);
    expect(label("AskUserQuestion", { questions: [{ question: "Which?" }] })).toEqual(["Asked you", "Which?"]);
    expect(label("mcp__my_server__do_it", { url: "u" })).toEqual(["my_server: do_it", "u"]);
    expect(label("Grep", { pattern: "x" })).toEqual(["Grep", "x"]);
    expect(tool(use("t", "Bash", { command: "ls" }))).toMatchObject({ command: true, input: "ls", description: "" });
    expect(tool(use("t", "Read")).command).toBe(false);
  });

  it("gives the state, the exit code and the time", () => {
    const bash = use("t1", "Bash", { command: "x" });
    expect(only(parseTranscript(at(bash), true), "tool").state).toBe("running");
    expect(tool(bash)).toMatchObject({ state: "none", seconds: null });
    expect(tool(bash, result("t1", "done"))).toMatchObject({ state: "ok", seconds: 6, exitCode: null });
    const failed = (content: string) => tool(bash, result("t1", content, {}, { is_error: true }));
    expect(failed("Exit code 2\nboom")).toMatchObject({ state: "failed", exitCode: 2 });
    expect(failed("<tool_use_error>Exit code 127").exitCode).toBe(127);
    expect(failed("refused").exitCode).toBeNull();
    expect(tool(bash, result("t1", "Exit code 2")).exitCode).toBeNull();
    expect(tool(bash, result("t1", "", { toolUseResult: { interrupted: true } })).state).toBe("stopped");
    const background = tool(bash, result("t1", "started", { toolUseResult: { backgroundTaskId: "b1" } }));
    expect(background).toMatchObject({ state: "none", seconds: null });
    expect(tool(bash, result("t1", "x", { timestamp: "odd" })).seconds).toBeNull();
  });

  it("tells a waiting call and a refused call", () => {
    const bash = use("t1", "Bash", { command: "x", description: "Do it" });
    const waiting = only(parseTranscript(at(bash), true, true), "tool");
    expect(waiting).toMatchObject({ state: "waiting", verb: "Run", detail: "x", description: "Do it" });
    expect(waiting.sig).not.toBe(only(parseTranscript(at(bash), true), "tool").sig);
    expect(only(parseTranscript(at(bash, result("t1", "done")), true, true), "tool").state).toBe("ok");
    const no = "The user doesn't want to proceed with this tool use. The tool use was rejected";
    expect(tool(bash, result("t1", no, {}, { is_error: true }))).toMatchObject({ state: "refused", verb: "Run" });
    expect(tool(use("t1", "Edit"), result("t1", no, {}, { is_error: true }))).toMatchObject({ state: "refused", verb: "Edit" });
    expect(tool(bash, result("t1", no)).state).toBe("ok"); // a command can print it
    expect(tool(bash, result("t1", `x ${no}`, {}, { is_error: true })).state).toBe("failed");
  });

  it("collects the images of a run of tool calls after the run", () => {
    const items = parse(
      use("t1", "Read", { file_path: "/p/before.png" }),
      result("t1", [image(0)]),
      says({ type: "thinking" }),
      use("t2", "mcp__web__shot"),
      result("t2", [text("shot"), image(0), image(1)]),
      says(text("Both look right.")),
      use("t3", "Read", { file_path: "C:\\p\\after.png" }),
      result("t3", [image(0)]),
    );
    expect(kinds(items)).toEqual(["tool", "tool", "images", "text", "tool", "images"]);
    expect(items[2]).toMatchObject({
      images: [
        { offset: 100, index: 0, name: "before.png" },
        { offset: 400, index: 0, name: "Image" },
        { offset: 400, index: 1, name: "Image" },
      ],
    });
    expect(items[5]).toMatchObject({ images: [{ name: "after.png" }] });
  });

  it("shows one unknown item for adjacent unknown content", () => {
    expect(kinds(parse(null, null, says({ type: "hologram" }), says(text("x")), null))).toEqual(["unknown", "text", "unknown"]);
    expect(kinds(parse(user([{ type: "hologram" }]), user(null), says("not a block")))).toEqual(["unknown"]);
    expect(parse(says({ type: "thinking" }, { type: "redacted_thinking" }))).toEqual([]);
  });

  it("shows where Claude shortened the chat", () => {
    expect(parse({ type: "system", subtype: "compact_boundary" })).toMatchObject([{ kind: "note", note: "compacted" }]);
  });

  it("never throws on a wrong shape", () => {
    const good: Obj[] = [
      user([text("a"), image(0)], { origin: { kind: "human" }, timestamp: T0 }),
      use("t1", "Edit", { file_path: "/a", content: "x", questions: [{ question: "q" }] }),
      use("t2", "Write", { file_path: "/a", content: "x" }),
      use("t3", "AskUserQuestion", { questions: [{ question: "q" }] }),
      result("t1", [text("x"), image(0)], {
        toolUseResult: { filePath: "/a", structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["+a"] }] },
      }),
      result("t2", "x", { toolUseResult: { type: "create" } }),
      { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: [text("a")] } },
      use("t4", "Bash", { command: "x", description: "d", dangerouslyDisableSandbox: true }),
      use("t5", "AskUserQuestion", { questions: [{ question: "q", options: [{ label: "a", description: "b" }] }] }),
      use("t6", "ExitPlanMode", { plan: "p" }),
    ];
    const odd = [0, 7, null, true, "", "odd", [], [null], [[1]], {}, { type: 3 }];
    let count = 0;
    /** Replaces each value inside `node`, one at a time, and parses the whole list. */
    const visit = (node: unknown, all: Obj[]): void => {
      if (typeof node !== "object" || node === null) return;
      const parent = node as Record<string, unknown>;
      for (const key of Object.keys(parent)) {
        const old = parent[key];
        for (const value of odd) {
          parent[key] = value;
          const items = parseTranscript(at(...all), true, true);
          for (const item of items) expect(typeof item.sig).toBe("string");
          expect(Array.isArray(pendingRequests(items).calls)).toBe(true);
          expect(turnFacts(items).files).toBeGreaterThanOrEqual(0);
          textRoles(items, false);
          count++;
        }
        parent[key] = old;
        visit(old, all);
      }
    };
    visit(good, good);
    expect(count).toBeGreaterThan(500);
  });
});

describe("a change of the model or the effort", () => {
  const command = (name: string, args: string): Obj => user(`<command-name>${name}</command-name><command-args>${args}</command-args>`);
  const out = (value: string): Obj => user(`<local-command-stdout>${value}</local-command-stdout>`);

  it("shows one note in place of the command", () => {
    const items = parse(
      command("/model", "claude-opus-5-6"), out("Set model to `Opus 5.6` and saved as your default"),
      command("/effort", "xhigh"), out("Set effort level to xhigh (saved as your default)"),
    );
    expect(items).toMatchObject([
      { note: "setting", label: "Model", value: "Opus 5.6", local: true },
      { note: "setting", label: "Effort", value: "XHigh", level: 4, local: true },
    ]);
  });

  it("keeps the command when the answer is another", () => {
    expect(parse(command("/model", "x"), out("Model 'x' not found"))).toMatchObject([{ kind: "user" }, { note: "info" }]);
  });
});
