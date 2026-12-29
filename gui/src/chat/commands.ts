// The commands of the "/" menu of Chat: the fixed list, the filter and the order. Pure.
// The tags are only a hint: `screenWatch.ts` finds the screens that open.

/** `terminal`: opens its own screen. `menu`: opens the model menu of Chat. */
export type CommandKind = "terminal" | "menu" | "text" | "skill";

export interface Command {
  /** Without the "/". */
  name: string;
  description: string;
  kind: CommandKind;
}

/** `SlashCommand` of `src-tauri/src/slash_menu.rs`: a skill or an own command. */
export interface Skill {
  name: string;
  description: string;
}

export const RECENT_MAX = 3;

const list = (kind: CommandKind, rows: [string, string][]): Command[] => rows.map(([name, description]) => ({ name, description, kind }));

/** `/keybindings`, `/login` and `/logout` are not here: they change files or the account. */
export const BUILTINS: readonly Command[] = [
  ...list("text", [
    ["clear", "Start a new conversation"],
    ["compact", "Shorten the conversation to free space"],
    ["context", "Show how full the context is"],
  ]),
  ...list("menu", [["model", "Change the model"]]),
  ...list("terminal", [
    ["resume", "Open an earlier session"],
    ["mcp", "Manage MCP servers"],
  ]),
  ...list("menu", [["effort", "Change the effort"]]),
  ...list("text", [
    ["init", "Write a CLAUDE.md for this project"],
    ["review", "Review a pull request"],
    ["rename", "Name this session"],
    ["doctor", "Check the health of Claude Code"],
  ]),
  ...list("terminal", [
    ["config", "Change the settings"],
    ["status", "Show the status of Claude Code"],
    ["permissions", "Manage tool permissions"],
    ["hooks", "Manage hooks"],
    ["memory", "Edit the memory files"],
    ["usage", "Show the use of your plan"],
    ["rewind", "Go back to an earlier point"],
    ["plugin", "Manage plugins"],
    ["skills", "List the skills"],
    ["tasks", "Show the background tasks"],
    ["theme", "Change the theme"],
    ["export", "Save the conversation"],
    ["add-dir", "Add a folder"],
    ["ide", "Connect to an editor"],
    ["help", "Show help"],
  ]),
];

/** The built-in commands win over a skill with the same name. */
export function allCommands(skills: readonly Skill[]): Command[] {
  const taken = new Set(BUILTINS.map((c) => c.name));
  return [...BUILTINS, ...skills.filter((s) => !taken.has(s.name)).map((s): Command => ({ ...s, kind: "skill" }))];
}

/** The first word of a text that starts with "/", without the "/". `null` for another text. */
export function commandName(text: string): string | null {
  return /^\/(\S+)/.exec(text.trim())?.[1] ?? null;
}

/** It never goes to a busy Claude as a command that waits: it opens a screen, or it drops the conversation. */
export function waitsForClaude(text: string): boolean {
  const name = commandName(text);
  return name === "clear" || BUILTINS.some((c) => c.kind === "terminal" && c.name === name);
}

/** The command with this full name, for a text such as "/clear". */
export function exactCommand(text: string, commands: readonly Command[]): Command | undefined {
  const typed = text.trim().toLowerCase();
  return commands.find((c) => `/${c.name.toLowerCase()}` === typed);
}

export interface CommandGroup {
  title: "Recent" | "Commands" | "Skills";
  commands: Command[];
}

/** `query`: the text after the "/". A name that starts with it comes before a name that has it inside. */
export function menuGroups(query: string, commands: readonly Command[], recent: readonly string[]): CommandGroup[] {
  const q = query.toLowerCase();
  const recents = q === "" ? recent.flatMap((name) => commands.find((c) => c.name === name) ?? []).slice(0, RECENT_MAX) : [];
  const rank = (c: Command): number => (c.name.toLowerCase().startsWith(q) ? 0 : 1);
  const found = commands.filter((c) => !recents.includes(c) && c.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b));
  const groups: CommandGroup[] = [
    { title: "Recent", commands: recents },
    { title: "Commands", commands: found.filter((c) => c.kind !== "skill") },
    { title: "Skills", commands: found.filter((c) => c.kind === "skill") },
  ];
  // The group with a name that starts with the text comes first.
  return groups.filter((g) => g.commands.length > 0).sort((a, b) => (q === "" ? 0 : rank(a.commands[0]) - rank(b.commands[0])));
}

/** The new list of recent names. */
export function withRecent(recent: readonly string[], name: string): string[] {
  return [name, ...recent.filter((other) => other !== name)].slice(0, RECENT_MAX);
}
