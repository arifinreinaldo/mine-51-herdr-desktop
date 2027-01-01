# Kanban board

## Purpose
A button left of the tab strip opens a board of the focused workspace over the terminal. Cowbell does not write `kanban.md`. It writes only the status of a plan file.
A click on a Todo card without a tab opens one with Claude, which writes the plan of the card. A drag from Planned to Doing makes Claude do the plan.

## Key files
- `src-tauri/src/kanban.rs` - command `kanban_read(root)`: `{ md, mtime_ms, hash, plans }`. `not_found` means no board. Paths use `files::confine`. Board limit 1 MiB, plan limit 256 KiB.
- `kanban_finish(root, id)` changes `status: done` to `finished` in one plan file. It writes a temporary file, then renames it. It refuses another status (`not_done`) and a file that is not UTF-8.
- `src/kanban/parse.ts` - pure: `parseBoard` (six columns, card fields) and `placeCards`. `src/kanban/kanbanApi.ts` - the `invoke` wrapper.
- `src/ui/kanbanView.ts` - `renderKanban`. Card text is untrusted: `textContent` only.
- `src/appKanban.ts` - `initKanban`, `closeKanban`, the 2 s poll, the Blocked badge.
- `index.html` - `#kanban-btn` (first child of `#tab-strip`), `#kanban-view` (in `#terminal-wrap`).

## Data
- `<root>/kanban/kanban.md`, one line per card. `<root>/kanban/plans/<id>.md`: front matter `status`, `blocked`, `session`, and `- [ ]` / `- [x]` lines under `# Steps`.
- `<root>` is the workspace `new_workspace_cwd`, as for the file tree. A pane in a subfolder shows no board.

## Placement (display only)
`placeCards` moves a card of Todo, Planned, Doing or Blocked, and a Done card with a finished plan. It does not write the file.
- Plan `status: finished`: Finished, from every column.
- A Todo card with plan `status: draft` or `approved` and at least one step: Planned. A draft card shows `draft`: the user did not approve it yet.
- A Claude of the card that waits (`waitingCardIds`), or plan `status: blocked`: Blocked. Cowbell reads the session ids when an agent starts to wait.
- Plan `status: done` and all steps ticked: Done.
- Plan `status: running`: Doing.

## Plan a card
1. `planCard` (`src/kanbanPlan.ts`) focuses the tab of the card (found by `findCard`, see below), if one is open. It starts nothing there, with or without a Claude. The tab name has at most 40 characters.
2. If not, it opens a tab in the project folder and calls `herdr_cli` with `plan_card`. It tries again while the shell starts (`agent_pane_busy`).
3. `plan_calls` (`agent_suspend.rs`) starts Claude, then sends the prompt. This starts a paid turn.
4. The prompt tells Claude to write `kanban/plans/<id>.md` with `status: draft` and its `session`, and to change no other file.
- A Todo click never resumes a saved session.
- The card title is untrusted. Rust refuses control and hidden characters, and the prompt names the title as data.
- A Finished card is not a button. Each other card with an id is a button.
- The card moves to Planned when the plan file has steps. Claude does not edit `kanban.md`.

## Run a plan
1. Drag a Planned card to Doing, or focus it and press `Shift+→`. This is the approval, also for a draft plan. It starts a paid turn.
2. `runCard` (`src/kanbanPlan.ts`) uses the tab of the card (found as below). An idle Claude there gets the prompt. A busy Claude gets nothing, and a notice shows.
3. If the tab has no Claude, or no tab is open, `runCard` starts Claude, with the session of the plan file if there is one.
4. `run_calls` (`agent_suspend.rs`) tells Claude to set `status: running` and its `session` first. That status moves the card to Doing, so the move shows after some seconds.
- The drag uses pointer capture, as the tab strip does. HTML5 drag events are off on Windows.
- Planned to Doing and Done to Finished are drags. There is no undo for Finished: edit the plan file.

## Show the Claude of a Doing card
- A click finds the Claude by the `session` of the plan file, then by the tab name, and focuses its tab. It sends nothing.
- If that Claude is closed, `startSession` starts it with `--resume <session>` and tells it to do the steps that are not ticked. This starts a paid turn.
- If the resume fails, a new Claude continues from the plan file.
- A card without a plan file starts nothing, because another Claude can work on it.

## Show the plan of a Planned card
- A click on a Planned card (draft or approved) calls `showPlan`. It focuses the live Claude, or opens the saved session with `resume_claude`.
- Without a saved session it opens a tab and starts Claude with `summarize_card`. Claude saves its `session` in the plan file, shows a summary and does not do the work. This starts a paid turn.

## Open the Claude of a card
- A click on a Blocked or Done card calls `openCardClaude`. It focuses the live Claude, or opens the saved session with `resume_claude`. It sends no prompt.
- Without a saved session it starts nothing and shows a notice.
- `findCard` looks for the session first, then for the tab name in the workspace of the board. It skips a Claude that has the session of another card.

## Look and motion
- Only live work has colour: the bar of a card with a part of its steps, and a Blocked card. A column has a dot. An empty column is narrow.
- The column headings stay in view (`position: sticky`). `#kanban-view` is the only scroll area, because a scroll area for each column would cut a card during a drag.
- `renderKanban` builds the board again at each change. `moveFrom` then moves each card from its old place, and marks a card with a new column (`kanban-card--moved`). A board that opens has no motion.
- `isCardHeld` stops the render while the user holds a card.
- With reduced motion, only the colour of a moved card stays.
- The Blocked badge of the button grows in when it shows (`kanban-badge` in `style.css`).
- "Loading…" waits 200 ms, then it fades in (`kanban__empty--loading`). A fast read shows no note.

## Show and hide
- Press the button again or `Esc` to close. A tab press, a tab switch, the file viewer and the diff view close it.
- A workspace switch keeps it open and shows the board of that workspace.
- `View ▸ Kanban Board` (`view.kanban`) toggles it. It does nothing while a dialog is open.

## Outside this repo
The `kanban` skill and `bin/kanban-refresh` in `~/dotfiles/claude` create the board and write new ideas to `kanban/inbox.md`. Cowbell does not read `inbox.md` yet.
- `kanban-refresh` does not read `plans/`. A finished card stays in its old column in `kanban.md`, so an agent that reads the board sees it there.
- Cowbell does not write `kanban.md` for this: `kanban-refresh` rewrites the whole file to change its header lines, so a write at the same moment can be lost.

## Edges
- Tests: `tests/unit/kanban/parse.test.ts`, `tests/unit/kanban/plan.test.ts`, Rust tests in `src-tauri/src/kanban.rs`.
