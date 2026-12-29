# Chat view: loop progress

Loop start: 2026-12-29 10:47 WIB. Limits: 20 passes or 4 hours (14:47 WIB). Nothing is committed.
Baseline: 1360 page tests, 529 Rust tests (527 plus 2 from Phase 1).

| Pass | Step | Status | Verify command | Result |
|---|---|---|---|---|
| 1 | 2.1 Rust transcript reader | done | `cargo test -p herdr-gui transcript` | 11 new tests pass, 0 failed. `read_window` on 25 MB, release build: 8 to 13 ms (limit 200). Full checks: fmt, clippy, tsc pass; 540 Rust, 1360 page tests |
| 2 | 2.2 Transcript parser | done | `npx vitest run tests/unit/chat/transcript.test.ts` | 14 new tests pass. Full checks: fmt, clippy, tsc pass; 540 Rust, 1374 page tests |
| 3 | 2.3 Markdown, code card, helpers | done | `npx vitest run tests/unit/chat/markdown.test.ts` | 17 new tests pass. Full checks: fmt, clippy, tsc pass; 540 Rust, 1391 page tests |
| 5 | 2.4 Chat view and styles | done | `npx vitest run tests/unit/chat/chatView.test.ts && npx tsc --noEmit` | 27 new tests pass. Full checks: fmt, clippy, tsc pass; 540 Rust, 1418 page tests. The look in a real browser is not checked yet |
| 4 | 2.5 Pane boxes and input guard | done | `npx vitest run tests/unit/paneChrome tests/unit/scroll.test.ts tests/unit/copyMode.test.ts tests/unit/dragDropFiles.test.ts` | 30 pass. Joint check of 2.1, 2.2, 2.3 and 2.5: fmt, clippy, tsc pass; 540 Rust, 1391 page tests. The new tests for the guard and the boxes are in 2.6 |
| 6 | 2.6 Controller | done | `npx vitest run tests/unit/chat tests/unit/paneChrome && npx tsc --noEmit` | 33 new tests pass (31 for `appChat`, 2 for the boxes). Full checks: fmt, clippy, tsc pass; 540 Rust, 1451 page tests |
| 7 | 2.7 Shortcut, menu, startup | done | `npx tsc --noEmit && npx vitest run` | tsc passes, 1451 page tests pass. fmt, clippy and 540 Rust tests pass. The menu and the shortcut have no test of their own: `appMenuBar.ts` has no unit test in the repo |
| 8 | 2.8 Wiki | done | `grep -l "\[\[chat\]\]" llm_wiki/map.md llm_wiki/code_map.md llm_wiki/index.md` | Prints three files. No code changed in this step |
| 9 | 3.1 Narrower window | done | `grep -c '"minWidth": 480' src-tauri/tauri.conf.json src-tauri/tauri.macos.conf.json` | Prints `:1` for both. Full checks: fmt, clippy, tsc pass; 540 Rust, 1451 page tests |
| 10 | 3.2 Rail and drawer | done | `npx vitest run tests/unit/appSidebarResize.test.ts tests/unit/ui/sidebar.test.ts && npx tsc --noEmit` | Passes, with 13 new tests (one more for `appChat`). Full checks: fmt, clippy, tsc pass; 540 Rust, 1464 page tests. The look is not checked in a browser yet |
| 11 | 3.3 Status bar, menus, popovers | done | `npx vitest run tests/unit/ui && npx tsc --noEmit` | Passes, with 1 new test and 1 wider one. Full checks: fmt, clippy, tsc pass; 540 Rust, 1465 page tests. `.usage-meter` is used only in the status bar item, so its rule needs no scope |
| 12 | 3.4 Image preview beside the chat | done | `npx vitest run tests/unit/chat && npx tsc --noEmit` | Passes, with 3 new tests. Full checks: fmt, clippy, tsc pass; 540 Rust, 1468 page tests |
| 13 | Look in a real browser at 480, 600, 840 and 1500 px | done | Real page bundle in headless Chrome, with a fake backend and made-up data | No sideways overflow and no page error. The same message stays on top from 1000 to 480 and up to 1500 px. Popovers, a tab menu and Settings fit at 480 px. Drawer, Esc, image dialog and image preview work. Three flaws fixed, see the corrections. Full checks: fmt, clippy, tsc pass; 540 Rust, 1468 page tests. Not checked: WebKit, the engine of the app |
| 14 | 3.5 Wiki | done | `grep -c "sidebar-open" llm_wiki/areas/workspace-ui.md` | Prints 1. No code changed in this step |
| 15 | Final: Fable review, `tauri build` | done | `npx tauri build --bundles app` | Round 1: 4 should-fix and 3 minor findings, 5 fixed. Round 2: no open finding. fmt, clippy, tsc pass; 540 Rust, 1469 page tests. App file 11:53, build start 11:51. Not installed |

## Spec corrections

- 2.1: the bookkeeping list in the spec has no `system` and no `summary`. Both carry no chat content, so `BOOKKEEPING` lists them. `compact_boundary` still shows.
- 2.1: a blank line is skipped. It is not a malformed line.
- 2.2: `sig` also holds the line timestamp. A replaced file can put other content at the same offset.
- 2.2: a background command (`backgroundTaskId`) has the state `none` and no time. Its result only says that it started, so "Passed in 0 s" would be false.
- 2.3: `languageFor` looks up its table without an own-property check, so the label `constructor` breaks it. `codeCard` guards the label, because `highlight.ts` is not a file of this step.
- 2.3: a mentioned image path with a space is cut at the space (`ponytail:` comment in `imagePaths`).
- 2.4: a replaced `<details>` keeps its `open` value only when the item kind stays the same. The closed row of a running edit becomes a diff card, and that card must start open.
- 2.4: the view scrolls with the arrow, Page, Home and End keys. The view has the focus, not the log, so the browser does not do it.
- 2.4: the body of a tool row is built on its first opening, to save memory.
- 2.6: the header of a suspended pane shows the title of its record, not "Claude". The snapshot has no agent then.
- 2.6: a click on "Show earlier messages" or the pill during a poll waits for the poll. A poll never waits behind another read.
- 3.2: the drawer moves the focus from the capture to a row in a microtask, not at once. The file viewer listens later than the drawer. With the spec order, the viewer took the focus from the row, and that closed the drawer.
- 3.2: one `focusin` listener on `#terminal-wrap` replaces the listeners on the diff and the file viewer. So kanban and a new Chat also close the drawer.
- 3.2: `syncFocus` in `appChat.ts` does nothing while the drawer is open. A pane update must not take the focus from the drawer.
- 3.4: the aside goes into the existing `.chat__body` row, so there is no new wrapper. An empty item list (another session) also closes the preview and frees the image.
- 2.3, from the browser look: a web link is a `span` with `role="link"`, not a button. A button does not wrap in a line, so the full stop after a long URL went to its own line.
- 3.3, from the browser look: the narrow status bar gives the meter the width 0, not `display: none`. Without the meter, the text was "5h42%".
- 3.4, from the browser look: with the preview open, the footer stays in the middle of the messages.

- Review, 2.2: `source` of an image block can have a wrong shape. The read then gave a panic, and a release build aborts on a panic. It now reads the media type without an index.
- Review, 2.2: the pixel limit of a GIF also counts the first frame, not only the screen size.
- Review, 2.3: a table row has only its own cells. Empty cells made a small text into millions of cells.
- Review, 2.3: the guard of the code label tests the part after the last dot (`a.constructor`).
- Review, 2.4: an item that fails to draw shows the "can't show this part" note. The other items still show.
- Review, 2.4: Chat clips at the edge of its pane, and the status word hides under 300 px.
- Review, not changed: keys go to the terminal for the short time between a tab switch and the layout answer. The spec allows this. Manual check 2 tests it.
- Review, not changed: focus can stay in the sidebar when the window goes under 600 px. `sidebar-collapse-spec.md` removes that hidden form.

## Notes for the next pass

- 2.6: call `setItems([], ...)` when the session changes. The view then forgets the scroll place. `loadImage` and `loadImageFile` must reject with the raw `ApiError`: the view reads its `code`. So do not use `invokeSafe` for them.
- After 3.4: draw the view with made-up data in a real browser at 480, 600, 840 and 1500 px, before the Fable review.

- Do the steps in this order: 2.2, 2.3, 2.5, the joint check, 2.4, 2.6, 2.7, 2.8, then Phase 3.
- The offset of a line that `transcript_image` cannot find gives `not_found`.
