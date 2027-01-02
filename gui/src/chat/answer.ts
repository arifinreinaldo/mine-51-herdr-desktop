// Chat view: the options that the user can choose in Chat. Pure: no DOM, no Tauri.
// The options come from the screen of Claude (`claude_menu.rs`). The request comes from the transcript only when the
// screen shows the same request. A background agent can ask for one command while the transcript shows another one,
// and Claude Code can write the waiting call only after the answer. Then the card shows the prompt of the screen.

import { list, obj, str, type ChatItem, type ToolCall } from "./transcript";
import { requestOf, waitingCalls, type PendingRequest } from "./turn";

/** `ClaudeMenu` of `src-tauri/src/claude_menu.rs`. */
export interface ClaudeMenu {
  dialog: string;
  options: { number: number; text: string; checked: boolean | null }[];
  submit: string | null;
}

export interface AnswerOption {
  number: number;
  label: string;
  description: string;
  checked: boolean | null;
  /** The option needs a text, so it opens the terminal. */
  typed: boolean;
}

export interface Answer {
  /** What the card shows now: only the request on the screen. */
  request: PendingRequest;
  options: AnswerOption[];
  submit: string | null;
  /** Another key means another question. A checkbox does not change it. */
  key: string;
  dialog: string;
}

/** The number for Escape. `DISMISS` of `agent_suspend.rs`. */
export const DISMISS = 0;

const TYPED = new Set(["Type something else", "Tell Claude what to change"]);

/** The terminal wraps text at any place, and a command has a bar on its left. */
const plain = (text: string): string => text.replace(/[\s│]/g, "");

/** The lines between the two dashed lines of a permission request. */
function block(dialog: string): string[] | null {
  const lines = dialog.split("\n");
  const edges = lines.flatMap((line, i) => (/^\s*╌{10,}$/.test(line) ? [i] : []));
  return edges.length === 2 ? lines.slice(edges[0] + 1, edges[1]) : null;
}

/** The title and the path of a file request. The screen shows the path from the project folder. */
function isFile(dialog: string, title: RegExp, path: string): boolean {
  const [first = "", second = ""] = dialog.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const shown = second.replace(/^(?:~|\.\.?)\//, "").replace(/^(?:\.\.\/)+/, "");
  return title.test(first) && shown !== "" && (path === shown || path.replace(/\\/g, "/").endsWith(`/${shown.replace(/\\/g, "/").replace(/^\//, "")}`));
}

/** The screen shows this permission request, or this plan. */
function shows(dialog: string, { name, input: raw }: ToolCall): boolean {
  const input = obj(raw);
  // Only the main agent asks to leave the plan mode. The plan is above the dialog.
  if (name === "ExitPlanMode") return /^\s*Would you like to proceed\?/.test(dialog);
  const lines = block(dialog);
  if (lines === null) return false;
  if (name === "Bash") {
    const command = plain(str(input.command));
    return /^\s*Bash command\b/.test(dialog) && command !== "" && plain(lines.join("")) === command;
  }
  if (name === "Write") {
    const content = plain(lines.map((line) => line.replace(/^\s*\d+ /, "")).join(""));
    return isFile(dialog, /^(?:Create|Overwrite|Write) file$/, str(input.file_path)) && content === plain(str(input.content));
  }
  if (name === "Edit") {
    const changed = (sign: string): string[] =>
      lines.flatMap((line) => {
        const m = /^\s*\d+ ([+-])(.*)$/.exec(line);
        return m && m[1] === sign ? [plain(m[2])] : [];
      });
    const [added, removed] = [changed("+"), changed("-")];
    const inText = (parts: string[], text: unknown): boolean => parts.every((part) => plain(str(text)).includes(part));
    return (
      isFile(dialog, /^Edit file$/, str(input.file_path)) &&
      added.length + removed.length > 0 &&
      inText(added, input.new_string) &&
      inText(removed, input.old_string)
    );
  }
  return false;
}

const option = (number: number, label: string, description: string, checked: boolean | null): AnswerOption => ({
  number,
  label,
  description,
  checked,
  typed: TYPED.has(label),
});

/** The question of `AskUserQuestion` on the screen, or the last look at all answers. */
function askAnswer(menu: ClaudeMenu, call: ToolCall): Answer | null {
  const { dialog, submit } = menu;
  const lines = dialog.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (!/^Ask\b/.test(lines[0] ?? "")) return null;
  const questions = list(obj(call.input).questions).map(obj);
  // The options show if there is more than one choice, and the header is only the name of a tab.
  const input = { ...obj(call.input), questions: questions.map(({ header: _, multiSelect: __, ...rest }) => rest) };
  const { calls } = requestOf({ name: call.name, input });
  // Keys that Chat does not know, and previews.
  const extra = calls.flatMap(({ parts }) => parts.filter(({ kind }) => kind === "code"));
  const card = (title: string, kind: "text" | "question", text: string[], options: AnswerOption[]): Answer => {
    const parts = [...text.map((line) => ({ kind, text: line })), ...extra];
    return { request: { title, calls: [{ title, parts }] }, options, submit, key: [title, ...text].join("\n"), dialog };
  };
  if (menu.options[0]?.text === "Submit answers") {
    if (!questions.every(({ header }) => str(header) !== "" && plain(lines[0]).includes(plain(str(header))))) return null;
    const end = lines.findIndex((line) => line.startsWith("1. "));
    return card("Your answers", "text", lines.slice(1, end), menu.options.map((o) => option(o.number, o.text, "", o.checked)));
  }
  const shown = plain(lines.slice(1).join(""));
  const at = questions.findIndex(({ question }) => str(question) !== "" && shown.startsWith(plain(str(question))));
  if (at < 0) return null;
  const known = list(questions[at].options).map(obj);
  if (menu.options.length < known.length) return null;
  const options = menu.options.map((o, i) => {
    const label = str(known[i]?.label);
    if (i >= known.length) return option(o.number, o.text, "", o.checked);
    return label !== "" && plain(o.text).startsWith(plain(label)) ? option(o.number, label, str(known[i].description), o.checked) : null;
  });
  if (options.some((o) => o === null)) return null;
  const title = questions.length > 1 ? `Claude asks (${at + 1} of ${questions.length})` : "Claude asks";
  return card(title, "question", [str(questions[at].question)], options as AnswerOption[]);
}

const screenOptions = ({ options }: ClaudeMenu): AnswerOption[] =>
  options.map((o) => {
    const typed = Array.from(TYPED).find((label) => o.text.startsWith(label));
    return option(o.number, typed ?? o.text, "", o.checked);
  });

/** The card shows the prompt of the screen itself, so the user sees what a button answers. */
function screenAnswer(menu: ClaudeMenu): Answer {
  const { dialog, submit } = menu;
  const lines = dialog.split("\n");
  // The last "1.": a command or a plan above the menu can hold a list of its own. As `parse_menu`.
  const first = lines.map((line) => /^\s*1\. /.test(line)).lastIndexOf(true);
  const title = "Claude asks this in the terminal";
  const text = lines.slice(0, first < 0 ? lines.length : first).join("\n").trimEnd();
  const request: PendingRequest = { title, calls: [{ title, parts: [{ kind: "code", text }] }] };
  return { request, options: screenOptions(menu), submit, key: dialog, dialog };
}

/** `null`: the screen has no menu, so the user answers in the terminal. */
export function answerOf(items: readonly ChatItem[], menu: ClaudeMenu | null): Answer | null {
  if (menu === null) return null;
  for (const call of waitingCalls(items)) {
    if (call.name === "AskUserQuestion") {
      const answer = askAnswer(menu, call);
      if (answer) return answer;
    } else if (shows(menu.dialog, call)) {
      return { request: requestOf(call), options: screenOptions(menu), submit: menu.submit, key: menu.dialog, dialog: menu.dialog };
    }
  }
  return screenAnswer(menu);
}
