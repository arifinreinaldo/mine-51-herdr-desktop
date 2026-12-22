# Spec: model picker on the status bar model badge (Cowbell GUI)

## Header

**goal**: When the user clicks the `.usage-model` badge, an anchored menu opens. It lists the static Claude model catalog. When the user picks a model, the GUI types `/model <id>` and then Enter into the focused pane. This happens only when that pane runs Claude Code and the agent is `idle` or `done`.

**deliverables**
- Create `C:\Users\Reinaldo\Backend\herdr\gui\src\claudeModels.ts`. It is pure: the catalog, the gate, the event builder and the menu items.
- Create `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\claudeModels.test.ts`.
- Edit `C:\Users\Reinaldo\Backend\herdr\gui\src\ui\statusbar.ts`. The file has CRLF line endings: keep them. `renderUsageStatusItem` gets a 6th parameter. The badge becomes a `<button>` when a handler is passed. `wireUsageItemInteractions` closes the popover on a `focusout` that leaves the item, not on `blur`.
- Edit `C:\Users\Reinaldo\Backend\herdr\gui\src\style.css`. Add a hover tint for the clickable badge. The global `button` reset (`style.css:43-49`) already removes the native look.
- Edit `C:\Users\Reinaldo\Backend\herdr\gui\src\appStatusBar.ts`. Add `openModelPicker` and `switchModel`, and pass the handler.
- Edit `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\ui\statusbar.test.ts`. Add 4 tests and change 1 test (`blur` to `focusout`).
- Edit `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\usagePopover.test.ts`. Extend the mocks and add 5 tests. The file has an uncommitted weekly-reset test: leave it as it is.
- Edit these wiki pages: `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\areas\usage-statusline.md`, `...\llm_wiki\CHANGELOG.md`, `...\llm_wiki\code_map.md` and `...\llm_wiki\shortcut-markers.md`.
- Do not touch these: `src/appFlutterRun.ts` (read only), `src/flutter/*`, `src/ui/runToolbar.ts`, `src/notifications/*`, `src-tauri/**`, `src/usage.ts`, `src/ui/menu.ts`, `src/appTerminalInput.ts`, `tests/unit/flutterRunState.test.ts`, `tests/unit/ui/runToolbar.test.ts` and `docs/*`.
- Make no Rust, protocol or dependency change. Do NOT commit.

**data shapes**
- `CLAUDE_MODELS: readonly { id: string; label: string }[]` has 13 entries, in the order of the brief. `label` is equal to the statusLine `model.display_name`.
- Events: `send_input` `{ paneId, events }`. The first call sends `[Ctrl+E, 64 x Ctrl+U, { TextCommit: "/model <id>" }]`. After 300 ms a second call sends `[keyEvent("Enter", 0)]`.
- UI strings:
  - Heading: `"Claude model"`. When the gate is closed, the heading is the reason.
  - Reasons: `"The focused pane is not running Claude Code"`, `"Wait until Claude is idle"`. At pick time only: `"The focused pane changed"`.
  - Last menu item, disabled: `"Also saved as the default for new sessions"`.

**contracts**
- `renderUsageStatusItem(el, overlayRoot, usage, now, onSetup?, onModelClick?: (badge: HTMLElement) => void): void`. Source: `src/ui/statusbar.ts:301`. The existing callers pass 5 arguments and keep working.
- `send_input` returns `Result<(), ApiError>` (`src-tauri/src/commands.rs:225-229`). Call it with `invokeOk` (`src/appApi.ts:47-55`).
- Key wire shapes:
  - `keyEvent(code, modifiers)` (`src/appTerminalInput.ts:37-51`).
  - Ctrl+letter is `keyEvent({ Char: "u" }, MODIFIER_CONTROL)` (`src/appFlutterRun.ts:523`). `MODIFIER_CONTROL = 2` (`src/input/keymap.ts:33`).
  - Enter is `keyEvent("Enter", 0)` (`appFlutterRun.ts:498`). Text is `{ TextCommit: string }`.
- Agent identity: `RawAgent.agent === "claude"`. The herdr detector label is in `src/detect/mod.rs:127` and the wire field in `src/protocol/wire.rs:1076` (herdr repo root). `display_agent` is a user label: do not gate on it. `AgentStatus` is defined in `src/agents.ts:9`.
- `MenuItemSpec` is at `src/ui/menu.ts:8-29`. `openMenu(root, {left, top}, items, { heading, returnFocusTo })` is at `menu.ts:133-138` and `107-111`.
- New exports in `claudeModels.ts`:
  - `CLAUDE_MODELS`
  - `modelSwitchBlockReason(agent: Pick<RawAgent,"agent"|"agent_status"> | undefined): string | null`
  - `modelSwitchEvents(id: string, key: (code: unknown, modifiers: number) => unknown): unknown[] | null`
  - `modelMenuItems(current: string, blocked: boolean, onPick: (id: string) => void): MenuItemSpec[]`

**open questions** (the plan uses the default)
1. Claude Code writes `"model": "<id>"` to the global `~/.claude/settings.json`. Default: accept this and label it with the last menu item. Alternative, not in the plan: Cowbell restores the previous model after the switch. That would be a new write to `settings.json`, where today only `statusline.rs` writes.
2. Number of Ctrl+U presses. The brief says 16; this plan uses **64**.
   - With 16, a draft of more than about 8 lines before the cursor keeps its first lines. `/model <id>` is then typed after them. The text does not start with `/`, so Enter sends it to Claude as a normal prompt. That is a real LLM turn, and it can use tools.
   - The brief verified that an extra Ctrl+U on an empty prompt does nothing, so 64 costs nothing.
   - To go back to 16, change one constant and one test.

**risks and how each could be wrong**
- **Burst parsing.** One `send_input` carries 65 control keys and the text.
  - The server accepts the batch: the cap is 4096 events (`src/server/client_transport.rs:118`), and the PTY input channel holds 1024 (`src/pty/actor.rs:220`).
  - The server writes each event with its own `try_send_bytes`, with no pause (`src/server/pane_input.rs:325-337`). `TextCommit` is raw bytes, not a bracketed paste. So Claude can read all of it as one chunk.
  - If Claude parses that chunk badly, the prompt is not cleared. Check: live checks 1a and 2. Fallback: one `send_input` per event.
  - If the channel is full, `try_send_bytes` fails part-way. `invokeOk` shows the error, and no text or Enter follows.
- **The 300 ms Enter delay** copies herdr's `AGENT_PROMPT_SUBMIT_DELAY` (`src/app/api/agents.rs:13`). herdr needs it for the paste-burst reader of Codex (`agents.rs:15-16`). For Claude it is a safe margin, not a measured need. If it is too short, the Enter goes into the prompt as text. You then see `/model <id>` waiting in the prompt and nothing is sent.
- **Focus removed by a render.** If WebView2 fires `focusout` when a render removes the focused badge (every 30 s), the hover popover closes once. Focus itself returns to the new badge.
- **Ctrl+E reaches only the end of the cursor's line.** Draft lines after the cursor stay and follow the id. Claude then rejects the model name. There is no LLM turn. This risk is accepted (brief).
- **Claude vim mode** (NORMAL mode) maps Ctrl+E and Ctrl+U to other actions. This is not tested.
- **Gate lag.** `agent_status` comes from herdr detection and can lag a few hundred ms. The check at pick time makes the window smaller but cannot remove it.
- **Static catalog.** A new model needs a code change. A display name with a suffix, for example `"Opus 5.5 (1M context)"`, gets no check mark. Nothing else breaks.
- **Overlay rule.** If the pointer enters the usage item again while the menu is open, the usage popover opens and closes the menu (one overlay at a time). A second click on the badge reopens the menu; it does not toggle it.
- **Small windows.** The menu has about 14 rows and about 430 px and has no max-height. In a very short window it can go past the top edge.

**edge cases**
- The badge shows only for match kinds `pane` and `cwd` (`statusbar.ts:329`).
- A `cwd` match can be a plain shell in the same directory. Gate on the focused pane's `RawAgent.agent` (`wire.rs:1076`).
- Each render removes the old badge (`statusbar.ts:308`). Listeners on the badge therefore never stack; listeners on `el` would (finding #10, `statusbar.ts:212-220`). The render every 30 s (`appStatusBar.ts:225`) removes keyboard focus from the badge, so the render gives focus back to the new badge.
- A change of `agent_status` causes no render (`appStatusBar.ts:228-232`, only `focused_pane_id`). So check the gate when the menu opens and again when the user picks, not at render.
- A `null` snapshot or `null` `focused_pane_id` finds no agent, so the reason is "not running Claude Code".
- The item's own click toggles the popover (`statusbar.ts:270-276`). The badge click calls `stopPropagation`.
- `#status-usage` has `tabindex="0"` (`index.html:131`), and the badge is its first child.
  - Tab to the item fires `focus` and opens the popover (`statusbar.ts:268`). The next Tab moves focus into the badge.
  - The old `blur` close (`statusbar.ts:269`) ran during that move. The popover close focused the terminal (`statusbar.ts:197`), so WebView2 cancelled the move.
  - The close now runs on `focusout` and skips a `relatedTarget` inside the item.
- The usage popover is usually open when the user clicks. `openMenu` focuses its first item (`menu.ts:387-388`) and then calls `openOverlay` (`menu.ts:401`). That call closes the popover (`overlay.ts:72-82`), and the popover close focuses the terminal (`statusbar.ts:197`). The fix is to focus the menu again after `openMenu`.
- A pinned agent list loses its place to the menu in the same way. It opens again after the menu closes (`overlay.ts:80`, `statusbar.ts:748-751`). Keep that.
- When the gate is closed, no item is enabled, so `menu.ts:387-388` focuses nothing. Focus the menu element itself. Otherwise `routing.ts:150-190` sends Enter and the arrow keys to Claude.
- `activate` closes the menu before `onSelect` runs (`menu.ts:189-190`). `returnFocusTo` therefore puts focus on the terminal, where the user answers Claude's "Switch model?" dialog.

**counterintuitive** (all verified)
1. **Use `invokeOk`, not `invokeSafe(...) !== undefined`.** `appFlutterRun.ts:414` uses the second form; do not copy it. The `()` result is `null`, and `appApi.ts:42-46` says `null` cannot be told apart from the `undefined` failure value.
2. **Send Enter in its own call, 300 ms after the text.** herdr does the same for its own agent prompts (`AGENT_PROMPT_SUBMIT_DELAY`, `src/app/api/agents.rs:13`). `agent.prompt` is not allowed for the client shell (`src/api/schema.rs:91`, second flag `false`). `pane.send_text` and `pane.read` are not allowed either (`appFlutterRun.ts:407-412`).
3. **Keys leak into Claude whenever the terminal capture has focus while the menu is open.** The router is a document capture listener that is installed at startup (`routing.ts:212`). It runs before the menu's own document capture listener and sends Enter and the arrows to the pane (`routing.ts:150-190`).
   - So the plan focuses the menu again after `openMenu`.
   - It does not call `closeActiveOverlay()` first, for two reasons:
     - Closing first does not cover the closed-gate case, where no item takes focus.
     - It closes a pinned agent list for good, where otherwise the list opens again after the menu closes.
4. **Do not import `appTerminalInput` into the pure module.** It pulls in a graph of 90 modules. `appDom` calls `getElementById` when it loads, and the vitest default environment is `node` (`vitest.config.ts`). So the caller passes `keyEvent` in as the `key` parameter.
5. **`tests/unit/usagePopover.test.ts` loads the real `appStatusBar.ts` with partial mocks** (`:25-44`). Add a mock for `appTerminalInput`, add `invokeOk`, `showErrorNotice` and `showInfoNotice` to the `appApi` mock, and make `overlayRoot` a real `div`.
6. **No `Array.prototype.at` in tests.** `tsconfig.json` has `lib: ES2020` and includes `tests/unit`.
7. **Close the popover on `focusout`, not on `blur`, and skip a move inside the item.**
   - With `blur` plus a `relatedTarget` check, a Tab from the badge to outside leaves the popover open. The item is not the focused element at that moment, so it gets no `blur`.
   - `focusout` bubbles from the badge to the item.
   - The existing test "keyboard focus opens the popover and blur closes it" now sends a bubbling `focusout`. In a real browser, `focusout` always follows `blur`.
8. **Claude Code writes `settings.json`, not Cowbell.** `usage-statusline.md:12` says `statusline.rs` is the only Cowbell code that writes the file. That stays true. The wiki must say so.
9. **Do not pipe `tsc` into `tail`.** `$?` is then the exit code of `tail`. Use `npx tsc --noEmit; echo "tsc exit $?"`.

**rejected alternative**: Type `/model` alone and drive Claude's own picker with the arrow keys. It lost because the row order changes between Claude versions, and the GUI cannot read the pane (`pane.read` is not allowed, `appFlutterRun.ts:407-412`). It could not confirm which row is highlighted before Enter.

**ui direction** (from the brief)
- Direction: an anchored `openMenu` above the badge, right-aligned to the badge's right edge, as the usage popover is (`statusbar.ts:174-175`). Not a modal.
- Skeleton:
  - Heading.
  - Opus x5. Separator. Sonnet x3. Separator. Haiku x2. Separator. Fable x3.
  - Separator. The disabled note.
  - The current model has a check mark.
- States:
  - **Open:** enabled for a Claude agent that is idle or done; focus is on the first item.
  - **Closed gate:** all items are disabled, the heading gives the reason, and focus is on the menu element.
  - **Picked:** the menu closes, focus goes to the terminal, and Claude may ask "Switch model?". The badge updates through the `usage` event.
  - **Unknown current model:** no check mark.
- The badge is a `<button>` with a pointer cursor and a stronger tint on hover. It gets the global `:focus-visible` ring (`style.css:70-73`).

**acceptance**
- Offline:
  ```
  cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/claudeModels.test.ts tests/unit/ui/statusbar.test.ts tests/unit/usagePopover.test.ts && npx vitest run; npx tsc --noEmit; echo "tsc exit $?"
  ```
  - Expected: the 3 files pass with 12 + 33 + 27 = 72 tests.
  - The full suite has about 1142 tests: the baseline of 1121 plus 21.
  - The known flaky 5 s timeout in `fileViewer.test.ts` is excluded: run that file alone again.
  - The last line is `tsc exit 0`.
- Live, by the main session after a rebuild. The pane id comes from the GUI or `herdr pane list`.
  1. Start `claude` in a pane and wait until it is idle.
     a. Type a 3-line draft and leave the cursor at the end. Click the badge, then pick "Sonnet 5".
        - Expect the draft to be gone. `herdr agent read <pane> --source detection --format text` must not show it.
        - Expect "Set model to Sonnet 5…" or Claude's "Switch model?" dialog. Answer it with the keyboard; focus must already be in the terminal.
        - Expect the badge to read "Sonnet 5" within about 2 s.
     b. Wait until Claude is idle again. Type a 3-line draft and put the cursor on line 2. Click the badge, then pick "Opus 5.5".
        - Expect line 3 to stay after the id, and Claude to reject the model name.
        - Expect no LLM turn: the agent does not go to `working`. This is the accepted Ctrl+E risk.
  2. Type a 12-line draft with the cursor at the end, then pick a model. Expect the prompt to be fully cleared and no LLM turn.
  3. While Claude is working, click the badge. Expect all items disabled, the heading "Wait until Claude is idle", and no keys reaching Claude.
  4. Focus a shell pane in the same directory, with a `cwd` match. Expect the heading "The focused pane is not running Claude Code".
  5. Keyboard only:
     - Press Tab until the usage item has focus. Expect the usage popover to open.
     - Press Tab. Expect focus on the badge and the popover still open, not focus on the terminal.
     - Press Tab again. Expect the popover to close.
     - Press Shift+Tab back to the badge. Press Enter, use the arrows, and press Enter again. Expect it to work like the mouse.
  6. Run `/model <original id>` to restore your default. The pick changed `settings.json`.

**smallest-change check**
- Step 1: no existing module holds a model catalog or a gate. `src/usage.ts` is off-limits for logic. One pure file follows the `workspace/paneClose.ts` pure-module pattern.
- Step 2: new pure logic sends input into a terminal, and that needs its own tests.
- Step 3: the badge already exists. One optional parameter and a native button reuse the existing render. A `<button>` gives Enter and Space with no keydown code. The global `button` reset gives its look, so only a hover rule is new. The `blur` listener becomes a `focusout` listener in place, and no listener is added.
- Step 4: `appStatusBar.ts` already owns the usage item wiring. It reuses `openMenu`, `invokeOk`, `keyEvent` and `keyboardCaptureReturnTarget`. `menu.ts` gets no change; the `lastElementChild` override follows `appTabStrip.ts:200`.
- Step 5: `gui/CLAUDE.md` requires the wiki update. Only rows that the change makes wrong are edited.

---

## Steps

### step 1: add the pure module
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\claudeModels.ts` (new)
- **edit**: create the file with exactly this content:
```ts
// The model badge's picker (status bar usage item): the model catalog and
// the pure helpers that gate and build a `/model <id>` switch. No Claude
// CLI command lists models, and Cowbell never reads
// `~/.claude/.credentials.json` (`src-tauri/src/usage.rs:5`), so the
// catalog is static.

import type { RawAgent } from "./appTypes";
import { MODIFIER_CONTROL } from "./input/keymap";
import type { MenuItemSpec } from "./ui/menu";

/** From the claude-api model table (cached 2026-11-03), Mythos left out.
 * `label` equals the statusLine `model.display_name`; that marks the current model. */
export const CLAUDE_MODELS: readonly { id: string; label: string }[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-opus-5", label: "Opus 5" },
  { id: "claude-opus-4-8", label: "Opus 4.8" },
  { id: "claude-opus-4-7", label: "Opus 4.7" },
  { id: "claude-opus-4-6", label: "Opus 4.6" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-sonnet-5", label: "Sonnet 5" },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-haiku-4-5", label: "Haiku 4.5" },
  { id: "claude-fable-5-2", label: "Fable 5.2" },
  { id: "claude-fable-5-1", label: "Fable 5.1" },
  { id: "claude-fable-5", label: "Fable 5" },
];

/** Each Ctrl+U deletes to the line start, or joins the line above at a line
 * start. 64 presses empty about 32 lines before the cursor. Extra presses on
 * an empty prompt do nothing. */
const PROMPT_CLEAR_KEYS = 64;

/** Why `/model` must not be typed into this pane now, or `null`. While
 * Claude works, typed text becomes a message; `blocked` has a prompt open. */
export function modelSwitchBlockReason(agent: Pick<RawAgent, "agent" | "agent_status"> | undefined): string | null {
  if (agent?.agent !== "claude") return "The focused pane is not running Claude Code";
  if (agent.agent_status !== "idle" && agent.agent_status !== "done") return "Wait until Claude is idle";
  return null;
}

/** The `send_input` events that empty Claude's prompt and type
 * `/model <id>`, without Enter: the caller sends Enter after a pause.
 * `null` when `id` is not `claude-[a-z0-9-]+`, because the id is typed into
 * a terminal. `key` is `keyEvent` from `appTerminalInput.ts`, passed in so
 * this module stays free of the terminal input graph. */
export function modelSwitchEvents(id: string, key: (code: unknown, modifiers: number) => unknown): unknown[] | null {
  if (!/^claude-[a-z0-9-]+$/.test(id)) return null;
  const ctrl = (char: string) => key({ Char: char }, MODIFIER_CONTROL);
  // shortcut: Ctrl+E reaches only the end of the cursor's line, so draft lines after the cursor survive and trail the id (Claude then rejects the model name), upgrade when Claude Code gets a clear-input key.
  return [ctrl("e"), ...Array.from({ length: PROMPT_CLEAR_KEYS }, () => ctrl("u")), { TextCommit: `/model ${id}` }];
}

/** One item per model with a separator between families, then the
 * default-for-new-sessions note. The item whose label equals the trimmed
 * `current` (the badge text) is checked. `blocked` disables every model. */
export function modelMenuItems(current: string, blocked: boolean, onPick: (id: string) => void): MenuItemSpec[] {
  const family = (label: string) => label.split(" ")[0];
  const items: MenuItemSpec[] = CLAUDE_MODELS.map((model, i) => ({
    id: model.id,
    label: model.label,
    checked: model.label === current.trim(),
    disabled: blocked,
    separatorBefore: i > 0 && family(model.label) !== family(CLAUDE_MODELS[i - 1].label),
    onSelect: () => onPick(model.id),
  }));
  // Claude Code itself writes the pick to `~/.claude/settings.json`.
  items.push({ id: "default-note", label: "Also saved as the default for new sessions", disabled: true, separatorBefore: true });
  return items;
}
```
- **lines**: +71
- **exec**: judgment. It is a new file, even though the content is given word for word.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit; echo "tsc exit $?"`. Expected: `tsc exit 0`.

### step 2: test the pure module
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\claudeModels.test.ts` (new; default `node` environment, no jsdom header)
- **edit**: create the file with exactly this content:
```ts
import { describe, expect, it, vi } from "vitest";
import { CLAUDE_MODELS, modelMenuItems, modelSwitchBlockReason, modelSwitchEvents } from "../../src/claudeModels";

const key = (code: unknown, modifiers: number) => ({ code, modifiers });
const NOTE = "Also saved as the default for new sessions";
const NOT_CLAUDE = "The focused pane is not running Claude Code";
const BUSY = "Wait until Claude is idle";

describe("CLAUDE_MODELS", () => {
  it("has 13 unique ids, each one safe to type", () => {
    const ids = CLAUDE_MODELS.map((m) => m.id);
    expect(ids).toHaveLength(13);
    expect(new Set(ids).size).toBe(13);
    for (const id of ids) expect(modelSwitchEvents(id, key)).not.toBeNull();
  });

  it("leaves out Mythos", () => {
    expect(CLAUDE_MODELS.filter((m) => /mythos/i.test(`${m.id} ${m.label}`))).toEqual([]);
  });
});

describe("modelSwitchEvents", () => {
  it("is Ctrl+E, 64 Ctrl+U, then the /model text, with no Enter", () => {
    expect(modelSwitchEvents("claude-sonnet-5", key)).toEqual([
      { code: { Char: "e" }, modifiers: 2 },
      ...Array.from({ length: 64 }, () => ({ code: { Char: "u" }, modifiers: 2 })),
      { TextCommit: "/model claude-sonnet-5" },
    ]);
  });

  it("refuses an id that is not claude-[a-z0-9-]+", () => {
    for (const id of ["", "claude-", "Claude-opus-5", "gpt-5", "claude-opus-5 --x", "claude-opus-5\r", "claude-opus-5\n", "claude-opus;rm", "claude_opus"]) {
      expect(modelSwitchEvents(id, key)).toBeNull();
    }
  });
});

describe("modelSwitchBlockReason", () => {
  it("allows a Claude agent that is idle or done", () => {
    expect(modelSwitchBlockReason({ agent: "claude", agent_status: "idle" })).toBeNull();
    expect(modelSwitchBlockReason({ agent: "claude", agent_status: "done" })).toBeNull();
  });

  it("blocks a Claude agent that is working, blocked or unknown", () => {
    for (const agent_status of ["working", "blocked", "unknown"] as const) {
      expect(modelSwitchBlockReason({ agent: "claude", agent_status })).toBe(BUSY);
    }
  });

  it("blocks a pane with no agent or another agent", () => {
    expect(modelSwitchBlockReason(undefined)).toBe(NOT_CLAUDE);
    expect(modelSwitchBlockReason({ agent: null, agent_status: "idle" })).toBe(NOT_CLAUDE);
    expect(modelSwitchBlockReason({ agent: "codex", agent_status: "idle" })).toBe(NOT_CLAUDE);
  });
});

describe("modelMenuItems", () => {
  it("checks only the model whose label equals the trimmed badge text", () => {
    const items = modelMenuItems(" Sonnet 5 ", false, vi.fn());
    expect(items.filter((i) => i.checked).map((i) => i.id)).toEqual(["claude-sonnet-5"]);
  });

  it("checks nothing for an unknown name", () => {
    expect(modelMenuItems("Opus 5.5 (1M context)", false, vi.fn()).some((i) => i.checked)).toBe(false);
  });

  it("separates the families and ends with the disabled default note", () => {
    const items = modelMenuItems("", false, vi.fn());
    expect(items.filter((i) => i.separatorBefore).map((i) => i.label)).toEqual(["Sonnet 5.5", "Haiku 5.5", "Fable 5.2", NOTE]);
    expect(items[items.length - 1]).toMatchObject({ id: "default-note", label: NOTE, disabled: true });
    expect(items.filter((i) => !i.disabled)).toHaveLength(13);
  });

  it("disables every item when blocked", () => {
    expect(modelMenuItems("", true, vi.fn()).every((i) => i.disabled)).toBe(true);
  });

  it("passes the model id to onPick", () => {
    const onPick = vi.fn();
    modelMenuItems("", false, onPick).find((i) => i.id === "claude-haiku-4-5")?.onSelect?.();
    expect(onPick).toHaveBeenCalledWith("claude-haiku-4-5");
  });
});
```
- **lines**: +85
- **exec**: judgment. It is a new file.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/claudeModels.test.ts`. Expected: `Tests 12 passed (12)`.

### step 3: make the badge clickable and keep Tab focus (statusbar.ts, style.css, statusbar.test.ts)
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\ui\statusbar.ts`, `C:\Users\Reinaldo\Backend\herdr\gui\src\style.css`, `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\ui\statusbar.test.ts`
- **line endings**: `src/ui/statusbar.ts` has CRLF line endings in the working copy (776 of 776 lines). Keep CRLF and do not convert the file. The other two files use LF.
- **precheck**: `cd /c/Users/Reinaldo/Backend/herdr/gui && sed -n 43,49p src/style.css`. Expected: `button {`, `font: inherit;`, `color: inherit;`, `background: none;`, `border: none;`, `cursor: pointer;`, `}`. If these lines are different, stop and report.
- **edit 3a** (`statusbar.ts`). Old:
```ts
export function renderUsageStatusItem(
  el: HTMLElement,
  overlayRoot: HTMLElement,
  usage: UsageState,
  now: number,
  onSetup?: () => void,
): void {
  el.textContent = "";
```
New:
```ts
export function renderUsageStatusItem(
  el: HTMLElement,
  overlayRoot: HTMLElement,
  usage: UsageState,
  now: number,
  onSetup?: () => void,
  onModelClick?: (badge: HTMLElement) => void,
): void {
  // This render replaces the badge. A keyboard user on it keeps focus on the new one.
  const badgeHadFocus = el.querySelector(".usage-model") === document.activeElement;
  el.textContent = "";
```
- **edit 3b** (`statusbar.ts`). Old:
```ts
  const modelName = focusedSession?.model.display_name?.trim();
  if (modelName) {
    const model = document.createElement("span");
    model.className = "usage-model";
    model.textContent = modelName;
    el.appendChild(model);
  }
```
New:
```ts
  const modelName = focusedSession?.model.display_name?.trim();
  if (modelName) {
    // A button only when it does something: Enter and Space then work natively.
    const model = document.createElement(onModelClick ? "button" : "span");
    model.className = "usage-model";
    model.textContent = modelName;
    if (onModelClick) {
      model.setAttribute("type", "button");
      model.setAttribute("aria-haspopup", "menu");
      model.title = "Switch Claude model";
      // A new badge each render, so this listener never stacks (finding #10).
      model.addEventListener("click", (event) => {
        event.stopPropagation(); // the item's own click toggles the usage popover
        onModelClick(model);
      });
    }
    el.appendChild(model);
    if (badgeHadFocus && onModelClick) model.focus();
  }
```
- **edit 3c** (`statusbar.ts`, `wireUsageItemInteractions`). Old:
```ts
  // Finding #10 "keyboard focus opens/blur closes".
  el.addEventListener("focus", open);
  el.addEventListener("blur", () => state.closePopover?.());
```
New:
```ts
  // Finding #10 "keyboard focus opens/blur closes". `focusout` bubbles, so focus
  // that leaves the model badge closes too. A move from the item to its badge
  // does not close: the close focuses the terminal and cancels the Tab move.
  el.addEventListener("focus", open);
  el.addEventListener("focusout", (event) => {
    if (!el.contains(event.relatedTarget as Node | null)) state.closePopover?.();
  });
```
- **edit 3d** (`style.css`). Old:
```css
.usage-model {
  margin-right: 6px;
  padding: 0 5px;
  border-radius: 3px;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 18%, transparent);
}
```
New:
```css
.usage-model {
  margin-right: 6px;
  padding: 0 5px;
  border-radius: 3px;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 18%, transparent);
}

/* The global `button` reset already drops the native look of the clickable badge. */
button.usage-model:hover {
  background: color-mix(in srgb, currentColor 30%, transparent);
}
```
- **edit 3e** (`statusbar.test.ts`, an existing test). Old:
```ts
  it("keyboard focus opens the popover and blur closes it", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new FocusEvent("focus"));
    expect(popoverCount()).toBe(1);

    el.dispatchEvent(new FocusEvent("blur"));
    expect(popoverCount()).toBe(0);
  });
```
New:
```ts
  it("keyboard focus opens the popover and focus leaving the item closes it", () => {
    renderUsageStatusItem(el, overlayRoot, usage(), NOW);
    el.dispatchEvent(new FocusEvent("focus"));
    expect(popoverCount()).toBe(1);

    // A real blur on the item is followed by a bubbling `focusout`: that is the close signal.
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    expect(popoverCount()).toBe(0);
  });
```
- **edit 3f** (`statusbar.test.ts`, the "model badge" describe). Old:
```ts
  it("drops the badge when the session goes away on a re-render", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 30);
    expect(el.querySelector(".usage-model")).toBeNull();
  });
});
```
New:
```ts
  it("drops the badge when the session goes away on a re-render", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW);
    renderUsageStatusItem(el, overlayRoot, usage(), NOW + 30);
    expect(el.querySelector(".usage-model")).toBeNull();
  });

  it("stays a plain span without a click handler", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW);
    expect(el.querySelector(".usage-model")?.tagName).toBe("SPAN");
  });

  it("a click calls onModelClick with the badge and does not toggle the usage popover", () => {
    const onModelClick = vi.fn();
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW, undefined, onModelClick);
    const badge = el.querySelector<HTMLElement>(".usage-model")!;
    expect(badge.tagName).toBe("BUTTON");
    expect(badge.getAttribute("aria-haspopup")).toBe("menu");
    badge.click();
    expect(onModelClick).toHaveBeenCalledTimes(1);
    expect(onModelClick).toHaveBeenCalledWith(badge);
    expect(popoverCount()).toBe(0);
  });

  it("re-renders neither stack badge listeners nor drop keyboard focus", () => {
    const onModelClick = vi.fn();
    for (let i = 0; i < 5; i++) {
      renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW + i, undefined, onModelClick);
    }
    el.querySelector<HTMLElement>(".usage-model")!.focus();
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW + 30, undefined, onModelClick);
    const badge = el.querySelector<HTMLElement>(".usage-model")!;
    expect(document.activeElement).toBe(badge);
    badge.click();
    expect(onModelClick).toHaveBeenCalledTimes(1);
  });

  it("focus moving from the item to its badge keeps the usage popover; leaving the item closes it", () => {
    renderUsageStatusItem(el, overlayRoot, usage(withModel("pane", "Opus 5.5")), NOW, undefined, vi.fn());
    const badge = el.querySelector<HTMLElement>(".usage-model")!;
    el.dispatchEvent(new FocusEvent("focus"));
    expect(popoverCount()).toBe(1);
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: badge }));
    expect(popoverCount()).toBe(1);
    badge.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    expect(popoverCount()).toBe(0);
  });
});
```
- **lines**: 3a +3; 3b +13/−1; 3c +7/−3; 3d +5; 3e +3/−2; 3f +45
- **exec**: mechanical. The old and new text are exact, each old block is unique in its file, and no decision is left. Each edit has 3 or more lines, so route this step to Sonnet, not Haiku. Keep CRLF in `statusbar.ts`.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/ui/statusbar.test.ts && python -c "b=open('src/ui/statusbar.ts','rb').read(); print('crlf ok', b.count(b'\r\n') == b.count(b'\n'))"`. Expected: `Tests 33 passed (33)` (the baseline is 29), then `crlf ok True`.

### step 4: wire the picker in appStatusBar.ts and test it
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\appStatusBar.ts`, `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\usagePopover.test.ts`
- **edit 4a** (`appStatusBar.ts` imports). Old:
```ts
import { api } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { overlayRoot, statusAgentCountsEl, statusConnectionEl, statusUsageEl } from "./appDom";
import { currentThemeDef, tabLabel, workspaceLabel } from "./appLookups";
import { appState, highlightCards, hoveredHighlightPaneIds, persistSettings, seenDoneTabs, statusAge } from "./appState";
import { resolveWorkspacePaletteColor } from "./themes/tokens";
```
New:
```ts
import { api, invokeOk, showErrorNotice, showInfoNotice } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { overlayRoot, statusAgentCountsEl, statusConnectionEl, statusUsageEl } from "./appDom";
import { currentThemeDef, tabLabel, workspaceLabel } from "./appLookups";
import { appState, highlightCards, hoveredHighlightPaneIds, persistSettings, seenDoneTabs, statusAge } from "./appState";
import { keyEvent } from "./appTerminalInput";
import { modelMenuItems, modelSwitchBlockReason, modelSwitchEvents } from "./claudeModels";
import { keyboardCaptureReturnTarget } from "./keyboard/focusCapture";
import { resolveWorkspacePaletteColor } from "./themes/tokens";
import { openMenu } from "./ui/menu";
```
- **edit 4b** (`appStatusBar.ts`). Insert the new functions before `renderUsageBarNow` and pass the handler. Old:
```ts
export function renderUsageBarNow(): void {
  const usage = appState.usagePayload;
  const focusedPaneId = appState.snapshot?.focused_pane_id ?? null;
  const pane = appState.snapshot?.panes.find((p) => p.pane_id === focusedPaneId);
  const session = sessionForPane(usage.sessions ?? [], focusedPaneId, pane?.foreground_cwd ?? pane?.cwd ?? null);
  renderUsageStatusItem(statusUsageEl, overlayRoot, { ...usage, session }, Math.floor(Date.now() / 1000), openUsageSetup);
}
```
New:
```ts
/** A pause before Enter, so that Enter never lands in the same read as the
 * typed text. herdr's own `agent.prompt` uses the same 300 ms
 * (`src/app/api/agents.rs:13` in the herdr repo); there it exists for the
 * Codex paste-burst reader (`agents.rs:15-16`). For Claude it is a safe margin. */
const MODEL_SUBMIT_DELAY_MS = 300;

function agentInPane(paneId: string | null) {
  return appState.snapshot?.agents.find((a) => a.pane_id === paneId);
}

/** Types `/model <id>` into `paneId`, then Enter. Claude asks "Switch
 * model?" by itself when the chat has history; the user answers it in the pane. */
async function switchModel(paneId: string, id: string): Promise<void> {
  // Checked again: focus or the agent state can change while the menu is open.
  const reason =
    appState.snapshot?.focused_pane_id === paneId ? modelSwitchBlockReason(agentInPane(paneId)) : "The focused pane changed";
  if (reason) {
    showInfoNotice(reason);
    return;
  }
  const events = modelSwitchEvents(id, keyEvent);
  if (!events) {
    showErrorNotice(`Unsafe model id: ${id}`);
    return;
  }
  if (!(await invokeOk("send_input", { paneId, events }))) return;
  await new Promise((resolve) => window.setTimeout(resolve, MODEL_SUBMIT_DELAY_MS));
  await invokeOk("send_input", { paneId, events: [keyEvent("Enter", 0)] });
}

/** The model badge's menu, above the badge, for the focused pane. */
function openModelPicker(badge: HTMLElement): void {
  const paneId = appState.snapshot?.focused_pane_id ?? null;
  const reason = modelSwitchBlockReason(agentInPane(paneId));
  const items = modelMenuItems(badge.textContent ?? "", reason !== null, (id) => {
    if (paneId) void switchModel(paneId, id);
  });
  const rect = badge.getBoundingClientRect();
  const rootRect = overlayRoot.getBoundingClientRect();
  openMenu(overlayRoot, { left: 0, top: 0 }, items, {
    heading: reason ?? "Claude model",
    returnFocusTo: keyboardCaptureReturnTarget(),
  });
  // `openMenu` places by left/top only; open upward from the badge, like the usage popover.
  const menuEl = overlayRoot.lastElementChild as HTMLElement | null;
  if (!menuEl) return;
  menuEl.style.left = "";
  menuEl.style.top = "";
  menuEl.style.right = `${rootRect.right - rect.right}px`;
  menuEl.style.bottom = `${rootRect.bottom - rect.top + 4}px`;
  // `openMenu` focused its first item, then closed the usage popover (or a pinned
  // agent list), and that close focused the terminal. With focus there, the key
  // router sends Enter and arrows to Claude. A closed gate has no item to focus.
  menuEl.tabIndex = -1;
  (menuEl.querySelector<HTMLElement>(".menu-item.is-highlighted") ?? menuEl).focus();
}

export function renderUsageBarNow(): void {
  const usage = appState.usagePayload;
  const focusedPaneId = appState.snapshot?.focused_pane_id ?? null;
  const pane = appState.snapshot?.panes.find((p) => p.pane_id === focusedPaneId);
  const session = sessionForPane(usage.sessions ?? [], focusedPaneId, pane?.foreground_cwd ?? pane?.cwd ?? null);
  renderUsageStatusItem(
    statusUsageEl,
    overlayRoot,
    { ...usage, session },
    Math.floor(Date.now() / 1000),
    openUsageSetup,
    openModelPicker,
  );
}
```
- **edit 4c** (`usagePopover.test.ts` imports). Old:
```ts
import { renderUsageBarNow, wireUsageRefresh } from "../../src/appStatusBar";
import type { RawSnapshot } from "../../src/appTypes";
import { publishSnapshot } from "../../src/snapshotBus";
```
New:
```ts
import { overlayRoot } from "../../src/appDom";
import { renderUsageBarNow, wireUsageRefresh } from "../../src/appStatusBar";
import type { RawSnapshot } from "../../src/appTypes";
import { publishSnapshot } from "../../src/snapshotBus";
import { closeActiveOverlay, openOverlay } from "../../src/ui/overlay";
```
- **edit 4d** (`usagePopover.test.ts` hoisted mocks). Old:
```ts
const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  appState: { snapshot: null as unknown, usagePayload: null as unknown },
}));
```
New:
```ts
const mocks = vi.hoisted(() => ({
  render: vi.fn(),
  appState: { snapshot: null as unknown, usagePayload: null as unknown },
  invokeOk: vi.fn(async (_cmd: string, _args: { paneId: string; events: unknown[] }) => true),
  notice: vi.fn(),
}));
```
- **edit 4e** (`usagePopover.test.ts` module mocks). Old:
```ts
vi.mock("../../src/appDom", () => ({ overlayRoot: {}, statusAgentCountsEl: {}, statusConnectionEl: {}, statusUsageEl: {} }));
vi.mock("../../src/appApi", () => ({ api: vi.fn() }));
```
New:
```ts
vi.mock("../../src/appDom", () => ({ overlayRoot: document.createElement("div"), statusAgentCountsEl: {}, statusConnectionEl: {}, statusUsageEl: {} }));
vi.mock("../../src/appApi", () => ({ api: vi.fn(), invokeOk: mocks.invokeOk, showErrorNotice: mocks.notice, showInfoNotice: mocks.notice }));
// The real module pulls in the whole terminal input graph.
vi.mock("../../src/appTerminalInput", () => ({ keyEvent: (code: unknown, modifiers: number) => ({ code, modifiers }) }));
```
- **edit 4f** (`usagePopover.test.ts`). Append at the end of the file. Old:
```ts
    expect(mocks.render.mock.calls[1][2].session.session.session_id).toBe("b");
  });
});
```
New:
```ts
    expect(mocks.render.mock.calls[1][2].session.session.session_id).toBe("b");
  });
});

describe("model picker on the badge", () => {
  type Snap = { focused_pane_id: string; panes: unknown[]; agents: { pane_id: string; agent: string; agent_status: string }[] };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.appendChild(overlayRoot);
    mocks.render.mockClear();
    mocks.invokeOk.mockClear();
    mocks.notice.mockClear();
    mocks.appState.usagePayload = { five_hour: null, seven_day: null, captured_at: 5, status: "ok", sessions: [] };
  });
  afterEach(() => {
    closeActiveOverlay();
    overlayRoot.remove();
    vi.useRealTimers();
  });

  function openPicker(agentStatus: string, agent = "claude"): { menu: HTMLElement; snap: Snap } {
    const snap: Snap = { focused_pane_id: "w1:p1", panes: [], agents: [{ pane_id: "w1:p1", agent, agent_status: agentStatus }] };
    mocks.appState.snapshot = snap;
    renderUsageBarNow();
    const calls = mocks.render.mock.calls;
    const onModelClick = calls[calls.length - 1][5] as (badge: HTMLElement) => void;
    const badge = document.createElement("button");
    badge.textContent = "Opus 5.5";
    onModelClick(badge);
    return { menu: overlayRoot.querySelector<HTMLElement>(".menu")!, snap };
  }

  it("checks the current model and keeps focus in the menu when a closing overlay focused the terminal", () => {
    const terminal = document.body.appendChild(document.createElement("textarea"));
    // Stands in for the usage popover: its close focuses the terminal capture.
    openOverlay(() => terminal.focus());
    const { menu } = openPicker("idle");
    expect(menu.querySelector(".menu-heading")?.textContent).toBe("Claude model");
    expect(menu.querySelector('[data-item-id="claude-opus-5-5"]')?.getAttribute("aria-checked")).toBe("true");
    expect(menu.contains(document.activeElement)).toBe(true);
    terminal.remove();
  });

  it("types /model <id> into the focused pane, then Enter 300 ms later", async () => {
    const { menu } = openPicker("idle");
    menu.querySelector<HTMLElement>('[data-item-id="claude-sonnet-5"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.invokeOk).toHaveBeenCalledTimes(1);
    const [cmd, args] = mocks.invokeOk.mock.calls[0];
    expect(cmd).toBe("send_input");
    expect(args.paneId).toBe("w1:p1");
    expect(args.events[args.events.length - 1]).toEqual({ TextCommit: "/model claude-sonnet-5" });
    await vi.advanceTimersByTimeAsync(299);
    expect(mocks.invokeOk).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.invokeOk).toHaveBeenCalledTimes(2);
    expect(mocks.invokeOk.mock.calls[1][1].events).toEqual([{ code: "Enter", modifiers: 0 }]);
  });

  it("disables every model, says why and keeps focus off the terminal when Claude is busy or absent", () => {
    for (const [status, agent, heading] of [
      ["working", "claude", "Wait until Claude is idle"],
      ["blocked", "claude", "Wait until Claude is idle"],
      ["idle", "codex", "The focused pane is not running Claude Code"],
    ]) {
      const { menu } = openPicker(status, agent);
      expect(menu.querySelector(".menu-heading")?.textContent).toBe(heading);
      expect(menu.querySelectorAll(".menu-item:not(.is-disabled)")).toHaveLength(0);
      expect(document.activeElement).toBe(menu);
      closeActiveOverlay();
    }
  });

  it("types nothing when Claude starts working before the pick", async () => {
    const { menu, snap } = openPicker("idle");
    snap.agents[0].agent_status = "working";
    menu.querySelector<HTMLElement>('[data-item-id="claude-sonnet-5"]')!.click();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.invokeOk).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith("Wait until Claude is idle");
  });

  it("types nothing when the focused pane changes before the pick", async () => {
    const { menu, snap } = openPicker("idle");
    snap.focused_pane_id = "w1:p2";
    menu.querySelector<HTMLElement>('[data-item-id="claude-sonnet-5"]')!.click();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.invokeOk).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith("The focused pane changed");
  });
});
```
- **lines**: 4a +5/−1; 4b +63/−1; 4c +2; 4d +2; 4e +3/−2; 4f +83
- **exec**: mechanical. The old and new text are exact, each old block is unique in its file, and no decision is left. Each edit has 3 or more lines, so route this step to Sonnet, not Haiku. `usagePopover.test.ts` has an uncommitted weekly-reset test ("reads 0% once the window has reset"): leave it as it is.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/usagePopover.test.ts && npx tsc --noEmit; echo "tsc exit $?"`. Expected: `Tests 27 passed (27)` (the baseline of 22 includes the uncommitted weekly-reset test), then `tsc exit 0`.
  - If `usagePopover.test.ts` fails at import, a module in the new chain touches a missing mock export when it loads. Fix it by adding that export to the matching `vi.mock` factory. Do not remove the import.

### step 5: sync llm_wiki
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\areas\usage-statusline.md`, `...\llm_wiki\CHANGELOG.md`, `...\llm_wiki\code_map.md`, `...\llm_wiki\shortcut-markers.md`
- **edit**:
  - **`usage-statusline.md`, Key files:**
    - Get fresh line numbers with `grep -n "function renderUsageStatusItem\|function openModelPicker\|async function switchModel\|function renderUsageBarNow\|function wireUsageRefresh" src/ui/statusbar.ts src/appStatusBar.ts`, and `grep -n "export" src/claudeModels.ts`.
    - Update the `statusbar.ts` row (`renderUsageStatusItem`) and the `appStatusBar.ts` row. Add `switchModel` and `openModelPicker` to the second.
    - Add a row: `src/claudeModels.ts` - `CLAUDE_MODELS`, `modelSwitchBlockReason`, `modelSwitchEvents`, `modelMenuItems` (with line numbers).
    - Add `tests/unit/claudeModels.test.ts` to the Test row.
  - **`usage-statusline.md`, line 38 (the model rule):** add one sentence: "With a click handler the badge is a `<button>`. See Model switch."
  - **`usage-statusline.md`, new section `## Model switch`** between "Pane mapping and display" and "Update tap". Write it in STE, one idea per sentence. Cover these facts:
    - A click, or Enter or Space, on the badge calls `openModelPicker`. An `openMenu` menu opens above the badge.
    - The menu lists `CLAUDE_MODELS`. The list is static: no CLI lists models, and Cowbell does not read the credentials file.
    - The item whose label equals the badge text has a check.
    - The gate: the focused pane agent has `agent` `claude` and `agent_status` `idle` or `done`. Otherwise all items are disabled and the heading gives the reason. `switchModel` checks the gate and the focused pane again at pick time.
    - The input: one `send_input` call with Ctrl+E, 64 Ctrl+U and `TextCommit` `/model <id>`. Then a 300 ms pause, then Enter in a second call. The pause copies herdr's `AGENT_PROMPT_SUBMIT_DELAY`.
    - The menu takes focus back after the overlay that it replaced focused the terminal.
    - The item closes its popover on a `focusout` that leaves the item, not on `blur`. A Tab from the item to the badge keeps the popover open.
    - Claude Code writes `"model"` to `~/.claude/settings.json`. Cowbell does not write it. The last menu item says that the pick becomes the default.
    - Claude asks "Switch model?" when the chat has history. The user answers it in the pane.
    - The badge updates through the `usage` event.
    - Limits: draft lines after the cursor survive and Claude rejects the name. More than about 32 draft lines before the cursor survive and are sent as a prompt. A display name with a suffix gets no check. Vim mode is not tested.
  - **`CHANGELOG.md`:** insert under `> One line per wiki update. Newest on top.` and its blank line, above the existing `## 2026-11-11 - model badge in the usage item`:
```
## 2026-11-11 - model picker on the model badge
- A click, Enter or Space on the `.usage-model` badge opens a model menu above it (`openModelPicker`, `appStatusBar.ts`). New `src/claudeModels.ts`: `CLAUDE_MODELS` (13 models, static), `modelSwitchBlockReason`, `modelSwitchEvents`, `modelMenuItems`.
- `switchModel` types Ctrl+E, 64 Ctrl+U and `/model <id>` with `send_input`, then Enter after 300 ms. It works only for a focused `claude` agent in `idle` or `done`. Otherwise the items are disabled and the heading gives the reason.
- Claude Code saves the pick as the default for new sessions in `~/.claude/settings.json`. The last menu item says so. Cowbell does not write the file.
- `wireUsageItemInteractions` closes the popover on a `focusout` that leaves `#status-usage`, not on `blur`. A Tab from the item to the badge no longer lands on the terminal.
- Tests: `claudeModels.test.ts`, `statusbar.test.ts` "model badge", `usagePopover.test.ts` "model picker on the badge". Pages updated: `areas/usage-statusline.md`, `code_map.md`, `shortcut-markers.md`.

```
  - **`code_map.md`, row 18:** change `` `src/appStatusBar.ts`, `` to `` `src/appStatusBar.ts`, `src/claudeModels.ts`, ``.
  - **`shortcut-markers.md`:** add a table row. Get the line with `grep -n "// shortcut:" src/claudeModels.ts`. The row: `| \`src/claudeModels.ts:<line>\` | Ctrl+E reaches only the cursor's line end; later draft lines trail the id and Claude rejects the name | a clear-input key in Claude Code |`
- **lines**: about +25/−4 in total
- **exec**: judgment. This step is prose, and the line references must be computed again after steps 3 and 4.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && grep -c "claudeModels" llm_wiki/areas/usage-statusline.md llm_wiki/code_map.md llm_wiki/CHANGELOG.md llm_wiki/shortcut-markers.md`. Expected: every count is 1 or more.

---

## Overall verify
```
cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/claudeModels.test.ts tests/unit/ui/statusbar.test.ts tests/unit/usagePopover.test.ts && npx vitest run; npx tsc --noEmit; echo "tsc exit $?"
```
Expected results:
- The 3 files pass with 72 tests.
- The full suite has about 1142 passed: the baseline of 1121 plus 21. If `tests/unit/fileViewer.test.ts` fails on its known 5 s timeout, run it alone again.
- The last line is `tsc exit 0`.

The live check is in **acceptance**. The main session runs it after a rebuild.

---

## Amendment 2 (2026-11-11): queue a pick while a switch runs

Source: code review finding "two picks within 300 ms overlap". The user chose to queue the later pick, not to refuse it. Steps 1-5 are applied. This amendment adds steps 6 and 7. Where it differs from the text above, this amendment wins.

**Decisions**
- **State design.** A pure reducer `nextModelSwitch(state, event)` goes in `claudeModels.ts`. It holds the rules: queue, latest wins, confirm, replay with checks, timeout, failure, same model. `appStatusBar.ts` keeps 2 module variables (the state and one timer) and does the input.
- **Done signal.** A switch runs from the pick until the tap reports the target `model.display_name` for the pane id of the pick (`sessionForPane(sessions, paneId, null)`, kind `pane` only, `src/usage.ts:198`). A timer is not the done signal: until the user answers "Switch model?", typed keys go into that dialog, and the digits in an id like `claude-fable-5-1` select its options. The 30 s timer only ends a switch that never confirms.
- **One switch at a time across all panes.** A pick in another pane waits too. This is the smallest state.
- **The gate while a switch runs (main-session call; resolves the planner's open question 3).** During Claude's "Switch model?" dialog, herdr may report the agent as `blocked` or `unknown`; no bundled rule clearly matches that dialog (`src/detect/manifests/claude.toml:136-224`). With the normal gate, the menu would then be disabled exactly when the user wants to queue. So while `modelSwitch.running` is set, only "not Claude" blocks the menu. This is safe: a queued pick types nothing until the confirm, and `sendModelSwitch` checks idle and focus again before it types.
- **Same-model pick** is a no-op with the notice "Already on <label>". It also keeps a same-model switch from being confirmed at once.

**UI strings (added)**
- Heading while a switch runs and the gate is open: `"Switching to <A>…"` (U+2026).
- Notices: `"<B> will switch after <A> is set"`, `"Already on <B>"`, `"<A> was not confirmed; dropped the queued <B>"`, `"Dropped the queued <B>"`.

**Contracts (added in `claudeModels.ts`)**
- `modelLabel(id: string): string`
- `IDLE_MODEL_SWITCH`
- `ModelPick = { paneId: string; id: string }`
- `ModelSwitchState = { running: ModelPick | null; queued: ModelPick | null }`
- `ModelSwitchEvent = { type: "pick"; pick; current } | { type: "usage"; sessions } | { type: "timeout" } | { type: "failed"; pick }`
- `nextModelSwitch(state, event): { state; send: ModelPick | null; notice: string | null }`
- `renderUsageBarNow` runs on every `usage` event (`src/appEvents.ts:68`), on the 30 s tick, and on a focus change (`src/appStatusBar.ts:289-300`). Step 6 feeds the queue there.

**Risks (added)**
- **No input ack** (accepted limit). `send_input` only writes the frame (`src-tauri/src/commands.rs:231`). The server drop paths reply nothing (herdr `src/server/headless.rs:2365-2382`, `src/server/pane_input.rs:330-333`). If the first batch is dropped but the Enter 300 ms later arrives, Claude submits the existing draft. This is rare: a handoff, a popup close, or a stalled PTY within 300 ms. A fix needs a server ack.
- **A confirm needs a tap session tied to the pane id.** With a stale `HERDR_PANE_ID` (badge from a `cwd` match), the switch never confirms. It runs 30 s, and a pick in that time is dropped with a notice. Upgrade: confirm by the badge `session_id`.
- **Picking the running target again** (A while A runs) queues A. After the confirm it becomes "Already on A".

**Edge cases (added)**
- The switch state lives at module level in `appStatusBar.ts`. It survives a focus change. The confirm looks up the running pick's own pane id, not the focused pane.
- A queued pick goes through the `pick` event again when the switch is confirmed. It gets the same-model check, then the focus and idle checks in `sendModelSwitch`.
- A `failed` event carries its pick. The reducer ignores it when the pick is not the running one (an older send).
- The switch state survives between tests in one file. The picker `afterEach` advances 30 s, so the timeout resets the state.

### step 6: queue a pick while a switch runs
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\claudeModels.ts`, `C:\Users\Reinaldo\Backend\herdr\gui\src\appStatusBar.ts`, `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\claudeModels.test.ts`, `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\usagePopover.test.ts`. All four files are LF. `statusbar.ts` does not change.
- **edit 6a** (`claudeModels.ts` imports). Old:
```ts
import type { RawAgent } from "./appTypes";
import { MODIFIER_CONTROL } from "./input/keymap";
import type { MenuItemSpec } from "./ui/menu";
```
New:
```ts
import type { RawAgent } from "./appTypes";
import { MODIFIER_CONTROL } from "./input/keymap";
import type { MenuItemSpec } from "./ui/menu";
import { sessionForPane, type SessionUsage } from "./usage";
```
- **edit 6b** (`claudeModels.ts`, append after `modelMenuItems`). Old:
```ts
  // Claude Code itself writes the pick to `~/.claude/settings.json`.
  items.push({ id: "default-note", label: "Also saved as the default for new sessions", disabled: true, separatorBefore: true });
  return items;
}
```
New:
```ts
  // Claude Code itself writes the pick to `~/.claude/settings.json`.
  items.push({ id: "default-note", label: "Also saved as the default for new sessions", disabled: true, separatorBefore: true });
  return items;
}

/** One pick: the pane to type into and the model id. */
export interface ModelPick {
  paneId: string;
  id: string;
}

/** `running` was typed into its pane and the tap has not confirmed it yet.
 * `queued` is the one pick that waits for `running`; the latest pick wins. */
export interface ModelSwitchState {
  running: ModelPick | null;
  queued: ModelPick | null;
}

export type ModelSwitchEvent =
  | { type: "pick"; pick: ModelPick; current: string }
  | { type: "usage"; sessions: readonly SessionUsage[] }
  | { type: "timeout" }
  | { type: "failed"; pick: ModelPick };

export interface ModelSwitchStep {
  state: ModelSwitchState;
  /** The pick to type now, or `null`. */
  send: ModelPick | null;
  notice: string | null;
}

export const IDLE_MODEL_SWITCH: ModelSwitchState = { running: null, queued: null };

/** The menu label of a model id, or the id itself when the catalog lacks it. */
export function modelLabel(id: string): string {
  return CLAUDE_MODELS.find((m) => m.id === id)?.label ?? id;
}

/** The trimmed `model.display_name` of the newest session that the tap tied
 * to `paneId`, or `null`. A cwd or latest match does not count. */
function paneModelLabel(sessions: readonly SessionUsage[], paneId: string): string | null {
  const match = sessionForPane(sessions, paneId, null);
  return match?.kind === "pane" ? match.session.model.display_name?.trim() || null : null;
}

/** The model switch queue. A switch runs from the pick until the tap reports
 * its model for its pane. Until then Claude can show "Switch model?", and
 * typed keys go into that dialog (digits in an id select its options), so a
 * time limit is no done signal. A pick in that time waits; the latest pick
 * wins. Pure: the caller owns the timer and the input. */
export function nextModelSwitch(state: ModelSwitchState, event: ModelSwitchEvent): ModelSwitchStep {
  const { running, queued } = state;
  switch (event.type) {
    case "pick": {
      const label = modelLabel(event.pick.id);
      // Also keeps a same-model switch from being confirmed at once.
      if (label === event.current.trim()) return { state, send: null, notice: `Already on ${label}` };
      if (running) {
        const notice = `${label} will switch after ${modelLabel(running.id)} is set`;
        return { state: { running, queued: event.pick }, send: null, notice };
      }
      return { state: { running: event.pick, queued: null }, send: event.pick, notice: null };
    }
    case "usage": {
      if (!running || paneModelLabel(event.sessions, running.paneId) !== modelLabel(running.id)) {
        return { state, send: null, notice: null };
      }
      if (!queued) return { state: IDLE_MODEL_SWITCH, send: null, notice: null };
      // Confirmed: the queued pick goes through "pick" again and gets the same-model check.
      const current = paneModelLabel(event.sessions, queued.paneId) ?? "";
      return nextModelSwitch(IDLE_MODEL_SWITCH, { type: "pick", pick: queued, current });
    }
    case "timeout": {
      if (!running) return { state, send: null, notice: null };
      const notice = queued ? `${modelLabel(running.id)} was not confirmed; dropped the queued ${modelLabel(queued.id)}` : null;
      return { state: IDLE_MODEL_SWITCH, send: null, notice };
    }
    case "failed": {
      // A failure from an older send must not end a newer switch.
      if (running !== event.pick) return { state, send: null, notice: null };
      return { state: IDLE_MODEL_SWITCH, send: null, notice: queued ? `Dropped the queued ${modelLabel(queued.id)}` : null };
    }
  }
}
```
- **edit 6c** (`appStatusBar.ts` import). Old:
```ts
import { modelMenuItems, modelSwitchBlockReason, modelSwitchEvents } from "./claudeModels";
```
New:
```ts
import {
  IDLE_MODEL_SWITCH,
  modelLabel,
  modelMenuItems,
  modelSwitchBlockReason,
  modelSwitchEvents,
  nextModelSwitch,
  type ModelPick,
  type ModelSwitchEvent,
  type ModelSwitchState,
} from "./claudeModels";
```
- **edit 6d** (`appStatusBar.ts`: replace `switchModel`). Old:
```ts
/** Types `/model <id>` into `paneId`, then Enter. Claude asks "Switch
 * model?" by itself when the chat has history; the user answers it in the pane. */
async function switchModel(paneId: string, id: string): Promise<void> {
  // Checked again: focus or the agent state can change while the menu is open.
  const reason =
    appState.snapshot?.focused_pane_id === paneId ? modelSwitchBlockReason(agentInPane(paneId)) : "The focused pane changed";
  if (reason) {
    showInfoNotice(reason);
    return;
  }
  const events = modelSwitchEvents(id, keyEvent);
  if (!events) {
    showErrorNotice(`Unsafe model id: ${id}`);
    return;
  }
  if (!(await invokeOk("send_input", { paneId, events }))) return;
  await new Promise((resolve) => window.setTimeout(resolve, MODEL_SUBMIT_DELAY_MS));
  await invokeOk("send_input", { paneId, events: [keyEvent("Enter", 0)] });
}
```
New:
```ts
/** A switch that the tap does not confirm in this time ends: the user answered
 * "No, go back", or the input failed. One timer, cleared on confirm. */
const MODEL_CONFIRM_TIMEOUT_MS = 30_000;

/** The running and queued model switch (`nextModelSwitch` in `claudeModels.ts`). */
let modelSwitch: ModelSwitchState = IDLE_MODEL_SWITCH;
let modelSwitchTimer: number | undefined;

/** Feeds one event to the switch queue, then shows its notice and types its pick. */
function applyModelSwitch(event: ModelSwitchEvent): void {
  const step = nextModelSwitch(modelSwitch, event);
  modelSwitch = step.state;
  if (!modelSwitch.running) window.clearTimeout(modelSwitchTimer);
  if (step.notice) showInfoNotice(step.notice);
  if (step.send) void sendModelSwitch(step.send);
}

/** Types `/model <id>` into the pick's pane, then Enter. Claude asks "Switch
 * model?" by itself when the chat has history; the user answers it in the pane. */
async function sendModelSwitch(pick: ModelPick): Promise<void> {
  // Checked when the keys go out: focus or the agent state can change while the
  // menu is open or while the pick waits in the queue.
  const reason =
    appState.snapshot?.focused_pane_id === pick.paneId
      ? modelSwitchBlockReason(agentInPane(pick.paneId))
      : "The focused pane changed";
  const events = reason ? null : modelSwitchEvents(pick.id, keyEvent);
  if (!events) {
    if (reason) showInfoNotice(reason);
    else showErrorNotice(`Unsafe model id: ${pick.id}`);
    applyModelSwitch({ type: "failed", pick });
    return;
  }
  window.clearTimeout(modelSwitchTimer);
  modelSwitchTimer = window.setTimeout(() => applyModelSwitch({ type: "timeout" }), MODEL_CONFIRM_TIMEOUT_MS);
  if (!(await invokeOk("send_input", { paneId: pick.paneId, events }))) {
    applyModelSwitch({ type: "failed", pick });
    return;
  }
  await new Promise((resolve) => window.setTimeout(resolve, MODEL_SUBMIT_DELAY_MS));
  if (!(await invokeOk("send_input", { paneId: pick.paneId, events: [keyEvent("Enter", 0)] }))) {
    applyModelSwitch({ type: "failed", pick });
  }
}
```
- **edit 6e** (`appStatusBar.ts`, `openModelPicker`; main-session gate change applied). Old:
```ts
  const paneId = appState.snapshot?.focused_pane_id ?? null;
  const reason = modelSwitchBlockReason(agentInPane(paneId));
  const items = modelMenuItems(badge.textContent ?? "", reason !== null, (id) => {
    if (paneId) void switchModel(paneId, id);
  });
  const rect = badge.getBoundingClientRect();
  const rootRect = overlayRoot.getBoundingClientRect();
  openMenu(overlayRoot, { left: 0, top: 0 }, items, {
    heading: reason ?? "Claude model",
    returnFocusTo: keyboardCaptureReturnTarget(),
  });
```
New:
```ts
  const paneId = appState.snapshot?.focused_pane_id ?? null;
  const agent = agentInPane(paneId);
  const running = modelSwitch.running;
  // While a switch runs, a pick only queues and is checked again before it types,
  // so only "not Claude" blocks it. Claude's "Switch model?" dialog may not read as idle.
  const reason = running && agent?.agent === "claude" ? null : modelSwitchBlockReason(agent);
  const current = badge.textContent ?? "";
  const items = modelMenuItems(current, reason !== null, (id) => {
    if (paneId) applyModelSwitch({ type: "pick", pick: { paneId, id }, current });
  });
  const rect = badge.getBoundingClientRect();
  const rootRect = overlayRoot.getBoundingClientRect();
  openMenu(overlayRoot, { left: 0, top: 0 }, items, {
    heading: reason ?? (running ? `Switching to ${modelLabel(running.id)}…` : "Claude model"),
    returnFocusTo: keyboardCaptureReturnTarget(),
  });
```
- **edit 6f** (`appStatusBar.ts`, `renderUsageBarNow`). Old:
```ts
export function renderUsageBarNow(): void {
  const usage = appState.usagePayload;
  const focusedPaneId = appState.snapshot?.focused_pane_id ?? null;
```
New:
```ts
export function renderUsageBarNow(): void {
  const usage = appState.usagePayload;
  // Every `usage` event and the 30 s tick come here, so a running model switch is confirmed here.
  applyModelSwitch({ type: "usage", sessions: usage.sessions ?? [] });
  const focusedPaneId = appState.snapshot?.focused_pane_id ?? null;
```
- **edit 6g** (`claudeModels.test.ts` import). Old:
```ts
import { CLAUDE_MODELS, modelMenuItems, modelSwitchBlockReason, modelSwitchEvents } from "../../src/claudeModels";
```
New:
```ts
import {
  CLAUDE_MODELS,
  IDLE_MODEL_SWITCH,
  modelMenuItems,
  modelSwitchBlockReason,
  modelSwitchEvents,
  nextModelSwitch,
  type ModelPick,
} from "../../src/claudeModels";
import type { SessionUsage } from "../../src/usage";
```
- **edit 6h** (`claudeModels.test.ts`, append). Old:
```ts
  it("passes the model id to onPick", () => {
    const onPick = vi.fn();
    modelMenuItems("", false, onPick).find((i) => i.id === "claude-haiku-4-5")?.onSelect?.();
    expect(onPick).toHaveBeenCalledWith("claude-haiku-4-5");
  });
});
```
New:
```ts
  it("passes the model id to onPick", () => {
    const onPick = vi.fn();
    modelMenuItems("", false, onPick).find((i) => i.id === "claude-haiku-4-5")?.onSelect?.();
    expect(onPick).toHaveBeenCalledWith("claude-haiku-4-5");
  });
});

describe("nextModelSwitch", () => {
  const sonnet: ModelPick = { paneId: "w1:p1", id: "claude-sonnet-5" };
  const haiku: ModelPick = { paneId: "w1:p1", id: "claude-haiku-4-5" };
  const tapSession = (pane_id: string | null, display_name: string): SessionUsage => ({
    session_id: "s",
    pane_id,
    captured_at: 1,
    cwd: "/repo",
    model: { display_name },
    effort_level: null,
    fast_mode: null,
    context: { used_pct: null, size: null },
    cost: { usd: null, duration_ms: null, api_duration_ms: null, lines_added: null, lines_removed: null },
  });

  it("ignores a failure from an older send", () => {
    const state = { running: sonnet, queued: haiku };
    expect(nextModelSwitch(state, { type: "failed", pick: { ...sonnet } })).toEqual({ state, send: null, notice: null });
  });

  it("ends a switch with nothing queued silently, on a timeout or a confirm", () => {
    const state = { running: sonnet, queued: null };
    const idle = { state: IDLE_MODEL_SWITCH, send: null, notice: null };
    expect(nextModelSwitch(state, { type: "timeout" })).toEqual(idle);
    expect(nextModelSwitch(state, { type: "usage", sessions: [tapSession("w1:p1", "Sonnet 5")] })).toEqual(idle);
  });

  it("does not confirm from a session that the tap did not tie to the pane", () => {
    const state = { running: sonnet, queued: haiku };
    expect(nextModelSwitch(state, { type: "usage", sessions: [tapSession(null, "Sonnet 5")] }).state).toBe(state);
  });
});
```
- **edit 6i** (`usagePopover.test.ts`, the picker `afterEach`). Old:
```ts
  afterEach(() => {
    closeActiveOverlay();
    overlayRoot.remove();
    vi.useRealTimers();
  });
```
New:
```ts
  afterEach(async () => {
    closeActiveOverlay();
    // Ends any running model switch: its 30 s timeout is the only reset of that module state.
    await vi.advanceTimersByTimeAsync(30_000);
    overlayRoot.remove();
    vi.useRealTimers();
  });
```
- **edit 6j** (`usagePopover.test.ts`, end of the file). Old:
```ts
  it("types nothing when the focused pane changes before the pick", async () => {
    const { menu, snap } = openPicker("idle");
    snap.focused_pane_id = "w1:p2";
    menu.querySelector<HTMLElement>('[data-item-id="claude-sonnet-5"]')!.click();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.invokeOk).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith("The focused pane changed");
  });
});
```
New:
```ts
  it("types nothing when the focused pane changes before the pick", async () => {
    const { menu, snap } = openPicker("idle");
    snap.focused_pane_id = "w1:p2";
    menu.querySelector<HTMLElement>('[data-item-id="claude-sonnet-5"]')!.click();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.invokeOk).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith("The focused pane changed");
  });

  // The queue: a pick while a switch runs waits until the tap confirms that switch.
  const ENTER = { code: "Enter", modifiers: 0 };
  const typed = (id: string) => ({ TextCommit: `/model ${id}` });
  function pick(menu: HTMLElement, id: string): void {
    menu.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!.click();
  }
  /** The last event of each `send_input` call: the typed text or Enter. */
  function sent(): unknown[] {
    return mocks.invokeOk.mock.calls.map(([, args]) => args.events[args.events.length - 1]);
  }
  function tapReports(paneId: string, displayName: string): void {
    mocks.appState.usagePayload = {
      five_hour: null,
      seven_day: null,
      captured_at: 5,
      status: "ok",
      sessions: [session({ session_id: "s1", pane_id: paneId, captured_at: 10, model: { display_name: displayName } })],
    };
    renderUsageBarNow();
  }

  it("queues a pick made while a switch runs and types it once the tap reports the target model", async () => {
    pick(openPicker("idle").menu, "claude-sonnet-5");
    await vi.advanceTimersByTimeAsync(300);
    const { menu } = openPicker("idle");
    expect(menu.querySelector(".menu-heading")?.textContent).toBe("Switching to Sonnet 5…");
    pick(menu, "claude-haiku-4-5");
    expect(mocks.notice).toHaveBeenCalledWith("Haiku 4.5 will switch after Sonnet 5 is set");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER]);
    tapReports("w1:p1", " Sonnet 5 ");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER, typed("claude-haiku-4-5"), ENTER]);
  });

  it("still queues while Claude shows its own dialog (not idle), and types once Claude is idle again", async () => {
    pick(openPicker("idle").menu, "claude-sonnet-5");
    await vi.advanceTimersByTimeAsync(300);
    const { menu, snap } = openPicker("blocked");
    expect(menu.querySelector(".menu-heading")?.textContent).toBe("Switching to Sonnet 5…");
    expect(menu.querySelectorAll(".menu-item:not(.is-disabled)").length).toBeGreaterThan(0);
    pick(menu, "claude-haiku-4-5");
    expect(mocks.notice).toHaveBeenCalledWith("Haiku 4.5 will switch after Sonnet 5 is set");
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER]);
    snap.agents[0].agent_status = "idle";
    tapReports("w1:p1", "Sonnet 5");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER, typed("claude-haiku-4-5"), ENTER]);
  });

  it("keeps only the latest queued pick", async () => {
    pick(openPicker("idle").menu, "claude-sonnet-5");
    pick(openPicker("idle").menu, "claude-haiku-4-5");
    pick(openPicker("idle").menu, "claude-opus-4-8");
    expect(mocks.notice).toHaveBeenLastCalledWith("Opus 4.8 will switch after Sonnet 5 is set");
    await vi.advanceTimersByTimeAsync(300);
    tapReports("w1:p1", "Sonnet 5");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER, typed("claude-opus-4-8"), ENTER]);
  });

  it("drops the queued pick with a notice when the tap does not confirm within 30 s", async () => {
    pick(openPicker("idle").menu, "claude-sonnet-5");
    pick(openPicker("idle").menu, "claude-haiku-4-5");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mocks.notice).toHaveBeenLastCalledWith("Sonnet 5 was not confirmed; dropped the queued Haiku 4.5");
    tapReports("w1:p1", "Sonnet 5");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER]);
    expect(openPicker("idle").menu.querySelector(".menu-heading")?.textContent).toBe("Claude model");
  });

  it("does nothing but a notice for the model that the badge already shows", async () => {
    pick(openPicker("idle").menu, "claude-opus-5-5");
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.notice).toHaveBeenCalledWith("Already on Opus 5.5");
    expect(mocks.invokeOk).not.toHaveBeenCalled();
    expect(openPicker("idle").menu.querySelector(".menu-heading")?.textContent).toBe("Claude model");
  });

  it("counts a confirm only from a session tied to the switching pane", async () => {
    pick(openPicker("idle").menu, "claude-sonnet-5");
    pick(openPicker("idle").menu, "claude-haiku-4-5");
    await vi.advanceTimersByTimeAsync(300);
    tapReports("w1:p2", "Sonnet 5");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER]);
    tapReports("w1:p1", "Sonnet 5");
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER, typed("claude-haiku-4-5"), ENTER]);
  });

  it("checks idle and focus again before it types a queued pick, and drops it with the reason", async () => {
    for (const [change, reason] of [
      ["working", "Wait until Claude is idle"],
      ["focus", "The focused pane changed"],
    ]) {
      mocks.invokeOk.mockClear();
      mocks.appState.usagePayload = { five_hour: null, seven_day: null, captured_at: 5, status: "ok", sessions: [] };
      pick(openPicker("idle").menu, "claude-sonnet-5");
      const { menu, snap } = openPicker("idle");
      pick(menu, "claude-haiku-4-5");
      await vi.advanceTimersByTimeAsync(300);
      if (change === "working") snap.agents[0].agent_status = "working";
      else snap.focused_pane_id = "w1:p2";
      tapReports("w1:p1", "Sonnet 5");
      await vi.advanceTimersByTimeAsync(300);
      expect(sent()).toEqual([typed("claude-sonnet-5"), ENTER]);
      expect(mocks.notice).toHaveBeenLastCalledWith(reason);
    }
  });

  it("ends the switch and drops the queued pick when send_input fails", async () => {
    mocks.invokeOk.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    pick(openPicker("idle").menu, "claude-sonnet-5");
    pick(openPicker("idle").menu, "claude-haiku-4-5");
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.notice).toHaveBeenLastCalledWith("Dropped the queued Haiku 4.5");
    expect(openPicker("idle").menu.querySelector(".menu-heading")?.textContent).toBe("Claude model");
  });
});
```
- **exec**: mechanical. The old and new text are exact, and each old block is unique in its file. Every edit except 6a and 6f has 3 or more lines, so route the step to Sonnet. The ellipsis in `"Switching to …"` is U+2026 in both the code and the test. Do not touch the uncommitted weekly-reset test in `usagePopover.test.ts`.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/claudeModels.test.ts tests/unit/usagePopover.test.ts && npx tsc --noEmit; echo "tsc exit $?"`. Expected: `Tests 50 passed (50)` (15 + 35; before this step 12 + 27), then `tsc exit 0`.

### step 7: sync llm_wiki for the queue
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\areas\usage-statusline.md`, `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\CHANGELOG.md`
- **edit 7a** (`usage-statusline.md`, Key files). Get fresh line numbers with `grep -n "function applyModelSwitch\|async function sendModelSwitch\|function openModelPicker\|function renderUsageBarNow\|function wireUsageRefresh" src/appStatusBar.ts` and `grep -n "^export" src/claudeModels.ts`. Then rewrite the two rows that start `` - `src/appStatusBar.ts` - `` and `` - `src/claudeModels.ts` - ``:
  - The appStatusBar row: `applyModelSwitch`, `sendModelSwitch`, `openModelPicker`, `renderUsageBarNow`, `wireUsageRefresh`.
  - The claudeModels row: add `modelLabel` and `nextModelSwitch`.
- **edit 7b** (`usage-statusline.md`, Model switch). Old:
```
- `switchModel` checks the gate and the focused pane again at pick time.
```
New:
```
- `sendModelSwitch` checks the gate and the focused pane again just before it types.
- A switch runs from the pick until the tap reports the target `model.display_name` for the pane id of the pick (`nextModelSwitch`, kind `pane` only). A timer is not the done signal. Until the user answers "Switch model?", typed keys go into that dialog, and digits in an id select its options.
- One switch runs at a time, across all panes. A pick in that time is queued. Only one pick waits, and the latest pick wins. A notice says "<B> will switch after <A> is set". The menu heading says "Switching to <A>…".
- While a switch runs, only "not Claude" disables the menu. Claude's "Switch model?" dialog may not read as idle, and a queued pick types nothing until the confirm.
- `renderUsageBarNow` feeds every `usage` event and the 30 s tick to the queue. The confirm runs the queued pick through the same path, with the same-model check and the gate checks.
- A switch that the tap does not confirm in 30 s ends. One `setTimeout` does this, and the confirm clears it. A queued pick is then dropped with a notice. A failed `send_input` also ends the switch and drops the queued pick.
- A pick of the model that the badge shows only gives the notice "Already on <label>".
```
- **edit 7c** (`usage-statusline.md`, limits). Old:
```
- Limit: Claude vim mode is not tested.
```
New:
```
- Limit: Claude vim mode is not tested.
- Limit: a pane without a tap session tied to its pane id (a stale `HERDR_PANE_ID`, a `cwd` match) never confirms. Its switch runs 30 s, and a pick in that time is dropped.
- Limit: no input ack. `send_input` writes the frame only (`src-tauri/src/commands.rs:231`). The server drop paths reply nothing (herdr `src/server/headless.rs:2365-2382`, `src/server/pane_input.rs:330-333`). If the first batch is dropped but the Enter 300 ms later arrives, Claude submits the existing draft. This is rare: a handoff, a popup close, or a stalled PTY within 300 ms. A fix needs a server ack.
```
- **edit 7d** (`CHANGELOG.md`, the existing entry "2026-11-11 - model picker on the model badge", edited in place). Old:
```
- A click, Enter or Space on the `.usage-model` badge opens a model menu above it (`openModelPicker`, `appStatusBar.ts`). New `src/claudeModels.ts`: `CLAUDE_MODELS` (13 models, static), `modelSwitchBlockReason`, `modelSwitchEvents`, `modelMenuItems`.
- `switchModel` types Ctrl+E, 64 Ctrl+U and `/model <id>` with `send_input`, then Enter after 300 ms. It works only for a focused `claude` agent in `idle` or `done`. Otherwise the items are disabled and the heading gives the reason.
```
New:
```
- A click, Enter or Space on the `.usage-model` badge opens a model menu above it (`openModelPicker`, `appStatusBar.ts`). New `src/claudeModels.ts`: `CLAUDE_MODELS` (13 models, static), `modelSwitchBlockReason`, `modelSwitchEvents`, `modelMenuItems`, `modelLabel`, `nextModelSwitch`.
- `sendModelSwitch` types Ctrl+E, 64 Ctrl+U and `/model <id>` with `send_input`, then Enter after 300 ms. It works only for a focused `claude` agent in `idle` or `done`. Otherwise the items are disabled and the heading gives the reason.
- One switch runs at a time, until the tap reports the target model for that pane (`nextModelSwitch`). A pick in that time waits in a one-slot queue, and the latest pick wins. The queued pick runs after the confirm, with the same checks. No confirm in 30 s, or a failed `send_input`, drops the queued pick with a notice. A pick of the model that the badge shows only gives a notice.
- Limit: `send_input` has no ack. If the first batch is dropped but the Enter arrives, Claude submits the draft.
```
- **exec**: judgment. The line references in 7a must be computed again. 7b to 7d are exact text.
- **verify**: `cd /c/Users/Reinaldo/Backend/herdr/gui && grep -c "nextModelSwitch" llm_wiki/areas/usage-statusline.md llm_wiki/CHANGELOG.md; grep -c "switchModel" llm_wiki/areas/usage-statusline.md llm_wiki/CHANGELOG.md; grep -c "^## 2026-11-11 - model picker on the model badge" llm_wiki/CHANGELOG.md`. Expected: `nextModelSwitch` 1 or more in each file; `switchModel` 0 in each file; the heading count is `1`.

### Amendment 2: acceptance (supersedes the counts and live check 6 above)
- Offline: the 3 files pass with 15 + 33 + 35 = 83 tests. The full suite has about 1153 tests (1121 + 32). `tsc exit 0`.
- Live check 6, queue during the dialog: in a Claude pane with chat history, pick A. While Claude shows "Switch model?", open the menu and pick B.
  - Expect the heading "Switching to A…", the notice "B will switch after A is set", and nothing typed into the dialog.
  - Answer Yes. Expect the badge to show A, then B to run on its own. A second "Switch model?" can appear.
- Live check 7, timeout: pick A, and while the dialog shows, queue B. Answer "No, go back". After 30 s, expect the notice "A was not confirmed; dropped the queued B", and the next menu heading "Claude model".
- Live check 8: run `/model <original id>` to restore your default. The pick changed `settings.json`.

---

## Amendment 3 (2026-11-11): review of steps 6-7

- Measured in a throwaway pane (Claude Code 2.1.322): herdr reports the "Switch model?" dialog as `agent_status` `done`. The tap writes `display_name` `"Haiku 4.5"` for `claude-haiku-4-5`. So review finding 1 (confirm before idle) does not occur, and the catalog labels match for Opus 5.5, Sonnet 5.5, Sonnet 5 and Haiku 4.5.
- Fix (review finding 2): `modelSwitchEntering` in `appStatusBar.ts`. `applyModelSwitch` skips `usage` events until the running pick's Enter is sent, then `sendModelSwitch` checks the latest tap data. Built inline (under 100 lines).
- Tests added in `usagePopover.test.ts`: the early confirm waits for the Enter (a mutation check removed the guard and this test failed), a queued pick gets its own 30 s, and a queued pick of the switching model becomes "Already on".
- Known limit (review finding 3): after the 30 s timeout with the dialog still open, the next pick passes the gate and types into the dialog. Recorded in `llm_wiki/areas/usage-statusline.md`.
- Counts: the 3 files pass with 86 tests (15 + 33 + 38).
