import { describe, expect, it } from "vitest";
import { clock, failedLast, liveState, maskSecrets, QUIET_MS, stepText, type LiveInput, type LiveState } from "../../../src/chat/live";
import { parseTranscript, type TranscriptLine } from "../../../src/chat/transcript";

const START = Date.UTC(2026, 0, 1, 10, 0, 0);
const at = (s: number): string => new Date(START + s * 1000).toISOString();
let offset = 0;
const line = (type: string, s: number, content: unknown): TranscriptLine => ({
  offset: (offset += 10),
  entry: { type, timestamp: at(s), message: { role: type, content } },
});
const asked = line("user", 0, "run the tests");
const said = (s: number): TranscriptLine => line("assistant", s, [{ type: "text", text: "I'll run them." }]);
const call = (s: number, id = "t1", name = "Bash", input: object = { command: "npx vitest run" }): TranscriptLine =>
  line("assistant", s, [{ type: "tool_use", id, name, input }]);
const done = (s: number, id = "t1"): TranscriptLine => line("user", s, [{ type: "tool_result", tool_use_id: id, content: "ok" }]);
const thought = (s: number): TranscriptLine => line("assistant", s, [{ type: "thinking", thinking: "" }]);

/** `seconds`: the time of now after the message of the user. */
function live(lines: TranscriptLine[], seconds: number, over: Partial<LiveInput> = {}): LiveState | null {
  const status = over.status ?? "working";
  return liveState({
    connected: true,
    footer: "normal",
    status,
    items: parseTranscript(lines, status === "working" || status === "blocked", status === "blocked"),
    lines,
    current: true,
    reading: false,
    previous: null,
    busy: true,
    ready: false,
    background: false,
    workingSince: null,
    now: START + seconds * 1000,
    ...over,
  });
}
const shown = (state: LiveState | null): string | null => state && [state.label, state.text, state.total].join("|");

describe("liveState", () => {
  it("names the open call, its time and the time of the turn", () => {
    expect(shown(live([asked, call(91)], 221))).toBe("Working|Running npx vitest run · 2:10|3:41");
  });

  it("is not quiet with a call that is open for 10 minutes", () => {
    expect(live([asked, call(1)], 601)).toMatchObject({ kind: "tool", text: "Running npx vitest run · 10:00" });
  });

  it("names the newest open call", () => {
    const read = call(2, "t2", "Read", { file_path: "/a/src/chatView.ts" });
    expect(live([asked, call(1), read], 3)?.text).toBe("Reading chatView.ts · 0:01");
    expect(live([asked, call(1), read, done(3, "t2")], 3)?.text).toBe("Running npx vitest run · 0:02");
  });

  it("says Thinking only when the newest line is a thought", () => {
    expect(shown(live([asked, thought(5)], 9))).toBe("Working|Thinking|0:09");
    expect(shown(live([asked, thought(5), said(6)], 9))).toBe("Working||0:09");
    expect(shown(live([asked], 9))).toBe("Working||0:09");
  });

  it("is quiet after 3 minutes without a new line, and not before", () => {
    const lines = [asked, call(1), done(2)];
    const quiet = QUIET_MS / 1000 + 2;
    expect(live(lines, quiet - 1)?.kind).toBe("working");
    expect(shown(live(lines, quiet))).toBe("Still working|No output for 3 min|3:02");
    expect(live(lines, quiet + 60)?.text).toBe("No output for 4 min");
  });

  it("counts the quiet time from the start of work when the last line is older", () => {
    expect(live([asked, said(1)], 9000, { workingSince: START + 9_000_000 })?.kind).toBe("working");
  });

  it("shows the background agent without a number, also when it is silent", () => {
    const state = live([asked, said(1)], 600, { ready: true, background: true });
    expect(shown(state)).toBe("Working|Background agent running|10:00");
  });

  it("shows nothing when Claude is at its prompt without an agent", () => {
    expect(live([asked, said(1)], 2, { ready: true })).toBeNull();
  });

  it("names no step and no time from old lines", () => {
    expect(shown(live([asked, call(1)], 900, { current: false }))).toBe("Working||");
    expect(live([asked, said(1)], 900, { status: "done", current: false })).toBeNull();
  });

  it("waits for the user, with no time", () => {
    expect(shown(live([asked, call(1)], 9, { status: "blocked", footer: "blocked" }))).toBe("Waits for your answer||");
  });

  it("is finished with the time of the work, and it stays", () => {
    const lines = [asked, call(1), done(2), said(245)];
    for (const status of ["done", "idle"] as const) {
      expect(shown(live(lines, 9000, { status }))).toBe("Finished|Worked for 4:05|");
    }
  });

  it("is not finished without a reply, after a stop or with a cut call", () => {
    const stopped = line("user", 3, "[Request interrupted by user]");
    for (const lines of [[], [asked], [asked, said(1), stopped], [asked, call(1)]]) {
      expect(live(lines, 9, { status: "idle" })).toBeNull();
    }
  });

  it("does not stay on Working without herdr or without Claude", () => {
    expect(shown(live([asked, call(1)], 9, { connected: false }))).toBe("Status not known|The connection to herdr is lost|");
    for (const footer of ["suspended", "ended"] as const) expect(live([asked, call(1)], 9, { footer })).toBeNull();
    expect(live([asked], 9, { status: "unknown" })).toBeNull();
  });
});

describe("maskSecrets", () => {
  it.each([
    'curl -H "Authorization: Bearer abc123def456" https://x.test',
    "curl -H 'Authorization: token abc123def456' x",
    "curl -H 'Cookie: sid=abc123def456' x",
    "curl -u admin:abc123def456 x",
    "curl --user=admin:abc123def456 x",
    "git push https://me:abc123def456@host.test/r.git",
    "git clone https://abc123def456@host.test/r.git",
    "API_KEY=abc123def456 npm run x",
    "export GH_TOKEN='abc123def456'",
    "PGPASSWORD=abc123def456 psql",
    "curl 'https://x.test?access_token=abc123def456&a=1'",
    `curl -d '{"password": "abc123def456"}' x`,
    "tool --token abc123def456",
    "tool --api-key=abc123def456",
    "tool --client-secret 'abc123def456'",
    "mysql -u root -pabc123def456 db",
    "sshpass -p abc123def456 ssh h",
    "docker login -u me -p abc123def456",
    "echo ghp_abc123def456ghi789",
    "echo eyJabc123def456.eyJ.sig",
    "echo aB3dE6gH9jK2mN5pQ8sT1vW4yZ7abc123def456",
  ])("hides the value in %s", (command) => {
    const masked = maskSecrets(command);
    expect(masked).toContain("***");
    expect(masked).not.toContain("abc123def456");
  });

  it.each(["npx vitest run tests/unit/chat", "git log --oneline 6e46b95d", "mkdir -p src/chat", "cat src/tokenizer.ts"])(
    "keeps %s",
    (command) => expect(maskSecrets(command)).toBe(command),
  );

  it("masks a step, and makes it one short line", () => {
    expect(stepText({ name: "Bash", input: { command: "TOKEN=abc123\n  npm test" } })).toBe("Running TOKEN=*** npm test");
    expect(stepText({ name: "Bash", input: { command: "x".repeat(5000) } }).length).toBeLessThan(220);
    expect(stepText({ name: "mcp__db__query", input: 5 })).toBe("Using db: query");
    expect(stepText({ name: "Edit", input: { file_path: "C:\\a\\b.ts" } })).toBe("Editing b.ts");
  });
});

it("formats a time", () => {
  expect([clock(-5), clock(65_000), clock(3_723_000)]).toEqual(["0:00", "1:05", "1:02:03"]);
});

describe("review findings", () => {
  it.each(["token", "-token", "--token ", "_key", "a-", ":", '"', "'", " ", "\\\"", "key=", "-u ", "mysql ", "://", "authorization "])(
    "masks 2,000 characters of %j fast",
    (part) => {
      const text = part.repeat(2000).slice(0, 2000);
      const start = performance.now();
      maskSecrets(text);
      expect(performance.now() - start).toBeLessThan(50);
    },
  );

  it("masks a step once for each call", () => {
    let reads = 0;
    const input = { get command() { reads++; return "npm test"; } };
    const lines = [asked, call(1, "t1", "Bash", input)];
    live(lines, 2);
    const first = reads;
    expect(live(lines, 3)?.text).toBe("Running npm test · 0:02");
    // `parseTranscript` reads it once more, and the step does not.
    const parsed = reads - first;
    parseTranscript(lines, true);
    expect(parsed).toBe(reads - first - parsed);
  });

  it.each([
    "DB_PASS=abc123def456 run",
    "tool --pass abc123def456",
    "KEY=abc123def456",
    "AUTH=abc123def456 npm test",
    'curl -d "{\\"password\\": \\"abc123def456\\"}" x',
    "tool --token \\\n abc123def456",
    "mysql -u root \\\n -pabc123def456",
    'PASSWORD="a\\"abc123def456" run',
    "curl -su admin:abc123def456 x",
    "mongosh -u me -p abc123def456",
  ])("also hides the value in %j", (command) => {
    expect(maskSecrets(command)).not.toContain("abc123def456");
  });

  it.each(["npm run keyboard", "author=Kim", "echo passed: 3", "monkey=1", "git log --author x", "mkdir -p dir", "git commit --author=Kim"])(
    "keeps the normal words of %s",
    (command) => expect(maskSecrets(command)).toBe(command),
  );

  it("is quiet only after a busy answer", () => {
    const lines = [asked, said(1)];
    expect(live(lines, 600, { busy: false })?.kind).toBe("working");
    expect(live(lines, 600)?.kind).toBe("quiet");
  });

  it("keeps the place of the line during a read, without a claim", () => {
    const working = live([asked, call(1)], 2)!;
    const read = { status: "done", current: false, reading: true } as const;
    expect(live([asked], 9, { ...read, previous: working })).toMatchObject({ kind: "reading", label: "", text: "", total: "" });
    const finished = live([asked, said(1)], 9, { status: "done" })!;
    expect(live([asked, said(1)], 9, { ...read, previous: finished })).toBe(finished);
    expect(live([asked], 9, { ...read, previous: null })).toBeNull();
    expect(live([asked], 9, { ...read, previous: working, connected: false })?.kind).toBe("lost");
  });

  it("is not finished after an API error", () => {
    const error = said(2);
    error.entry!.isApiErrorMessage = true;
    expect(live([asked, error], 9, { status: "done" })).toBeNull();
  });

  it("names no time after a background task woke Claude", () => {
    const woke = line("user", 30_000, "<task-notification>done</task-notification>");
    woke.entry!.origin = { kind: "task-notification" };
    const lines = [asked, said(5), woke, said(30_010)];
    expect(shown(live(lines, 30_020, { status: "done" }))).toBe("Finished||");
    expect(live(lines, 30_020)?.total).toBe("");
  });
});

describe("failedLast", () => {
  const line = (entry: Record<string, unknown>): TranscriptLine => ({ offset: 0, entry });
  const error = line({ type: "assistant", isApiErrorMessage: true, message: { content: [] } });
  const command = "<command-name>/compact</command-name>";

  it("is over after a command or a compaction", () => {
    expect(failedLast([error, line({ type: "user", message: { content: "again" } })])).toBe(true);
    for (const entry of [
      { type: "system", subtype: "compact_boundary" },
      { type: "system", subtype: "local_command", content: command },
      { type: "user", message: { content: command } },
    ]) expect(failedLast([error, line(entry)])).toBe(false);
    expect(failedLast([line({ type: "system", subtype: "compact_boundary" }), error])).toBe(true);
  });
});
