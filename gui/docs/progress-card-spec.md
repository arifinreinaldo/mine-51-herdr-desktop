# Progress card in Chat: commit, push, build and upload

The user approved this design on 2026-12-29. Picture: `.local/design/progress-card.png`. Moving version: `.local/design/progress-card.html`.

## Goal

The user sees in Chat what a commit, a push, an APK build or an upload does now, and when it is done or failed.

## Scope

- The card shows only in Chat, above the message box, and only for commands that Claude runs.
- No ring on the workspace badge, no Mac notification, no card for a command that the user runs in a terminal.
- Cowbell does not run git or a build. It only reads.

## Design

| State | What shows |
|---|---|
| Working | A blue line slides along the current step. A finished step fills green and its tick draws once |
| Waits for permission | Orange step, "Push waits for your OK", a button that goes to the permission card |
| Done | One line with a green tick: "Pushed 3 commits to feat/kanban", or "4 apps built and uploaded" with "Open folder" |
| Failed | Red step, the real error text, buttons. It stays until the user closes it. It says what is safe: "Your commit is safe on this Mac" |
| Build | One step for each app, the elapsed time, and "Usually about 6 min" from past builds. No percentage. Over the usual time: "Longer than usual" |
| Upload | A bar with the real percentage and MB |

- Animate only `transform` and `opacity`. With reduced motion, the states show without movement.
- Use theme tokens only. Announce a state change to screen readers, but not each percentage.

## Rules for truth

- A state comes from an event that happened. A push is done only when the result of the command says so. Never show a step as done because time passed.
- No estimate without past builds of the same app and mode. Then show only the elapsed time.
- If Claude stops, the session ends or no new value comes, the card says that the state is not known. It does not stay on "working".
- Command text, commit messages and error text are untrusted. Show them as text only. Do not show tokens or passwords from the output or from a remote URL.

## Data

- **Commit and push:** the tool calls and results in the transcript, which Chat already reads. The result comes only when the whole command ends.
- **Build and upload:** `tool/build_apk.dart` in `flutter_rad` sends a value with `herdr pane report-metadata $HERDR_PANE_ID --source <id> --token <name>=<value>`. The Cowbell wire format has a `tokens` list. S1 must prove the path from end to end.
- The branch `feat/herdr-build-notify` of `flutter_rad` reports the state of the tab, but it does nothing when Claude owns the pane. So it does not cover this case.

## Steps

1. **S1, test first, no product code.** In a throwaway pane with a Claude session of its own:
   - Do the tokens reach the Cowbell snapshot while a command runs? How fast, how long can a value be, and does it expire?
   - Does `HERDR_PANE_ID` exist in a command that Claude runs, also in the background?
   - One command that commits and pushes (`git commit ... && git push`): can the steps show one by one? If not, show one step, "Commit and push".
   - Report the answers to the user before S2 if one of them changes the design.
2. **S2, commit and push.** Find the commands, make the state, show the card. Tests: one command, separate commands, a hook that fails, nothing to commit, a rejected push, a refused permission, a stopped Claude, a command that only contains the text "git push".
3. **S3, build and upload in Cowbell.** Read the tokens and show the card. Tests: one app, a batch, build and upload together, a failed app, a failed upload, a value that is broken or old.
4. **S4, `flutter_rad`. Ask the user before the first edit.** It is another repository, with its own uncommitted files and the branch `pvmigt-ui`. The script sends the app, its number, the start time, the usual time and the bytes of the upload. OneDrive has the bytes for each 10 MB piece. Google Drive needs a counter on its stream. A failed report must never stop a build.
5. **S5, check.** All checks, a review, and a look in a real browser at 480, 840 and 1500 px, with a picture for the user.

## Done when

- All checks pass, and a real commit and push in a throwaway repository with a local remote shows each state.
- A real build of one app shows its time, and a real upload shows its percentage. The user starts or approves these, because an upload sends a file.
- No install, commit or push of Cowbell without the OK of the user.
