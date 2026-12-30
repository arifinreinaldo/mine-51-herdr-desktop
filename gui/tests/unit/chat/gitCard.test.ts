import { describe, expect, it } from "vitest";
import { gitCard, type GitCard, type GitInput } from "../../../src/chat/gitCard";
import { parseTranscript, type TranscriptLine } from "../../../src/chat/transcript";

const START = Date.UTC(2026, 0, 1, 10, 0, 0);
const COMMIT = "[feat/x 1a2b3c4d] feat: add it\n 12 files changed, 3 insertions(+)";
const PUSH = "To https://example.com/a.git\n   1a2b3c4d..2b3c4d5e  feat/x -> feat/x";
const REJECTED = "To https://example.com/a.git\n ! [rejected]        feat/x -> feat/x (fetch first)\nerror: failed to push some refs to 'https://example.com/a.git'";
const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected";

let offset = 0;
let second = 0;
let id = 0;
const line = (type: string, content: unknown, extra: object = {}): TranscriptLine => ({
  offset: (offset += 10),
  entry: { type, timestamp: new Date(START + (second += 2) * 1000).toISOString(), message: { role: type, content }, ...extra },
});
const asked = (text = "commit and push"): TranscriptLine => line("user", text);
const call = (command: string, description = ""): TranscriptLine =>
  line("assistant", [{ type: "tool_use", id: `t${++id}`, name: "Bash", input: { command, description } }]);
const result = (content: string, isError = false, extra: object = {}): TranscriptLine =>
  line("user", [{ type: "tool_result", tool_use_id: `t${id}`, content, is_error: isError }], { toolUseResult: extra });
const ran = (command: string, output = "", exit = 0): TranscriptLine[] => [call(command), result(exit === 0 ? output : `Exit code ${exit}\n${output}`, exit !== 0)];

function card(lines: TranscriptLine[], status: "working" | "blocked" | "idle" = "idle", over: Partial<GitInput> = {}): GitCard | null {
  const items = parseTranscript(lines, status !== "idle", status === "blocked");
  return gitCard({ items, connected: true, now: START + (second + 3) * 1000, kept: null, closed: null, ...over });
}
const steps = (c: GitCard | null): string | undefined => c?.steps.map((s) => `${s.label}:${s.state}`).join(" ");
const shown = (c: GitCard | null): string | null => c && [c.kind, c.title, c.detail].join("|");

describe("gitCard", () => {
  it("shows one step while a commit and a push run in one command", () => {
    const c = card([asked(), call("git add . && git commit -m x && git push", "Commit and push")], "working");
    expect([shown(c), steps(c), c?.time]).toEqual(["run|Committing and pushing|Commit and push", "Commit and push:run", "0:03"]);
  });

  it.each([
    ["git commit -m x && git push", `${COMMIT}\n${PUSH}`, "ok|Pushed to feat/x|Committed 12 files"],
    ["git commit -qm x && git push origin feat/x 2>&1 | tail -3; git status -sb", PUSH, "ok|Pushed to feat/x|"],
    ["git push -u origin b", " * [new branch]      b -> b", "ok|Pushed to b|"],
    ["git push -f", " + 1a2b3c4d...2b3c4d5e b -> b (forced update)", "ok|Pushed to b|"],
    ["git push", "Everything up-to-date", "ok|Nothing new to push|"],
    ["git -C ../a push -q", "", "ok|Pushed|"],
    ["git commit -m x", COMMIT, "ok|Committed 12 files on feat/x|Not pushed"],
    ["git add a && git commit -qm x", "", "ok|Committed|Not pushed"],
    ["git commit -m x; git commit -m y", `${COMMIT}\n${COMMIT}`, "ok|Made 2 commits on feat/x|Not pushed"],
    ["git commit -m x", "[main (root-commit) 1a2b3c4] x\n 1 file changed", "ok|Committed 1 file on main|Not pushed"],
  ])("done: %s", (command, output, wanted) => {
    const c = card([asked(), ...ran(command, output)]);
    expect([shown(c), steps(c)]).toEqual([wanted, ""]);
  });

  it.each([
    // `tail` hides the exit code.
    ["git push 2>&1 | tail -1", "something", "neutral|Result of the push not known|Check the terminal"],
    ["git commit -qm x; ls", "a", "neutral|Result of the commit not known|Check the terminal"],
    ["test -f a || git commit -qm x", "", "neutral|Result of the commit not known|Check the terminal"],
    ["git commit -m x; git push -q; ls", `${COMMIT}\na`, "neutral|Result of the push not known|Your commit is safe on this computer. Check the terminal."],
    // A fetch is not a push.
    ["git fetch; git push -q | cat", "From https://example.com/a\n   1a2b3c4d..2b3c4d5e  main -> up/main", "neutral|Result of the push not known|Check the terminal"],
  ])("does not guess: %s", (command, output, wanted) => {
    expect(shown(card([asked(), ...ran(command, output)]))).toBe(wanted);
  });

  it("shows a rejected push also when the command ends with 0", () => {
    for (const [command, exit] of [["git commit -qm x && git push", 1], ["git commit -qm x && git push 2>&1 | tail -5", 0]] as const) {
      const c = card([asked(), ...ran(command, REJECTED, exit)]);
      expect([shown(c), steps(c)]).toEqual(["bad|Push failed. Your commit is safe on this computer.|", "Commit:ok Push:bad"]);
      expect(c?.error).toContain("(fetch first)");
    }
  });

  it("knows a rejected push by its hints, when `tail` cut the rest", () => {
    const hints = "hint: the same ref. If you want to integrate the remote changes, use\nhint: 'git pull' before pushing again.\nhint: See the 'Note about fast-forwards' in 'git push --help' for details.";
    expect(card([asked(), ...ran("git push 2>&1 | tail -3", hints)])?.kind).toBe("bad");
  });

  it("shows a hook that fails, and a push that did not start", () => {
    const c = card([asked(), ...ran("git commit -m x && git push", "lint: 2 problems\nhusky - pre-commit script failed (code 1)", 1)]);
    expect([shown(c), steps(c)]).toEqual(["bad|Commit failed|", "Commit:bad Push:todo"]);
    expect(c?.error).toContain("husky");
  });

  it("does not say that a quiet commit is done when the push did not end well", () => {
    const c = card([asked(), ...ran("git commit -qm x && git push", "strange", 1)]);
    expect([shown(c), steps(c)]).toEqual(["bad|Push failed|Not known if the commit is done", "Commit:unknown Push:bad"]);
  });

  it("says that there is nothing to commit", () => {
    expect(shown(card([asked(), ...ran("git commit -m x && git push", "On branch a\nnothing to commit, working tree clean", 1)]))).toBe("neutral|Nothing to commit|");
  });

  it("puts a push after its commits", () => {
    const lines = [asked(), ...ran("git commit -m x", COMMIT), ...ran("git log")];
    expect(shown(card(lines))).toBe("ok|Committed 12 files on feat/x|Not pushed");
    lines.push(call("git push"));
    const running = card(lines, "working");
    expect([running?.title, steps(running)]).toEqual(["Pushing", "Commit:ok Push:run"]);
    const waits = card(lines, "blocked");
    expect([waits?.title, steps(waits)]).toEqual(["Push waits for your OK", "Commit:ok Push:wait"]);
    const failed = card([...lines, result(`Exit code 1\n${REJECTED}`, true)]);
    expect([failed?.title, steps(failed)]).toEqual(["Push failed. Your commit is safe on this computer.", "Commit:ok Push:bad"]);
    expect(shown(card([...lines, result(PUSH)]))).toBe("ok|Pushed to feat/x|Committed 12 files");
    expect(shown(card([...lines, result(REFUSED, true)]))).toBe("neutral|You refused the push|Your commit is safe on this computer.");
  });

  it("does not name one of two calls that wait", () => {
    expect(card([asked(), call("git push"), call("ls")], "blocked")).toBeNull();
  });

  it("does not stay on working when Claude stops, or the connection is lost", () => {
    const lines = [asked(), call("git push")];
    expect(shown(card(lines))).toBe("neutral|Result of the push not known|Check the terminal");
    expect(card(lines, "working", { connected: false })).toMatchObject({ kind: "neutral", title: "Status not known", time: "" });
    expect(shown(card([...lines, result("", true, { interrupted: true })]))).toBe("neutral|Result of the push not known|Check the terminal");
    expect(shown(card([...lines, result("Exit code 143\nCommand timed out after 2m", true)]))).toBe("neutral|Result of the push not known|Check the terminal");
    expect(shown(card([...lines, result("Command running in background with ID: b1", false, { backgroundTaskId: "b1" })]))).toBe(
      "neutral|Push started in the background|Check the terminal",
    );
  });

  it.each([
    'echo "git push"',
    "echo 'git commit -m x && git push'",
    "cat <<'E'\ngit push\nE",
    'grep -n "commit" a # git push',
    "git log --grep push",
    "git stash push",
    "git push --dry-run",
    "git push origin --delete b",
    "if a; then git push; fi",
    "git push 'open",
  ])("has no card for %s", (command) => {
    expect(card([asked(), ...ran(command, PUSH)])).toBeNull();
  });

  it("keeps only a failed card after the next message, until the user closes it", () => {
    const bad = [asked(), ...ran("git push", REJECTED, 1)];
    const key = card(bad)?.key ?? "";
    const later = [...bad, asked("why?")];
    expect(card(later)).toBeNull();
    expect(card(later, "idle", { kept: key })?.kind).toBe("bad");
    expect(card(later, "idle", { kept: key, closed: key })).toBeNull();
    expect(card([...later, ...ran("git push", PUSH)], "idle", { kept: key, closed: key })?.kind).toBe("ok");
    expect(card([...bad, ...ran("git push", PUSH), asked()], "idle", { kept: key })).toBeNull();
  });

  it("hides secrets in the error", () => {
    const c = card([asked(), ...ran("git push", "fatal: unable to access 'https://me:ghp_abcdefgh12345@example.com/a.git/'", 128)]);
    expect(c?.error).toBe("fatal: unable to access 'https://***@example.com/a.git/'");
  });
});
