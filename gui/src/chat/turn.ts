// Chat view: what the items of a turn mean for the user. Pure: no DOM, no Tauri.
// A rule that cannot decide shows the content.

import { isObj, list, obj, str, type ChatItem, type Obj, type ToolCall } from "./transcript";

// --- Pending request ---

export interface RequestPart {
  kind: "code" | "text" | "question" | "option" | "plan" | "warning";
  text: string;
  label?: string;
}

/** What a blocked Claude waits for. */
export interface PendingRequest {
  title: string;
  /** Empty: Chat cannot name a call. */
  calls: PendingCall[];
}

export interface PendingCall {
  title: string;
  parts: RequestPart[];
}

export const CANT_SEE = "Chat can't see the request. Check the terminal.";

/** The items after the last message of the user. `start` is -1 when that message is not in memory. */
export function lastTurn(items: readonly ChatItem[]): { start: number; turn: readonly ChatItem[] } {
  let start = items.length - 1;
  while (start >= 0 && (items[start].kind !== "user" || items[start].local)) start--;
  return { start, turn: items.slice(start + 1).filter((item) => !item.local) };
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "";
}

/** Every key that the card does not show. `shown` counts only for a text, because other values do not show. */
function restParts(input: Obj, shown: string[], alsoShown: string[] = []): RequestPart[] {
  const rest = Object.entries(input).filter(
    ([key, value]) => !alsoShown.includes(key) && !(shown.includes(key) && typeof value === "string"),
  );
  return rest.length === 0 ? [] : [{ kind: "code", label: "Also in the request", text: json(Object.fromEntries(rest)) }];
}

function optionParts(option: unknown): RequestPart[] {
  const { label, description } = obj(option);
  const text = [str(label), str(description)].filter((s) => s !== "").join(": ");
  if (text === "") return [{ kind: "option", text: str(option) || json(option) }];
  return [{ kind: "option", text }, ...restParts(obj(option), ["label", "description"])];
}

function questionParts(questions: unknown): RequestPart[] | null {
  const parts: RequestPart[] = [];
  for (const item of list(questions)) {
    const question = str(obj(item).question);
    if (question === "") return null;
    parts.push({ kind: "text", text: question });
    const { options } = obj(item);
    parts.push(...list(options).flatMap(optionParts), ...restParts(obj(item), ["question"], Array.isArray(options) ? ["options"] : []));
  }
  return parts.length > 0 ? parts : null;
}

/** An input with another shape than expected shows as JSON. */
function callOf({ name, input: raw }: ToolCall): PendingCall {
  const input = obj(raw);
  const path = str(input.file_path);
  if (name === "Bash" && str(input.command) !== "") {
    const parts: RequestPart[] = [{ kind: "code", text: str(input.command) }];
    // First: a long command must not push it out of view.
    const outside = input.dangerouslyDisableSandbox === true;
    if (outside) parts.unshift({ kind: "warning", text: "Outside the sandbox" });
    if (str(input.description) !== "") parts.push({ kind: "text", text: `Claude says: "${str(input.description)}"` });
    parts.push(...restParts(input, ["command", "description"], outside ? ["dangerouslyDisableSandbox"] : []));
    return { title: "Claude wants to run this command", parts };
  }
  if (name === "Edit" && path !== "" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    const all = input.replace_all === true;
    const parts: RequestPart[] = [
      ...(all ? [{ kind: "warning", text: "Replaces each match in the file" } as const] : []),
      { kind: "code", text: path },
      { kind: "code", label: "Old text", text: input.old_string },
      { kind: "code", label: "New text", text: input.new_string },
      ...restParts(input, ["file_path", "old_string", "new_string"], all ? ["replace_all"] : []),
    ];
    return { title: "Claude wants to edit this file", parts };
  }
  if (name === "Write" && path !== "" && typeof input.content === "string") {
    return {
      title: "Claude wants to write this file",
      parts: [
        { kind: "code", text: path },
        { kind: "code", label: "New text", text: input.content },
        ...restParts(input, ["file_path", "content"]),
      ],
    };
  }
  if (name === "AskUserQuestion") {
    const parts = questionParts(input.questions);
    if (parts) return { title: "Claude asks", parts: [...parts, ...restParts(input, [], ["questions"])] };
  }
  if (name === "ExitPlanMode" && str(input.plan) !== "") {
    return { title: "Claude wants to start this plan", parts: [{ kind: "plan", text: str(input.plan) }, ...restParts(input, ["plan"])] };
  }
  return { title: `Claude wants to use ${name}`, parts: [{ kind: "code", text: json(raw) }] };
}

const isSubagent = ({ name }: ToolCall): boolean => name === "Agent" || name === "Task";

/** The calls of the last turn that can be the request. */
export function waitingCalls(items: readonly ChatItem[]): ToolCall[] {
  return lastTurn(items).turn.flatMap((item) => (item.kind === "tool" && item.state === "waiting" ? [item.call] : []));
}

/** The card of one call. */
export function requestOf(call: ToolCall): PendingRequest {
  const pending = callOf(call);
  return { title: pending.title, calls: [pending] };
}

/** What Claude waits for. A subagent asks in its own transcript, so Chat cannot see that request. */
export function pendingRequests(items: readonly ChatItem[]): PendingRequest {
  const waiting = waitingCalls(items);
  const own = waiting.filter((call) => !isSubagent(call));
  if (own.length === 0) return { title: CANT_SEE, calls: [] };
  const calls = [...own, ...waiting.filter(isSubagent)].map(callOf);
  let { title } = calls[0];
  if (own.length < waiting.length) title = "Claude or a subagent waits. This may be the request:";
  else if (calls.length > 1) title = "Claude waits on one of these";
  return { title, calls };
}

// --- Facts ---

/** The keys are the rows that the facts go to. */
export interface TurnFacts {
  /** The last message of the user is not in memory, so there can be more. */
  atLeast: boolean;
  files: number;
  firstEdit: string | null;
  failures: number;
  lastFailure: string | null;
  answer: string | null;
}

/** The same command, also when Claude describes it in another way. */
function identity({ name, input }: ToolCall): string {
  return `${name}|${json(name === "Bash" && isObj(input) ? input.command : input)}`;
}

/** The index of the first text after the last tool call, or -1. */
function answerStart(turn: readonly ChatItem[]): number {
  let from = turn.length;
  while (from > 0 && turn[from - 1].kind !== "tool" && turn[from - 1].kind !== "diff") from--;
  return turn.findIndex((item, i) => i >= from && item.kind === "text");
}

export function turnFacts(items: readonly ChatItem[]): TurnFacts {
  const { start, turn } = lastTurn(items);
  const paths = new Set<string>();
  const succeeded = new Set<string>();
  const facts: TurnFacts = { atLeast: start < 0, files: 0, firstEdit: null, failures: 0, lastFailure: null, answer: null };
  // From the end: a failure is fixed if the same command succeeds later.
  for (const item of Array.from(turn).reverse()) {
    if (item.kind === "diff") {
      paths.add(item.path);
      facts.firstEdit = item.key;
      succeeded.add(identity(item.call));
    } else if (item.kind === "tool" && item.state === "ok") {
      succeeded.add(identity(item.call));
    } else if (item.kind === "tool" && item.state === "failed" && !succeeded.has(identity(item.call))) {
      facts.failures++;
      facts.lastFailure ??= item.key;
    }
  }
  facts.files = paths.size;
  facts.answer = turn[answerStart(turn)]?.key ?? null;
  return facts;
}

// --- Text roles ---

const FINISHED = new Set(["ok", "failed", "refused", "stopped"]);

function isRemark(markdown: string, next: ChatItem | undefined): boolean {
  const finished = next?.kind === "diff" || (next?.kind === "tool" && FINISHED.has(next.state));
  if (!finished) return false;
  const text = markdown.trim();
  // One line, and no heading, quote or list.
  return text.length < 200 && !text.includes("\n") && !/^(?:#|>|[-*+] |\d+[.)] )/.test(text);
}

/** remark: a short text before a finished step. answer: the text after the last step of a turn that ended. */
export function textRoles(items: readonly ChatItem[], live: boolean): Map<string, "remark" | "answer"> {
  const roles = new Map<string, "remark" | "answer">();
  let from = 0;
  for (let i = 0; i <= items.length; i++) {
    const item: ChatItem | undefined = items[i];
    if (item?.kind === "text" && isRemark(item.markdown, items[i + 1])) roles.set(item.key, "remark");
    if (item && item.kind !== "user") continue;
    const turn = items.slice(from, i);
    const start = i === items.length && live ? -1 : answerStart(turn);
    if (start >= 0) for (const part of turn.slice(start)) if (part.kind === "text") roles.set(part.key, "answer");
    from = i + 1;
  }
  return roles;
}

// --- Heads and day lines ---

/** `head`: the first item of Claude after a message of the user. `day`: the first item of a day in memory. */
export interface RowMark {
  key: string;
  kind: "day" | "head";
  label: string;
  title: string;
}

/** The local time and the full date of a timestamp. Both are empty when it is not a date. */
export function timeOf(stamp: string): { time: string; title: string } {
  const date = new Date(stamp);
  if (Number.isNaN(date.getTime())) return { time: "", title: "" };
  const two = (n: number): string => String(n).padStart(2, "0");
  return {
    time: `${two(date.getHours())}:${two(date.getMinutes())}`,
    title: date.toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" }),
  };
}

function dayLabel(date: Date, now: Date): string {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { dateStyle: "full" });
}

/** The marks above each item, by the key of the item. An older page can change them, so they are not a part of the item. */
export function rowMarks(items: readonly ChatItem[], now: Date): Map<string, RowMark[]> {
  const rows = new Map<string, RowMark[]>();
  let day = "";
  let afterUser = false;
  for (const { key, kind, time: stamp } of items) {
    const marks: RowMark[] = [];
    const { time, title } = timeOf(stamp);
    const date = new Date(stamp);
    if (time !== "" && date.toDateString() !== day) {
      day = date.toDateString();
      marks.push({ key: `${key}|day`, kind: "day", label: dayLabel(date, now), title });
    }
    if (kind === "user") afterUser = true;
    else if (afterUser && kind !== "note" && kind !== "unknown") {
      afterUser = false;
      marks.push({ key: `${key}|head`, kind: "head", label: time, title });
    }
    if (marks.length > 0) rows.set(key, marks);
  }
  return rows;
}
