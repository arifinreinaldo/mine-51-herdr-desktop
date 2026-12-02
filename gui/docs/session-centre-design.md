# Design: Session centre (Cowbell GUI)

Date: 2026-12-01. Status: approach picked by the user (option 1). Builds on `docs/suspend-resume-spec.md`.

## Intent

The user runs many Claude Code panes. Each claude.exe uses about 500 MB, and 12 sessions use about 6.1 GB.
The user wants one place to see the Claude sessions in Cowbell and to free their memory.

## Goals

- A `Sessions` button in the status bar, directly right of the idle agent count.
- The button opens a popover that lists every Claude session in Cowbell.
- A live Claude row offers **Suspend** and **Close**.
- A suspended row offers **Resume** and **Close**.
- Resume starts Claude with `--resume` in its pane, then focuses that pane (workspace, tab, pane).
- Each row shows the session title, the workspace and tab, the status, and its memory in MB when known.

## Non-goals

- No claude.exe processes outside Cowbell. No OS-level process kill.
- No other agent kinds (Codex, etc.) in this version.
- No "suspend all idle" bulk action in this version.

## Anti-goals

- A click must never stop a Claude that is working or blocked without a confirm.
- A suspend must never lose the session id. The suspend flow already guards this.

## Constraints

- Suspend is half built. `npx tsc --noEmit` fails with 10 errors: `settings.suspendedAgents` is missing.
- Steps 2–6 of `docs/suspend-resume-spec.md` are not done: persistence, Rust commands, shortcut, wiring, menus.
- Step 7 of that spec (suspended rows in the agent popover) is replaced by this session centre.
- Reuse the existing flows: `requestSuspend`, `requestResume` (`src/appAgentSuspend.ts`), `requestClosePane` (`src/paneClose.ts`), `focusAgentSequence` (`src/appStatusBar.ts`), `agent_private_bytes` (`src-tauri/src/agent_suspend.rs`).
- Follow the existing popover and confirm patterns (`src/ui/statusbar.ts`, `src/ui/confirmPopover.ts`).
- Shared core only. No new platform edge.

## Approaches

1. **Finish suspend, then a new Sessions popover.** Picked. A clear single place, and the agent popover stays a status view.
2. Finish suspend, then add row actions to the agent popover. Rejected: that popover is already busy (pin, sort, highlight cards, auto-open) and refreshes live, so buttons there are harder to click safely.
3. Close only now, suspend later. Rejected: it drops the resumable path the user asked for.

## Decided

- Placement: status bar, right of the idle count.
- Scope: Cowbell panes only. Actions: Suspend, Close, Resume. Resume focuses the pane.

## Left to the builder

- Memory per row: read `agent_private_bytes` once when the popover opens. A suspended row shows its stored `freedMB`.
- The popover refreshes on snapshots, the same way as `refreshAgentPopoverIfOpen`.
- Focus after Resume runs after `resume_claude` returns success. On failure, keep the existing error notice and do not focus.
- The suspend confirm and the close confirm stay as they are today.
