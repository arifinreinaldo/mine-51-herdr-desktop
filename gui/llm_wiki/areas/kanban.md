# Kanban board

## Purpose
A button left of the tab strip opens a board of the focused workspace over the terminal. Cowbell does not write `kanban.md`.
A click on a Todo card opens a tab with Claude, which writes the plan of the card. A drag from Planned to Doing makes Claude do the plan.

## Key files
- `src-tauri/src/kanban.rs` - command `kanban_read(root)`: `{ md, mtime_ms, hash, plans }`. `not_found` means no board. Paths use `files::confine`. Board limit 1 MiB, plan limit 256 KiB.
- `src/kanban/parse.ts` - pure: `parseBoard` (six columns, card fields) and `placeCards`. `src/kanban/kanbanApi.ts` - the `invoke` wrapper.
- `src/ui/kanbanView.ts` - `renderKanban`. Card text is untrusted: `textContent` only.
- `src/appKanban.ts` - `initKanban`, `closeKanban`, the 2 s poll, the Blocked badge.
- `index.html` - `#kanban-btn` (in `#tab-strip`, after `#sidebar-toggle-btn`), `#kanban-view` (in `#terminal-wrap`).

## Data
- `<root>/kanban/kanban.md`, one line per card. `<root>/kanban/plans/<id>.md`: front matter `status`, `blocked`, `session`, and `- [ ]` / `- [x]` lines under `# Steps`.
- `<root>` is the workspace `new_workspace_cwd`, as for the file tree. A pane in a subfolder shows no board.

## Placement (display only)
`placeCards` moves a card of Todo, Planned, Doing or Blocked. It does not write the file.
- A Todo card with plan `status: draft` or `approved` and at least one step: Planned. A draft card shows `draft`: the user did not approve it yet.
- A blocked herdr agent in the card `tab`, or plan `status: blocked`: Blocked.
- Plan `status: done` and all steps ticked: Done.
- Plan `status: running`: Doing.

## Plan a card
1. `planCard` (`src/kanbanPlan.ts`) focuses the tab that has the card title as its name, if one is open. The name has at most 40 characters.
2. If not, it opens a tab in the project folder and calls `herdr_cli` with `plan_card`. It tries again while the shell starts (`agent_pane_busy`).
3. `plan_calls` (`agent_suspend.rs`) starts Claude, then sends the prompt. This starts a paid turn.
4. The prompt tells Claude to write `kanban/plans/<id>.md` with `status: draft` and to change no other file.
- The card title is untrusted. Rust refuses control and hidden characters, and the prompt names the title as data.
- Only a Todo card, or a Planned card with a draft plan, is a button. The card needs an id.
- The card moves to Planned when the plan file has steps. Claude does not edit `kanban.md`.

## Run a plan
1. Drag a Planned card to Doing, or focus it and press `Shift+→`. This is the approval, also for a draft plan. It starts a paid turn.
2. `runCard` (`src/kanbanPlan.ts`) uses the tab of the card (found as below). An idle Claude there gets the prompt. A busy Claude gets nothing, and a notice shows.
3. If the tab has no Claude, or no tab is open, `runCard` starts Claude, with the session of the plan file if there is one.
4. `run_calls` (`agent_suspend.rs`) tells Claude to set `status: running` and its `session` first. That status moves the card to Doing, so the move shows after some seconds.
- The drag uses pointer capture, as the tab strip does. HTML5 drag events are off on Windows.
- Only Planned to Doing is a drag. Done to Finished is not built.

## Show the Claude of a Doing card
- A click finds the Claude by the `session` of the plan file, then by the tab name, and focuses its tab. It sends nothing.
- If that Claude is closed, `startRun` starts it with `--resume <session>` and tells it to do the steps that are not ticked. This starts a paid turn.
- If the resume fails, a new Claude continues from the plan file.
- A card without a plan file starts nothing, because another Claude can work on it.

## Show and hide
- Press the button again or `Esc` to close. A tab press, a tab switch, the file viewer and the diff view close it.
- A workspace switch keeps it open and shows the board of that workspace.
- `View ▸ Kanban Board` (`view.kanban`) toggles it. It does nothing while a dialog is open.

## Outside this repo
The `kanban` skill and `bin/kanban-refresh` in `~/dotfiles/claude` create the board and write new ideas to `kanban/inbox.md`. Cowbell does not read `inbox.md` yet.

## Edges
- Tests: `tests/unit/kanban/parse.test.ts`, `tests/unit/kanban/plan.test.ts`, Rust tests in `src-tauri/src/kanban.rs`.
