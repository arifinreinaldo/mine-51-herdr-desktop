# Spec: Cowbell polish round (model picker bug + 4 polish slices)

## Header

**goal** — The model picker in the Chat message box never goes missing while Claude runs, and the places used most (Chat, kanban, tab strip, sidebar) give immediate feedback and short, cheap motion.

**bug root cause (slice 1)** — In `gui/`, by design, plus one factor outside the repo.
- The label hides whenever no model is known: `gui/src/ui/modelMenu.ts:47` (`button.hidden = use === null`).
- `chat.use` is `null` in every session with no reply yet: at open (`gui/src/appChat.ts:1149`) and after every session change, including `/clear` and a `/resume` row (`gui/src/appChat.ts:560`, `use: null`).
- The only fallback is the status-line tap (`gui/src/appChat.ts:343-345`). On this Mac it never has data: `~/.claude/herdr-usage/` does not exist, and the installed `~/.claude/statusline/herdr-usage.sh` (dated Oct 3, 1781 bytes) has no `herdr-usage-tap` marker, so it is older than v3 and writes only the legacy file (keys `captured_at`, `rate_limits`). That part is outside `gui/` and outside the repo.
- Result: the picker is missing from a new Claude session, after `/clear`, and after any session change, until the first reply lands. It is present in every session that has a reply. That matches "sometimes missing".
- Evidence: 18 of 169 local session files contain zero assistant lines, so `modelUse` returns `null` for them. The new unit tests in step 1.1 reproduce the path and fail before the fix. Not reproduced in the running app; the live check in slice 1 does that.

Hypotheses ruled out:

| Hypothesis | Ruled out by |
|---|---|
| `labelOf` cannot parse the model id | 17,763 assistant lines in local transcripts: every id matches, except 5 `<synthetic>`, which only skip |
| The 200-line tail has no assistant line | 0 of 169 files |
| Rust `slim` drops `model` or `effort` | `src-tauri/src/transcript.rs:474,483`, test `slim_keeps_the_model_and_the_effort` (`:1039`) |
| Line trims drop the model (`trimHidden`, `store`, `newer`) | `appChat.ts:261` keeps the last value (`modelUse(lines) ?? chat.use`); only `:560` sets `null` |
| CSS hides it in a narrow pane | Only `.chat__model[hidden]` (`style.css:5352`); the 560 px query hides the effort word only (`style.css:6616-6619`) |
| The view cache gets stuck | `modelMenu.set` compares the JSON of the whole state |
| Tap data is there but drawn late | `tick` redraws every 1.5 s (`appChat.ts:1033` to `drawQueue` to `drawModel`); the data is absent, not late |

**constraints** — `gui/` only. No change to `../src`, the wire protocol, Rust, or dependencies. No commit, no push, no install to `/Applications`. Build on the uncommitted work; never revert it. If an `old` text below does not match exactly once, stop and report; do not improvise.

**off-limits files** — everything outside `gui/`; `gui/src-tauri/**`; `gui/src/chat/answer.ts`; `gui/tests/unit/chat/answer.test.ts`; `gui/src/render/**`; `~/.claude/**`. `gui/llm_wiki/areas/chat.md` and `gui/tests/unit/chat/appChat.test.ts` carry uncommitted work: add to them, change no existing line except those named here.

**deliverables** — touch only:
- Slice 1: `src/chat/model.ts`, `src/ui/modelMenu.ts`, `src/appChat.ts`, `tests/unit/modelMenu.test.ts`, `tests/unit/chat/appChat.test.ts`, `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- Slice 2: `src/ui/chatView.ts`, `src/style.css`, `tests/unit/chat/chatView.test.ts`, `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- Slice 3: `src/ui/kanbanView.ts`, `src/style.css`, `tests/unit/kanban/kanbanView.test.ts`, `llm_wiki/areas/kanban.md`, `llm_wiki/CHANGELOG.md`
- Slice 4: `src/style.css`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/CHANGELOG.md`
- Slice 5: `src/ui/tabs.ts`, `tests/unit/ui/tabs.test.ts`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/CHANGELOG.md`

All paths are under `/Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui/`.

**contracts**
- `ModelLabelState.use` (`src/ui/modelMenu.ts:6-13`): `null` still hides the label. New: `{ model: "", effort: null }` means "not known"; the label reads `Model`, title `Model`, and the menu opens with nothing checked. `ChatView.setModel` keeps its signature.
- No IPC command, event, JSON key or Rust signature changes.
- New CSS names: `chat-rise`, `kanban-badge` (keyframes), `.kanban__empty--<kind>`. New TS names: `NEW_ROWS`, `NEW_MS`, `EASE_OUT`, `queuedIds` (`chatView.ts`), `TAB_GLIDE_MS`, `glideTabs` (`tabs.ts`).

**edge cases**
- No session id from herdr (`listed` is `none` or `failed`, `appChat.ts:240`): the label shows `Model`; `set_claude` needs no session id.
- A new session whose transcript file does not exist yet: the read fails with `not_found`, `answered` becomes true (`appChat.ts:512-513`), the label shows `Model`.
- Effort picked while the model is unknown: `changeClaude` leaves `use` alone (`appChat.ts:792`), so the label stays `Model` until a model pick or the first reply. Accepted.
- `/clear` typed in the terminal, not in Chat: `clearing` is false, so the label falls back to `Model`.
- Suspended or ended Claude: the whole message box hides (`chatView.ts:1540`), so the label needs no rule of its own.
- A long read (more than 12 new rows), a first draw and an older page get no row fade.
- Kanban: a new card must not get the moved tint; an existing test asserts it (`tests/unit/kanban/kanbanView.test.ts:19-26`).

**counterintuitive** (all verified in a scratch copy)
- A CSS animation on a row class replays every time a hidden Chat shows again, because `display: none` to shown restarts animations. Rows and queue rows therefore use one-shot `element.animate`, as `kanbanView.ts:50-53` and `reveal`/`wipe` already do.
- `for (const el of nodeList)` fails `tsc` here: `tsconfig.json` has `"lib": ["ES2020", "DOM"]` without `DOM.Iterable`. Use `.forEach` or `Array.from`.
- `.btn` also matches `.btn--primary`. A pressed rule for `.btn` must exclude it or the Send button loses its colour.
- `:active` on a sidebar row also fires for a press in its file tree and on its X, because `.ws-files` is inside `.ws` (`sidebar.ts:296`).
- The global `prefers-reduced-motion` rule (`style.css:3665-3672`) covers CSS motion only. `animate` calls need the `matchMedia` guard (`noSweep`, `chatView.ts:1467`).
- The sidebar width must not animate: each frame would resize the terminal and send `resize` to herdr.
- jsdom has no `animate`, no `matchMedia`, and does not clamp `scrollLeft`. The scroll keep of slice 5 cannot be proven offline.
- `tests/unit/ui/sidebarStyle.test.ts` reads `src/style.css` as text and takes the first rule with an exact selector. Do not add an earlier rule with the selector `.ws`, `.ws::before`, `.ws.is-selected` or `.sidebar-strip .ws`.
- `herdr agent list` takes under 10 ms here, so today the Chat loading state flashes for a few frames on each first open.
- `HERDR_ENV=1` on this machine: run the slow `npm run check` in a Herdr pane, per the user's global rules.

**rejected alternative** — Read the default model from `~/.claude/settings.json` with a new Rust command. It adds Rust, a new IPC command and a second reader of a file that only `statusline.rs` touches today, and it is still wrong for `claude --model`. Also rejected: keep the last model across every session change (wrong when another Claude starts in the pane; the existing test "forgets it with the session" guards that).

**ui direction** — Operate mode. Motion gives feedback or keeps place; none is decoration.
- Focal moment: none added. The model-switch card stays the one authored moment.
- Continuity: tabs glide after close, move or rename; queued message rises out of the message box.
- Feedback: pressed fills; new rows fade in; pill, question card and kanban badge arrive.
- Timing: 100 to 240 ms. Easing `cubic-bezier(0.16, 1, 0.3, 1)`, the value already in `kanbanView.ts:45`.
- Budget: opacity and transform only. Nothing touches `src/render/**` or the terminal canvas. No timers, no rAF loops, no new listeners.
- Entry fades of overlays stay `.mac`-scoped, as commit `a6adb034` set. Chat content motion is unscoped, as the trash can and git card are.

**acceptance**
- Offline: `cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npx tsc --noEmit && npx vitest run` gives `Test Files  122 passed (122)` and `Tests  1952 passed (1952)` (baseline 1945 plus 7 new).
- Live: `cd gui && npm run tauri dev`, then the by-eye check of each slice, in a focused window.
- Planner baseline: `cargo fmt --check` exits 0. Clippy and `cargo test` were not run by the planner.

**smallest-change check**
- 1.2: two view lines and one controller line replace "hide" with a nameless label; no new state field.
- 1.3: one expression keeps a value that `/clear` does not change.
- 2.2: two `animate` calls reuse `noSweep`; no class, no CSS, no cleanup code.
- 2.3: three CSS rules; no JS.
- 3.2: one template string gives CSS its hook.
- 3.3, 4.1: CSS only.
- 5.2: 13 lines mirror `moveFrom` in `kanbanView.ts`; a shared helper for two users is not worth a module.

**verified** — Every edit below was applied to a scratch copy of the working tree. There, `tsc --noEmit` exits 0, the full unit suite passes (122 files, 1952 tests), `vite build` succeeds, and each new test fails before its fix. Reference diffs (read-only aid, may vanish on reboot; this spec is authoritative):
- `/private/tmp/claude-501/s/863179318535/scratchpad/ref/cowbell-polish-src.diff`
- `/private/tmp/claude-501/s/863179318535/scratchpad/ref/cowbell-polish-tests.diff`

**ranking evidence** — commits per file since 2026-12-10: `style.css` 23, `chatView.ts` 13, `appChat.ts` 13, `sidebar.ts` 6, `appKanban.ts` 6, `kanbanView.ts` 5. Chat first; kanban required by the coordinator; pressed states cover tabs and sidebar; tab strip last.

---

## Slice 1 — Model picker never goes missing (bug)

**User sees** — A session with no reply shows `Model` with the menu. After `/clear` the label keeps the model and effort.
**Risk** — Low. Two view lines, two controller lines.

### step 1.1 — failing tests first
- files: `tests/unit/modelMenu.test.ts`, `tests/unit/chat/appChat.test.ts`
- edit A (`modelMenu.test.ts`): insert before the line `  it("is off during a change", () => {`:
```ts
  it("keeps a label and its menu when the model is not known", () => {
    label.set({ ...base, use: { model: "", effort: null } });
    expect(label.el.hidden).toBe(false);
    expect(label.el.textContent).toBe("Model");
    expect(label.el.title).toBe("Model");
    label.el.click();
    expect(menu()!.querySelectorAll('[aria-checked="true"]')).toHaveLength(0);
    item("Sonnet 5.6").click();
    expect(onModel).toHaveBeenCalledExactlyOnceWith("claude-sonnet-5-6");
  });

```
- edit B (`appChat.test.ts`): old
```ts
      await settle();
      expect(label().use).toBeNull();
    });
```
new
```ts
      await settle();
      expect(label().use).toEqual({ model: "", effort: null });
    });

    it("hides the label only during the first read, and keeps it in a session with no reply", async () => {
      const first = deferred<unknown>();
      mocks.invoke.mockReturnValueOnce(first.promise);
      await open();
      expect(label().use).toBeNull();
      first.resolve(chunk([0]));
      await settle();
      expect(label().use).toEqual({ model: "", effort: null });
    });
```
- edit C (`appChat.test.ts`): insert before the line `  it("wipes one time for /clear, and shows Cleared", async () => {`:
```ts
  it("keeps the model of the label after /clear", async () => {
    let id = "s-p1";
    mocks.listAgents.mockImplementation(async () => [session("p1", id)]);
    const reply = { offset: 1, entry: { type: "assistant", effort: "high", message: { model: "claude-opus-5-6", content: [] } } };
    mocks.invoke.mockImplementation(async (cmd: string, args: { sessionId?: string; op?: { op: string } }) => {
      if (cmd !== "herdr_cli") return args.sessionId === "s-p1" ? chunk([], { replace: true, end: 2, lines: [reply] }) : chunk([], { end: 1 });
      return args.op?.op === "claude_screen" ? "prompt" : null;
    });
    const use = (): unknown => (view().setModel.mock.lastCall?.[0] as { use: unknown }).use;
    await settle(1500); // the poll reads the reply
    expect(use()).toEqual({ model: "Opus 5.6", effort: "high" });
    await send("/clear");
    id = "s-new";
    await settle(3000);
    expect(reads().at(-1)).toMatchObject({ sessionId: "s-new" });
    expect(use()).toEqual({ model: "Opus 5.6", effort: "high" });
  });

```
- lines: A +11; B +11 -1; C +19
- exec: mechanical — exact inserts at unique anchors.
- verify: `cd gui && npx vitest run tests/unit/modelMenu.test.ts tests/unit/chat/appChat.test.ts` gives `Tests  4 failed | 149 passed (153)`.

### step 1.2 — a nameless label instead of a hidden one
- files: `src/chat/model.ts`, `src/ui/modelMenu.ts`, `src/appChat.ts`
- edit (`model.ts`): `  /** For example `Opus 5.6`. */` becomes `  /** For example `Opus 5.6`. Empty: the model is not known, and the label has no name. */`
- edit (`modelMenu.ts`): `el("span", "chat__model-name", use.model)` becomes `el("span", "chat__model-name", use.model || "Model")`
- edit (`modelMenu.ts`): ``button.title = `Model ${use.model}${effort}`;`` becomes ``button.title = use.model ? `Model ${use.model}${effort}` : "Model";``
- edit (`appChat.ts`, in `drawModel`): old
```ts
  const use = chat.use ?? (name ? { model: name, effort: toEffort(tap?.effort_level) } : null);
```
new
```ts
  // Without a name, the label still opens the menu. It hides only until the first read ends.
  const loaded = sessionId === null ? chat.listed !== "waiting" : chat.answered;
  const use = chat.use ?? (name ? { model: name, effort: toEffort(tap?.effort_level) } : loaded ? { model: "", effort: null } : null);
```
- lines: 2 + 4 + 4
- exec: mechanical — exact one-line replacements.
- verify: `cd gui && npx vitest run tests/unit/modelMenu.test.ts` gives `Tests  11 passed (11)`.

### step 1.3 — `/clear` keeps the model in the label
- files: `src/appChat.ts`
- edit (in `useSession`): `gitClosed: null, use: null, end: null,` becomes `gitClosed: null, use: chat.cleared ? chat.use : null, end: null,`
- lines: 2
- exec: mechanical.
- verify: `cd gui && npx vitest run tests/unit/modelMenu.test.ts tests/unit/chat/appChat.test.ts && npx tsc --noEmit` gives `Tests  153 passed (153)` and exit 0.
- support: in local transcripts, 54 of 61 sessions that start with `/clear` have the same model and effort as the session before. The 7 others have gaps of minutes to days, so the link is a guess or a `/model` came between. The next reply corrects the label either way (`appChat.ts:261`).

### step 1.4 — wiki
- files: `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- edit (`chat.md`, section "Model and effort"): replace the sentence `Else it hides.` at the end of the first bullet with `Else it shows "Model" with no name, and the menu still opens.` Then add these bullets directly below that bullet:
```
- The label hides only until the first read of a session ends (`drawModel` in `appChat.ts`).
- A `/clear` from Chat keeps the model and the effort in the label, because Claude keeps them. Each other change of the session forgets them.
- A tap script without the line `herdr-usage-tap v3` writes no session file. Then the status line data names no model. See [[usage-statusline]].
```
- edit (`CHANGELOG.md`): insert after the line `> One line per wiki update. Newest on top.`:
```

## 2027-01-01 — The model label does not hide
- A session with no reply shows "Model", and the menu still opens. `/clear` keeps the model in the label. See [[chat]].
```
- lines: 5 + 3
- exec: mechanical.
- verify: `cd gui && grep -c 'Else it hides' llm_wiki/areas/chat.md` gives `0`.

**Live check** — Before the fix: open a Claude pane, type `/clear` in Chat; the label next to Send disappears. After: it stays (for example `Sonnet 5.6 Medium`). Start a new `claude` in a new pane: the box shows `Model`, the menu opens, a pick sets the name.

---

## Slice 2 — Chat arrivals move (rank 1)

**User sees** — New rows fade in. A queued message rises out of the box. The "new messages" pill and the question card rise in. The "/" menu fades on macOS. The "Opening the chat" state no longer flashes.
**Risk** — Low to medium. `setItems` is the hot path of Chat; the change is one pass over rows and one `animate` call per new row, at most 12.
**Evidence** — rows appear with no motion (`chatView.ts:1082-1092`); queue rows are rebuilt with none (`:1383-1431`); pill `hidden` toggle only (`:604`, `style.css:4828-4848`); `.chat-slash` is not `.menu`, so it misses the fade of `style.css:3643-3646`; loading state drawn at once (`chatView.ts:1809`, `:1460`).

### step 2.1 — failing tests first
- files: `tests/unit/chat/chatView.test.ts`
- edit A: insert after the line `const canvasOf = (tile: Element): HTMLCanvasElement => tile.querySelector("canvas")!;`:
```ts
/** jsdom has no `animate`. This gives the text of each node that moves during `run`. */
const moved = (run: () => void): (string | null)[] => {
  const nodes: (string | null)[] = [];
  HTMLElement.prototype.animate = function (this: HTMLElement) {
    nodes.push(this.textContent);
    return {} as Animation;
  };
  try {
    run();
  } finally {
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  }
  return nodes;
};
```
- edit B: insert before `  it("keeps the open state of a row, and starts a diff closed", async () => {`:
```ts
  it("fades in the rows that come after the rows on the screen, but no first draw, older page or long read", () => {
    expect(moved(() => show(text("b"), text("c")))).toEqual([]);
    expect(moved(() => show(text("a"), text("b"), text("c"), text("d")))).toEqual(["d"]);
    const many = Array.from({ length: 13 }, (_, i) => text(`e${i}`));
    expect(moved(() => show(text("a"), text("b"), text("c"), text("d"), ...many))).toEqual([]);
  });

```
- edit C: insert before `  it("shows each state", () => {` (the one followed by `queue({ sendingId: 0, status: "idle" });`):
```ts
  it("moves only a message that is new in the queue", () => {
    queue({ messages: messages.slice(0, 2) });
    expect(moved(() => queue({ sendingId: 0 }))).toEqual(["create triangleSend now"]);
  });

```
- lines: +14, +7, +5
- exec: mechanical.
- verify: `cd gui && npx vitest run tests/unit/chat/chatView.test.ts` gives `Tests  2 failed | 118 passed (120)`.

### step 2.2 — one-shot motion for new rows and queued messages
- files: `src/ui/chatView.ts`
- edit 1: after `const WIPE_MS = 420;` add
```ts
/** More new rows than this show with no fade: each fade is a layer for a moment. */
const NEW_ROWS = 12;
const NEW_MS = 160;
const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
```
- edit 2 (in `setItems`): old
```ts
    // A stable node must not move: a move drops the text selection.
    let cursor = olderButton.nextElementSibling;
    for (const { key, sig, isMark, make } of rows) {
```
new
```ts
    // The rows after the rows on the screen fade in. A first draw and an older page have none.
    let lastHeld = -1;
    rows.forEach((row, i) => {
      if (nodes.has(row.key)) lastHeld = i;
    });
    const fades = lastHeld >= 0 && rows.length - 1 - lastHeld <= NEW_ROWS && !noSweep();
    // A stable node must not move: a move drops the text selection.
    let cursor = olderButton.nextElementSibling;
    for (const [i, { key, sig, isMark, make }] of rows.entries()) {
```
- edit 3 (same loop): old
```ts
      column.insertBefore(node, cursor);
      nodes.set(key, { sig, node, isMark });
```
new
```ts
      column.insertBefore(node, cursor);
      nodes.set(key, { sig, node, isMark });
      // Only the opacity: the scroll place reads the position of a row.
      if (!held && fades && i > lastHeld) node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: NEW_MS, easing: "ease-out" });
```
- edit 4: after `  let queueSig = "";` add
```ts
  /** The messages of the last draw. Another message rises out of the message box. */
  let queuedIds: readonly number[] = [];
```
- edit 5 (in `setQueue`): after `    queueEl.replaceChildren(...parts);` add
```ts
    if (!noSweep()) {
      rows.forEach((row, i) => {
        if (!queuedIds.includes(messages[i].id)) row.animate?.([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: NEW_MS, easing: EASE_OUT });
      });
    }
    queuedIds = messages.map((m) => m.id);
```
- lines: +4, +7 -1, +2, +2, +6
- exec: mechanical — exact text, each anchor occurs once.
- verify: `cd gui && npx vitest run tests/unit/chat && npx tsc --noEmit` gives 0 failed (chatView `120 passed`) and exit 0.

### step 2.3 — CSS arrivals
- files: `src/style.css`
- edit 1: directly after the `.chat__pill:hover { ... }` block add
```css

/* The pill and the card of a question rise in when they show. `translate` leaves the `transform` of the pill alone. */
.chat__pill,
.chat__footer.is-blocked {
  animation: chat-rise 180ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes chat-rise {
  from {
    opacity: 0;
    translate: 0 6px;
  }
}
```
- edit 2: directly after the block `.chat__state .codicon {\n  font-size: 24px;\n}` add
```css

/* A fast read shows no loading state: it waits 200 ms, then it fades in. */
.chat__state:has(.codicon-loading) {
  animation: chat-live-step 200ms ease-out 200ms both;
}
```
- edit 3: old
```css
.mac .menu,
.mac .popover-layer {
  animation: mac-fade 100ms ease-out;
}
```
new
```css
.mac .menu,
.mac .popover-layer,
.mac .chat-slash {
  animation: mac-fade 100ms ease-out;
}
```
- lines: +13, +5, +2 -1
- exec: mechanical.
- verify: `cd gui && grep -cE 'chat-rise|\.mac \.chat-slash|chat__state:has\(\.codicon-loading\)' src/style.css` gives `4`.

### step 2.4 — wiki
- files: `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- edit (`chat.md`): insert before the line `## Security`:
```
## Motion
- A row that comes after the rows on the screen fades in (`setItems`). A first draw, an older page and a read with more than 12 new rows have no fade.
- A message that is new in the queue rises in (`setQueue`).
- Both use `animate` one time. A Chat that shows again does not play them again.
- The "new messages" pill and the card of a question rise in each time they show (`chat-rise` in `style.css`).
- The loading state waits 200 ms, then it fades in. A fast read shows none.
- On macOS, the "/" menu fades in, as the other menus do.
- With reduced motion, `noSweep` stops the `animate` calls. The `prefers-reduced-motion` rule for `*` in `style.css` stops the CSS motion.

```
- edit (`CHANGELOG.md`): insert after the line `> One line per wiki update. Newest on top.`:
```

## 2027-01-01 — Chat arrivals move
- New rows fade in, a queued message and the question card rise in, and the loading state waits 200 ms. See [[chat]].
```
- lines: +10, +3
- exec: mechanical.
- verify: `cd gui && grep -c '^## Motion' llm_wiki/areas/chat.md` gives `1`.

**Live check** — Send a message while Claude works: it rises into the queue tray. Watch a turn: each new row fades in, nothing jumps, typing stays instant. Scroll up during a turn: the pill rises in. Trigger a permission prompt: the card rises out of the box. Type `/`: the menu fades (macOS). Switch away and back: old rows do not fade again. Open a Chat for the first time: no spinner flash.

---

## Slice 3 — Kanban (required)

**User sees** — The Blocked badge on the board button grows in when a card starts to wait. A workspace switch with the board open no longer flashes "Loading…".
**Risk** — Low.

Audit of the moments, with the verdict for each:

| Moment | Today | Action |
|---|---|---|
| Board open | `mac-fade` 140 ms on macOS (`style.css:3649`) | keep |
| Board close | instant (`appKanban.ts` `closeKanban`) | keep: the fastest exit, never delays the terminal |
| Card moves column, status running/blocked/done | glide 280 ms and tint 1100 ms (`kanbanView.ts:213-226`, `style.css:4526-4547`) | keep |
| Progress bar | fill animates (`kanbanView.ts:221-224`) | keep |
| Plan / show / open click | board closes at once, a notice says what starts (`kanbanPlan.ts:147`); pressed state exists (`style.css:4476`) | keep |
| Run and Finish drag | lift shadow, lane tint, drop label, glide home | keep |
| Card becomes blocked | badge pops with no motion (`appKanban.ts` `render`: `kanbanBadgeEl.hidden = blocked === 0`) | step 3.3 |
| Loading | `onSnapshot` sets `loaded = loading` and renders at once, so "Loading…" flashes until the read ends a few ms later | steps 3.2, 3.3 |
| No board | teaches `/kanban init` | keep |
| A new card | deliberately no tint (`kanbanView.test.ts:19-26`) | keep |
| Board button press | no pressed state | slice 4 |

### step 3.1 — failing test first
- files: `tests/unit/kanban/kanbanView.test.ts`
- edit: insert before `it("knows when the user holds a card", () => {`:
```ts
it("marks the loading note, so the style can wait before it shows", () => {
  renderKanban(host, { kind: "loading" }, actions);
  expect(host.querySelector(".kanban__empty--loading")?.textContent).toBe("Loading…");
  renderKanban(host, { kind: "noWorkspace" }, actions);
  expect(host.querySelector(".kanban__empty--loading")).toBeNull();
});

```
- lines: +7
- exec: mechanical.
- verify: `cd gui && npx vitest run tests/unit/kanban/kanbanView.test.ts` gives `Tests  1 failed | 4 passed (5)`.

### step 3.2 — a class for each empty state
- files: `src/ui/kanbanView.ts`
- edit: `const note = el("div", "kanban__empty");` becomes ``const note = el("div", `kanban__empty kanban__empty--${model.kind}`);``
- lines: 2
- exec: mechanical.
- verify: `cd gui && npx vitest run tests/unit/kanban && npx tsc --noEmit` gives `Tests  55 passed (55)` and exit 0.

### step 3.3 — CSS
- files: `src/style.css`
- edit 1: directly after the block `.kanban-btn__badge[hidden] {\n  display: none;\n}` add
```css

/* A card starts to wait: the badge grows in when it shows. */
.kanban-btn__badge {
  animation: kanban-badge 240ms cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes kanban-badge {
  from {
    opacity: 0;
    scale: 0.4;
  }
}
```
- edit 2: directly after the `.kanban__empty { ... }` block add
```css

/* A fast read shows no "Loading": the note waits 200 ms, then it fades in. */
.kanban__empty--loading {
  animation: mac-fade 200ms ease-out 200ms both;
}
```
- lines: +12, +5
- exec: mechanical.
- verify: `cd gui && grep -cE 'kanban-badge|kanban__empty--loading' src/style.css` gives `3`.

### step 3.4 — wiki
- files: `llm_wiki/areas/kanban.md`, `llm_wiki/CHANGELOG.md`
- edit (`kanban.md`): after the line `- With reduced motion, only the colour of a moved card stays.` add
```
- The Blocked badge of the button grows in when it shows (`kanban-badge` in `style.css`).
- "Loading…" waits 200 ms, then it fades in (`kanban__empty--loading`). A fast read shows no note.
```
- edit (`CHANGELOG.md`): insert after the line `> One line per wiki update. Newest on top.`:
```

## 2027-01-01 — Kanban badge and loading note
- The Blocked badge grows in, and "Loading…" waits 200 ms. See [[kanban]].
```
- lines: +2, +3
- exec: mechanical.
- verify: `cd gui && grep -c 'kanban-badge' llm_wiki/areas/kanban.md` gives `1`.

**Live check** — Let a card's Claude hit a permission prompt: the badge on the board button grows in. Open the board and switch workspace: no "Loading…" flash. Drag Done to Finished: the glide and tint are as before.

---

## Slice 4 — Pressed states (Chat, tab strip, sidebar, board button)

**User sees** — A button, tab or sidebar row darkens the moment it is pressed.
**Risk** — Low. CSS only, appended at the end of the file.
**Evidence** — The whole stylesheet has one button `:active` rule (`style.css:4476`, kanban card). Tabs and rows change only after the herdr round trip (`tabs.ts:254-260`, `sidebar.ts:298-304`); Send shows nothing until "Sending".

### step 4.1 — CSS
- files: `src/style.css`
- edit: append at the end of the file (after the last `}`):
```css

/* Pressed states. A press shows at once, before herdr or Claude answers. A hover is one step lighter. */
.chat :is(.btn:not(.btn--primary), .icon-btn, .chat-fact, .chat__pill):active:not(:disabled),
.chat__actions button:not(.chat__send):active:not(:disabled),
.chat__switch button:not(.is-active):active,
.chat-answer__option:not([aria-disabled="true"]):active {
  background: color-mix(in srgb, var(--foreground) 24%, var(--terminal-background));
}

.chat .btn--primary:active:not(:disabled) {
  filter: brightness(0.9);
}

:is(.tab:not(.active), .kanban-btn, .tab-plus, .tab-overflow):active {
  background: var(--tab-activeBackground);
}

/* Not for a press in the file tree or on a button of the row. */
.ws:not(.is-selected):active:not(:has(:is(.ws-files, .ws-close, .ws-chevron):active)) {
  --ws-fill: color-mix(in srgb, var(--foreground) 9%, var(--sideBar-background));
}
```
- lines: +22
- exec: mechanical.
- verify: `cd gui && grep -c 'Pressed states' src/style.css && npx vitest run tests/unit/ui/sidebarStyle.test.ts` gives `1` and `Test Files  1 passed (1)`.

### step 4.2 — wiki
- files: `llm_wiki/areas/workspace-ui.md`, `llm_wiki/CHANGELOG.md`
- edit (`workspace-ui.md`): insert before the line ``- Tests: `tests/unit/workspace/`, `tests/unit/notifications/`, `tests/unit/ui/`.``:
```
- A pressed tab, strip button or sidebar row changes its fill at once. The rules are at the end of `src/style.css`, below "Pressed states". The Chat buttons have rules there too.
```
- edit (`CHANGELOG.md`): insert after the line `> One line per wiki update. Newest on top.`:
```

## 2027-01-01 — Pressed states
- Chat buttons, tabs, strip buttons and sidebar rows show a press at once. See [[workspace-ui]].
```
- lines: +1, +3
- exec: mechanical.
- verify: `cd gui && grep -c 'Pressed states' llm_wiki/areas/workspace-ui.md` gives `1`.

**Live check** — Press and hold: Send dims; add, Stop, the model label, Chat|Terminal, an answer option, a tab, `+`, the board button and a sidebar row each darken. A press on a file in the sidebar tree or on a row's X does not tint the row. The Send button keeps its blue while pressed.

---

## Slice 5 — Tab strip keeps its place, tabs glide

**User sees** — After a close, a drag or a rename, the other tabs glide to their place. A scrolled strip no longer jumps back when an agent's status changes.
**Risk** — Medium. `renderTabStrip` has one caller (`appTabStrip.ts:96`), but every tab change runs through it. Drop this slice first if the round runs long.
**Evidence** — The strip is rebuilt on each render (`tabs.ts:208`), which resets `scrollLeft`, then `scrollIntoView` runs on every render (`tabs.ts:373-374`); wheel scroll of the strip is a supported action (`appTabStrip.ts:222`). Tabs have no motion of any kind.
**Behaviour change to know** — The strip now scrolls to the active tab only when the active tab changes, not on every render. The first render, Ctrl+Tab, a new tab and a workspace switch still scroll.

### step 5.1 — failing test first
- files: `tests/unit/ui/tabs.test.ts`
- edit: inside `describe("tab overflow: active tab scroll-into-view (finding #11)", ...)`, after the closing `  });` of its existing test, add
```ts

  it("does not move the strip at a status change, and follows a new active tab", () => {
    const callbacks = makeCallbacks();
    const calls: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      calls.push(this.dataset.tabId ?? "");
    };
    try {
      guardedRender(callbacks);
      guardedRender(callbacks, tabs().map((t) => ({ ...t, agent_status: "working" as const })));
      expect(calls).toEqual(["t1"]);
      guardedRender(callbacks, tabs().map((t) => ({ ...t, focused: t.tab_id === "t2" })));
      expect(calls).toEqual(["t1", "t2"]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });
```
- lines: +18
- exec: mechanical.
- verify: `cd gui && npx vitest run tests/unit/ui/tabs.test.ts` gives `Tests  1 failed | 25 passed (26)`.

### step 5.2 — read the old places, keep the scroll, glide
- files: `src/ui/tabs.ts`
- edit 1: after `const TAB_DRAG_START_PX = 4;` add
```ts
const TAB_GLIDE_MS = 200;

/** A tab with another place after a close, a move or a rename glides there. jsdom has no `animate`. */
function glideTabs(listEl: HTMLElement, before: ReadonlyMap<string, number>): void {
  if (before.size === 0 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  // All places first: a read after an animation starts would force a new layout for each tab.
  const now = Array.from(listEl.querySelectorAll<HTMLElement>(".tab"), (el) => ({ el, left: el.getBoundingClientRect().left }));
  for (const { el, left } of now) {
    const dx = (before.get(el.dataset.tabId ?? "") ?? left) - left;
    if (Math.abs(dx) > 1) el.animate?.([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: TAB_GLIDE_MS, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  }
}
```
- edit 2 (start of `renderTabStrip`): old
```ts
): void {
  listEl.textContent = "";
  let drag: DragState | null = null;
```
new
```ts
): void {
  // The strip builds again at each change, so the old places and the scroll place are read first.
  const before = new Map<string, number>();
  listEl.querySelectorAll<HTMLElement>(".tab").forEach((el) => before.set(el.dataset.tabId ?? "", el.getBoundingClientRect().left));
  const wasActive = listEl.querySelector<HTMLElement>(".tab.active")?.dataset.tabId;
  const { scrollLeft } = listEl;
  listEl.textContent = "";
  let drag: DragState | null = null;
```
- edit 3 (end of `renderTabStrip`): old
```ts
  const activeTabEl = listEl.querySelector<HTMLElement>(".tab.active");
  activeTabEl?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
```
new
```ts
  // Only another active tab moves the strip: a status change must not take the place that the user scrolled to.
  listEl.scrollLeft = scrollLeft;
  const activeTabEl = listEl.querySelector<HTMLElement>(".tab.active");
  if (activeTabEl?.dataset.tabId !== wasActive) activeTabEl?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  glideTabs(listEl, before);
}
```
- lines: +12, +5, +4 -1
- exec: mechanical — note `.forEach`, not `for...of` (see counterintuitive).
- verify: `cd gui && npx vitest run tests/unit/ui/tabs.test.ts && npx tsc --noEmit` gives `Tests  26 passed (26)` and exit 0.

### step 5.3 — wiki
- files: `llm_wiki/areas/workspace-ui.md`, `llm_wiki/CHANGELOG.md`
- edit (`workspace-ui.md`): `` `renderTabStrip` (line 195) `` becomes `` `renderTabStrip` (line 213) ``. Confirm the number with `grep -n 'export function renderTabStrip' src/ui/tabs.ts`.
- edit (`workspace-ui.md`): insert before the line ``- Tests: `tests/unit/workspace/`, `tests/unit/notifications/`, `tests/unit/ui/`.``:
```
- `renderTabStrip` keeps the scroll place of the strip. It scrolls the strip only when another tab is active. A tab with another place after a render glides there (`glideTabs`).
```
- edit (`CHANGELOG.md`): insert after the line `> One line per wiki update. Newest on top.`:
```

## 2027-01-01 — The tab strip keeps its place
- The strip keeps its scroll place at a status change, and tabs glide after a close, a move or a rename. See [[workspace-ui]].
```
- lines: 2, +1, +3
- exec: mechanical.
- verify: `cd gui && grep -c 'glideTabs' llm_wiki/areas/workspace-ui.md` gives `1`.

**Live check** — Close a middle tab: the tabs on its right glide left. Drag a tab to a new slot: the row glides. Rename a tab to a longer name: neighbours glide. With enough tabs to overflow, wheel-scroll the strip, then let an agent change status: the strip stays put. Ctrl+Tab to a tab out of view: the strip scrolls to it. Terminal typing stays instant throughout.

---

## Needs user (not in the steps)

1. **Update the status-line tap on this Mac.** The installed script is older than v3, so Cowbell never gets per-session model data and the status bar gets no `ctx` or model badge. Menu `Setup…`, usage step, `Update tap`. It writes under `~/.claude`, so it needs the user's click. The `statusLine` command here is a custom `sh -c` wrapper; the wizard may not classify it as the Cowbell tap. After the update, a new session shows the real model name before its first reply.
2. **Stop button shifts the model label.** `actions.append(addButton, note, modelLabel.el, stopButton, sendButton)` (`chatView.ts:507`) and `stopButton.hidden` (`:1361`) move the label about 34 px each time a turn starts or ends. The fix is a new order (Stop left of the label) or a reserved width. That is a layout decision.
3. **Kanban: live mark on a Doing card whose Claude works now.** Today a working card and an idle one look the same. It needs agent status in the card model, so it is a feature.
4. **Kanban copy and scope.** "No folder" teaches nothing. The board open fade is macOS only, as all entry fades are since `a6adb034`; whether Windows gets them is a product call.
5. **Sidebar collapse has no motion.** Animating the width would resize the terminal every frame. Only an overlay slide could work; that is a redesign.
6. **Memory growth lead (288 to 529 MB in 18 min).** No cause found, so no perf slice. Checked: `thumbs` holds pasted images only; chat observers disconnect in `dispose`; the switch-card rAF loop ends after 5 s. Not measured. Two costs seen but unproven as a leak: `appKanban.ts` reads the board every 2 s even when it is closed, and `render()` parses the board on every snapshot. To find the cause: dev build, Web Inspector, two heap snapshots 10 minutes apart with one working Chat open, compare by constructor.
7. **Effort with an unknown model.** A pick of an effort while the label reads `Model` does not show until the first reply. Say so if it should.

## Overall verify

```bash
cd /Users/reinaldoarifin/VibeProjects/mine-51-herdr-desktop/gui && npm run check
```
Expected: exit 0, ending with `Test Files  122 passed (122)` and `Tests  1952 passed (1952)`. Run it in a Herdr pane (`HERDR_ENV=1`). Unit tests cannot prove motion; the by-eye checks above do.

## Execution order (addendum, 2027-01-01)

Run the slices in this order: 1, 3, 2, 4, 5. No step changes.

The loop stops at 22:26 WIB. Slices 1 and 3 must ship. Drop slice 5 first, then slice 2.

New tests per slice: 1 = 3, 2 = 2, 3 = 1, 4 = 0, 5 = 1. The baseline is 1945.

## Status (2027-01-01 22:05)

All five slices are done. `npm run check` exited 0 at 22:03: 551 Rust tests and 1955 Vitest tests passed.

Changes over the spec, from two Opus reviews:
- Slice 1 has no `loaded` rule. The label shows from the moment the Chat opens.
- An effort shows when no line names the model (`modelUse`).
- Slice 2 uses `translateY(4px)`.
- Slice 3 keeps the Blocked badge during a load (`appKanban.ts`).
- Slice 4 excludes a press on the X of a tab.
- Slice 5 follows a tab that moves with the keyboard. Other tabs start the strip at the left.

Not done: no person saw the motion or the picker fix in the running app.

`.git/info/exclude` ignores `tests/unit/kanban/kanbanView.test.ts`. Use `git add -f` for it.
