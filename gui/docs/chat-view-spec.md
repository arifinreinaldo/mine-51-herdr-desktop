# Cowbell: startup size fix, read-only Chat view, width-adaptive layout

Branch `feat/kanban`. All relative paths are under `gui/`. Run commands from that folder.

**Amended after review** (2026-12-29): 13 review findings applied to Phases 2 and 3. Phase 1 is built.

**How this spec was made.** Read-only planning. I compiled nothing and ran no tests. "Verified" means I read the code or measured real transcript files by structure only. I sent one read-only `herdr agent list` query to the running server.

## Spec header

**goal** Three independently revertible phases:
1. The first window size always reaches herdr.
2. Claude panes get a read-only Chat view of their saved transcript.
3. The layout adapts live to window and pane width.

### deliverables

| Phase | Create | Touch |
|---|---|---|
| 1 | none | `src-tauri/src/{conn,dispatch,commands}.rs`, `src-tauri/tests/fake_server.rs`, `llm_wiki/{protocol,CHANGELOG}.md` |
| 2 | `src-tauri/src/transcript.rs`, `src/chat/transcript.ts`, `src/chat/markdown.ts`, `src/ui/chatView.ts`, `src/appChat.ts`, `tests/unit/chat/{transcript,markdown,chatView,appChat}.test.ts`, `tests/unit/paneChrome/paneBoxes.test.ts`, `llm_wiki/areas/chat.md` | `src-tauri/src/{lib,files,usage_history}.rs`, `src/ui/{diffView,screenshotPanel,menus}.ts`, `src/paneChrome/{geometry,paneChrome}.ts`, `src/{appState,appLookups,appTerminalInput,paneActions,scroll,dragDropFiles,appMenuBar,appDom,main,shortcuts}.ts`, `index.html`, `src/style.css`, `tests/unit/ui/menus.test.ts`, `llm_wiki/{map,code_map,index,CHANGELOG}.md` |
| 3 | none | `src-tauri/tauri.conf.json`, `src-tauri/tauri.macos.conf.json`, `src/{appSidebarResize,appSidebarPanel,appMenuBar,appChat}.ts`, `src/ui/{sidebar,statusbar,menu,chatView}.ts`, `src/style.css`, `tests/unit/appSidebarResize.test.ts`, `tests/unit/ui/{statusbar,sidebar,menu}.test.ts`, `llm_wiki/areas/{workspace-ui,chat}.md`, `llm_wiki/CHANGELOG.md` |

**Must stay untouched:**
- `gui/docs/macos-polish-spec.md`, `.claude/`, and the herdr core in `../src`.
- The wire format in `crates/herdr-wire`, the CSP, and `package.json` / `Cargo.toml` (no new dependency).
- The running herdr server and the user's Cowbell. Agents must not run `npm run install:mac`: it quits and replaces the user's app (`scripts/install-mac.sh:23-30`).
- Git: no commits unless the user asks.

### State ownership

| State | Owner |
|---|---|
| Requested window size | `Inner.last_size` (`src-tauri/src/commands.rs:58`), unchanged |
| Panes whose Chat is visible now | new `appState.chatPanes: Set<string>`, memory only. The input guard reads it |
| Panes where Chat is open, with lines, read offset and view | `Map` in `src/appChat.ts`. An entry is deleted when Chat closes |
| Last pane boxes | `lastBoxes` in `src/paneChrome/paneChrome.ts` |
| Transcript file | Claude Code. Cowbell only reads it |
| Sidebar drawer open or closed | CSS class `sidebar-open` on `#main`, never saved |
| Saved sidebar width and visibility | `settings`, unchanged by the narrow forms |

### contracts

**Existing**
- `ClientMessage::ClientShellResize { cell_width_px, cell_height_px, surface_size: ClientSurfaceSize { cols, rows }, pixel_mouse }`: `src-tauri/src/dispatch.rs:315-320`.
- `Inner::last_size() -> (u16, u16, u32, u32)` is `(cols, rows, cell_w, cell_h)`: `commands.rs:132`. Default `(80, 24, 8, 16)`: `commands.rs:100`.
- Session id: `listAgents()` (`src/kanbanPlan.ts:68`) returns `CliAgent[]` with `agent_session: { agent, kind, value }` and `cwd` (`src/agentSuspend.ts:28-35`). Accept only `agent === "claude"`, `kind === "id"` (rule at `agentSuspend.ts:62-64`). Confirmed live on herdr 0.9.5.
- The GUI snapshot has no session id (`src/appTypes.ts:51-62`, comment at `src/appKanban.ts:29`). Use `state_change_seq` as the "list again" key, as `appKanban.ts:33-43` does.
- `usage::default_projects_dir()` (`usage.rs:159`), `usage::is_valid_session_id` (`usage.rs:222`).
- `files::confine(root, rel)` (`files.rs:127`) canonicalizes and rejects paths outside the root. An absolute `rel` replaces the root in `join`, then fails the check if it is outside. `files::regular_file` (`files.rs:161`) also rejects folders and FIFOs.
- `usage_history::read_new_lines(path, &mut offset, on_line)` (`usage_history.rs:217`): complete lines only; a last line without `\n` stays unread. `at_line_start` (`:234`).
- `flutter::api_error(code, message)` (`flutter.rs:55`). `ApiError` is `{ code, message }`.
- Raw image bytes over IPC: `tauri::ipc::Response` (`android.rs:342-358`) plus `toDataUrl` (`src/ui/screenshotPanel.ts:39`).
- CSP `img-src 'self' data:` (`src-tauri/tauri.conf.json`): `blob:` images do not load.
- External links: command `open_external_url`, http/https only (`commands.rs:618`, `is_safe_web_url` `:715`). Read its parameter name there.
- Clipboard: `writeToClipboard(text): Promise<boolean>` (`src/paneActions.ts:49`).
- `requestResume(paneId): Promise<boolean>` (`src/appAgentSuspend.ts:158`) works only for a suspended record. `visibleSuspendedPaneIds` (`agentSuspend.ts:104`).
- `pane_layout` returns `[]` while a herdr popup is open (`commands.rs:512-521`).

**New Rust commands** (`src-tauri/src/transcript.rs`), all inside `tokio::task::spawn_blocking`:
```
transcript_read(session_id: String, after: Option<u64>, before: Option<u64>) -> TranscriptChunk
  TranscriptChunk (camelCase) { replace: bool, more: bool, end: u64, lines: [{ offset: u64, entry: object|null }] }
transcript_image(session_id: String, offset: u64, index: usize) -> String        // "data:image/png;base64,..."
chat_image_file(root: String, path: String) -> tauri::ipc::Response              // raw bytes
Errors: invalid_session, not_found, io_error, outside_root, not_a_file, too_large, not_an_image
```
JS argument names are camelCase (`sessionId`).

**Transcript format.** Measured on 60 recent top-level files, Claude Code 2.1.330 to 2.1.358:
- Path `<projects>/<slug>/<session-id>.jsonl`. Subagents live in separate files under `<session-id>/subagents/`.
- Files reach 22.6 MB and one line reaches 2.35 MB, but the largest file has only 164 user and assistant lines out of 717. Most lines are bookkeeping.
- `assistant`: one content block per line (`thinking`, `text`, `tool_use`).
- `user`: `message.content` is a string, or a list of `text`, `tool_result`, `image`. Flags `isMeta`, `isCompactSummary`. `origin.kind` is `human`, `peer`, `task-notification` or absent.
- A message typed while Claude works is **not** a `user` line. It is `{type:"attachment", attachment:{type:"queued_command", commandMode:"prompt", prompt: string|list, origin?, isMeta?}}`. 0 of 68 appeared again as a user line.
- `toolUseResult.structuredPatch`: hunks `{ oldStart, oldLines, newStart, newLines, lines[] }`. It is empty for a created file.
- There is no exit-code field. Of 51 failed results, 30 start with `Exit code N`.
- Images: `{type:"image", source:{type:"base64", media_type, data}}`. Median 190 KB, largest 656 KB of base64.
- Other line types that carry no chat content: attachment (except above), data-flow-records, api-request, api-request-blob, last-prompt, session-owner, atis-latch, mode, api-request-route, ai-title, permission-mode, queue-operation, call-started, file-history-snapshot, file-history-delta, tools-used, cost-state, bridge-session, api-request-shape, derived-from, pr-link, data-flow-incomplete, artifact-autoreact-ledger.

### edge cases

| Case | Handling | Source |
|---|---|---|
| Size changes during the handshake | resend after the connection is stored | `dispatch.rs:94-107`, `commands.rs:250-251` |
| Last line without newline | not read yet | `usage_history.rs:215-216` |
| File shrank or was replaced | `after` past the end or not at a line start: read the tail, `replace: true` | `usage_history.rs:234` |
| `/clear` or resume gives a new id | list again when `state_change_seq` changes, on window focus and on each open. An idle change from another client shows only after one of these | `appKanban.ts:33-43` |
| No session id yet, or no file before the first prompt | status `empty`, "Nothing here yet" | live structure |
| Chat opens after the pane boxes were sent | `onPaneBoxes` sends the last boxes at once | `paneChrome.ts:132-134` |
| Focus falls to `body` when a Chat hides or goes away | step 2.6 rule 13 | a hidden or removed element loses the focus |
| Image over 50 megapixels | `too_large` from the image header, before any byte reaches the page | step 2.1 |
| The user rewound a prompt | Chat shows the old and the new prompt. Accepted for v1 | several prompts with one `parentUuid` |
| herdr popup open | layout is `[]`: hide every Chat, keep its data | `commands.rs:512-521` |
| Image path is absolute or has `..` | `regular_file` canonicalizes and checks the root | `files.rs:127-137` |
| Dialog closes and focuses the terminal | capture-focus listener sends focus back to Chat | `src/ui/modal.ts:85`, `appKanban.ts:161-163` |
| Paste answer arrives late | guard in `sendPaste` | `src/appTerminalInput.ts:29` |
| File dropped on Chat | refused with a notice | `src/dragDropFiles.ts:41-44` |

### counterintuitive
- **Do not show a "can't show" row for every unknown line type.** Bookkeeping lines outnumber messages about 4 to 1, and `api-request-blob` carries a `message` that repeats the conversation.
- **Images rarely share one message.** Each screenshot is its own tool result with one image, so a gallery per message would always have one tile. Collect the images of a run of consecutive tool calls into one gallery.
- **`task-notification` user lines have `isMeta: false`.** Filter by `origin.kind`, not only `isMeta`.
- **A single pane has no header** (`headerMode` returns `none`, `src/paneChrome/geometry.ts:81-85`), so a button only in the pane header would be missing in the most common layout.
- **"Under 600px" cannot happen today.** `minWidth` is 640 in both Tauri config files.
- **WebKit has no scroll anchoring**, so Chat must restore its scroll position itself. Turn it off in Chromium too, so both behave the same.
- **`focusKeyboardCapture()` does nothing while a rename input has the focus** (`src/keyboard/focusCapture.ts:36`). If the sidebar hides at that time, the input never blurs, the render guard stays on, and the sidebar stops updating (`appSidebarPanel.ts:122`). Blur the input first.
- **A context menu focuses the terminal capture before it runs the chosen item** (`src/ui/menu.ts:189-190`, `:397`). So a drawer that closes on capture focus breaks "Rename…".
- **`[hidden]` does not hide a `.kanban-btn`**, because the class sets `display: grid`. The badge already needs its own rule in `style.css`.

### risks
- **Phase 1 cause is about 90% sure, not reproduced.** It is wrong if the new log shows no "asks for this window size" line, or shows 80x24 there: then the fault is in the page (`src/render/renderer.ts:410-414`). `engine.rs:601,616` and `dispatch.rs:176` also send an 80x24 hello as probes, so an 80x24 line in the *server* log can come from a probe.
- **Transcript format is private to Claude Code.** A change can hide content. If every row is unknown, Chat shows the "can't read" state. The terminal always works.
- **A full scan of a large file per older page.** I estimate tens of ms for 22 MB. Not measured; step 2.1 measures it.
- **Windows is not testable on this Mac.** CI covers build and unit tests, not looks.

### rejected alternative
A Markdown library (`marked` plus a sanitizer). It produces HTML strings, so it needs `innerHTML` on untrusted text and two dependencies. The real text uses few features: in 765 text blocks, bold 313, bullets 234, ordered lists 131, tables 23, links 12, headings 9. About 150 lines of DOM code cover that.

### ui direction
**Direction:** a quiet reading surface inside the existing VS Code-like chrome. **Tone:** calm 5/5, dense 3/5, playful 1/5. Design is approved; do not redesign it.

**Tokens only, no hard-coded colours** (except `rgba(0,0,0,x)` for shadows and scrims, as the app does today): `--terminal-background`, `--sideBar-background`, `--sideBar-border`, `--foreground`, `--descriptionForeground`, `--list-hoverBackground`, `--button-background`, `--focusBorder`, `--menu-border`, `--herdr-status-working/-blocked/-done`, `--errorForeground`, `--herdr-danger`. Monospace: `FONT_STACK` from `src/render/renderer.ts:22`. Reuse `.btn`, `.btn--primary`, `.codicon`, `.diff-row*`, `.tok-*`.

**Skeleton (one Chat):** header, scrolling log with one centred column, footer.

| Part | Measures |
|---|---|
| Header | min-height 40px, padding 0 16px, gap 10px, bottom border 1px, 13px. Status dot, title 600 with ellipsis, status word and age 12px dim, spacer, Chat/Terminal control |
| Chat/Terminal control | gap 2px, padding 2px, radius 6px, side background, 1px border. Buttons 12px, radius 4px, padding 3px 12px, min-height 24px. Active button uses `--button-background` |
| Column | full width (since 2026-12-29), padding 20px 16px 28px, gap 18px |
| User message | hover background, radius 8px, padding 10px 14px, 14px/1.55, plain text with `pre-wrap` |
| Paragraph | 14px/1.6, full width. Inline code 12.5px, padding 1px 5px, radius 3px |
| Tool row | min-height 28px, gap 8px, 13px dim; 12px chevron, verb in foreground, detail mono 12px ellipsis, state 12px on the right. Body padding-left 44px, mono 12px/22px |
| Code card | 1px border, radius 6px, side background. Header min-height 34px, padding 0 4px 0 12px, 12px dim language, Copy. Body mono 13px/20px, padding 10px 0, horizontal scroll |
| Table | header 600, cells padding 7px 12px, 13px, horizontal scroll |
| Gallery | `grid-template-columns: repeat(auto-fit, minmax(min(100%, var(--tile)), 1fr))`. `--tile`: 1-2 images 220px, 3-4 140px, 5-9 100px, 10+ 72px. Gap 10px (6px under 120px), radius 6px (4px under 120px), `aspect-ratio: 16/10`, `object-fit: contain`, zoom-in cursor |
| "+N" tile | min-height 44px, weight 600. At most 20 image tiles before it |
| Footer box | 1px border, radius 8px, padding 10px 10px 10px 14px; icon, text, primary button. Blocked: border in `--herdr-status-blocked` |
| Compact (Chat 560px wide or less) | column padding 14px 12px 20px, footer margin 0 12px 12px, header age hidden |

**States and exact copy**

| State | Copy |
|---|---|
| Footer, normal | "Type to Claude in the terminal." + **Open Terminal**. A message box replaced it on 2026-12-29: see `llm_wiki/areas/chat.md` |
| Footer, blocked | "Claude is waiting for your answer" + **Answer in Terminal** |
| Footer, suspended | "Suspended to save memory. The chat is safe. Resume to continue." + **Resume** |
| Footer, ended | "Claude has exited. You can still read and copy this chat." + **Open Terminal** |
| Nothing yet | "Nothing here yet" / "Your messages and the answers show here." |
| Loading | "Opening the chat" / "The newest messages show first." |
| Unreadable | "Cowbell can't read this chat" / "Claude Code may have changed its file format. The terminal still works." + **Open Terminal** |
| Not a Claude pane | button hidden. The shortcut shows the notice "Chat works in panes that run Claude Code." |
| New messages below | pill "4 new messages" with a down chevron |
| Older window shown | pill "Newest messages" with a down chevron |
| Unknown content | warning icon, "Cowbell can't show this part of the chat yet." |
| Compaction | divider "Claude shortened the chat here" |
| Interrupt | "You stopped Claude here." |
| Copy | "Copy", "Copied" for 1.6 s, "Couldn't copy" in error colour |
| Long code | "Showing 16 of 214 lines" + **Show all** |
| Command state | "Passed in 6 s", "Failed, exit code 2", "Failed", "Running", "Stopped" |
| Mentioned image | path + **Show preview**; "Loading after.png"; "Can't find after.png" / "Claude named it build/after.png."; "Cowbell only previews images in this project." |

### Chat placement, and why
Each Chat is one DOM panel in a `#chat-layer` inside `#terminal-wrap`, placed on its pane's content box. The box comes from `src/paneChrome`, which already computes it.
- **Split panes** stay visible, because Chat covers only its own rectangle.
- **The canvas is never resized or hidden**, so toggling sends no `resize` and causes no SIGWINCH.
- **Z-order:** the layer has `z-index: 1` and sits before `.pane-chrome` (also 1) in the DOM. The focus ring, dim layer and pane buttons draw above Chat. The find bar (3), diff, file viewer and kanban (4) and the connection banner (5) cover it.
- **Positions change only when the pane-chrome key changes**, after its early exit (`paneChrome.ts:132-134`). Nothing is added to the paint path.

### acceptance
- **Offline:** `npm run check` ends with no failure (fmt, clippy, cargo test, tsc, vitest).
- **Live:** the user runs `npm run install:mac`, then the manual checks at the end of each phase.
- **Startup, by the user, on macOS.** `npm run bench:startup` does not run on macOS: `scripts/bench-startup.mjs:29` names `herdr-gui.exe`. The app itself supports the bench on every OS (`commands.rs`, `report_ready`). Quit Cowbell first, because only one instance can run. Then run this 5 times with the Phase 1 build and 5 times with the Phase 2 build: `HERDR_GUI_BENCH=1 /Applications/Cowbell.app/Contents/MacOS/herdr-gui`. Each run prints `first_paint_ms` and exits. Pass: the Phase 2 median is under 1000 and at most 50 ms over the Phase 1 median. On Windows, use `npm run bench:startup`.
- **Memory, by the user.** In Activity Monitor, add the memory of Cowbell and its web content process. Read it with Chat closed, then with the largest session open after a scroll through its images, then 1 minute after Chat closes. Pass: the last value is within 50 MB of the first.

### smallest-change check

| Step | Why nothing smaller works |
|---|---|
| 1.1 | The resend must follow the stored connection; a page-side retry would guess at timing |
| 1.2 | The helper takes a connection and a closure only so this race can be tested without a Tauri app |
| 2.1 | Large and private data must be cut before IPC, and paths need Rust checks. It reuses the line reader and path guard |
| 2.2 | Raw lines need pairing and filtering; one pure function |
| 2.3 | No Markdown code exists in the repo; diff rows and data URLs are reused |
| 2.4 | The view itself |
| 2.5 | Pane boxes exist but are private; the input guard is one predicate |
| 2.6 | One owner for polling, focus and lifecycle |
| 2.7 | Entry points only: one button, one menu item, one shortcut |
| 3.1 | The two smaller layouts are unreachable without it |
| 3.2 | CSS does the layout; script only opens and closes the drawer |
| 3.3 | Two wrapper spans and one clamp; the rest is CSS |
| 3.4 | One panel that CSS hides below 1500px |
| 1.3, 2.8, 3.5 | Repo rule: wiki in the same change (`gui/CLAUDE.md`) |

### open questions, with my default
1. **Where is the toggle?** Default: one button in the tab strip next to the kanban button. It acts on the focused pane and hides for non-Claude panes. It never covers the terminal and works for single and split panes. Chat's own header has the Chat/Terminal control from the design.
2. **Minimum window width?** Default 480 (from 640). Below that the Windows menu bar does not fit.
3. **Unknown line types.** Default: an unlisted type shows a row only if it has a `message`; otherwise it is ignored. Strictly showing every unknown type would add noise with each Claude Code release.
4. **Mentioned images outside the project folder** (for example temporary folders). Default: not previewed.
5. **"Resume session" after Claude exits.** Default: left out, because `requestResume` needs a suspended record. The footer offers Open Terminal.
6. **Sidebar toggle between 600 and 839px.** Default: it opens the full sidebar as a drawer. A sidebar the user hid stays hidden (no rail).
7. **Highlighting for shell, Python and Rust.** Default: plain text, because `src/files/highlight.ts` has no such language.
8. **Copy image, Show in Finder, grouped "3 files" tool rows** are in the mockup but not in the requirements. Default: left out.

---

# PHASE 1: startup size

**Step 0 (once, before any edit).** Run `npm run check` and save the result. If it fails now, report the failures as the baseline and do not fix them here. `exec: mechanical`.

### step 1.1: resend a size that changed during the connect
- **files** `src-tauri/src/conn.rs`, `src-tauri/src/dispatch.rs`, `src-tauri/src/commands.rs`
- **depends on** nothing
- **edit** `conn.rs`

  A. Replace the `herdr_wire` import (lines 29-32):
```rust
use herdr_wire::{
    ClientMessage, ClientSurfaceSize, EndpointClientHello, EndpointServerWelcome, ServerMessage,
    ENDPOINT_HELLO_KIND, ENDPOINT_WELCOME_KIND, MAX_FRAME_SIZE,
};
```
  B. After `const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);` add:
```rust
/// `resend_changed_size` stops after this many sends. A later `resize` command sends for itself.
const MAX_SIZE_SENDS: usize = 5;

/// `(cols, rows, cell_width_px, cell_height_px)`, as `commands::Inner::last_size` returns it.
pub type SurfaceSize = (u16, u16, u32, u32);
```
  C. After the closing brace of `pub async fn send` (line 361) add:
```rust

    /// Tells the server the size of the shell surface (`ClientShellResize`).
    pub async fn send_size(&self, size: SurfaceSize) -> Result<(), ConnError> {
        let (cols, rows, cell_width_px, cell_height_px) = size;
        self.send(&ClientMessage::ClientShellResize {
            cell_width_px,
            cell_height_px,
            surface_size: ClientSurfaceSize { cols, rows },
            pixel_mouse: false,
        })
        .await
    }

    /// Sends the size again while `last_size` differs from the size the server has.
    /// `known` is the size in the hello. It sends nothing when the size did not change.
    pub async fn resend_changed_size(
        &self,
        mut known: SurfaceSize,
        last_size: impl Fn() -> SurfaceSize,
    ) -> Result<(), ConnError> {
        for _ in 0..MAX_SIZE_SENDS {
            let size = last_size();
            if size == known {
                break;
            }
            tracing::info!(?known, ?size, "the window size changed during the connect; sending it");
            self.send_size(size).await?;
            known = size;
        }
        Ok(())
    }
```
- **edit** `dispatch.rs`

  D. `use crate::conn::{ConnError, Connection};` -> `use crate::conn::{ConnError, Connection, SurfaceSize};`

  E. In `initial_hello` (lines 38-40), old:
```rust
    let (cols, rows, cell_width_px, cell_height_px) = inner.last_size();
    EndpointClientHello {
```
  new:
```rust
    hello_with_size(inner.last_size())
}

fn hello_with_size(size: SurfaceSize) -> EndpointClientHello {
    let (cols, rows, cell_width_px, cell_height_px) = size;
    EndpointClientHello {
```
  F. Old (line 94): `        match Connection::connect(&socket_path, &initial_hello(&inner)).await {` new:
```rust
        // One read for both: the hello and the check after the connect must use the same size.
        let hello_size = inner.last_size();
        match Connection::connect(&socket_path, &hello_with_size(hello_size)).await {
```
  G. After `*inner.connection.write().await = Some(conn.clone());` add:
```rust
                let (cols, rows, cell_w, cell_h) = hello_size;
                tracing::info!(cols, rows, cell_w, cell_h, "connected with this hello size");
                // A `resize` during the handshake stored its size and failed with
                // `not_connected`, and the page does not send the same size twice. The
                // connection is stored now, so a later `resize` sends for itself.
                if let Err(err) = conn
                    .resend_changed_size(hello_size, || inner.last_size())
                    .await
                {
                    tracing::warn!("could not send the new window size: {err}");
                }
```
  H. In `resync`, replace the lines from `let (cols, rows, cell_width_px, cell_height_px) = inner.last_size();` to the end of that `let _ = conn ... .await;` statement with `    let _ = conn.send_size(inner.last_size()).await;`
- **edit** `commands.rs`

  I. Line 13: remove `ClientSurfaceSize, ` from the import.

  J. In `resize`, after `state.inner.set_last_size(...)` add `    tracing::info!(cols, rows, cell_w, cell_h, "the page asks for this window size");`. Then replace everything from `let (cols, rows, cell_w, cell_h) = state.inner.last_size();` to the end of the function body with:
```rust
    conn.send_size(state.inner.last_size())
        .await
        .map_err(ApiError::from)
```
  Keep the "Two quick resizes" comment. Then run `cargo fmt`.
- **why it has no race** The connection is stored before the helper reads the size. A `resize` that got `not_connected` stored its size earlier, so the helper sees it. A later `resize` sends for itself. If the helper sends an old size after a newer one, its next read corrects it.
- **lines** about 85
- **exec** `mechanical`: exact text. If it does not compile, stop and report.
- **verify** `cargo clippy --workspace -- -D warnings` ends with `Finished`.

### step 1.2: regression tests
- **files** `src-tauri/tests/fake_server.rs`
- **depends on** 1.1
- **edit** Add `use std::sync::{Arc, Mutex};` after the existing `std::sync::atomic` import. Append at the end:
```rust
/// The welcome and the snapshot: the server's half of the handshake after the hello.
async fn write_handshake_reply<S>(stream: &mut S)
where
    S: tokio::io::AsyncWrite + Unpin,
{
    let welcome = serde_json::json!({
        "generation": 1,
        "server_version": "0.9.1",
        "snapshot_codec": "shell.snapshot.v1",
        "surface_codec": "shell.surface.v1",
        "input_codec": "shell.input.semantic.v1",
        "blob_codec": "shell.blob.v1",
        "methods": [],
        "capabilities": [],
    });
    for (kind, data) in [
        ("endpoint.welcome.v1", welcome.to_string()),
        ("shell.snapshot.v1", minimal_snapshot_json()),
    ] {
        let kind = kind.into();
        write_server_message(stream, &ServerMessage::EndpointControl { kind, data }).await;
    }
}

/// Connects with an 80x24 hello and runs the step after the connect. `new_size` is stored while the
/// server holds the welcome back. Returns the first message that the server gets after the hello.
async fn first_message_after_connect(new_size: Option<(u16, u16, u32, u32)>) -> ClientMessage {
    let socket_path = unique_socket_path();
    let listener = LocalSocketListener::from_options(
        ListenerOptions::new().name(listener_name(&socket_path)),
    )
    .expect("bind fake server");
    let last_size = Arc::new(Mutex::new((80, 24, 8, 16)));

    let page_size = last_size.clone();
    let server = tokio::spawn(async move {
        let mut stream = listener.accept().await.expect("accept client connection");
        let _hello = read_client_message(&mut stream).await;
        if let Some(size) = new_size {
            *page_size.lock().unwrap() = size;
        }
        write_handshake_reply(&mut stream).await;
        read_client_message(&mut stream).await
    });

    let hello_size = *last_size.lock().unwrap();
    let conn = Connection::connect(&socket_path, &expected_hello())
        .await
        .expect("connect to fake server");
    conn.resend_changed_size(hello_size, || *last_size.lock().unwrap())
        .await
        .expect("resend the size");
    conn.send(&ClientMessage::ClientShellFocus { focused: true })
        .await
        .expect("send focus");
    tokio::time::timeout(TEST_TIMEOUT, server)
        .await
        .expect("the server got no message")
        .expect("server task")
}

#[tokio::test]
async fn a_size_change_during_the_handshake_reaches_the_server() {
    match first_message_after_connect(Some((142, 40, 9, 18))).await {
        ClientMessage::ClientShellResize {
            cell_width_px,
            cell_height_px,
            surface_size,
            ..
        } => {
            let want = ClientSurfaceSize { cols: 142, rows: 40 };
            assert_eq!(surface_size, want);
            assert_eq!((cell_width_px, cell_height_px), (9, 18));
        }
        other => panic!("expected ClientShellResize, got {other:?}"),
    }
}

#[tokio::test]
async fn an_unchanged_size_is_not_sent_again() {
    let first = first_message_after_connect(None).await;
    assert!(
        matches!(first, ClientMessage::ClientShellFocus { focused: true }),
        "expected the focus message first, got {first:?}"
    );
}
```
  Run `cargo fmt`.
- **lines** about 90
- **exec** `mechanical`: exact text. If it does not compile, stop and report.
- **verify** `cargo test -p herdr-gui --test fake_server` shows both new tests `ok` and 0 failed.
- **limit** The tests cover the helper, not its call in `run_reconnect_loop`, which needs a Tauri `AppHandle`.

### step 1.3: wiki
- **files** `llm_wiki/protocol.md`, `llm_wiki/CHANGELOG.md`
- **edit** In `protocol.md`, section Connection, correct the stale line numbers and add: "After a connect, `resend_changed_size` (`src-tauri/src/conn.rs`) sends the window size again if it changed during the handshake." Add a dated CHANGELOG entry on top, in its format.
- **lines** about 8. **exec** `judgment`: prose. **verify** `grep -c resend_changed_size llm_wiki/protocol.md` prints 1 or more.

### Phase 1 overall verify
`npm run check`. Then the user:
1. Runs `npm run install:mac` (about 5 min).
2. Quits and opens Cowbell 10 times. Panes must fill the window each time.
3. Runs `grep -E "window size|hello size" ~/Library/Logs/herdr-gui/herdr-gui.log | tail -40`. A "size changed during the connect" line proves that the race happened and was fixed. If panes are still 80x24, send these lines: the cause is another one.

---

# PHASE 2: Chat view

**Parallel:** 2.1, 2.2, 2.3 and 2.5 share no files, and each verify command covers only its own step, so they can run at the same time. When all four are done, run one joint check: `npm run check` passes. Then 2.4 (needs 2.2, 2.3), 2.6 (needs 2.1, 2.4, 2.5), 2.7, 2.8.

**All steps:** transcript text is untrusted. Use `textContent`; never `innerHTML`, never `href` from content. Fixtures are synthetic. Never copy text from real transcripts, and never log transcript text.

### step 2.1: Rust transcript reader
- **files** create `src-tauri/src/transcript.rs`; touch `src-tauri/src/lib.rs`, `src-tauri/src/files.rs`, `src-tauri/src/usage_history.rs`
- **edit, mechanical part**
  - `files.rs:161`: `fn regular_file` -> `pub(crate) fn regular_file`.
  - `usage_history.rs:217` and `:234`: `fn read_new_lines`, `fn at_line_start` -> `pub(crate) fn`.
  - `lib.rs`: add `pub mod transcript;` after `pub mod theme_import;`. In `generate_handler!`, after `kanban::kanban_finish,`, add `transcript::transcript_read,`, `transcript::transcript_image,`, `transcript::chat_image_file,`.
- **edit, new file.** Constants: `PAGE_LINES = 200`, `MAX_STRING_BYTES = 256 * 1024`, `MAX_IMAGE_BYTES = 20 * 1024 * 1024`, `MAX_IMAGE_PIXELS: u64 = 50_000_000`.
  1. `find_transcript(projects: &Path, session_id: &str)`: reject an invalid id with `invalid_session`. For each folder in `projects`, first test `is_file()` on the joined path `<slug>/<id>.jsonl`. Call `files::regular_file`, which canonicalizes, only on a hit. Return the newest match, or `not_found`.
  2. `read_window(path, after, before) -> TranscriptChunk`, on top of `read_new_lines`:
     - `after = None`: scan from 0. `after = Some(n)`: if `n` is past the end or not `at_line_start`, scan from 0 and set `replace`.
     - Ignore lines at or after `before`.
     - Keep the last `PAGE_LINES` wanted lines in a `VecDeque`. `more` is true when an earlier wanted line was dropped. If an `after` read drops lines, also set `replace`.
     - `end` is the offset after the last complete line.
     - Add `// ponytail: each page scans the whole file; keep a line index if 100 MB transcripts appear.`
  3. A line is wanted when: its type is `user` or `assistant`; or `system` with subtype `compact_boundary`; or `attachment` with `attachment.type == "queued_command"`; or it is not valid JSON (then `entry: null`); or its type is not in the known bookkeeping list and it has a non-null `message` (then `entry: null`). Drop lines with `isMeta`, `isSidechain` or `isCompactSummary` true. Check with a small borrowed struct, not a full `Value`, because most bytes are bookkeeping.
  4. `slim(entry) -> Value` keeps only `type`, `subtype`, `timestamp`, `origin`, `isApiErrorMessage`, `message.{role, content}`, `attachment.{type, prompt, commandMode, isMeta, origin}`, and `toolUseResult.{type, filePath, structuredPatch, interrupted, backgroundTaskId}` when it is an object. Inside the kept parts: replace the image `source` with `{ media_type, index }`, where `index` counts images in document order; reduce `thinking` and `redacted_thinking` blocks to their `type`; cut strings over `MAX_STRING_BYTES` at a char boundary and append `\n(Cut here. See it in Terminal.)`.
  5. `transcript_image`: check `at_line_start`, read that one line, walk images in the same order as `slim`, take `index`. Allow only `image/png`, `image/jpeg`, `image/gif`, `image/webp`. Decode the data with `clipboard::decode_clipboard_payload`, which rejects bad base64 and more than 8 MiB; `None` is `not_an_image`. Then call `check_image` (rule 7) before you return the string. Use one shared walk function, so the two counts cannot differ.
  6. `chat_image_file`: `files::regular_file(&root, &path)`, size cap (`too_large`), read, then `check_image` before you return the bytes. No SVG.
  7. `check_image(bytes)` uses `image_size(bytes: &[u8]) -> Option<(u32, u32)>`, written by hand without a dependency. `None` or a zero side is `not_an_image`. Width times height as `u64` over `MAX_IMAGE_PIXELS` is `too_large`. Read every byte with `get`, so short data gives `None` and never a panic.
     - PNG: signature, `IHDR` at 12, width at 16 and height at 20, big-endian `u32`.
     - GIF: `GIF87a` or `GIF89a`, width at 6 and height at 8, little-endian `u16`.
     - JPEG: `FF D8`, then walk the segments by length to the first `C0`-`CF` marker except `C4`, `C8` and `CC`. Height is at 5 and width at 7 from its `FF` byte, big-endian `u16`.
     - WebP: `RIFF`, `WEBP` at 8, chunk name at 12. `VP8 `: start code `9D 01 2A` at 23, width at 26 and height at 28, low 14 bits. `VP8L`: `2F` at 20, then a little-endian `u32` at 21 holds width - 1 (14 bits) and height - 1 (14 bits). `VP8X`: width - 1 at 24 and height - 1 at 27, 24 bits little-endian.
- **tests** in the same file, with the temp-folder style of `kanban.rs:233`: partial last line; malformed line gives `entry: null`; tail page and `more`; `before` page; incremental read; shrink gives `replace`; bookkeeping lines and `api-request-blob` are dropped; an unknown type with `message` gives a null entry; `originalFile`, base64 and thinking text never appear in the output; image index round trip; bad session ids (`../x`, empty, 129 characters); image file outside the root, via `..`, via a symlink (Unix only), a `.png` that is text, a folder; `image_size` for each format, for cut data at every length, and for a JPEG with a segment before the size marker; a header with 10000 x 6000 pixels gives `too_large` from both image commands.
- **lines** about 560 with tests
- **exec** `judgment`: new file
- **verify** `cargo test -p herdr-gui transcript` shows 0 failed. Also measure `read_window` on a generated 25 MB file in a release build and report the ms. If it is over 200 ms, report it before you go on.

### step 2.2: transcript parser
- **files** create `src/chat/transcript.ts`, `tests/unit/chat/transcript.test.ts`
- **contract**
```ts
export interface TranscriptLine { offset: number; entry: Record<string, unknown> | null }
export interface ChatImage { offset: number; index: number; name: string }
export type ToolState = "running" | "ok" | "failed" | "stopped" | "none";
export type ChatItem = { key: string; sig: string } & (
  | { kind: "user"; text: string; images: ChatImage[] }
  | { kind: "text"; markdown: string }
  | { kind: "tool"; verb: string; detail: string; input: string; output: string; state: ToolState; exitCode: number | null; seconds: number | null; command: boolean }
  | { kind: "diff"; verb: string; path: string; diff: string; added: number; removed: number }
  | { kind: "images"; images: ChatImage[] }
  | { kind: "note"; note: "stopped" | "compacted" }
  | { kind: "unknown" });
export function parseTranscript(lines: readonly TranscriptLine[], live: boolean): ChatItem[];
```
- **rules**
  1. Pure. It parses all held lines on every call, so a result finds its `tool_use` after an older page loads. A result without its `tool_use` is ignored.
  2. `key` is `<offset>:<block index>`. `sig` changes only when the drawn content can change: key, offset of the result, tool state, image count.
  3. User text: skip when `origin.kind` exists and is not `human`. `[Request interrupted` gives the `stopped` note. `<command-name>/x</command-name>` with optional `<command-args>` shows as `/x args`. Skip text that starts with `<local-command-stdout>`. Everything else shows as plain text.
  4. `queued_command` with `commandMode === "prompt"`, not `isMeta`, and origin absent or `human`: a user message.
  5. Edit or Write with a result and no error: a `diff` item. Build the text from `structuredPatch` as `@@ -a,b +c,d @@` plus `lines`. For a created file, use `@@ -0,0 +1,N @@` and `+` lines from `input.content`.
  6. Verbs: Read "Read", Edit "Edited", Write "Created" when the result type is `create`, else "Edited", Bash "Ran" (detail is `description`, else `command`; `command: true`), Agent "Agent", Skill "Skill", AskUserQuestion "Asked you". `mcp__server__tool` shows as `server: tool`. Any other tool shows its own name.
  7. State: no result is `running` when `live`, else `none`. `interrupted` is `stopped`. `is_error` is `failed`, with the exit code from `/^(?:<tool_use_error>)?Exit code (\d+)/`. `seconds` comes from the two timestamps.
  8. Images of consecutive tool results collect into one `images` item, placed after the run. The name is the base name of `input.file_path`, else "Image".
  9. Null entry or unknown block type in a user or assistant line: `unknown`. Adjacent ones become one. Skip `thinking`.
  10. Never throw on a wrong shape: treat it as `unknown`.
- **tests** one per rule, plus a fuzz-like test with numbers, nulls and arrays in every field.
- **lines** about 450 with tests. **exec** `judgment`: new file.
- **verify** `npx vitest run tests/unit/chat/transcript.test.ts` passes.

### step 2.3: Markdown, code card, shared helpers
- **files** create `src/chat/markdown.ts`, `tests/unit/chat/markdown.test.ts`; touch `src/ui/diffView.ts`, `src/ui/screenshotPanel.ts`
- **edit, mechanical part**
  - `screenshotPanel.ts:39`: `function toDataUrl` -> `export function toDataUrl`.
  - `diffView.ts`: move lines 54-62 (the `lines` element and its loop) into `export function diffLinesElement(text: string): HTMLElement`, which returns `lines`. In `renderDiffView`, replace lines 54-63 with `body.appendChild(diffLinesElement(diff.text));`.
- **contract**
```ts
export function renderMarkdown(source: string): DocumentFragment;
export function codeCard(code: string, label: string): HTMLElement;
/** Shows the first 16 lines when there are more than 24, with "Show all". */
export function shortened(lines: readonly string[], render: (lines: readonly string[]) => HTMLElement): HTMLElement;
/** Unique image paths in a message, at most 5, without URLs. */
export function imagePaths(source: string): string[];
```
- **rules** Support headings, nested bullet and ordered lists, tables, fenced code (an open fence runs to the end), quotes, paragraphs, bold, italic, inline code, `[text](url)` and bare URLs. HTML tags show as text.
  - A link is a `<button type="button" class="chat-link" title="url">` that calls `open_external_url`. Only http and https; any other scheme stays plain text.
  - Highlight with `languageFor("x." + ext)` and `tokenizeLine`. Map `typescript`, `javascript`, `kotlin`, `markdown` to their extensions.
  - Copy uses `writeToClipboard` and always copies the full code, also when shortened.
- **tests** (`// @vitest-environment jsdom`) each feature; `<img src=x onerror=...>` creates no `img`; `javascript:` and `data:` links create no button; no element has `href`; both copy results; 24 lines are not shortened and 25 are.
- **lines** about 380 with tests. **exec** `judgment`: new file.
- **verify** `npx vitest run tests/unit/chat/markdown.test.ts` passes. The joint check covers the types.

### step 2.4: Chat view and styles
- **files** create `src/ui/chatView.ts`, `tests/unit/chat/chatView.test.ts`; append to `src/style.css`
- **depends on** 2.2, 2.3
- **contract**
```ts
export type ChatStatus = "empty" | "loading" | "unreadable" | "ready";
export type ChatFooter = "normal" | "blocked" | "suspended" | "ended";
export interface ChatCallbacks {
  onTerminal(): void; onResume(): void; onOlder(): void; onNewest(): void;
  loadImage(image: ChatImage): Promise<string>;     // data URL
  loadImageFile(path: string): Promise<string>;     // data URL
}
export interface ChatView {
  el: HTMLElement;                                  // .chat, tabindex -1, role "region", aria-label "Chat"
  setHeader(status: AgentStatus, title: string, age: string): void;
  setFooter(footer: ChatFooter): void;
  setStatus(status: ChatStatus): void;
  setItems(items: readonly ChatItem[], options: { older: boolean; newer: boolean }): void;
  place(box: PaneBox | null): void;                 // null hides it
  dispose(): void;
}
export function createChatView(callbacks: ChatCallbacks): ChatView;
```
  Until 2.5 lands, declare the box parameter with the shape in 2.5, then import `PaneBox`.
- **rules**
  1. `setItems` keeps a `Map` from key to `{ sig, node }`. Walk with a cursor and insert only nodes that are new or changed. Do not move stable nodes: that would drop the user's text selection. A replaced `<details>` keeps its `open` value.
  2. Tool rows are native `<details><summary>`, closed. Diff cards are `<details open>`, using `diffLinesElement` and `shortened`.
  3. Image tiles are buttons with `aria-label="Enlarge image i of n"` and `title` = name. Each holds one `<canvas>` (width and height 100%, `object-fit: contain`).
     - On entry (`IntersectionObserver`, root = log, margin 800px): load the data URL into a detached `Image`, `await image.decode()`, draw it once, then remove its `src` and keep no reference to it or to the data URL. The canvas size is the contained size in the tile times `devicePixelRatio`, never over the natural size.
     - One promise chain in the module loads one image at a time, so at most one full-size image is decoded. After each `await`, skip the draw if the tile left the view, was removed or has no width.
     - On exit: set the canvas width and height to 0.
     - After a resize: `debounce` (`src/debounce.ts`, 200 ms) in the `ResizeObserver` callback, then load and draw again each tile in view that needs more than 1.25 times its drawn width and was not drawn at natural size. A smaller tile only scales in CSS.
     - "+N" replaces itself with the other tiles. A failed tile says "Can't show this image".
  4. A single image has the caption `name · W × H`, from the `naturalWidth` and `naturalHeight` that the tile read before it dropped the image.
  5. Enlarge uses `openModal(name, build, { className: "chat-image-modal" })` with a Close button. Only here does an `<img>` load the full size, with a new `loadImage` or `loadImageFile` call; `onClose` removes its `src`. The modal already has Esc, backdrop, focus trap and overlay registration (`src/ui/modal.ts:22`).
  6. Assistant text gets a mentioned-image row under it for each result of `imagePaths`. Nothing loads before the click on "Show preview".
  7. Scroll: "at the bottom" means within 24px. If at the bottom, stay there on new items and resizes. If not, remember the first visible item and its offset on each `scroll` event, and restore it after `setItems` and in a `ResizeObserver` callback. Observe the log and the column, so an app zoom also keeps the place. Ignore a height of 0 (hidden). Set `overflow-anchor: none`.
  8. The pill shows the number of items added since the user left the bottom. When `newer` is true it says "Newest messages" and calls `onNewest`.
  9. When `older` is true, show a "Show earlier messages" button at the top of the log.
  10. `.chat` sets `container: chat / inline-size`. Compact rules live in `@container chat (max-width: 560px)`.
  11. App zoom also changes Chat. Write every Chat font size as `calc(<px in the table> * var(--chat-zoom, 1))`, also for diff rows and code. Line heights have no unit: divide a px line height in the table by its font size. Row heights are `min-height`. Step 2.6 sets `--chat-zoom`.
  12. `place` sets `--chat-pill` on `el` to `${box.pillWidth}px`. The header ends before the zoomed pane's button pill: `padding: 0 calc(16px + var(--chat-pill, 0px)) 0 16px`.
- **CSS** As in the ui direction table. Also:
```css
.chat-layer { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
.chat { position: absolute; display: flex; flex-direction: column; background: var(--terminal-background); color: var(--foreground); pointer-events: auto; container: chat / inline-size; }
.chat[hidden], .kanban-btn[hidden] { display: none; }
.chat:focus { outline: none; }
```
- **tests** (jsdom; stub `IntersectionObserver`, `ResizeObserver`, `HTMLCanvasElement.prototype.getContext`, `Image.prototype.decode` and the natural size): an unchanged node keeps its identity after an append; a changed tool row keeps `open`; gallery tile sizes at 1, 3, 5, 10 images; 25 images give 20 tiles and "+5"; a tile draws once on entry at tile size times DPR, keeps no `src`, and has a 0 x 0 canvas after exit; two tiles never load at the same time; a tile that grows from 100 to 200px draws again and one that shrinks does not; Enlarge loads the full size and Close removes its `src`; `place` sets `--chat-pill`; each status and footer shows its copy and calls the right callback; HTML in every text field stays text.
- **lines** about 830 with CSS and tests. **exec** `judgment`: new file.
- **verify** `npx vitest run tests/unit/chat/chatView.test.ts && npx tsc --noEmit`.

### step 2.5: pane boxes and the input guard
- **files** `src/paneChrome/geometry.ts`, `src/paneChrome/paneChrome.ts`, `src/appState.ts`, `src/appLookups.ts`, `src/appTerminalInput.ts`, `src/paneActions.ts`, `src/scroll.ts`, `src/dragDropFiles.ts`
- **edit**
  - `geometry.ts:25`: `function contentBox` -> `export function contentBox`.
  - `paneChrome.ts:14`: add `contentBox` to the import from `./geometry`. After line 28 add:
```ts

/** Where a view over one pane goes: its content box in `#terminal-wrap`, as CSS lengths. */
export interface PaneBox {
  paneId: string;
  left: string;
  top: string;
  width: string;
  height: string;
  /** The only pane of the tab. */
  single: boolean;
  /** Width in px of the zoomed pane's button pill, which draws over the top right corner. */
  pillWidth: number;
}

let boxListener: (boxes: PaneBox[]) => void = () => {};
let lastBoxes: PaneBox[] = [];

function publishBoxes(boxes: PaneBox[]): void {
  lastBoxes = boxes;
  boxListener(boxes);
}

/** `appChat.ts` listens. It gets the last boxes at once, because `render` skips an unchanged layout. Then it gets the boxes when
 * the pane geometry changes, and `[]` when the chrome clears (no surface, or a herdr popup). */
export function onPaneBoxes(listener: (boxes: PaneBox[]) => void): void {
  boxListener = listener;
  listener(lastBoxes);
}
```
  - In `clear()`, before `lastKey = "";` add `  if (lastKey !== "") publishBoxes([]);`.
  - In `render`, after `const multi = layout.length >= 2;` add `  const boxes: PaneBox[] = [];`.
  - Move the two lines `const showZoomed = ...` and `const actionsWidth = ...` above `if (mode === "none") continue;`. Directly after them, still above that `if`, add:
```ts
    const content = contentBox(pane);
    // A single pane without a border fills the wrap, so its view follows a window drag before herdr answers.
    const fill = !multi && mode !== "strip";
    boxes.push({
      paneId: pane.pane_id,
      left: fill ? "0" : `${x(content.left)}px`,
      top: fill ? "0" : `${y(content.top)}px`,
      width: fill ? "100%" : `${(content.right - content.left) * cw}px`,
      height: fill ? "100%" : `${(content.bottom - content.top) * ch}px`,
      single: !multi,
      pillWidth: mode === "pill" ? actionsWidth : 0,
    });
```
  - Below in the same loop, rename the existing `const content = pane.inner_rect;` to `const inner = pane.inner_rect;` and its two uses `content.y` to `inner.y`.
  - After `applyHover();` at the end of `render`, add `  publishBoxes(boxes);`.
  - `appState.ts`: after `agentPopoverAutoOpened: false,` add:
```ts
  /** Panes whose Chat is visible now (`appChat.ts`). A Chat that is open but hidden is not in it. In memory only. */
  chatPanes: new Set<string>(),
```
  - `appLookups.ts`: at the end add:
```ts

/** True while Chat covers the focused pane: typed input and terminal commands must not reach the terminal under it. */
export function focusedPaneShowsChat(): boolean {
  return appState.chatPanes.has(appState.snapshot?.focused_pane_id ?? "");
}
```
  - `appTerminalInput.ts`: import `focusedPaneShowsChat` next to `targetPaneId`. In `sendTextCommit`, `sendPaste` and `sendKeyEvent`, change `if (!paneId) return;` to `if (!paneId || focusedPaneShowsChat()) return;`.
  - `paneActions.ts`: import it next to `focusedPaneId`. In `clearFocusedPane`, `if (paneId)` -> `if (paneId && !focusedPaneShowsChat())`.
  - `scroll.ts`: import it next to `focusedPaneId`. In `focusedPaneScrollMetrics`, `if (!paneId) return null;` -> `if (!paneId || focusedPaneShowsChat()) return null;`. In `scrollFocusedPaneToEdge`, `if (!paneId) return;` -> `if (!paneId || focusedPaneShowsChat()) return;`.
  - `dragDropFiles.ts`: add `showInfoNotice` to the `./appApi` import. After `if (!hit) return;` add:
```ts
  if (appState.chatPanes.has(hit.pane_id)) {
    showInfoNotice("Open Terminal to drop files into Claude.");
    return;
  }
```
- **lines** about 75. **exec** `mechanical`: exact text. A type error means stop and report.
- **verify** `npx vitest run tests/unit/paneChrome tests/unit/scroll.test.ts tests/unit/copyMode.test.ts tests/unit/dragDropFiles.test.ts` passes. The joint check covers the types and the other tests.

### step 2.6: controller
- **files** create `src/appChat.ts`, `tests/unit/chat/appChat.test.ts`, `tests/unit/paneChrome/paneBoxes.test.ts`; touch `src/appDom.ts`, `index.html`
- **depends on** 2.1, 2.4, 2.5
- **edit, mechanical part**
  - `index.html`: after the `keyboard-capture` textarea add `          <div id="chat-layer" class="chat-layer"></div>`. After the closing `</button>` of `#kanban-btn` add:
```html
          <button type="button" id="chat-btn" class="kanban-btn" aria-label="Chat" aria-pressed="false" hidden>
            <i class="codicon codicon-comment-discussion"></i>
          </button>
```
  - `appDom.ts`: after `kanbanBadgeEl` add:
```ts
export const chatLayerEl = document.getElementById("chat-layer") as HTMLDivElement;
export const chatBtn = document.getElementById("chat-btn") as HTMLButtonElement;
```
- **contract** `export function initChat(): void`, `export function toggleChat(): void`, `export function applyChatZoom(): void`. Constants `POLL_MS = 1500`, `MAX_LINES = 600`.
- **terms** A Chat is *open* while it has an entry in the `Map`. It is *visible* while its pane has a box. `appState.chatPanes` holds the visible ones, so input is blocked only while the user can see the Chat.
- **rules**
  1. `initChat` only adds listeners. It makes no IPC call and starts no timer. The interval runs only while at least one Chat exists.
  2. `toggleChat` acts on the focused pane. Allowed when the pane's snapshot agent is `claude`, or the pane is a visible suspended pane, or Chat is already open. Otherwise `showInfoNotice("Chat works in panes that run Claude Code.")`.
     - It does nothing while `.modal-backdrop, .wizard-backdrop` exists, as `toggleKanban` does (`appKanban.ts:132`).
     - To show Chat, first call `closeDiff(false)`, `hideFileViewer()`, `closeKanban()` and `closeFindBar()` (`appKanban.ts:110-112`).
     - If Chat is already open but the diff, the file viewer or kanban covers it, close only the cover, keep Chat, and focus it.
  3. Open: create the entry and the view, call `applyChatZoom()`, place the view on the last box of its pane, focus it, list the session, read. Close: delete the entry and dispose the view, then `focusKeyboardCapture()`. One function shows or hides a view and updates `appState.chatPanes` in the same call. Without a box, the view stays hidden and the pane is not in the set. Update the set before you move the focus: a blur can end an IME composition, and that text must not reach the terminal.
  4. A tab switch or a herdr popup hides the view and keeps its data. The entry is deleted when Chat closes or the pane leaves `snapshot.panes`.
  5. A poll reads the transcript for a visible Chat with a known session while `!document.hidden`, one at a time per Chat. Drop an answer when the Chat closed or its session changed meanwhile.
  6. Session: take it from the suspended record, else from `listAgents()`. List on open, when the pane's `state_change_seq` changes, and on window `focus` while a Chat is open. There is no list timer. Store the seq before the call, so a change during the call lists again. One list call serves all open Chats. If the agent left the pane, or the call fails, keep the last session. A new id clears the lines and reads the tail.
  7. Reads: first read with `after: null`, then `after: end`. `replace` replaces all lines. Older pages use `before: lines[0].offset`.
  8. Bound: when following the end and over `MAX_LINES`, drop the oldest lines down to 400 and set `older`. When an older page goes over the bound, drop the newest lines, set `newer` and stop polling the file. `onNewest` reads the tail again.
  9. Status: `loading` until the first answer. `empty` when the list has no session id for the pane yet, the read says `not_found`, or there are no wanted lines. `unreadable` for another read error, for only `unknown` items, and for a failed list call while no session is known. Rules 5 and 6 retry, so there is no "Try again" button.
  10. Footer: suspended, else ended (no Claude agent in the pane), else blocked, else normal. Header title: `agentTaskTitle(agent) ?? "Claude"`; age from `formatAge(statusAge.ageMs(...))`. Use `seenDoneTabs.effectiveStatus`, as `appMenuBar.ts` does.
  11. "Open Terminal" and "Answer in Terminal" close Chat and focus the pane with `api("pane.focus", { pane_id })` if needed. "Resume" calls `requestResume`.
  12. Image files: `chat_image_file` with `root` = the agent's `cwd` (or the suspended record's), then `toDataUrl`.
  13. Focus: one function, `syncFocus`:
     - Return if `.modal-backdrop, .wizard-backdrop` exists, or if kanban, the file viewer or the diff is not `hidden`.
     - *Lost* means that `document.activeElement` is `null`, `document.body` or inside `chatLayerEl`. A hidden or removed Chat leaves the focus on `body`.
     - If the focus is neither lost nor on `keyboardCapture`, return: a text field, menu or popover has it.
     - If the focused pane has a visible Chat, focus that Chat, unless the focus is already inside it.
     - Else, if the focus is lost, call `focusKeyboardCapture()`.

     Run it on capture focus, when `snapshot.focused_pane_id` changes, when any Chat becomes visible or hidden, and when an entry is deleted. Do not run it on each snapshot or box move, because that would drop a text selection.

     Order with rule 4. On a snapshot: delete the entries of closed panes, update headers and footers, then run `syncFocus` once if needed. On new boxes: show, hide and move all views and update the set, then run `syncFocus` once if needed. If the snapshot arrives before the boxes, the capture gets the focus first and the Chat gets it when its box arrives.

     `initChat` must run after `initSourceControl`, `initFiles` and `initKanban` (`main.ts:178-180`), because the diff closes in its own capture listener.
  14. A `pointerdown` in a Chat of an unfocused pane sends `pane.focus`.
  15. Esc does nothing in Chat. Users press Esc to interrupt Claude; closing Chat on the first press would send the second to Claude.
  16. The button is visible when rule 2 allows it. `aria-pressed` follows the focused pane. A `mousedown` on it calls `preventDefault`, as in `appSidebarResize.ts:29`. Its title is `Chat (<shortcut>)`; leave out the brackets while the shortcut is undefined.
  17. `applyChatZoom` sets `--chat-zoom` on `chatLayerEl` to `appState.settings.fontSize / DEFAULT_FONT_SIZE_PX` (from `src/render/renderer.ts:23`). Nothing calls it at launch.
- **tests** (jsdom, mocks as in `tests/unit/kanban/appKanban.test.ts`): no IPC and no timer after `initChat`; open reads the tail, then increments; close stops the timer and empties the set; Chat opened with no box blocks no input, and a box that comes later shows it; the toggle does nothing under a dialog, closes kanban, diff, file viewer and find bar, and keeps an open Chat that one of them covered; no session id shows `empty`, and 30 s without a seq change makes no second `listAgents` call; a seq change and a window focus each make one; a late answer after close draws nothing; a new session id resets; an empty box list hides and a later list shows; capture focus goes to Chat; a switch to a tab with Chat focuses it; closing the pane whose Chat has the focus gives the focus to the next pane's Chat, or else to the capture; a popup (`[]`) gives the focus to the capture, and the next boxes give it back; a focused text field keeps the focus in all these cases; `sendTextCommit` sends nothing while Chat covers the focused pane, also from a `compositionend` during the toggle; `applyChatZoom` sets the ratio; the bound in both directions; suspended, ended and blocked footers. In `paneBoxes.test.ts` (jsdom, mocked `invokeSafe`): a listener that registers after the first layout gets the boxes at once; the same layout again calls it no second time; an empty layout gives `[]`.
- **lines** about 620 with tests. **exec** `judgment`: new file.
- **verify** `npx vitest run tests/unit/chat tests/unit/paneChrome && npx tsc --noEmit`.

### step 2.7: shortcut, menu, startup
- **files** `src/shortcuts.ts`, `src/ui/menus.ts`, `src/appMenuBar.ts`, `src/main.ts`, `tests/unit/ui/menus.test.ts`
- **depends on** 2.6
- **edit**
  - `shortcuts.ts`, after the `view.kanban` entry:
```ts
  {
    id: "view.chat",
    menu: "View",
    label: "Chat",
    display: "Ctrl+Shift+L",
    combo: combo(true, true, false, "KeyL"),
  },
```
    In `MAC_ENTRIES`, after `"view.kanban"`: `  "view.chat": { combo: cmd("KeyL", { shift: true }) },`
  - `menus.ts`: after `onToggleKanban(): void;` add `  onToggleChat(): void;`. After the `view.kanban` item add:
```ts
    {
      id: "view.chat",
      label: "Chat",
      shortcut: shortcutDisplay("view.chat"),
      onSelect: ctx.onToggleChat,
    },
```
  - `appMenuBar.ts`: import `toggleChat` from `./appChat`, and `focusedPaneShowsChat` from `./appLookups`. After `onToggleKanban: toggleKanban,` add `  onToggleChat: toggleChat,`. After the `"view.kanban"` handler add `  "view.chat": () => menuBarContext.onToggleChat(),`. In `"pane.find"`, before `openFindBar();`, add `    if (focusedPaneShowsChat()) return; // it would search the terminal under Chat`. Change `"pane.copyMode": enterCopyMode,` to:
```ts
  "pane.copyMode": () => {
    if (!focusedPaneShowsChat()) enterCopyMode();
  },
```
  - `appMenuBar.ts`, zoom: import `applyChatZoom` from `./appChat` too. In `onZoomIn`, `onZoomOut` and `onZoomReset`, add `    applyChatZoom();` before `persistSettings();`.
  - `main.ts`: import `initChat` from `./appChat`; after `initKanban();` add `  initChat();`.
  - `menus.test.ts`: after `onToggleKanban: noop,` add `    onToggleChat: noop,`.
- **lines** about 35. **exec** `mechanical`: exact text.
- **verify** `npx tsc --noEmit && npx vitest run` passes.

### step 2.8: wiki
- **files** create `llm_wiki/areas/chat.md`; touch `map.md`, `code_map.md`, `index.md`, `CHANGELOG.md` in `llm_wiki/`
- **edit** Follow the form of `llm_wiki/areas/kanban.md`: purpose, key files, data, limits, focus rules, security rules. Short active sentences, one term per idea. Record these limits:
  - After a rewind, the transcript keeps the earlier prompts, and Chat shows all of them.
  - A session change while Claude is idle (`/clear` or `/resume` from another herdr client) shows only after the next status change, a window focus or a new open.
  - Without a session id from herdr's Claude integration, Chat stays on "Nothing here yet".
  - Images over 50 megapixels do not show.
- **lines** about 80. **exec** `judgment`: prose. **verify** `grep -l "\[\[chat\]\]" llm_wiki/map.md llm_wiki/code_map.md llm_wiki/index.md` prints three files.

### Phase 2 overall verify
1. `npm run check` passes.
2. `grep -rnE "innerHTML|insertAdjacentHTML|\.href" src/chat src/ui/chatView.ts src/appChat.ts` prints nothing.

Then the user, after `npm run install:mac` (about 10 min):
1. Open Chat with the tab-strip button and with `Cmd+Shift+L`. Toggle several times: the terminal must not redraw or change size.
2. Input leaks. After each action, go back to Terminal: nothing was typed.
   - In Chat, type letters, paste, and drop a file.
   - Start an IME composition in the terminal (for example Pinyin), then press `Cmd+Shift+L` before you commit it.
   - Switch to a tab whose focused pane shows Chat and type at once.
   - Split with Chat in both panes, close the focused pane and type at once.
3. Split two panes with Chat in one. Click between them; keys reach only the terminal pane.
4. While Claude works, scroll up and select text. The place and the selection stay, and the pill counts new messages.
5. Check a diff, a failed command, a code block with Copy, a link, one image, 5 or more images, and "Show preview" for a real and a missing file.
6. Let Claude ask a question, then press "Answer in Terminal".
7. Suspend, resume, and exit Claude with Chat open. Type `/clear` in Terminal and open Chat again: the old messages are gone. Run `/clear` from a second herdr client while Chat is open: Chat changes after you leave Cowbell and come back.
8. Open kanban, a file and a diff over Chat, and a dialog. Close each: focus returns to Chat. With each one open, press `Cmd+Shift+L`: a cover closes and Chat stays; under a dialog nothing happens.
9. Open the largest session and load earlier messages twice.
10. Zoom in, out and reset with the focus in Chat: the Chat text and the terminal text both change, and the same message stays on top.
11. Zoom a split pane that shows Chat: its title and the Chat/Terminal control stay left of the pane buttons.
12. Do the startup and memory checks of the acceptance section.

---

# PHASE 3: window and pane width

**Order:** 3.1 can run at any time. 3.2, 3.3 and 3.4 all edit `src/style.css`, so run them one after another. 3.4 needs Phase 2. To revert Phase 2 alone, revert 3.4 first. The Chat container query (560px) and the 800px column are already in 2.4, because they are how Chat is styled.

**No oscillation, one resize**
- Window breakpoints use only the window width (`@media`, `matchMedia`). The sidebar form cannot change the window width. The Chat query uses the pane width, which Chat cannot change. So no layout can trigger itself.
- A sidebar form change resizes `#terminal-wrap`. The existing trailing 150 ms debounce (`src/appTerminalInput.ts:108-124`) sends one size after the drag stops. Do not animate the column width.
- The drawer floats over the editor, so it sends no size.
- During a drag, a single-pane Chat follows live. In a split, Chat and the terminal panes move together once herdr answers.

### step 3.1: allow a narrower window
- **files** `src-tauri/tauri.conf.json`, `src-tauri/tauri.macos.conf.json`
- **edit** In both: `"minWidth": 640,` -> `"minWidth": 480,`. Keep `minHeight` 400.
- **lines** 4. **exec** `mechanical`: one value in two files.
- **verify** `grep -c '"minWidth": 480' src-tauri/tauri.conf.json src-tauri/tauri.macos.conf.json` prints `:1` for both.

### step 3.2: rail and drawer
- **files** `src/appSidebarResize.ts`, `src/appMenuBar.ts`, `src/appSidebarPanel.ts`, `src/ui/sidebar.ts`, `src/style.css`, `tests/unit/appSidebarResize.test.ts`, `tests/unit/ui/sidebar.test.ts`
- **behaviour**

| Window width | Sidebar | Toggle (button, menu, shortcut) |
|---|---|---|
| under 600px | hidden | opens the drawer |
| 600-839px | 52px rail; none if the user hid the sidebar | opens the drawer |
| 840px and up | as today | as today, saved |

- **edit** `appSidebarResize.ts`
```ts
/** Under this width the sidebar is a rail or gone, and the toggle opens it as a drawer over the editor. */
const NARROW = "(max-width: 839.98px)";

export function isSidebarNarrow(): boolean {
  return window.matchMedia?.(NARROW).matches ?? false; // jsdom has no matchMedia
}

function isDrawerOpen(): boolean {
  return mainEl.classList.contains("sidebar-open");
}

/** Under 840px: shows the sidebar over the editor. The saved visibility and the terminal size do not change. */
export function openSidebarDrawer(): void {
  if (!isSidebarNarrow()) return;
  mainEl.classList.add("sidebar-open");
  applySidebarVisibility();
  focusSidebarRow(sidebarEl);
}

/** `refocus` gives the focus to an open diff, else to the terminal. */
export function closeSidebarDrawer(refocus = true): void {
  if (!isDrawerOpen()) return;
  // A rename commits on blur. Without it the hidden input keeps the render guard, and `focusKeyboardCapture` does nothing.
  if (refocus) (document.activeElement as HTMLElement | null)?.blur();
  mainEl.classList.remove("sidebar-open");
  applySidebarVisibility();
  if (!refocus) return;
  if (diffViewEl.hidden) focusKeyboardCapture();
  else diffViewEl.focus(); // focus on the terminal closes a diff
}

/** Under 840px: opens or closes the drawer and returns true. */
export function toggleSidebarDrawer(): boolean {
  if (!isSidebarNarrow()) return false;
  if (isDrawerOpen()) closeSidebarDrawer();
  else openSidebarDrawer();
  return true;
}
```
  - `applySidebarVisibility`: `aria-pressed` is the drawer state when narrow, else `settings.sidebarVisible`.
  - `wireSidebarToggle`, click handler: after `toggle()`, return if the drawer is open. The rest stays.
  - `wireSidebarToggle` also adds these listeners. Only a workspace pick, the scrim, Esc, the toggle, a breakpoint change and an opened diff or file close the drawer.
    - Scrim: `mainEl` `mousedown` with `event.target === mainEl`: `preventDefault()`, `closeSidebarDrawer()`.
    - Esc: `document` `keydown` in the capture phase, because the file tree stops the event (`src/ui/sidebar.ts:163-171`). Act only when the drawer is open, the key is Escape, the target is `document.body` or inside `#sidebar`, and the target is not a `.tab-rename-input`, whose own Esc cancels the rename. Then `preventDefault()`, `stopPropagation()`, `closeSidebarDrawer()`.
    - Breakpoint: `window.matchMedia?.(NARROW).addEventListener("change", ...)`: `closeSidebarDrawer(!appState.settings.sidebarVisible)`, then `applySidebarVisibility()`.
    - A diff or a file opened from the drawer: `focus` on `diffViewEl` and on `fileViewerEl`: `if (event.relatedTarget !== keyboardCapture) closeSidebarDrawer(false);`. Do not use an observer on `hidden` as kanban does: a second file opens while the viewer already shows, so `hidden` does not change (`appFiles.ts:336-346`). Focus that comes from the capture is only the viewer's redirect after a menu closed (`appFiles.ts:198-200`), so the drawer stays.
    - `keyboardCapture` `focus` while the drawer is open: `focusSidebarRow(sidebarEl)`. This does not close the drawer. It keeps typed keys out of the terminal under the scrim after a menu or popover closes, as the file viewer and kanban do.
- **edit** `appMenuBar.ts`: `onToggleSidebar` starts with `if (toggleSidebarDrawer()) return;`. In `onToggleSourceControl`, add `&& !isSidebarNarrow()` to the condition that turns the sidebar on, and after `applySourceControlVisibility();` add `if (appState.settings.sourceControlOpen) openSidebarDrawer();`.
- **edit** `appSidebarPanel.ts`: in `focusSidebarForKeyboard`, call `openSidebarDrawer();` before `focusSidebarRow(sidebarEl);`. In the `onFocusWorkspace` callback (line 157), add `closeSidebarDrawer(false);` as the first line; the row handler focuses the terminal directly after it (`src/ui/sidebar.ts:289-292`, `:357-358`). If this makes an import cycle that breaks a test, report it.
- **edit** `ui/sidebar.ts`, after `name.textContent = workspace.label;`: `  name.dataset.initial = [...workspace.label.trim()][0]?.toUpperCase() ?? "";`
- **edit** `style.css`, append:
```css
/* Window width forms. Under 840px the sidebar is a 52px rail, under 600px it is hidden.
   `.sidebar-open` shows the full sidebar as a drawer over the editor. */
#main { position: relative; }

@media (max-width: 839.98px) {
  #main { grid-template-columns: 52px 0 minmax(0, 1fr); }
  #main.sidebar-hidden { grid-template-columns: 0 0 minmax(0, 1fr); }
  #sidebar-resize-handle { display: none; }
  #sidebar { border-right: 1px solid var(--sideBar-border); }
  #main.sidebar-open #sidebar {
    display: flex;
    position: absolute;
    top: 35px; /* below the tab strip, so its toggle stays reachable */
    bottom: 0;
    left: 0;
    width: min(300px, 85%);
    z-index: 21;
    box-shadow: 8px 0 24px rgba(0, 0, 0, 0.5);
  }
  #main.sidebar-open::before {
    content: "";
    position: absolute;
    inset: 35px 0 0;
    z-index: 20;
    background: rgba(0, 0, 0, 0.5);
  }
}

@media (min-width: 600px) and (max-width: 839.98px) {
  #main:not(.sidebar-open) :is(#source-control, .ws-chevron, .ws-meta, .ws-claude, .ws-close, .ws-files, .sidebar-header__chevron, .sidebar-header__label, .sidebar-header__spacer, .sidebar-footer span) {
    display: none;
  }
  #main:not(.sidebar-open) :is(.sidebar-header, .sidebar-footer) { justify-content: center; padding: 0; }
  #main:not(.sidebar-open) .ws { display: flex; align-items: center; justify-content: center; gap: 5px; padding: 10px 8px; }
  #main:not(.sidebar-open) .ws .ws-chip { margin-right: 5px; }
  #main:not(.sidebar-open) .ws .ws-name { font-size: 0; }
  #main:not(.sidebar-open) .ws .ws-name::before { content: attr(data-initial); font-size: 14px; font-weight: 600; }
}

@media (max-width: 599.98px) {
  #main,
  #main.sidebar-hidden { grid-template-columns: 0 0 minmax(0, 1fr); }
  #main:not(.sidebar-open) #sidebar { display: none; }
}
```
- **tests** Add `keyboardCapture`, `sidebarEl`, `diffViewEl` and `fileViewerEl` to the `appDom` mock. Stub `matchMedia`. In `appSidebarResize.test.ts`:
  - The narrow toggle opens the drawer and leaves the setting unchanged. The toggle, the scrim, Esc (from a row, from the file tree, from `body`) and a change to wide each close it.
  - Capture focus does not close it and moves the focus to a row.
  - Rename in the drawer: focus the capture, then call `startInlineRename` on a row label. The drawer stays open and the input has the focus. Enter commits and `isRenderGuarded` is false. Esc in the input cancels the rename and keeps the drawer. With the input active, the scrim and the toggle each commit the rename, release the guard and focus the capture.
  - Focus on the diff or the file viewer from a row closes the drawer and the focus stays there, also when the viewer was already visible. The same focus from the capture keeps the drawer open.
  - The scrim with an open diff keeps the diff and focuses it.
  - Wide behaviour is unchanged.

  In `sidebar.test.ts`: the initial for normal, emoji and empty labels.
- **limit** "Rename…" from the 52px rail works, but its field is very narrow. The drawer shows it at full width.
- **lines** about 260. **exec** `judgment`: focus order and cascade need care.
- **verify** `npx vitest run tests/unit/appSidebarResize.test.ts tests/unit/ui/sidebar.test.ts && npx tsc --noEmit`.

### step 3.3: status bar, menus, popovers, title bar
- **files** `src/ui/statusbar.ts`, `src/ui/menu.ts`, `src/style.css`, `tests/unit/ui/statusbar.test.ts`, `tests/unit/ui/menu.test.ts`
- **depends on** 3.2 (same CSS file)
- **edit** `statusbar.ts`
  - Line 66, old `    label.textContent = \`${n} ${key}\`;` new:
```ts
    const word = document.createElement("span");
    word.className = "status-word"; // a narrow window hides it
    word.textContent = ` ${key}`;
    label.append(String(n), word);
    item.title = `${n} ${key}`;
```
  - In `renderConnectionStatus`, before `el.appendChild(label);` add `  label.className = "status-word";` and `  el.title = label.textContent;`.
  - Line 286, old `    el.append(\` · ${weekly}\`);` new:
```ts
    const week = document.createElement("span");
    week.className = "usage-weekly";
    week.textContent = `· ${weekly}`;
    el.appendChild(week);
```
    If a test compares the full text, keep the leading space.
- **edit** `menu.ts`: add at module level:
```ts
/** Moves a menu left until it fits the window. `clientWidth` is 0 in jsdom, which has no layout. */
function fitLeft(root: HTMLElement, el: HTMLElement, left: number): void {
  const max = root.clientWidth - el.offsetWidth - 8;
  if (root.clientWidth > 0 && left > max) el.style.left = `${Math.max(8, max)}px`;
}
```
  Call `fitLeft(root, menuEl, position.left);` after `root.appendChild(menuEl);`, and `fitLeft(root, grid, rect.right);` after `root.appendChild(grid);`.
- **edit** `style.css`, append:
```css
.modal { max-width: calc(100vw - 24px); }

@media (max-width: 839.98px) {
  .usage-meter,
  .usage-weekly { display: none; }
}

@media (max-width: 599.98px) {
  .status-word,
  .usage-ctx,
  .titlebar-logo,
  #titlebar-title,
  .run-device { display: none; }
  .menu-title { padding: 0 6px; font-size: 12px; }
  #titlebar-center { overflow: hidden; }
  #window-controls { flex-shrink: 0; }
  .win-btn { width: 36px; }
  /* `!important`: the scripts set `left` inline from the status bar item. */
  .agent-popover,
  .sessions-popover { left: 8px !important; right: 8px; width: auto; }
}
```
  Check that `.usage-meter` is not also used inside the usage popover. If it is, scope the rule to `#status-usage`.
- **tests** Item text and title stay `2 working`. With a stubbed `clientWidth` and `offsetWidth`, a menu at the right edge moves left; without them its position is unchanged.
- **lines** about 70. **exec** `judgment`: one selector check, and small text differences in tests.
- **verify** `npx vitest run tests/unit/ui && npx tsc --noEmit`.

### step 3.4: image preview beside the chat
- **files** `src/ui/chatView.ts`, `src/appChat.ts` (only if the box is not passed through), `src/style.css`, `tests/unit/chat/chatView.test.ts`
- **depends on** Phase 2, 3.3
- **edit** Wrap the log and a new `<aside class="chat-preview">` in one flex row. `place` toggles `is-single` from `box.single`. On enlarge: if `.chat` has `is-single` and `window.matchMedia?.("(min-width: 1500px)").matches`, load the full size into an `<img>` in the aside, with the same call as the modal, and add `has-preview`; else open the modal. The tile keeps its small canvas. The aside's Close removes `has-preview` and the image `src`.
```css
.chat-preview { display: none; }
@media (min-width: 1500px) {
  .chat.is-single.has-preview .chat-preview { display: flex; flex-direction: column; flex: 0 0 42%; border-left: 1px solid var(--sideBar-border); background: var(--sideBar-background); }
}
```
  The aside header is 40px with the name and Close. The image has max-width 820px and padding 24px. CSS hides the aside when the window shrinks or the pane splits; nothing else has to run. Rule 7 of step 2.4 keeps the scroll position.
- **tests** Wide and single uses the aside; wide and split uses the modal; narrow uses the modal; Close clears the image.
- **lines** about 70. **exec** `judgment`: it changes the view's structure.
- **verify** `npx vitest run tests/unit/chat && npx tsc --noEmit`.

### step 3.5: wiki
- **files** `llm_wiki/areas/workspace-ui.md`, `llm_wiki/areas/chat.md`, `llm_wiki/CHANGELOG.md`
- **edit** Record the three width forms, the drawer rules, what the status bar hides, and the 1500px preview.
- **lines** about 20. **exec** `judgment`: prose. **verify** `grep -c "sidebar-open" llm_wiki/areas/workspace-ui.md` prints 1 or more.

### Phase 3 overall verify
`npm run check` passes. Then the user, after `npm run install:mac` (about 5 min):
1. Drag the window slowly from 1600px to its minimum and back. The sidebar goes from full to rail to hidden and back without flicker, and the terminal redraws once after each stop.
2. At the minimum, open the sidebar. Close it with the scrim, with Esc, with the toggle, and by picking a workspace. Repeat on the rail.
   - In the drawer, right-click a workspace and choose "Rename…". Type a name and press Enter: the name changes, the drawer stays, and the sidebar still updates.
   - Open a file from the drawer, open the drawer again and open a second file, then open a diff. Each time the drawer closes and the file or diff has the focus.
3. Return to a wide window: the saved width and visibility are as before.
4. Hide the sidebar while wide, then narrow the window: no rail appears.
5. At the minimum, open each status bar popover, the tab list and Settings. All fit.
6. In Chat, scroll to the middle and drag the width across 560px of pane width. The same message stays on top.
7. Over 1500px with one pane, enlarge an image: it opens beside the chat. Narrow the window: it goes away and the text stays in place.
8. On Windows (not testable here): at 480px the menu bar and window buttons are both visible.

---

## Overall verify
`npm run check && npm run build` ends with no failure, and `git status --short` lists only files from the deliverables table, plus `.claude/` and `gui/docs/macos-polish-spec.md`, which were untracked before.

## Not verified by me
- No code in this spec has been compiled or run, including the exact-text steps.
- The Phase 1 cause is not reproduced.
- Scan time on large transcripts, narrow Windows title bar fit, and the look in WKWebView are estimates.
- My temporary structure-only scripts are in `/private/tmp/claude-501/s/618557907227/scratchpad/` (`shape.py`, `shape2.py`, `shape3.py`). No project file was changed.
