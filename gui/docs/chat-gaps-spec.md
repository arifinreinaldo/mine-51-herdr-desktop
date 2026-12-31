# Spec: close five Terminal/Chat gaps in Cowbell

All paths are relative to `/Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui`. Run all commands there.
Nothing was compiled or tested. I checked the step 2 match logic with node against the captured screen.

## Decide first
**The WebFetch buttons (step 2) will almost never show.** In local transcripts, all 98 `WebFetch` calls come from subagents and 0 from the main agent. The probe's `WebFetch` call is also only in `subagents/agent-*.jsonl`. The main transcript holds only an `Agent` call, so Chat still says "can't see". Step 2 is safe and small, but the visible gain needs the subagent gap (#4), which is not in this scope. You can drop step 2 without touching the other steps.

## Header
- **goal**: Chat answers named sessions, dismisses a dialog, holds the queue after an API error, shows useful notices, and answers a matching WebFetch request.
- **deliverables**
  - New: `src-tauri/tests/fixtures/claude_menu/webfetch_named.txt`
  - Rust: `src-tauri/src/{claude_menu,agent_suspend,transcript}.rs`
  - TS: `src/chat/{answer,live,queue,transcript}.ts`, `src/appChat.ts`, `src/ui/chatView.ts`
  - Tests: `tests/unit/chat/{answer,appChat,chatView,queue,transcript}.test.ts`
  - Wiki: `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
  - Untouched: kanban files, `style.css`, `../src/**`, and the uncommitted `type_answer` and Planned-card work.
- **contracts**
  - `answer_claude`: `number: 0` means Escape. Real options are 1..=9 (`claude_menu.rs:37`), so 0 is free. The key name is `esc` (`herdr agent send-keys --help`, and `agent_suspend.rs:652`).
  - API error: an `assistant` line with top-level `isApiErrorMessage: true`. `slim` keeps it (`transcript.rs:463`), and `live.ts:197` already uses it.
  - Hook message: `type:"attachment"`, `attachment:{type:"hook_system_message", hookEvent, content: string}` (598 local lines).
  - Notices: `type:"system"`, `subtype:"informational"` (11 lines) or `"scheduled_task_fire"` (24), `content: string`, `isMeta:false`.
  - Command result: `system/local_command` whose content starts with `<local-command-stdout>` (75), or the same text in a `user` line (3).
- **edge cases**
  - A stale menu above the prompt box of a named session: that box also has the name in its top rule, but `❯` follows, so it is refused.
  - `/clear` writes an empty stdout (71 of 75). It must stay hidden, or "Cleared" breaks (`appChat.ts:250` needs exactly one item).
  - A command result in a `user` line must be `local`. Else `/model` gives a false "Finished" (`live.ts:194`).
  - One Stop hook text, with only its digits changing, is 583 of the 598 hook messages. Without a filter it shows after each turn.
  - The queue also runs without a Chat (`appChat.ts:960`), so the error check must read the file, not `chat.lines`.
- **counterintuitive**
  - The screen shows `https://example.com/`, but the input is `https://example.com` (probe transcript).
  - `.has-answer .chat-request__more { flex: 1 }` already aligns a third button. No CSS is needed.
- **rejected alternative**: build the card from the dialog text itself. It would cover every tool and subagent with less code. It lost because your rule needs a match with the transcript card, and a long request can be cut on the screen.
- **constraints**: no new dependency, op or callback. No commit. Never print transcript content.
- **smallest-change check**
  1. The guard is in `parse_menu`, so one fix serves read, answer and typed answer.
  2. One branch in `shows()`. No generic parser, because only one shape is verified.
  3. Reuses `answer_claude`, with its re-check of the dialog, and `onAnswer`.
  4. Reuses `transcript_read`, `pause` and the check in `live.ts`.
  5. Reuses the `info` note and `local`.
  6. `gui/CLAUDE.md` requires the wiki update.

## Unverified assumptions
- **U1** The task panel shape comes from herdr's rule only. No screen was captured.
- **U2** A usage limit sets `isApiErrorMessage`. The one local sample has `error:"server_error"`.
- **U3** Escape ends the turn for each dialog type. Step 3 pauses the queue because of this.
- **U4** Whether option 3, "No, and tell Claude what to do differently", takes text. It stays a plain button. At worst the user sees "can't tell… Check the terminal".
- **U5** The title of a WebFetch request from the main agent. The code accepts any title that starts with `Fetch`.
- **Not covered, no captured screen**: Read outside the folder, `mcp__*`, Skill, NotebookEdit, WebSearch and all others. They still go to the terminal.

---

## Step 1 — a named session gets its answer buttons
- **files**: the new fixture, `src-tauri/src/claude_menu.rs`
- **edit**
  1. `cp /private/tmp/claude-501/s/149992142619/scratchpad/webfetch_named.txt src-tauri/tests/fixtures/claude_menu/`
  2. In `parse_menu`, replace
```rust
    let keys = lines[end..].join(" ");
    let keys = keys.split_whitespace().collect::<Vec<_>>().join(" ");
    if options.len() < 2 || !keys.ends_with("esc to cancel") {
```
with
```rust
    let below = &lines[end..];
    let name = below.iter().position(|line| line.starts_with("───"));
    let (keys, tail) = below.split_at(name.unwrap_or(below.len()));
    let keys = keys.join(" ");
    let keys = keys.split_whitespace().collect::<Vec<_>>().join(" ");
    if options.len() < 2 || !keys.ends_with("esc to cancel") || !is_session_tail(tail) {
```
  3. Before the doc comment of `parse_menu`, add
```rust
/// Below the keys, a named session has a line with its name, and then maybe its tasks. Other text is newer
/// than the menu. The same form as `live_blocked_form_named_session` in herdr's `claude.toml`.
fn is_session_tail(lines: &[&str]) -> bool {
    let mut lines = lines.iter().map(|line| line.trim_start()).filter(|line| !line.is_empty());
    let Some(name) = lines.next() else {
        return true;
    };
    let has_name = name.starts_with("───") && name.ends_with('─') && name.contains(' ');
    let is_count = |line: &str| {
        line.starts_with(|c: char| c.is_ascii_digit()) && line.contains(" task") && line.ends_with(" open)")
    };
    has_name
        && lines.next().is_none_or(is_count)
        && lines.all(|line| line.starts_with(['◻', '◼', '✔', '…']))
}
```
  4. In `mod tests`, add
```rust
    #[test]
    fn a_named_session_has_its_name_and_tasks_below_the_keys() {
        let named = screen!("webfetch_named").trim_end();
        let menu = parse_menu(named).unwrap();
        assert_eq!(menu.options.len(), 3);
        let tasks = "  3 tasks (1 done, 1 in progress, 1 open)\n  ✔ a\n  ◼ b\n  ◻ c\n   … +2 pending";
        assert_eq!(parse_menu(&format!("{named}\n\n{tasks}\n")), Some(menu));
        for newer in ["❯", "⏺ Done", "  3 tasks (1 done, 2 open)\n⏺ Done"] {
            assert_eq!(parse_menu(&format!("{named}\n{newer}\n")), None, "{newer}");
        }
        // Without a name, it can be the top of the prompt box.
        assert_eq!(parse_menu(&named.replace(" probe-named ", "───")), None);
    }
```
- **lines**: ~40, plus the fixture
- **exec**: mechanical — exact text. Run `cargo fmt --manifest-path src-tauri/Cargo.toml` after it.
- **verify**: `cargo test --manifest-path src-tauri/Cargo.toml claude_menu` → 0 failed, and the new test is listed

## Step 2 — WebFetch buttons for the same request only
- **files**: `src/chat/answer.ts`, `tests/unit/chat/answer.test.ts`
- **edit**
  1. In `shows()`, directly before `if (name === "Write") {`, add
```ts
  if (name === "WebFetch") {
    const at = lines.findIndex((line) => /^\s*│ prompt: /.test(line));
    // The screen adds the "/" after a host. Another change of the address does not match, so the terminal answers.
    const url = str(input.url).replace(/^(https?:\/\/[^/?#]+)$/i, "$1/");
    const same = (part: string[], text: string): boolean => plain(part.join("")) === plain(text);
    return /^\s*Fetch\b/.test(dialog) && at > 0 && same(lines.slice(0, at), `url: ${url}`) && same(lines.slice(at), `prompt: ${str(input.prompt)}`);
  }
```
  2. In `describe("permission")`, add
```ts
  it("offers a fetch only for the same address and prompt", () => {
    const labels = ["Yes", "Yes, and don't ask again for example.com", "No, and tell Claude what to do differently"];
    const screen = menu("webfetch_named", labels);
    const ask = (input: object) => answerOf(items(["WebFetch", input]), screen);
    const prompt = "What is the exact text of the page's <title> element? Reply with only the title string.";
    const url = "https://example.com";
    expect(ask({ url, prompt })?.options.map((o) => [o.label, o.typed])).toEqual(labels.map((l) => [l, false]));
    for (const other of [{ url: `${url}/a`, prompt }, { url, prompt: "x" }, { prompt }, {}]) expect(ask(other)).toBeNull();
    expect(answerOf(items(["Agent", { prompt }]), screen)).toBeNull(); // a subagent asks
  });
```
- **lines**: ~20
- **exec**: mechanical — exact text; the match was checked against the real screen
- **verify**: `npx vitest run tests/unit/chat/answer.test.ts` → 0 failed

## Step 3 — Dismiss on a verified card
- **files**: `src-tauri/src/agent_suspend.rs`, `src/chat/answer.ts`, `src/ui/chatView.ts`, `src/appChat.ts`, `tests/unit/chat/{chatView,appChat}.test.ts`
- **edit**
  1. `agent_suspend.rs`, before the doc comment of `choice_keys`:
```rust
/// The number for Escape, which every menu takes ("esc to cancel"). `DISMISS` of `src/chat/answer.ts`.
const DISMISS: u8 = 0;

```
  In `choice_keys`, add `Some(DISMISS) => Some(vec!["esc".into()]),` as the first arm of `match number {`.
  In `a_choice_sends_only_a_key_of_the_menu`, add `assert_eq!(choice_keys(&menu(None, false), Some(DISMISS)).unwrap(), ["esc"]);`
  2. `answer.ts`, before `const TYPED`:
```ts
/** The number for Escape. `DISMISS` of `agent_suspend.rs`. */
export const DISMISS = 0;
```
  3. `chatView.ts:15` → `import { DISMISS, type Answer, type AnswerOption } from "../chat/answer";`
  In `requestCard`, before `if (answer !== null && answer.submit !== null) {`, add
```ts
    if (answer !== null) {
      const dismiss = button("btn", "Dismiss", () => choose(DISMISS));
      dismiss.title = "Esc in the terminal";
      dismiss.dataset.choice = String(DISMISS);
      dismiss.setAttribute("aria-disabled", String(busy));
      action.before(dismiss);
    }
```
  4. `appChat.ts:29` → `import { answerOf, DISMISS, type Answer, type ClaudeMenu } from "./chat/answer";`
  In `answerClaude`, after `answering.add(paneId);\n  draw(chat);`, add
```ts
  // Esc ends the turn, as a stop does, so the waiting messages need the user.
  const paused = number === DISMISS && queue.pause(paneId);
```
  In its `catch`, replace the `note = ANSWER_ERRORS.get(...)` line with
```ts
    const code = String((err as { code?: unknown } | null)?.code);
    note = ANSWER_ERRORS.get(code) ?? "Not sent. Answer Claude in the terminal.";
    if (paused && code !== "answer_unknown") queue.unpause(paneId); // no key went
```
  5. `chatView.test.ts`, in `describe("options")`:
```ts
    it("dismisses only a question that shows its options", () => {
      show(answer());
      now += 500;
      one(".chat-request__bar [data-choice='0']").click();
      expect(callbacks.onAnswer.mock.lastCall?.[1]).toBe(0);
      show(null);
      expect(all(".chat-request__bar [data-choice]")).toEqual([]);
    });
```
  6. `appChat.test.ts`, in `describe("the options of Claude")`:
```ts
    it("dismisses the question, and then holds the queue", async () => {
      view().callbacks.onSend("next");
      await settle();
      choose(0);
      await settle(1500);
      expect(sent()).toEqual([{ op: "answer_claude", pane_id: "p1", dialog: menu("rm -r build").dialog, number: 0 }]);
      expect((view().setQueue.mock.lastCall?.[0] as { error: string }).error).toMatch(/You stopped Claude/);
    });
```
- **lines**: ~45
- **exec**: mechanical — exact text. If the mock in 6 needs a change, stop and report.
- **verify**: `cargo test --manifest-path src-tauri/Cargo.toml a_choice_sends && npx vitest run tests/unit/chat/chatView.test.ts tests/unit/chat/appChat.test.ts` → 0 failed

## Step 4 — the queue stops after an API error or a limit
- **files**: `src/chat/{queue,live}.ts`, `src/appChat.ts`, `tests/unit/chat/{queue,appChat}.test.ts`
- **edit**
  1. `queue.ts`
     - After `CLAUDE_STOPPED`: `export const CLAUDE_FAILED = "Claude stopped with an error or a usage limit. Press Continue to send the next message.";`
     - Lines 71-72 → `/** Why no message goes by itself: the user stopped Claude, or its last turn failed. */` and `paused: string | null;`
     - Line 78: `(paused ? CLAUDE_STOPPED : null)` → `paused`
     - Lines 103, 235, 308: `paused: false` → `paused: null`. Line 251: `pane.paused = false` → `pane.paused = null`
     - Line 243: `pause(paneId: string): boolean {` → `pause(paneId: string, reason: string = CLAUDE_STOPPED): boolean {`. Line 246: `pane.paused = true` → `pane.paused = reason`
  2. `live.ts`: delete the local `isReply` (line 196). Line 197 → `if (endsInApiError(lines)) return null;`. Before the doc comment of `liveState`, add
```ts
const isReply = (line: TranscriptLine): boolean => line.entry?.type === "assistant";

/** The last reply is an error of the API, such as a usage limit. */
export function endsInApiError(lines: readonly TranscriptLine[]): boolean {
  return [...lines].reverse().find(isReply)?.entry?.isApiErrorMessage === true;
}
```
  3. `appChat.ts`: add `endsInApiError` to the `./chat/live` import and `CLAUDE_FAILED` to the `./chat/queue` import. Before the doc comment of `noteSessions`, add
```ts
function sessionOf(agents: readonly CliAgent[], paneId: string): string | null {
  const session = agents.find((a) => a.pane_id === paneId)?.agent_session;
  return session?.agent === "claude" && session.kind === "id" ? session.value : null;
}

/** Reads the file, because the queue also runs without a Chat. Not known counts as no error. */
async function lastTurnFailed(sessionId: string | null): Promise<boolean> {
  if (sessionId === null) return false;
  const chunk = await invoke<TranscriptChunk>("transcript_read", { sessionId, after: null, before: null }).catch(() => null);
  return endsInApiError(chunk?.lines ?? []);
}

```
  In `noteSessions`, replace the three lines in the loop with `if (queue.setSession(paneId, sessionOf(agents, paneId))) queueStopped(paneId);`
  In `sendDue`, after the `stopIfAway` line, add
```ts
    // The next message would get the same answer. The second check: the user can send during the read.
    if (queue.due(paneId)?.id === id && (await lastTurnFailed(sessionOf(agents, paneId))) && queue.due(paneId)?.id === id) {
      queue.pause(paneId, CLAUDE_FAILED);
      queueStopped(paneId);
    }
```
  4. `queue.test.ts`: import `CLAUDE_FAILED`. At the end of `"holds the queue until the user sends a message"`, add
```ts
    queue.pause("p", CLAUDE_FAILED);
    expect([queue.error("p"), due()]).toEqual([CLAUDE_FAILED, undefined]);
```
  5. `appChat.test.ts`, `describe("queue")`: declare `let tail: object[];`, set `tail = [];` first in `beforeEach`, and change its `return chunk([]);` to `return chunk([], { lines: tail });`. Add
```ts
  it("stops after an API error, until Continue", async () => {
    await open();
    await type("one", "two");
    tail = [{ offset: 5, entry: { type: "assistant", isApiErrorMessage: true, message: { content: [] } } }];
    status("idle");
    await settle(5000);
    expect(texts()).toEqual([]);
    expect(shown().error).toMatch(/usage limit/);
    tail = [];
    view().callbacks.onSendNow(shown().messages[0].id);
    await settle(6500);
    expect(texts()).toEqual(["one", "two"]);
  });
```
- **lines**: ~65
- **exec**: mechanical — exact text and line anchors
- **verify**: `npx vitest run tests/unit/chat/queue.test.ts tests/unit/chat/live.test.ts tests/unit/chat/appChat.test.ts` → 0 failed

## Step 5 — useful notices as one-line notes
Shown: `informational`, `scheduled_task_fire`, command results, hook messages (a repeat that differs only in digits shows once).
Still hidden: `hook_success`, `hook_additional_context`, `hook_cancelled`, `stop_hook_summary`, `turn_duration`, `away_summary`, `bridge_status`. No local line has a hook error type, so hook errors are not covered.
- **files**: `src-tauri/src/transcript.rs`, `src/chat/transcript.ts`, `tests/unit/chat/transcript.test.ts`
- **edit**
  1. `transcript.rs`, `classify`
     - Comment → `// The page drops the output of /context: it is a picture with colour codes.`
     - `system("<command-name>/context</command-name>")` → `(system("<command-name>/context</command-name>") || system("<local-command-stdout>"))`
     - `"system" if subtype == "informational" && system("Unknown command: ") => Class::Show,` → `"system" if matches!(subtype, "informational" | "scheduled_task_fire") => Class::Show,`
     - `"attachment" if attachment.as_deref() == Some("queued_command") => Class::Show,` → `"attachment" if matches!(attachment.as_deref(), Some("queued_command" | "hook_system_message")) => Class::Show,`
     - In `slim`, add `"content", "hookEvent",` after `"filename",` in the `attachment` keys.
  2. Rust test `the_page_gets_the_context_report_and_an_unknown_command`
     - Append this input: `json!({ "type": "attachment", "attachment": { "type": "hook_system_message", "hookEvent": "Stop", "content": "note", "toolUseID": "x" } }),`
     - Expected list: after the `/context` command, add the stdout line unchanged. At the end, add the `"Other news"` line, then the hook line without `toolUseID`.
  3. `transcript.ts`: replace `userText` and its doc comment with
```ts
type Note = Extract<ChatContent, { kind: "note" }>;
/** The longest notice. The terminal shows all of it. */
const NOTE_CHARS = 300;

/** A notice of Claude Code on one line. `null`: it is empty, or a picture with colour codes. */
function infoNote(text: string): Note | null {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "" || line.includes("\u001b")) return null;
  return { kind: "note", note: "info", text: line.length > NOTE_CHARS ? `${line.slice(0, NOTE_CHARS)}…` : line };
}

/** What a user text shows: the text, a note, or `null` for nothing. */
function userText(text: string): string | Note | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith("<local-command-stdout>")) return infoNote(trimmed.replace(/<\/?local-command-stdout>/g, ""));
  if (trimmed.startsWith("[Request interrupted")) return { kind: "note", note: "stopped" };
  if (trimmed.startsWith("<command-")) {
    const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(trimmed);
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(trimmed);
    if (command) return `${command[1].trim()} ${args?.[1].trim() ?? ""}`.trim();
  }
  return text;
}
```
  In `addUser`, replace `else if (shown) addOther(key, { kind: "note", note: "stopped" });` with
```ts
        else if (shown) {
          addOther(key, shown);
          if (shown.note === "info") setLocal(items.length - 1); // the result of a command is not a part of a turn
        }
```
  After `setLocal`, add
```ts
  const addInfo = (offset: number, text: string): void => {
    const note = infoNote(text);
    if (!note) return;
    addOther(`${offset}:0`, note);
    setLocal(items.length - 1);
  };
  /** A hook can say the same after each turn, with other numbers. That shows once. */
  const hooks = new Set<string>();
```
  Before `if (queued.type === "file") {`, add
```ts
      if (queued.type === "hook_system_message") {
        const text = `${str(queued.hookEvent)} hook: ${str(queued.content)}`;
        const form = text.replace(/\d+/g, "#");
        if (str(queued.content).trim() !== "" && !hooks.has(form)) addInfo(offset, text);
        hooks.add(form);
        continue;
      }
```
  Replace the `informational` branch (its condition and two body lines) with
```ts
    } else if (entry?.type === "system" && (entry.subtype === "informational" || entry.subtype === "scheduled_task_fire")) {
      addInfo(offset, str(entry.content));
```
  4. `transcript.test.ts:72` → `expect(parse(user("<local-command-stdout></local-command-stdout>"), user("  "))).toEqual([]);`. After that test, add
```ts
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
```
- **lines**: ~90
- **exec**: judgment — item 2 needs two expected values written by hand. Run `cargo fmt` after it.
- **verify**: `cargo test --manifest-path src-tauri/Cargo.toml transcript && npx vitest run tests/unit/chat` → 0 failed

## Step 6 — wiki
- **files**: `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- **edit** (`chat.md`)
  - "Answer in Chat": replace `` `AskUserQuestion` and `ExitPlanMode`. For another tool `` with `` `AskUserQuestion`, `ExitPlanMode` and `WebFetch`. In Claude Code 2.1.358 a subagent makes the `WebFetch` calls, so its options seldom show. For another tool ``
  - "Answer in Chat", add: `- "Dismiss" sends Escape through the same check (number 0, `DISMISS`). It pauses the queue, as a stop does.`
  - "Answer in Chat", add: `- A named session has its name, and maybe its tasks, below the keys (`is_session_tail`). Other text there means that the menu is old.`
  - "Queue", add: `- Before each automatic send, `lastTurnFailed` reads the transcript. After a reply with `isApiErrorMessage`, the queue stops until "Continue".`
  - "Lines without a turn", replace the "An unknown command" bullet with: `- One-line notes of 300 characters or less (`infoNote`): `system/informational`, `system/scheduled_task_fire`, the output of a command, and `hook_system_message`. A hook message with only other numbers shows once. An empty output (`/clear`) stays hidden.`
  - `CHANGELOG.md`, newest on top: `## 2026-12-31 — Chat covers more of the terminal`, then `- Options in named sessions, Dismiss, a queue that stops after an API error, and short notices. See [[chat]].`
- **lines**: ~12
- **exec**: mechanical — exact text
- **verify**: `grep -c "is_session_tail\|lastTurnFailed\|infoNote" llm_wiki/areas/chat.md` → `3`

---

## Acceptance
- **Offline (overall verify)**: `npx tsc --noEmit && npx vitest run && cargo test --manifest-path src-tauri/Cargo.toml && cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` → exit 0, 0 failed
- **Live**: `npm run tauri dev`, with a throwaway Claude pane
  1. `/rename probe`, then ask for a command that needs permission. The buttons show and "Yes" works.
  2. Ask again with one message in the queue, then click Dismiss. The dialog closes, and the queue says "You stopped Claude" (checks U3).
  3. `/rename probe2` shows a one-line note. `/clear` still shows "Cleared".
  4. An API error or a limit cannot be forced safely. Report it as "unit test only".

## Side note
I wrote four temporary scan scripts to the scratchpad to count transcript fields, and deleted them. No repo file changed.

## Amendments after spec review (2026-12-31). These override the steps above.
- **Step 2 is skipped.** Do not edit `tests/unit/chat/answer.test.ts`. Do not add a `WebFetch` branch to `answer.ts`.
- **Step 1:** the fixture is already in place. Skip the `cp`.
- **Step 3, `appChat.ts`:** in `answerClaude`, directly after `release();` and before the `isOpen` return, add `if (number === DISMISS) { runQueues(); drawQueue(paneId); }`.
- **Step 3, `appChat.test.ts`:** also test two failures of a Dismiss. A `menu_changed` rejection leaves the queue error `null`. An `answer_unknown` rejection keeps "You stopped Claude". Run `cargo fmt` after the step.
- **Step 4, `appChat.test.ts`:** also test "Send now" while `transcript_read` is deferred: exactly one `send_claude`, and no pause.
- **Step 5, `transcript.ts`:** the `hook_system_message` branch starts with `if (queued.hookEvent === "SessionStart") continue;` because a note there breaks "Cleared". Add `// ponytail: a repeat shows at the first copy in memory, so it can move when lines are trimmed.` above `hooks`.
- **Step 5, test:** `parse` of a `SessionStart` hook message, the `/clear` command, and an empty command output gives exactly one item.
- **Step 6:** skip the first `chat.md` bullet (`WebFetch`). To the rule "Never send a number that does not come from the screen", add: "The only exception is 0 (`DISMISS`), which sends Escape."
- **Overall verify:** `npm run check` (it includes clippy).
