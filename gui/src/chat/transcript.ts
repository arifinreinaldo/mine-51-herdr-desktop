// Chat view: turns the transcript lines of a Claude Code session into the items that Chat shows.
// Pure: no DOM, no Tauri. The lines come from `src-tauri/src/transcript.rs`, which already drops the
// bookkeeping lines. The format is private to Claude Code, so every field can have a wrong shape:
// a line or a block that this file cannot read becomes an `unknown` item.

import { EFFORTS, SET_EFFORT, SET_MODEL, toEffort } from "./model";

export interface TranscriptLine {
  offset: number;
  entry: Record<string, unknown> | null;
}

/** The place of an image in the transcript, for the `transcript_image` command. */
export interface ChatImage {
  offset: number;
  index: number;
  name: string;
}

/** waiting: Claude is blocked and the call has no result. refused: the user said no. */
export type ToolState = "running" | "waiting" | "ok" | "failed" | "refused" | "stopped" | "none";

/** The call as Claude wrote it. The input can have any shape. */
export interface ToolCall {
  name: string;
  input: unknown;
}

/** `key` is the place in the file. `sig` changes when the drawn content can change. `time` is the timestamp of the line, or "".
 * `local`: Claude Code made it without a turn, such as the report of `/context`. It is not a part of a turn. */
export type ChatItem = { key: string; sig: string; time: string; local?: true } & ChatContent;

type ChatContent =
  | { kind: "user"; text: string; images: ChatImage[] }
  | { kind: "text"; markdown: string }
  | {
      kind: "tool";
      call: ToolCall;
      verb: string;
      detail: string;
      /** What Claude says that a command does. */
      description: string;
      input: string;
      output: string;
      state: ToolState;
      exitCode: number | null;
      seconds: number | null;
      command: boolean;
    }
  | { kind: "diff"; call: ToolCall; verb: string; path: string; diff: string; added: number; removed: number }
  | { kind: "images"; images: ChatImage[] }
  | { kind: "note"; note: "stopped" | "compacted" }
  | { kind: "note"; note: "info"; text: string }
  /** The result of `/model` or `/effort`. `level`: the effort, from 1 to 5. 0: a model. */
  | { kind: "note"; note: "setting"; label: "Model" | "Effort"; value: string; level: number }
  | { kind: "unknown" };

export type Obj = Record<string, unknown>;

interface ToolResult {
  offset: number;
  timestamp: unknown;
  block: Obj;
  /** `toolUseResult` of the line. */
  extra: Obj;
}

const REFUSED = "The user doesn't want to proceed with this tool use";
const EXIT_CODE = /^(?:<tool_use_error>)?Exit code (\d+)/;

export function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function obj(value: unknown): Obj {
  return isObj(value) ? value : {};
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? "";
}

/** A person wrote it: no origin, or `human`. Other sessions and background tasks also write `user` lines. */
function isHuman(origin: unknown): boolean {
  const kind = obj(origin).kind;
  return kind === undefined || kind === null || kind === "human";
}

function imageOf(block: Obj, offset: number, name: string): ChatImage | null {
  const index = obj(block.source).index;
  return typeof index === "number" ? { offset, index, name } : null;
}

/** All results by the id of their `tool_use`. */
function collectResults(lines: readonly TranscriptLine[]): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>();
  for (const { offset, entry } of lines) {
    if (entry?.type !== "user") continue;
    for (const block of list(obj(entry.message).content)) {
      if (!isObj(block) || block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
      results.set(block.tool_use_id, { offset, timestamp: entry.timestamp, block, extra: obj(entry.toolUseResult) });
    }
  }
  return results;
}

function toolLabel(name: string, input: Obj): { verb: string; detail: string } {
  const file = str(input.file_path);
  switch (name) {
    case "Read":
      return { verb: "Read", detail: file };
    case "Edit":
    case "Write":
      return { verb: "Edited", detail: file };
    case "Bash":
      return { verb: "Ran", detail: str(input.command) || str(input.description) };
    case "Agent":
      return { verb: "Agent", detail: str(input.description) };
    case "Skill":
      return { verb: "Skill", detail: str(input.skill) };
    case "AskUserQuestion":
      return { verb: "Asked you", detail: str(obj(list(input.questions)[0]).question) };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const keys = ["description", "file_path", "path", "pattern", "query", "url", "command"];
  return {
    verb: mcp ? `${mcp[1]}: ${mcp[2]}` : name,
    detail: keys.map((key) => str(input[key])).find((text) => text !== "") ?? "",
  };
}

function inputText(name: string, input: Obj): string {
  if (name === "Bash") return str(input.command);
  return Object.keys(input).length === 0 ? "" : JSON.stringify(input, null, 2);
}

function outputText(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : list(content)
          .map((block) => str(obj(block).text))
          .filter((part) => part !== "")
          .join("\n");
  return text.replace(/^<tool_use_error>|<\/tool_use_error>$/g, "");
}

function secondsBetween(from: unknown, to: unknown): number | null {
  const ms = Date.parse(str(to)) - Date.parse(str(from));
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : null;
}

/** The unified diff of an Edit or a Write, or `null` when the result has none. */
function diffOf(name: string, input: Obj, result: ToolResult): ChatContent | null {
  if (name !== "Edit" && name !== "Write") return null;
  if (result.block.is_error === true) return null;
  const created = name === "Write" && result.extra.type === "create";
  const lines: string[] = [];
  let added = 0;
  let removed = 0;
  if (created) {
    const content = str(input.content).split("\n");
    if (content[content.length - 1] === "") content.pop();
    added = content.length;
    if (added > 0) lines.push(`@@ -0,0 +1,${added} @@`, ...content.map((line) => `+${line}`));
  } else {
    for (const hunk of list(result.extra.structuredPatch).map(obj)) {
      const numbers = [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines];
      if (!numbers.every((n) => typeof n === "number")) return null;
      const [a, b, c, d] = numbers;
      const body = list(hunk.lines).map(str);
      lines.push(`@@ -${a},${b} +${c},${d} @@`, ...body);
      added += body.filter((line) => line.startsWith("+")).length;
      removed += body.filter((line) => line.startsWith("-")).length;
    }
  }
  if (lines.length === 0) return null;
  const path = str(result.extra.filePath) || str(input.file_path);
  return { kind: "diff", call: { name, input }, verb: created ? "Created" : "Edited", path, diff: lines.join("\n"), added, removed };
}

function toolContent(
  name: string,
  raw: unknown,
  startedAt: unknown,
  result: ToolResult | undefined,
  live: boolean,
  blocked: boolean,
): ChatContent {
  const input = obj(raw);
  const diff = result && diffOf(name, input, result);
  if (diff) return diff;
  const output = result ? outputText(result.block.content) : "";
  // The result of a background command only says that the command started.
  const background = typeof result?.extra.backgroundTaskId === "string";
  let state: ToolState = "ok";
  if (!result) state = blocked ? "waiting" : live ? "running" : "none";
  else if (result.block.is_error === true && output.startsWith(REFUSED)) state = "refused";
  else if (result.extra.interrupted === true) state = "stopped";
  else if (result.block.is_error === true) state = "failed";
  else if (background) state = "none";
  const exit = state === "failed" ? EXIT_CODE.exec(output) : null;
  const label = toolLabel(name, input);
  // Nothing ran.
  if (state === "waiting" || state === "refused") label.verb = { Ran: "Run", Edited: "Edit" }[label.verb] ?? label.verb;
  return {
    kind: "tool",
    call: { name, input: raw },
    ...label,
    description: name === "Bash" ? str(input.description) : "",
    input: inputText(name, input),
    output,
    state,
    exitCode: exit ? Number(exit[1]) : null,
    seconds: result && !background ? secondsBetween(startedAt, result.timestamp) : null,
    command: name === "Bash",
  };
}

type Note = Extract<ChatContent, { kind: "note" }>;
/** The longest notice. The terminal shows all of it. */
const NOTE_CHARS = 300;

/** A notice of Claude Code on one line. `null`: it is empty, or a picture with colour codes. */
function infoNote(text: string): Note | null {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "" || line.includes("\u001b")) return null;
  return { kind: "note", note: "info", text: line.length > NOTE_CHARS ? `${line.slice(0, NOTE_CHARS)}…` : line };
}

/** The answer of `/model` and of `/effort`, as a change of a setting. `null`: another output. */
function settingNote(output: string): Note | null {
  const text = output.replace(/\u001b\[[\d;]*m/g, "").trim();
  const model = SET_MODEL.exec(text)?.[1];
  if (model) return { kind: "note", note: "setting", label: "Model", value: model, level: 0 };
  const effort = toEffort(SET_EFFORT.exec(text)?.[1]);
  const at = EFFORTS.findIndex((e) => e.id === effort);
  return at < 0 ? null : { kind: "note", note: "setting", label: "Effort", value: EFFORTS[at].label, level: at + 1 };
}

/** What a user text shows: the text, a note, or `null` for nothing. */
function userText(text: string): string | Note | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("<local-command-stdout>")) {
    const output = trimmed.replace(/<\/?local-command-stdout>/g, "");
    return settingNote(output) ?? infoNote(output);
  }
  if (trimmed.startsWith("[Request interrupted")) return { kind: "note", note: "stopped" };
  if (trimmed.startsWith("<command-")) {
    const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(trimmed);
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(trimmed);
    if (command) return `${command[1].trim()} ${args?.[1].trim() ?? ""}`.trim();
  }
  return text;
}

/**
 * `live`: Claude works now, so a tool call without a result still runs. `blocked`: Claude waits for
 * the user, so such a call can be the one that waits.
 */
export function parseTranscript(lines: readonly TranscriptLine[], live: boolean, blocked = false): ChatItem[] {
  const results = collectResults(lines);
  const items: ChatItem[] = [];
  /** The images of the current run of tool calls. */
  let run: ChatImage[] = [];
  /** The timestamp of the current line. */
  let time = "";

  const add = (key: string, content: ChatContent, detail = ""): void => {
    // The images come from earlier lines than the current one.
    items.push({ key, sig: `${key}|${content.kind}|${detail}`, time: content.kind === "images" ? "" : time, ...content });
  };
  const endRun = (): void => {
    if (run.length > 0) add(`${run[0].offset}:${run[0].index}:images`, { kind: "images", images: run }, `${run.length}`);
    run = [];
  };
  const addOther = (key: string, content: ChatContent, detail = ""): void => {
    endRun();
    if (content.kind === "unknown" && items[items.length - 1]?.kind === "unknown") return;
    add(key, content, detail);
  };

  const addUser = (offset: number, stamp: string, content: unknown): void => {
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) return addOther(`${offset}:0`, { kind: "unknown" });
    const texts: string[] = [];
    const images: ChatImage[] = [];
    blocks.forEach((block, i) => {
      const key = `${offset}:${i}`;
      const { type, text } = obj(block);
      if (type === "tool_result") return; // shown with its `tool_use`
      if (type === "text" && typeof text === "string") {
        const shown = userText(text);
        if (typeof shown === "string") texts.push(shown);
        else if (shown) {
          // The change of the setting takes the place of the command that made it.
          const last = items[items.length - 1];
          if (shown.note === "setting" && last?.kind === "user" && /^\/(model|effort)\b/.test(last.text)) items.pop();
          addOther(key, shown);
          if (shown.note !== "stopped") setLocal(items.length - 1); // the result of a command is not a part of a turn
        }
        return;
      }
      const image = type === "image" ? imageOf(block, offset, "Image") : null;
      if (image) images.push(image);
      else addOther(key, { kind: "unknown" });
    });
    if (texts.length + images.length > 0) {
      addOther(`${offset}:user`, { kind: "user", text: texts.join("\n"), images }, `${stamp}|${images.length}`);
    }
  };

  const addAssistant = (offset: number, stamp: string, entry: Obj): void => {
    const content = obj(entry.message).content;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    if (!Array.isArray(blocks)) return addOther(`${offset}:0`, { kind: "unknown" });
    blocks.forEach((block, i) => {
      const key = `${offset}:${i}`;
      const { type, text, id, name, input } = obj(block);
      if (type === "thinking" || type === "redacted_thinking") return;
      if (type === "text" && typeof text === "string") {
        if (text.trim() !== "") addOther(key, { kind: "text", markdown: text }, stamp);
        return;
      }
      if (type !== "tool_use" || typeof id !== "string" || typeof name !== "string") {
        addOther(key, { kind: "unknown" });
        return;
      }
      const result = results.get(id);
      const tool = toolContent(name, input, entry.timestamp, result, live, blocked);
      add(key, tool, `${stamp}|${result?.offset}|${tool.kind === "tool" ? tool.state : ""}`);
      if (!result) return;
      const imageName = fileName(str(obj(input).file_path)) || "Image";
      for (const part of list(result.block.content)) {
        const image = isObj(part) && part.type === "image" ? imageOf(part, result.offset, imageName) : null;
        if (image) run.push(image);
      }
    });
  };

  /** Marks the items from `from` as not a part of a turn. */
  const setLocal = (from: number): void => {
    for (const item of items.slice(from)) item.local = true;
  };

  const addInfo = (offset: number, text: string): void => {
    const note = infoNote(text);
    if (!note) return;
    addOther(`${offset}:0`, note);
    setLocal(items.length - 1);
  };
  /** A hook can say the same after each turn, with other numbers. That shows once. */
  // ponytail: a repeat shows at the first copy in memory, so it can move when lines are trimmed.
  const hooks = new Set<string>();

  for (const { offset, entry } of lines) {
    const stamp = str(entry?.timestamp);
    time = stamp;
    if (entry?.type === "user" && entry.isMeta === true) {
      // Rust lets one meta line through: the report of `/context`.
      const markdown = str(obj(entry.message).content);
      if (!markdown.startsWith("## Context Usage")) continue;
      endRun();
      add(`${offset}:0`, { kind: "text", markdown }, stamp);
      setLocal(items.length - 1);
    } else if (entry?.type === "user") {
      if (isHuman(entry.origin)) addUser(offset, stamp, obj(entry.message).content);
    } else if (entry?.type === "assistant") {
      addAssistant(offset, stamp, entry);
    } else if (entry?.type === "attachment") {
      const queued = obj(entry.attachment);
      if (queued.type === "hook_system_message") {
        if (queued.hookEvent === "SessionStart") continue;
        const text = `${str(queued.hookEvent)} hook: ${str(queued.content)}`;
        const form = text.replace(/\d+/g, "#");
        if (str(queued.content).trim() !== "" && !hooks.has(form)) addInfo(offset, text);
        hooks.add(form);
        continue;
      }
      if (queued.type === "file") {
        // An image that the last user message mentions with `@`.
        const block = obj(list(obj(entry.message).content)[0]);
        const image = imageOf(block, offset, fileName(str(queued.filename)) || "Image");
        const last = [...items].reverse().find((item) => !item.local); // a note can be between
        if (!image) continue;
        if (last?.kind === "user" && run.length === 0) {
          last.images = [...last.images, image];
          last.sig += `|${offset}`;
        } else run.push(image);
        continue;
      }
      const typed = queued.commandMode === "prompt" && queued.isMeta !== true;
      if (typed && isHuman(queued.origin) && isHuman(entry.origin)) addUser(offset, stamp, queued.prompt);
    } else if (entry?.type === "system" && entry.subtype === "local_command") {
      endRun();
      const from = items.length;
      addUser(offset, stamp, entry.content);
      setLocal(from);
    } else if (entry?.type === "system" && (entry.subtype === "informational" || entry.subtype === "scheduled_task_fire")) {
      addInfo(offset, str(entry.content));
    } else if (entry?.type === "system") {
      addOther(`${offset}:0`, { kind: "note", note: "compacted" });
    } else {
      addOther(`${offset}:0`, { kind: "unknown" });
    }
  }
  endRun();
  return items;
}
