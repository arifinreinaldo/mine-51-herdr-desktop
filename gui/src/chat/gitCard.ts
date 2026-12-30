// Chat view: the card for a commit and a push that Claude runs. Pure: no DOM, no Tauri.
// It reads only the command and its result in the transcript. The result comes at the end of the whole
// command, so `git commit && git push` is one step until then. A state needs a proof in the result:
// `git push | tail` ends with 0 also after a refused push. Without a proof, the card says so.
// The spec is `docs/progress-card-spec.md`.

import { clock, maskSecrets } from "./live";
import { splitShell, type Segment } from "./shellSplit";
import type { ChatItem } from "./transcript";
import { lastTurn, waitingCalls } from "./turn";

export interface GitStep {
  label: string;
  state: "todo" | "run" | "wait" | "ok" | "bad" | "unknown";
}

export interface GitCard {
  /** The row of the last command. */
  key: string;
  /** neutral: it ended without a change, or nobody knows how. */
  kind: "run" | "wait" | "ok" | "bad" | "neutral";
  title: string;
  detail: string;
  /** Empty when the card has one line. */
  steps: GitStep[];
  /** The lines of git that tell why, without secrets. */
  error: string;
  time: string;
}

export interface GitInput {
  items: readonly ChatItem[];
  connected: boolean;
  now: number;
  /** The failed card that the user saw. It stays after the next message. */
  kept: string | null;
  /** The failed card that the user closed. */
  closed: string | null;
}

type Tool = Extract<ChatItem, { kind: "tool" }>;
type Verb = "commit" | "push";
/** nothing: there was nothing to commit. todo: it did not start. */
type Result = "ok" | "bad" | "nothing" | "todo" | "unknown";

interface GitOp {
  verb: Verb;
  /** Its place in the segments. */
  at: number;
  /** Its output does not show in the result. */
  silent: boolean;
}

const VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const NOT_REAL: Record<Verb, RegExp> = {
  commit: /^(?:--dry-run|--help|-h)$/,
  push: /^(?:--dry-run|--help|-h|-n|--delete|-d)$/,
};

function opOf({ words, next, nested }: Segment, at: number): GitOp | null {
  if (nested) return null;
  let i = 0;
  while (/^\w+=/.test(words[i] ?? "")) i++;
  if (words[i++] !== "git") return null;
  while (words[i]?.startsWith("-")) i += VALUE_OPTIONS.has(words[i]) ? 2 : 1;
  const verb = words[i];
  if (verb !== "commit" && verb !== "push") return null;
  const rest = words.slice(i + 1);
  if (rest.some((word) => NOT_REAL[verb].test(word))) return null;
  // `-qm`, but not the message in `-mquick`.
  const silent = next === "|" || rest.some((word) => /^(?:--quiet|-[^-mFCct]*q.*|[12&]?>.*)$/.test(word) && !/^2>&1$/.test(word));
  return { verb, at, silent };
}

interface Command {
  segments: Segment[];
  ops: GitOp[];
}

function commandOf(item: ChatItem): Command | null {
  if (item.kind !== "tool" || !item.command || !/\bgit\b/.test(item.input) || !/\b(?:commit|push)\b/.test(item.input)) return null;
  const segments = splitShell(item.input);
  const ops = segments?.flatMap((segment, at) => opOf(segment, at) ?? []) ?? [];
  return segments && ops.length > 0 ? { segments, ops } : null;
}

/** Only `&&` and pipes from here to there, so the end needs the start. */
function chained(segments: Segment[], from: number, to: number): boolean {
  return segments[from].next !== "|" && segments.slice(from, to).every(({ next }) => next === "&&" || next === "|");
}

/** Exit code 0 of the whole command proves this part. */
function provenByExit(segments: Segment[], at: number): boolean {
  let start = at;
  while (start > 0 && ![";", "&"].includes(segments[start - 1].next)) start--;
  if (segments.slice(start, at).some(({ next }) => next === "||")) return false;
  const end = segments.length - 1;
  return segments[end].next === "" && (at === end || chained(segments, at, end));
}

const COMMITTED = /^\[(.+?)(?: \(root-commit\))? [0-9a-f]{7,40}\] /;
const FILES = /^\s*(\d+) files? changed/;
const NOTHING = /^(?:nothing to commit|nothing added to commit|no changes added to commit)/;
const PUSHED = /^\s*(?:\+?\s*[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}|\*\s+\[new (?:branch|tag)\])\s+\S+ -> (\S+)/;
/** The hints too: `tail` can leave only them. */
const REJECTED = /^\s*! \[(?:remote )?rejected\]|^error: failed to push|^error: src refspec|^hint: (?:Updates were rejected|.*before pushing again|.*'Note about fast-forwards')/;
const FATAL = /^fatal: /;
const REASON = /^\s*(?:error|fatal|remote|hint|husky)\b.*[: ]|^\s*! \[/i;
const CUT = /\(Cut here\. See it in Terminal\.\)\s*$|<persisted-output>/;
const NO_RESULT = /^Command running in background|^(?:Exit code \d+\s+)?Command timed out/im;

interface Outcome {
  commit: Result | null;
  push: Result | null;
  branch: string;
  commits: number;
  files: number | null;
  /** The remote had all of it before. */
  upToDate: boolean;
}

const linesOf = (output: string): string[] => output.replace(/\x1b\[[\d;]*[A-Za-z]/g, "").split(/\r?\n|\r/);

function outcomeOf(item: Tool, { segments, ops }: Command): Outcome {
  const lines = linesOf(item.output);
  const commits = ops.filter((op) => op.verb === "commit");
  const pushes = ops.filter((op) => op.verb === "push");
  const out: Outcome = { commit: null, push: null, branch: "", commits: 0, files: null, upToDate: false };
  const finished = item.state === "ok" || item.state === "failed";
  const failed = item.state === "failed" && !NO_RESULT.test(item.output);
  /** Nothing of it ran: a hook or a rule of Claude Code said no. */
  const blocked = failed && item.exitCode === null;
  const complete = !CUT.test(item.output);
  const last = segments.length - 1;

  let pushed = "";
  let rejected = false;
  let fatal = false;
  let fetching = false;
  lines.forEach((line, i) => {
    if (/^(?:From|To) /.test(line)) fetching = line.startsWith("From ");
    const commit = COMMITTED.exec(line);
    if (commit && commits.length > 0) {
      out.commits++;
      out.branch = commit[1].startsWith("detached HEAD") ? "" : commit[1];
      const stat = lines.slice(i + 1, i + 5).find((next) => FILES.test(next));
      out.files = stat ? Number(FILES.exec(stat)?.[1]) : null;
    }
    const push = PUSHED.exec(line);
    if (push && !fetching && !push[1].startsWith("origin/")) pushed = push[1];
    out.upToDate ||= line.startsWith("Everything up-to-date");
    rejected ||= REJECTED.test(line);
    fatal ||= FATAL.test(line);
  });

  /** The result of a command that has no line of its own in the output. */
  const quiet = (list: GitOp[]): Result => {
    const { at } = list[list.length - 1];
    if (item.state === "ok" && list.every((op) => provenByExit(segments, op.at))) return "ok";
    if (blocked) return "bad";
    if (failed && complete && list.every((op) => !op.silent)) return "bad";
    // The last command of a chain did not end well, or did not start.
    if (failed && at === last && list.length === 1 && provenByExit(segments, at)) return "bad";
    return "unknown";
  };

  let ran = false;
  if (pushes.length > 0) {
    ran = pushed !== "" || out.upToDate || rejected;
    if (rejected) out.push = "bad";
    else if (pushed !== "" || out.upToDate) out.push = pushes.length === 1 || provenByExit(segments, pushes[0].at) ? "ok" : "unknown";
    else if (finished && fatal && failed) out.push = "bad";
    else out.push = quiet(pushes);
    if (out.push === "ok" && pushed !== "") out.branch = pushed;
  }
  if (commits.length > 0) {
    const needed = pushes.length > 0 && commits.every((op) => op.at < pushes[0].at && chained(segments, op.at, pushes[0].at));
    if (out.commits >= commits.length || (needed && ran)) out.commit = "ok";
    else if (lines.some((line) => NOTHING.test(line))) out.commit = "nothing";
    else out.commit = quiet(commits);
    // The push did not start.
    if (needed && !ran && (out.commit === "bad" || out.commit === "nothing")) out.push = "todo";
  }
  return out;
}

const ERROR_LINES = 6;
const ERROR_CHARS = 600;

/** The lines that tell why, or the end of the output. */
function errorOf(output: string): string {
  const lines = linesOf(output.slice(-20_000)).filter((line, i) => line.trim() !== "" && !(i === 0 && /^Exit code \d+$/.test(line.trim())));
  const reasons = lines.filter((line) => REASON.test(line));
  const shown = reasons.length > 0 ? reasons.slice(0, ERROR_LINES) : lines.slice(-ERROR_LINES);
  return maskSecrets(shown.join("\n")).slice(0, ERROR_CHARS);
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;
const STEP: Record<Result, GitStep["state"]> = { ok: "ok", bad: "bad", nothing: "ok", todo: "todo", unknown: "unknown" };
const SAFE = "Your commit is safe on this computer.";

/** What the user sees of a commit that is done. */
function committed({ branch, files, commits }: Outcome): string {
  const what = commits > 1 ? `Made ${count(commits, "commit")}` : files === null ? "Committed" : `Committed ${count(files, "file")}`;
  return branch === "" ? what : `${what} on ${branch}`;
}

const NAMES: Record<string, { running: string; name: string; step: string }> = {
  commit: { running: "Committing", name: "commit", step: "Commit" },
  push: { running: "Pushing", name: "push", step: "Push" },
  both: { running: "Committing and pushing", name: "commit and push", step: "Commit and push" },
};
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** `null`: no card. */
export function gitCard({ items, connected, now, kept, closed }: GitInput): GitCard | null {
  const { start } = lastTurn(items);
  let command: Command | null = null;
  let at = items.length - 1;
  for (; at >= 0; at--) {
    // Before the last message of the user, only a failed card can stay.
    if (at < start && kept === null) return null;
    if (items[at].local) continue;
    command = commandOf(items[at]);
    if (command) break;
  }
  const item = items[at];
  if (!command || item?.kind !== "tool" || item.key === closed) return null;
  if (at < start && item.key !== kept) return null;

  const has = (verb: Verb): boolean => command.ops.some((op) => op.verb === verb);
  const names = NAMES[has("commit") ? (has("push") ? "both" : "commit") : "push"];
  const out = outcomeOf(item, command);

  // A push goes with the commits just before it in the same turn.
  let before = null as Outcome | null;
  let seconds = item.seconds;
  if (!has("commit")) {
    for (let i = at - 1; i > start; i--) {
      const other = items[i];
      const earlier = commandOf(other);
      if (!earlier || other.kind !== "tool") continue;
      const result = outcomeOf(other, earlier);
      if (result.push !== null || result.commit !== "ok") break;
      if (seconds !== null && other.seconds !== null) seconds += other.seconds;
      before = before ? { ...before, commits: before.commits + Math.max(1, result.commits) } : { ...result, commits: Math.max(1, result.commits) };
    }
  }
  const first: GitStep[] = before ? [{ label: "Commit", state: "ok" }] : [];
  const isSafe = before !== null || out.commit === "ok";
  const card = (kind: GitCard["kind"], title: string, over: Partial<GitCard> = {}): GitCard => ({
    key: item.key,
    kind,
    title,
    detail: "",
    steps: [],
    error: "",
    time: "",
    ...over,
  });
  const about = maskSecrets(item.description).slice(0, 200);
  const step = (state: GitStep["state"]): GitStep[] => [...first, { label: names.step, state }];

  const { state } = item;
  if (state === "running") {
    if (!connected) return card("neutral", "Status not known", { detail: "The connection to herdr is lost", steps: step("unknown") });
    const since = Date.parse(item.time);
    return card("run", names.running, { detail: about, steps: step("run"), time: Number.isFinite(since) ? clock(now - since) : "" });
  }
  if (state === "waiting") {
    // One of these waits, and nobody knows which one.
    if (waitingCalls(items).length > 1) return null;
    return card("wait", `${upper(names.name)} waits for your OK`, { detail: about, steps: step("wait") });
  }
  if (state === "refused") return card("neutral", `You refused the ${names.name}`, { detail: before ? SAFE : "" });

  const time = seconds === null ? "" : clock(seconds * 1000);
  const steps = [
    ...first,
    ...(out.commit ? [{ label: "Commit", state: STEP[out.commit] }] : []),
    ...(out.push ? [{ label: "Push", state: STEP[out.push] }] : []),
  ];
  if (out.commit === "bad" || out.push === "bad") {
    const title = out.commit === "bad" ? "Commit failed" : isSafe ? `Push failed. ${SAFE}` : "Push failed";
    const detail = out.commit === "unknown" ? "Not known if the commit is done" : "";
    return card("bad", title, { detail, steps, error: errorOf(item.output) });
  }
  if (out.commit === "nothing" && out.push !== "ok") return card("neutral", "Nothing to commit", { time });
  if (out.push === "ok") {
    const title = out.upToDate ? "Nothing new to push" : out.branch === "" ? "Pushed" : `Pushed to ${out.branch}`;
    const made = before ?? (out.commit === "ok" ? out : null);
    return card("ok", title, { detail: made && (made.files !== null || made.commits > 1) ? committed({ ...made, branch: "" }) : "", time });
  }
  if (out.commit === "ok" && out.push === null) return card("ok", committed(out), { detail: "Not pushed", time });
  const started = state === "none" && item.output !== "";
  const open = out.commit === "ok" ? "push" : names.name;
  return card("neutral", started ? `${upper(open)} started in the background` : `Result of the ${open} not known`, {
    detail: isSafe ? `${SAFE} Check the terminal.` : "Check the terminal",
  });
}
