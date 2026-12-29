# Live line in Chat: show that Claude works

The user approved option W1 on 2026-12-29. Three design reviewers also chose W1. Moving version with the final motion and colors: `.local/design/working-final.html` ("Council version" and "Every state").

## Goal

The user sees at a glance that Claude still works, what it does now, and for how long.

## Scope

- One line above the message box. It replaces the still text "Claude is working".
- No light on the message box. No ring or pulse on the sidebar dot.
- The progress card (`progress-card-spec.md`) uses the same place later. Leave room for it.

## States

| State | Mark | Text |
|---|---|---|
| Working, a tool call is open | Blue, moves | "Working", the step, the time of the step. Example: "Running npx vitest run · 2:10" |
| Working, no open tool call | Blue, moves | "Working" and "Thinking" only if the transcript shows it. If not, "Working" alone |
| Quiet | Blue, moves | "Still working", "No output for 3 min" |
| Background agent only | Blue, moves | "Working", "1 background agent running" |
| Waits for the user | Orange square, still | "Waits for your answer" |
| Finished | Green tick, still | "Finished", "Worked for 4:05" |
| No connection to herdr | "?", still | "Status not known", "The connection to herdr is lost" |

- The right end shows the total time of the turn.
- Quiet needs all three: herdr says "working", no tool call or background agent is open, and the transcript has no new entry for 3 minutes. An open tool call is never quiet, because its result comes only at the end.

## Look and motion

- The mark uses the same blue theme token as the sidebar "working" dot. Orange means only "needs you".
- Only the mark moves, as one piece: `transform` and `opacity`, 1.6 s, ease-in-out. The values are in the mockup.
- A new step fades in, 150 ms. The time changes each second with tabular figures and no animation.
- The line height, the label, the message box and the Stop button do not move. A long step ends with an ellipsis.
- Stop the motion and the timer when the pane or the window is hidden. With reduced motion, the mark is still and full, and the time still counts.
- Use theme tokens only. Dim text has a contrast of 4.5:1 or more.
- Announce a state change to screen readers, but not each second or each step.
- The step text is untrusted. Show it as text only. Do not show tokens or passwords from a command.

## Tests

- Each state in the table, and the change from one to the next.
- An open tool call of 10 minutes does not show the quiet text.
- A stopped Claude and a lost connection do not stay on "Working".
- A hidden pane has no running timer.
- A look at 480, 840 and 1500 px, light and dark, and with reduced motion.

## Done when

- `npx vitest run`, `npx tsc --noEmit` and `cargo test --workspace` pass, and the review has no open blocking finding.
- A real Claude in a throwaway session shows working, waiting and finished.
- No install, commit or push without the OK of the user.
