# Kanban board

## Purpose
A button left of the tab strip opens a board of the focused workspace over the terminal. The board is read-only.

## Key files
- `src-tauri/src/kanban.rs` - command `kanban_read(root)`: `{ md, mtime_ms, hash, plans }`. `not_found` means no board. Paths use `files::confine`. Board limit 1 MiB, plan limit 256 KiB.
- `src/kanban/parse.ts` - pure: `parseBoard` (six columns, card fields) and `placeCards`. `src/kanban/kanbanApi.ts` - the `invoke` wrapper.
- `src/ui/kanbanView.ts` - `renderKanban`. Card text is untrusted: `textContent` only.
- `src/appKanban.ts` - `initKanban`, `closeKanban`, the 2 s poll, the Blocked badge.
- `index.html` - `#kanban-btn` (first child of `#tab-strip`), `#kanban-view` (in `#terminal-wrap`).

## Data
- `<root>/kanban/kanban.md`, one line per card. `<root>/kanban/plans/<id>.md`: front matter `status`, `blocked`, and `- [ ]` / `- [x]` lines under `# Steps`.
- `<root>` is the workspace `new_workspace_cwd`, as for the file tree. A pane in a subfolder shows no board.

## Placement (display only)
`placeCards` moves a card of Doing or Blocked. It does not write the file.
- A blocked herdr agent in the card `tab`, or plan `status: blocked`: Blocked.
- Plan `status: done` and all steps ticked: Done.
- Plan `status: running`: Doing.

## Show and hide
- Press the button again or `Esc` to close. A tab press, a tab switch, the file viewer and the diff view close it.
- A workspace switch keeps it open and shows the board of that workspace.
- No shortcut.

## Outside this repo
The `kanban` skill and `bin/kanban-refresh` in `~/dotfiles/claude` create the board and write new ideas to `kanban/inbox.md`. Cowbell does not read `inbox.md` yet.

## Edges
- Tests: `tests/unit/kanban/parse.test.ts`, Rust tests in `src-tauri/src/kanban.rs`.
