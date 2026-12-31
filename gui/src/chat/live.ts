// Chat view: the live line above the message box. Pure: no DOM, no Tauri, and the caller gives the
// clock. Each state comes from an event: a herdr status, a transcript line or a `claude_ready` answer.
// The spec is `docs/working-line-spec.md`.

import type { AgentStatus } from "../agents";
import { isObj, list, obj, str, type ChatItem, type ToolCall, type TranscriptLine } from "./transcript";
import { lastTurn } from "./turn";

export const QUIET_MS = 3 * 60_000;
/** The longest command that the masks read, and the longest step that shows. */
const READ_CHARS = 2000;
const STEP_CHARS = 200;

export interface LiveState {
  /** reading: the turn ended, and the read of its last lines runs. It keeps the place of the line. */
  kind: "tool" | "working" | "quiet" | "background" | "waits" | "finished" | "lost" | "reading";
  label: string;
  text: string;
  /** The time of the turn at the right end, or "". */
  total: string;
  /** Changes with the step, not with its time. */
  step: string;
}

export interface LiveInput {
  connected: boolean;
  footer: "normal" | "blocked" | "suspended" | "ended";
  status: AgentStatus;
  items: readonly ChatItem[];
  lines: readonly TranscriptLine[];
  /** `lines` has the end of the file. Old lines must not name a step or a time. */
  current: boolean;
  /** `lines` is not current only because a read runs. */
  reading: boolean;
  /** The line on the screen. */
  previous: LiveState | null;
  /** `claude_ready` says that a `working` Claude shows its prompt. */
  ready: boolean;
  /** And it says that a background agent is the reason. */
  background: boolean;
  /** A recent answer of `claude_ready` says that a turn runs. Only then silence is quiet. */
  busy: boolean;
  /** When Chat saw the status change to `working`, or `null`. */
  workingSince: number | null;
  now: number;
}

/** A command can carry a secret in many forms. Each rule replaces only the value.
 * A rule that reads a name starts only at the start of a word, so a long word cannot make it slow. */
const NAME =
  "(?=[\\w-]*?(?:token|secret|passw(?:or)?d|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|signature" +
  // Short words count only as a part of their own: not `monkey`, `passed` or `author`.
  "|(?<![a-z])(?:pass|key|auth|pat)(?![a-z])))";
/** A value: in escaped quotes, in quotes (also not closed), or one word. */
const QUOTED = `\\\\"(?:[^\\\\"]|\\\\[^"])*(?:\\\\")?|"(?:[^"\\\\]|\\\\[\\s\\S])*"?|'[^']*'?`;
const PASSWORD = `([^\\s'"]+|'[^']*'|"[^"]*")`;
const SECRETS: [RegExp, string][] = [
  // A header: all up to the end of its quote or line.
  [/\b((?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-auth-token|private-token)(\s*:\s*)[^'"\n]+/gi, "$1$2***"],
  [/\b(bearer|basic)(\s+)[\w.~+/=-]{6,}/gi, "$1$2***"],
  // `scheme://user:password@host` and `scheme://token@host`.
  [/(:\/\/)[^/\s'"]+@/g, "$1***@"],
  // `KEY=value`, `"key": "value"` and `?key=value`.
  [new RegExp(`((?<![\\w-])${NAME}[\\w-]+(?:\\\\?["'])?\\s*[=:]\\s*)(?:${QUOTED}|[^\\s'"&;|]+)`, "gi"), "$1***"],
  // `--token value`.
  [new RegExp(`((?<![\\w-])(?=--?[a-z])${NAME}[\\w-]+\\s+)(?:${QUOTED}|[^\\s'"-][^\\s'"]*)`, "gi"), "$1***"],
  // `-u user:password`, also with other letters such as `-su`.
  [/((?<!\S)(?:-[A-Za-z]{0,6}u\s*|--user[=\s]+)["']?[^\s:'"]+:)[^\s'"]+/g, "$1***"],
  [new RegExp(`(\\b(?:mysql|mysqldump|mariadb)\\b[^|;&\\n]*?\\s-p)${PASSWORD}`, "g"), "$1***"],
  [new RegExp(`(\\b(?:sshpass|docker\\s+login|podman\\s+login|mongosh|mongo|mongodump|mongorestore)\\b[^|;&\\n]*?\\s-p\\s*)${PASSWORD}`, "g"), "$1***"],
  // Keys with a known start.
  [/\b(?:sk-|sk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|xox[abprs]-|npm_|AKIA|ASIA|AIza|ya29\.|eyJ)[\w.-]{8,}/g, "***"],
  // A long word with small letters, capital letters and digits.
  [/(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{32,}/g, "***"],
];

export function maskSecrets(text: string): string {
  // The shell joins a line that ends with `\`, so the rules must see one line.
  return SECRETS.reduce((out, [rule, mask]) => out.replace(rule, mask), text.replace(/\\\r?\n/g, ""));
}

/** `4:05`, and `1:02:03` from one hour. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number): string => String(n).padStart(2, "0");
  const min = Math.floor(s / 60);
  return min < 60 ? `${min}:${two(s % 60)}` : `${Math.floor(min / 60)}:${two(min % 60)}:${two(s % 60)}`;
}

/** What a tool call does, in one line without secrets. */
export function stepText({ name, input: raw }: ToolCall): string {
  const input = obj(raw);
  const cut = (value: unknown): string => maskSecrets(str(value).slice(0, READ_CHARS)).replace(/\s+/g, " ").trim().slice(0, STEP_CHARS);
  const file = cut(str(input.file_path || input.notebook_path).split(/[\\/]/).pop());
  const say = (verb: string, what: string): string => (what === "" ? `Using ${cut(name)}` : `${verb} ${what}`);
  switch (name) {
    case "Bash":
      return say("Running", cut(input.command));
    case "Read":
      return say("Reading", file);
    case "Edit":
    case "NotebookEdit":
      return say("Editing", file);
    case "Write":
      return say("Writing", file);
    case "Grep":
    case "Glob":
      return say("Searching", cut(input.pattern));
    case "Agent":
    case "Task":
      return say("Running agent:", cut(input.description));
  }
  return `Using ${cut(name.replace(/^mcp__(.+?)__/, "$1: "))}`;
}

/** The masks run once for each call: the input object of a line stays. */
const steps = new WeakMap<object, string>();
function stepOf(call: ToolCall): string {
  const key = isObj(call.input) ? call.input : null;
  const known = key && steps.get(key);
  if (known !== null && known !== undefined) return known;
  const text = stepText(call);
  if (key) steps.set(key, text);
  return text;
}

/** A background task or another session woke Claude after the message of the user. */
function isWoken(lines: readonly TranscriptLine[], after: number): boolean {
  return lines.some(({ offset, entry }) => {
    if (offset <= after) return false;
    const queued = obj(entry?.attachment);
    return [obj(entry?.origin).kind, obj(queued.origin).kind, queued.commandMode].includes("task-notification");
  });
}

const stampOf = (line: TranscriptLine): number => Date.parse(str(line.entry?.timestamp));

/** The time of the newest line that has one. */
function newestTime(lines: readonly TranscriptLine[], isWanted: (line: TranscriptLine) => boolean = () => true): number | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const ms = stampOf(lines[i]);
    if (Number.isFinite(ms) && isWanted(lines[i])) return ms;
  }
  return null;
}

/** The newest line is a thought of Claude, so it did nothing else after it. */
function isThinking(lines: readonly TranscriptLine[]): boolean {
  const entry = lines[lines.length - 1]?.entry;
  if (entry?.type !== "assistant") return false;
  const blocks = list(obj(entry.message).content);
  const type = obj(blocks[blocks.length - 1]).type;
  return type === "thinking" || type === "redacted_thinking";
}

const state = (kind: LiveState["kind"], label: string, text = "", total = "", step = ""): LiveState => ({ kind, label, text, total, step });

const isReply = (line: TranscriptLine): boolean => line.entry?.type === "assistant";

/** The last reply is an error of the API, such as a usage limit. */
export function endsInApiError(lines: readonly TranscriptLine[]): boolean {
  return [...lines].reverse().find(isReply)?.entry?.isApiErrorMessage === true;
}

/**
 * As `endsInApiError`, for the queue. A command or a compaction after the error ends it: they give no reply.
 */
export function failedLast(lines: readonly TranscriptLine[]): boolean {
  const after = lines.slice(lines.map(isReply).lastIndexOf(true) + 1);
  return endsInApiError(lines) && !after.some(({ entry }) => {
    const content = entry?.type === "system" ? entry.content : obj(entry?.message).content;
    return entry?.subtype === "compact_boundary" || (typeof content === "string" && content.startsWith("<command-"));
  });
}

/** `null`: no line. Chat shows nothing that it does not know. */
export function liveState(input: LiveInput): LiveState | null {
  const { footer, status, items, lines, current, now } = input;
  if (!input.connected) return state("lost", "Status not known", "The connection to herdr is lost");
  if (footer === "blocked") return state("waits", "Waits for your answer");
  if (footer !== "normal") return null;
  const { start, turn } = lastTurn(items);
  // After a wake, the time since the message of the user is not the time of the work.
  const startedAt = start < 0 || isWoken(lines, Number.parseInt(items[start].key, 10)) ? NaN : Date.parse(items[start].time);
  if (status === "working") {
    // At its prompt, but without an agent: Claude was just stopped.
    if (input.ready && !input.background) return null;
    const total = current && Number.isFinite(startedAt) ? clock(now - startedAt) : "";
    if (input.background) return state("background", "Working", "Background agent running", total);
    if (!current) return state("working", "Working");
    for (let i = turn.length - 1; i >= 0; i--) {
      const item = turn[i];
      if (item.kind !== "tool" || item.state !== "running") continue;
      const text = stepOf(item.call);
      const since = Date.parse(item.time);
      return state("tool", "Working", Number.isFinite(since) ? `${text} · ${clock(now - since)}` : text, total, item.key);
    }
    const last = Math.max(newestTime(lines) ?? 0, input.workingSince ?? 0);
    if (input.busy && last > 0 && now - last >= QUIET_MS) {
      return state("quiet", "Still working", `No output for ${Math.floor((now - last) / 60_000)} min`, total);
    }
    return state("working", "Working", isThinking(lines) ? "Thinking" : "", total, isThinking(lines) ? "thinking" : "");
  }
  if (status !== "idle" && status !== "done") return null;
  if (!current) {
    // No jump and no second "Finished" during a read. "Working" must not stay: Claude stopped.
    const { previous } = input;
    if (!input.reading || !previous) return null;
    return previous.kind === "finished" ? previous : state("reading", "");
  }
  // Finished: Claude replied to the last message, and nobody stopped it.
  const last = turn[turn.length - 1];
  if (!last || (last.kind === "note" && last.note === "stopped") || (last.kind === "tool" && last.state === "none" && last.output === "")) return null;
  if (endsInApiError(lines)) return null;
  const end = newestTime(lines, isReply);
  const worked = end !== null && Number.isFinite(startedAt) && end >= startedAt ? `Worked for ${clock(end - startedAt)}` : "";
  return state("finished", "Finished", worked);
}
