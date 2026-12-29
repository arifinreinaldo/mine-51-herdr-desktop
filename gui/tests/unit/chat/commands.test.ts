import { describe, expect, it } from "vitest";
import { allCommands, BUILTINS, exactCommand, menuGroups, waitsForClaude, withRecent } from "../../../src/chat/commands";

const commands = allCommands([
  { name: "release-notes", description: "" },
  { name: "review-pr", description: "" },
  { name: "pre-commit", description: "" },
  { name: "clear", description: "a skill with the name of a built-in" },
]);
const shown = (query: string, recent: string[] = []): [string, string[]][] => menuGroups(query, commands, recent).map((g) => [g.title, g.commands.map((c) => c.name)]);

describe("commands", () => {
  it("has no command that changes files or the account, and each name one time", () => {
    const names = commands.map((c) => c.name);
    for (const name of ["keybindings", "login", "logout"]) expect(names).not.toContain(name);
    expect(new Set(names).size).toBe(names.length);
    expect(BUILTINS.filter((c) => c.kind === "menu").map((c) => c.name)).toEqual(["model", "effort"]);
  });

  it("shows 3 recent ones for / alone, and does not repeat them", () => {
    const [recent, rest] = shown("", ["clear", "gone", "release-notes", "mcp", "help"]);
    expect(recent).toEqual(["Recent", ["clear", "release-notes", "mcp"]]);
    expect(rest[1]).not.toContain("clear");
    expect(shown("cle", ["clear"])).toEqual([["Commands", ["clear"]]]);
  });

  it("ignores case, and puts a name that starts with the text first", () => {
    expect(shown("RE")).toEqual([
      ["Commands", ["resume", "review", "rename", "rewind"]],
      ["Skills", ["release-notes", "review-pr", "pre-commit"]],
    ]);
    // Only a skill starts with it, so the skills come first.
    expect(shown("pre")[0]).toEqual(["Skills", ["pre-commit"]]);
    expect(shown("xyz")).toEqual([]);
  });

  it("knows the full name and the commands that wait", () => {
    expect(exactCommand("/Clear ", commands)?.name).toBe("clear");
    expect(exactCommand("/cle", commands)).toBeUndefined();
    expect(["/clear", " /resume x", "/add-dir /tmp"].every(waitsForClaude)).toBe(true);
    expect(["/compact", "/model", "clear", "/clearer", "/release-notes"].some(waitsForClaude)).toBe(false);
  });

  it("keeps 3 recent names, the newest first", () => {
    expect(withRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(withRecent(["a", "b", "c"], "d")).toEqual(["d", "a", "b"]);
  });
});
