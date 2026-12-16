# SPEC: Cowbell, blocked agents are unmissable and status colour is reserved

Source: Opus pipeline-planner, 2026-12-09. Scope approved by the user: full plan. No git steps, no commits.
All paths are under `C:\Users\Reinaldo\Backend\herdr\gui\`. Run commands from that folder.

## Header

**goal**: An agent that needs the user (blocked, or done and unseen) cannot be missed, and no workspace colour or chip shape can be mistaken for a status.

**MUST stay untouched** (uncommitted user edits, no step needs them):
- `src/appTerminalInput.ts`, `src/appSidebarResize.ts`, `src/render/renderer.ts`
- `src-tauri/src/conn.rs`, `memory.rs`, `platform_*.rs`
- The resize hunk in `src-tauri/src/commands.rs` (lines ~235-250). Step 6 adds 2 lines only (near lines 75 and 103).
- The user's `playCowbell` lines in `src/appDoneNotifications.ts` (import line 12, calls at 42 and 103). Layer new code on them. Never revert them.
- `src/shortcuts.ts` (id, label, combo stay).
- `llm_wiki/CHANGELOG.md` has uncommitted user edits: add the new entry at the top and keep the rest.

**contracts**
- Tauri `notify_agent_done(workspace, tab, agent, title, needs_you: Option<bool>)`. JS key is `needsYou`. Omitted gives `None`, which keeps done wording, so the semantic caller at `appDoneNotifications.ts:104` works unchanged.
- Toast title: `"✓ {ws} · {tab}"` for done, `"■ {ws} · {tab}"` for blocked. Body: `"{agent} finished — {title}"` or `"{agent} needs you — {title}"`, plus `" (and N more)"`.
- Setting `blockedAlerts: boolean` (Rust `blocked_alerts`, `#[serde(default = "default_true")]`), default `true`. Pattern: commit 7d8e3691 (`syncTabNameToClaude`); `rename_all = "camelCase"` at `settings.rs:25`.
- Menu item `view.blockedAlerts`, label "Alert When an Agent Needs You", after `view.desktopNotifications` (`ui/menus.ts:221-227`).
- `DEFAULT_WORKSPACE_PALETTE = ["#e879f9","#a78bfa","#2dd4bf","#f472b6","#facc15","#22d3ee","#fb7185"]`
- `HighlightCardStack(maxCards = 3)` with `push(transition, now)`, `prune(isStale)`, `list()`. Exported from `doneDetector.ts`: `isHighlightCardStale(card, agent | undefined, frontTabId)` and `shouldAlert(t, blockedAlerts, frontTabId, isSeenDone)`.
- `nextAttentionTarget<T extends AgentRow>(agents, focusedPaneId, ageMsFor): T | undefined` in `src/agents.ts`.

**alert rules (decided)**

| Transition | Window focused, agent's tab in front | Window focused, other tab | Window unfocused |
|---|---|---|---|
| into done | nothing (tab seen) | sound, card, popover auto-opens, hides after 8s | sound, card, bounceDock, taskbar flash, toast if `desktopNotifications` (deduped by `pane:seq`) |
| into blocked, `blockedAlerts` on | nothing | same as done | same as done, "needs you" wording, own 5s limiter, no TS dedup |
| blocked to blocked, done to done | never fires | | |

**edge cases**
- No agents: jump returns `undefined`; `renderAgentCounts` renders nothing; prune with empty map drops every card.
- One agent: jump focuses it, or does nothing if already focused.
- Agent removed mid-cycle: picker recomputes from the current snapshot each press, `focused_pane_id` is the cursor, no stored cycle state. Prune drops the card because `agents.get(pane)` is `undefined`.
- Visiting a done agent: done becomes seen, then idle (`seenDoneTabs.ts:39-41,52-53`), so it leaves the cycle.
- `seenDoneTabs` marks a tab seen only when the tab aggregate status is done. Card pruning therefore uses "tab in front" (`focused_tab_id` while `windowFocused`), not `isSeen`.
- Window unfocused: `frontTabId` is `null`, so no card is pruned by a visit. The focus listener (`appEvents.ts:92-98`) prunes on return.
- `statusAge.reset()` clears ages on reconnect while cards persist. Card age comes from `card.firedAt`, not `statusAge`.
- Blocked to done in one snapshot: prune first, then push. `push` replaces any card for the same pane.
- A hovered card that is pruned fires no `mouseleave`: `pruneHighlightCards` drops stale ids from `hoveredHighlightPaneIds`.
- Two transitions within 8s: second restarts one shared timer.
- Three dones after a blocked: stack sorts blocked first, so the blocked card is never evicted.
- Saved colour index past the new palette end (old 7, 8, 9): `assignWorkspaceColors` treats it as unassigned and gives the lowest free slot.
- No new animation, so no reduced-motion rule. Nothing new on the first-paint path.

**counterintuitive (verified by the planner)**
1. `agents.jumpToNextNeedingAttention` already exists (Ctrl+Shift+J; `shortcuts.ts:163-169,482`; `ui/menus.ts:155-160`). Step 8 fixes its handler (`appMenuBar.ts:143-151`). No new command.
2. Dark Modern defines `herdr.workspace.1..10` itself (`dark-modern.ts:91-100`) and `resolveWorkspacePaletteColor` prefers it (`tokens.ts:204-206`). Edit both. Step 2 adds a drift test.
3. Saved colours are palette indices. New order keeps old slots 1-6 on the same colour. Only workspaces on old blue (0), lime (7), indigo (8), fuchsia (9) change.
4. Blocked square on the amber warning background is 2.47:1, so the tinted item uses white text and draws the blocked square in `currentColor`. `.status-item:hover` has equal specificity, so the new rule goes after it (`style.css:932-935`).
5. `refreshOpenAgentPopover` does nothing while focus is inside the popover (`statusbar.ts:796`). Dismiss must do a full reopen (`openOrRefreshAgentPopover()`), as `onToggleSort` does (`appStatusBar.ts:96-100`).
6. The Rust toast limiter is shared. Blocked gets its own limiter.
7. `SemanticNotification{kind: NeedsAttention}` stays ignored. The snapshot diff alone drives blocked.
8. One detector instance. Rule: status changed, new status is done or blocked, seq went up. Old tests at `doneDetector.test.ts:20-97` still pass.
9. `tsconfig.json:20` type-checks `tests/unit` with `noUnusedLocals`. Delete the dead `autoHideMs` property and update `doneDetector.test.ts:110-126`.
10. Do NOT run a bare `cargo fmt`. Use `rustfmt --edition 2021` on touched files only (`llm_wiki/build-test.md:29`).
11. Same sound for done and blocked (new audio asset is out of scope).

**acceptance** (offline): `npx tsc --noEmit && npx vitest run && cargo test --workspace && cargo clippy --workspace -- -D warnings && rustfmt --edition 2021 --check src-tauri/src/notify.rs src-tauri/src/settings.rs`

## Steps (order: 1, 2, 3, 4, 5, 6, 7, 8, 9)

### step 1: workspace chip becomes a short vertical bar
- files: `src/style.css`
- edit lines 425-431: keep selector `.ws .ws-chip`, `margin-right: 7px`, `flex-shrink: 0`. Set `width: 3px; height: 14px; border-radius: 1.5px;`. Comment above: `/* A short bar: the workspace-colour form of the active tab's top bar and the agent row's workspace label. No status glyph is a bar. */`
- exec: judgment. verify: `grep -n -A4 "^\.ws \.ws-chip" src/style.css` shows `width: 3px` and `height: 14px`.

### step 2: palette drops blue, lime, indigo; old slots 1-6 keep their colour
- files: `src/themes/tokens.ts`, `src/themes/dark-modern.ts`, `src/workspace/colors.ts`, `src/ui/sidebar.ts`, `tests/unit/workspace/colors.test.ts`, `tests/unit/themes/tokens.test.ts`
- `tokens.ts:142-145`: `{ length: 10 }` becomes `{ length: 7 }` (keep the literal; `DEFAULT_WORKSPACE_PALETTE` is declared after it). Doc at :138: "10" becomes "7".
- `tokens.ts:147-158`: array becomes the 7 values in the contract. Doc: `/** No entry is near a status colour (Dark Modern working #3794ff, blocked #f0883e, done #89d185). Blue, lime and indigo were removed. Slots 1-6 keep their old index, so a saved colour there does not change. */`
- `dark-modern.ts:91-100`: keys `herdr.workspace.1`..`7` with the same 7 values in order. Delete keys 8-10.
- `colors.ts`: add `import { DEFAULT_WORKSPACE_PALETTE } from "../themes/tokens";`. Line 11: `export const WORKSPACE_PALETTE_SIZE = DEFAULT_WORKSPACE_PALETTE.length;`. Line 32: `if (existing[id] !== undefined && existing[id] < WORKSPACE_PALETTE_SIZE) {` with comment `// An index past the palette end (a removed colour) counts as unassigned.` Doc :21-23: "once all 10 are taken" becomes "once every slot is taken", `% 10` becomes `% size`.
- `sidebar.ts:7`: add `DEFAULT_WORKSPACE_PALETTE` to the tokens import. Line 303: `Array.from({ length: 10 }, ...)` becomes `Array.from({ length: DEFAULT_WORKSPACE_PALETTE.length }, ...)`.
- `colors.test.ts`: :25-31 override index becomes 6. :34-41 title "all 7 slots", loop limit 7, ids `ws-7`/`ws-8` expect 0 and 1. :43 title `(<=7)`. Add test: `{ a: 9, b: 0 }` with live `["a","b"]` gives `{ a: 1, b: 0 }`.
- `tokens.test.ts`: in the `resolveWorkspacePaletteColor` describe add a drift test: `WORKSPACE_PALETTE_KEYS.length === DEFAULT_WORKSPACE_PALETTE.length`; `WORKSPACE_PALETTE_SIZE` (from `src/workspace/colors`) equals it; `DARK_MODERN_COLORS["herdr.workspace.N"] === DEFAULT_WORKSPACE_PALETTE[N-1]` for each N; `DARK_MODERN_COLORS["herdr.workspace.8"]` is undefined.
- exec: judgment. verify: `npx vitest run tests/unit/workspace/colors.test.ts tests/unit/themes/tokens.test.ts && npx tsc --noEmit` all passed, tsc silent.

### step 3: status bar puts blocked first with the warning tint
- files: `src/ui/statusbar.ts`, `src/style.css`, `tests/unit/ui/statusbar.test.ts`
- `statusbar.ts:37`: `const COUNT_ORDER: readonly (keyof AgentCounts)[] = ["blocked", "done", "working", "idle"]; // blocked first: it needs the user`
- `statusbar.ts:70`: `item.className = key === "blocked" ? "status-item is-warning" : "status-item";`
- `style.css`: directly after the `.status-item:hover, .status-item.is-open` rule (ends line 935) insert:
```css
/* A blocked agent needs the user. After the hover rule, so hover keeps the tint. */
.status-item.is-warning {
  background: var(--statusBarItem-warningBackground);
  color: #ffffff; /* 6.25:1 on the warning amber */
}
/* The orange square is 2.47:1 on the amber: draw it in the item's white. */
.status-item.is-warning .status-dot--blocked {
  background: currentColor;
}
```
- `statusbar.test.ts`: in the `renderAgentCounts` describe (:161) add two tests. `{working:1, blocked:2, done:3, idle:4}`: `.status-item` textContents `["2 blocked","3 done","1 working","4 idle"]`, `is-warning` `[true,false,false,false]`. `{working:1, blocked:0, done:0, idle:0}`: no `.is-warning`.
- exec: judgment. verify: `npx vitest run tests/unit/ui/statusbar.test.ts` all passed.

### step 4: done cards persist until their tab is visited or dismissed; real age
- files: `src/notifications/doneDetector.ts`, `src/appDoneNotifications.ts`, `src/appEvents.ts`, `src/appState.ts`, `src/appStatusBar.ts`, `src/ui/statusbar.ts`, `src/style.css`, `tests/unit/notifications/doneDetector.test.ts`, `tests/unit/ui/agentPopover.test.ts`
- `doneDetector.ts:105-148`: delete `DEFAULT_AUTO_HIDE_MS` and the `autoHideMs` constructor property, leaving `constructor(private readonly maxCards: number = DEFAULT_MAX_CARDS) {}`. `push` keeps one card per pane: `this.cards = [{ transition, firedAt: now }, ...this.cards.filter((c) => c.transition.pane_id !== transition.pane_id)].slice(0, this.maxCards);`. `prune(isStale: (card: HighlightCard) => boolean): void { this.cards = this.cards.filter((card) => !isStale(card)); }`. `firedAt` doc: "the card's age label". Class doc: "no timeout: a card stays until `prune` removes it or the user dismisses it". Add:
```ts
/** A card is stale when its pane is gone, its agent left the status the card was raised for, or its tab is in front of the user (`frontTabId`: the focused tab while the window has focus, else null). */
export function isHighlightCardStale(card: HighlightCard, agent: { agent_status: AgentStatus; tab_id: string } | undefined, frontTabId: string | null): boolean {
  return agent === undefined || agent.agent_status !== card.transition.agent_status || agent.tab_id === frontTabId;
}
```
- `appDoneNotifications.ts`: line 11 `import { isHighlightCardStale, type AgentForDetection } from "./notifications/doneDetector";`. Add module-level `let autoHideTimer: number | undefined;`; `function frontTabId(): string | null { return appState.windowFocused ? (appState.snapshot?.focused_tab_id ?? null) : null; }`; `export function pruneHighlightCards(): void` that builds a `Map` of snapshot agents by `pane_id`, calls `highlightCards.prune((card) => isHighlightCardStale(card, agents.get(card.transition.pane_id), frontTabId()))`, then deletes every id in `hoveredHighlightPaneIds` that is no longer a card's pane id (comment `// a removed card fires no mouseleave`). Replace the timer at lines 48-57:
```ts
window.clearTimeout(autoHideTimer); // one timer: a later transition restarts the 8s
autoHideTimer = window.setTimeout(() => {
  // Cards stay until visited or dismissed; only the auto-opened popover hides. Pinned, or a card under the pointer, keeps it open.
  if (appState.settings.agentListPinned) return;
  const hovered = highlightCards.list().some((c) => hoveredHighlightPaneIds.has(c.transition.pane_id));
  if (!hovered && appState.agentPopoverAutoOpened) appState.agentPopoverCloser?.();
}, 8100);
```
- `appEvents.ts`: line 15 add `pruneHighlightCards` to the import. Add `pruneHighlightCards();` directly after `updateSeenDoneTabs();` at line 34 (before `handleDoneTransitions` at :44) and after `updateSeenDoneTabs();` at line 94 in the focus listener.
- `appState.ts:68-69`: doc becomes `/** Highlight cards under the pointer: they keep the auto-opened agent popover open (`handleDoneTransitions`). */`
- `statusbar.ts`: :428-431 update hover doc to match. Add to `AgentPopoverCallbacks`: `/** A highlight card's dismiss button was clicked: the caller drops that card. */ onDismissHighlight?(paneId: string): void;`. :572 doc says `"DONE · <age>"`. :639-649: add `const now = Date.now();` before the loop; label becomes ``doneLabel.textContent = `DONE · ${formatAge(now - card.firedAt)}`;`` (comment: push time, not statusAge, which resets on reconnect). After the label append a `button.agent-row__dismiss` with `aria-label="Dismiss"` and a `codicon codicon-close` `<i>`. Button `click`: `event.stopPropagation(); currentCallbacks.onDismissHighlight?.(row.pane_id);`. Button `keydown`: `event.stopPropagation()` (row Enter at `statusbar.ts:493-498` must not also focus the agent). :705 footer condition becomes `if (currentOptions.highlightCards.length > 0 && currentOptions.autoOpened && !pinned) {`, text unchanged.
- `appStatusBar.ts` after :104 add:
```ts
onDismissHighlight: (paneId) => {
  highlightCards.prune((card) => card.transition.pane_id === paneId);
  hoveredHighlightPaneIds.delete(paneId);
  openOrRefreshAgentPopover(); // a full reopen: the in-place refresh skips while focus is inside the popover
},
```
- `style.css`: in `.agent-row.is-highlight` (:1434) add `grid-template-columns: 12px minmax(0, 1fr) auto auto auto; /* + the dismiss button */`. Add `.agent-row__dismiss { padding:0; border:none; background:transparent; color:var(--descriptionForeground); display:grid; place-items:center; cursor:pointer; }` and `.agent-row__dismiss:hover { color: var(--foreground); }`.
- `doneDetector.test.ts`: replace :110-126 with "has no timeout: stays until pruned" (`prune(() => false)` keeps it; a pane-id predicate removes it) and "one card per pane" (push p1 seq2, p2, p1 seq4 gives `[["p1",4],["p2",1]]`). Add describe `isHighlightCardStale`: pane gone true; status changed true; tab in front true; same status with `frontTabId` `"t2"` or `null` false. Import `isHighlightCardStale`.
- `agentPopover.test.ts`: card with `firedAt: Date.now() - 5*60_000` shows `.agent-row__done-label` text `"DONE · 5m"`. Clicking `.agent-row__dismiss` calls `onDismissHighlight("p1")` and not `onFocusRow`. Footer `.agent-popover__footer` shows only with `autoOpened: true, pinned: false`.
- exec: judgment. verify: `npx vitest run tests/unit/notifications/doneDetector.test.ts tests/unit/ui/agentPopover.test.ts && npx tsc --noEmit` all passed, tsc silent.

### step 5: `blockedAlerts` setting (TS, Rust, View menu), default on
- files: `src/settings.ts`, `src-tauri/src/settings.rs`, `src/ui/menus.ts`, `src/appMenuBar.ts`, `tests/unit/ui/menus.test.ts`. Copy commit 7d8e3691 exactly.
- `settings.ts`: after :33 add `/** A transition into blocked alerts like a done: sound, card, and a "needs you" toast (`handleDoneTransitions`). */ blockedAlerts: boolean;`. After :56 add `blockedAlerts: true,`.
- `settings.rs`: after :77 add doc `/// A transition into blocked alerts like a done (`handleDoneTransitions`). On by default.`, `#[serde(default = "default_true")]`, `pub blocked_alerts: bool,`. After :113 add `blocked_alerts: true,`. After :371 add `assert!(response.settings.blocked_alerts);`. After the `sync_tab_name_to_claude_loads_from_its_camel_case_wire_name` test add `blocked_alerts_loads_from_its_camel_case_wire_name`: write `{"blockedAlerts": false}` to `temp_path("blocked-alerts-wire")`, assert `!corrupted && !blocked_alerts`.
- `menus.ts`: after :60 add `blockedAlerts: boolean;` and `onToggleBlockedAlerts(): void;`. After the `view.desktopNotifications` item (:221-227) add `{ id: "view.blockedAlerts", label: "Alert When an Agent Needs You", checked: ctx.blockedAlerts, onSelect: ctx.onToggleBlockedAlerts },`.
- `appMenuBar.ts`: after the `onToggleSyncTabNameToClaude` block (:226-229) add `blockedAlerts: appState.settings.blockedAlerts,` and `onToggleBlockedAlerts` (flip the setting, mirror into `menuBarContext.blockedAlerts`, call `persistSettings()`). After :339 add `menuBarContext.blockedAlerts = appState.settings.blockedAlerts;`.
- `menus.test.ts`: after :55-56 add `blockedAlerts: true, onToggleBlockedAlerts: noop,`.
- exec: judgment. verify: `npx tsc --noEmit && npx vitest run tests/unit/ui/menus.test.ts && cargo test -p herdr-gui --lib settings::` ; includes `blocked_alerts_loads_from_its_camel_case_wire_name`.

### step 6: Rust toast "needs you" wording and its own rate limiter
- files: `src-tauri/src/notify.rs`, `src-tauri/src/commands.rs` (2 added lines only)
- `notify.rs`: add before `notify_agent_done`:
```rust
/// The toast title and body. Done: a check mark and "finished". Blocked (`needs_you`): a filled square (the blocked glyph's shape) and "needs you".
pub fn toast_text(workspace: &str, tab: &str, agent: &str, title: &str, needs_you: bool, extra: u32) -> (String, String) {
    let (mark, verb) = if needs_you { ("\u{25a0}", "needs you") } else { ("\u{2713}", "finished") };
    let toast_title = sanitize_toast_text(&format!("{mark} {workspace} \u{b7} {tab}"), TOAST_TITLE_MAX_CHARS);
    let mut body = format!("{agent} {verb} \u{2014} {title}");
    if extra > 0 { body.push_str(&format!(" (and {extra} more)")); }
    (toast_title, sanitize_toast_text(&body, TOAST_BODY_MAX_CHARS))
}
```
  `notify_agent_done` (:94-101) gets `needs_you: Option<bool>` (7 params, within clippy limit); first body line `let needs_you = needs_you.unwrap_or(false);`. Lines 114-121: `let limiter = if needs_you { &state.inner.needs_you_toast_limiter } else { &state.inner.toast_limiter };` (comment `// apart: a done toast must not swallow a "needs you" toast in its 5s window`), lock that limiter, call `on_event` as now. Lines 126-134 become `let (toast_title, toast_body) = toast_text(&workspace, &tab, &agent, &title, needs_you, extra);`. Module doc at :1: "Agent-done and agent-blocked desktop notification". Add two tests: `toast_text("ws","tab","claude","Fix the build",false,0)` gives `("\u{2713} ws \u{b7} tab", "claude finished \u{2014} Fix the build")`; `toast_text(...,"Review the plan",true,2)` gives `("\u{25a0} ws \u{b7} tab", "claude needs you \u{2014} Review the plan (and 2 more)")`.
- `commands.rs`: after :75 add `/// The same limit for the "needs you" (blocked) toast, kept apart so a done toast cannot swallow it.` and `pub needs_you_toast_limiter: StdMutex<crate::notify::ToastRateLimiter>,`. After :103 add `needs_you_toast_limiter: StdMutex::new(crate::notify::ToastRateLimiter::default()),`. Touch nothing else.
- Format: `rustfmt --edition 2021 src-tauri/src/notify.rs`. For `commands.rs` only `rustfmt --edition 2021 --check`; if the diff shows lines outside the 2 added lines, fix the added lines by hand and leave the user's hunk alone.
- exec: judgment. verify: `cargo test -p herdr-gui --lib notify:: && cargo clippy --workspace -- -D warnings`.

### step 7: blocked alerts: sound, persistent "NEEDS YOU" card, toast
- files: `src/notifications/doneDetector.ts`, `src/appDoneNotifications.ts`, `src/ui/statusbar.ts`, `src/style.css`, `tests/unit/notifications/doneDetector.test.ts`, `tests/unit/ui/agentPopover.test.ts`
- `doneDetector.ts`: replace :63-68 with
```ts
// Done and blocked are the two statuses that need the user. Blocked to blocked never fires.
if (
  prev !== undefined &&
  prev.agent_status !== agent.agent_status &&
  (agent.agent_status === "done" || agent.agent_status === "blocked") &&
  agent.state_change_seq > prev.state_change_seq
) {
```
  Update docs at :1-10, :22-27, :50-56 to "done or blocked". In `push`, between building the array and `.slice`, stable sort: `next.sort((a, b) => Number(b.transition.agent_status === "blocked") - Number(a.transition.agent_status === "blocked"));` (comment: blocked first, newest first inside each). Add:
```ts
/** Whether a `diff` transition alerts. A done alerts unless the user saw its tab. A blocked alerts when `blockedAlerts` is on and its tab is not in front (`frontTabId`, null while the window is unfocused). */
export function shouldAlert(t: AgentForDetection, blockedAlerts: boolean, frontTabId: string | null, isSeenDone: (tabId: string) => boolean): boolean {
  if (t.agent_status === "blocked") return blockedAlerts && t.tab_id !== frontTabId;
  return !isSeenDone(t.tab_id);
}
```
- `appDoneNotifications.ts`: import `shouldAlert`. :37-40 doc: `/** Done and blocked transitions from `doneDetector.diff`: sound and a card, then the auto-opened popover (window focused) or a desktop toast (unfocused). */`. Filter becomes `all.filter((t) => shouldAlert(t, appState.settings.blockedAlerts, frontTabId(), (tabId) => seenDoneTabs.isSeen(tabId)))`. :60-72: first line of loop `const needsYou = t.agent_status === "blocked";`; dedup becomes `if (!needsYou && !doneToastDedup.shouldShow(t.pane_id, t.state_change_seq)) continue;` (add to the comment: blocked has only this source, so no dedup); add `needsYou,` to the invoke args. Doc at :89-95: add "`NeedsAttention` stays ignored: the seq read here is the last snapshot's, often the one before the transition, so it cannot dedupe against the snapshot path. The snapshot diff alone drives the blocked alert."
- `statusbar.ts`: card label becomes ``doneLabel.textContent = `${card.transition.agent_status === "blocked" ? "NEEDS YOU" : "DONE"} · ${formatAge(now - card.firedAt)}`;``
- `style.css`: after `.agent-row.is-highlight .agent-row__done-label` (:1441-1446) add:
```css
/* A blocked card: the blocked colour, like the blocked dot. */
.agent-row.is-highlight[data-status="blocked"] {
  background: color-mix(in srgb, var(--herdr-status-blocked) 12%, transparent);
  box-shadow: inset 0 0 0 1px var(--herdr-status-blocked);
}
.agent-row.is-highlight[data-status="blocked"] .agent-row__done-label {
  color: var(--herdr-status-blocked);
}
```
- `doneDetector.test.ts` add: working to blocked fires; blocked to blocked with higher seq gives `[]`; blocked to working to blocked fires on both entries; done to blocked fires; push blocked p1 then done p2, p3, p4 gives `["p1","p4","p3"]`; `shouldAlert`: done unseen true, done seen false, blocked with setting off false, blocked with tab in front false, blocked in another tab true, blocked with `frontTabId` null true.
- `agentPopover.test.ts`: a blocked card (`agent_status: "blocked"`, `firedAt: Date.now()`) shows `"NEEDS YOU · now"`.
- exec: judgment. verify: `npx vitest run tests/unit/notifications/doneDetector.test.ts tests/unit/ui/agentPopover.test.ts && npx tsc --noEmit`; old `doneDetector.test.ts:20-97` cases pass unchanged.

### step 8: Ctrl+Shift+J cycles blocked, then unseen done, oldest first
- files: `src/agents.ts`, `src/appMenuBar.ts`, `tests/unit/agents.test.ts`
- `agents.ts`, append:
```ts
/** Larger than any real age: an unknown age sorts as the oldest. */
const UNKNOWN_AGE_MS = Number.MAX_SAFE_INTEGER;

/**
 * "Jump to Next Needing Attention": blocked agents, then done agents, each oldest first.
 * An unknown age counts as oldest: the agent was in that status before Cowbell saw a change (`statusAge.ts`).
 * Ties keep the input order (pass `agent_order`). Pass effective statuses: a seen done counts as idle.
 * Returns the candidate after `focusedPaneId`, wrapping round; the first candidate when the focused pane is not one;
 * `undefined` when there is none, or the only one is already focused.
 */
export function nextAttentionTarget<T extends AgentRow>(agents: readonly T[], focusedPaneId: string | null, ageMsFor: (paneId: string) => number | undefined): T | undefined {
  const age = (agent: T) => ageMsFor(agent.pane_id) ?? UNKNOWN_AGE_MS;
  const oldestFirst = (status: AgentStatus) => agents.filter((a) => a.agent_status === status).sort((a, b) => age(b) - age(a));
  const candidates = [...oldestFirst("blocked"), ...oldestFirst("done")];
  if (candidates.length === 0) return undefined;
  // findIndex gives -1 when focus is not a candidate: -1 + 1 = 0, the first.
  const next = candidates[(candidates.findIndex((a) => a.pane_id === focusedPaneId) + 1) % candidates.length];
  return next.pane_id === focusedPaneId ? undefined : next;
}
```
  (Check that `AgentRow` and `AgentStatus` are imported/defined in `agents.ts`; add imports if missing.)
- `appMenuBar.ts`: :23 import becomes `import { appState, persistSettings, seenDoneTabs, statusAge, tabMru } from "./appState";` (verify the existing import list first and only add the missing names). Add `import { nextAttentionTarget } from "./agents";`. Replace the body of `onJumpToNextNeedingAttention` (:143-151):
```ts
const snapshot = appState.snapshot;
if (!snapshot) return;
const byPane = new Map(snapshot.agents.map((a) => [a.pane_id, a]));
// agent_order for ties; a done whose tab the user has seen counts as idle, as in the status bar.
const agents = snapshot.agent_order.flatMap((id) => {
  const agent = byPane.get(id);
  return agent ? [{ ...agent, agent_status: seenDoneTabs.effectiveStatus(agent.tab_id, agent.agent_status) }] : [];
});
const now = Date.now();
const target = nextAttentionTarget(agents, snapshot.focused_pane_id, (paneId) => statusAge.ageMs(paneId, now));
if (target) void focusAgentSequence(target);
```
  Do not touch `shortcuts.ts`, `menus.ts:155-160`, `appTerminalInput.ts`. Verify `seenDoneTabs.effectiveStatus`, `statusAge.ageMs` and `focusAgentSequence` signatures in code; adapt names if they differ and report.
- `agents.test.ts`: describe `nextAttentionTarget`: no candidates undefined; blocked before done; oldest first within each group (ages map); unknown age sorts as oldest; ties keep input order; focused = candidate 0 gives candidate 1; focused = last wraps to 0; focus not a candidate gives the first; one candidate that is focused gives undefined; idle and working never picked.
- exec: judgment. verify: `npx vitest run tests/unit/agents.test.ts tests/unit/shortcuts.test.ts && npx tsc --noEmit`.

### step 9: wiki sync (rule in `gui/CLAUDE.md`)
- files: `llm_wiki/settings.md`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/CHANGELOG.md`
- `settings.md:14`: add `blockedAlerts` to the key list; update line range `src/settings.ts:10-34`.
- `workspace-ui.md:15`: detector also fires for blocked; cards persist until their tab is in front, status changes, or dismissed; `notify_agent_done` takes `needs_you` and has its own limiter; chip is a 3px bar; palette has 7 entries; Ctrl+Shift+J cycles blocked then unseen done, oldest first; update line refs.
- `CHANGELOG.md`: add `## 2026-12-09 - blocked alerts, persistent cards, reserved status colour` at the top, one line per step, keep the user's uncommitted entries. STE style (one idea per sentence, active voice).
- exec: judgment. verify: `grep -n "blockedAlerts" llm_wiki/settings.md && head -8 llm_wiki/CHANGELOG.md`.

## Live checks the user must run (`npm run tauri dev`)
1. Blocked, window unfocused: sound, taskbar flash, toast "■ ws · tab / claude needs you — ...".
2. Blocked, window focused, other tab: popover auto-opens with orange "NEEDS YOU · now" card, hides after 8s (stays while hovered). Reopen with Ctrl+Shift+A: card still there. Visit the tab: card gone. Click x: card gone, agent not focused.
3. Watch for repeated alerts during a normal run (sound 1 per 1.5s, each toast kind 1 per 5s).
4. Status bar: "N blocked" first, amber tint, white text; hover keeps tint.
5. Sidebar: 3px bar next to status square; workspaces on old slots 0, 7, 8, 9 change colour once; Change Color grid shows 5 + 2 swatches.
6. Ctrl+Shift+J with 2 blocked and 1 done: cycles blocked (oldest), blocked, done; a visited done leaves the cycle.
7. `npm run bench:startup` stays under 1000 ms.
8. View menu toggle "Alert When an Agent Needs You" off stops blocked alerts; survives restart.
