# Chat: readable turns, clear approvals and a message queue

Status: approved on 2026-12-29. Read `llm_wiki/areas/chat.md` first.

## Goal
The user sees the result, the failures and the pending request at once. An approval is then a real decision. The user can also queue messages and remove one of them.

## Rules for all parts
- The page uses `textContent` only for transcript text and messages. Nothing logs them.
- No new dependency. No change in `../src` (herdr core).
- A rule that cannot decide shows the content. It never hides it.
- Full pane width and small thumbnails stay.
- `setItems` keeps its per-item redraw by `sig`, the scroll anchor and the open state of rows.

## Part 1: pending request
- `Chat.live` is true for `working` and `blocked` today, and `updateFrame` returns early if it does not change. Track `blocked` too, and draw again on each change.
- New `ToolState` `waiting`: Claude is blocked and the call has no result. The row says "Waiting" in the blocked color.
- The blocked footer becomes a card. It shows each call without a result after the last user message.
  - Bash: "Claude wants to run this command", the full command in a code block, then `Claude says: "<description>"`. If `dangerouslyDisableSandbox` is true, add "Outside the sandbox".
  - Edit and Write: the path, the old text and the new text.
  - `AskUserQuestion`: "Claude asks", each question and its options.
  - `ExitPlanMode`: the plan text if the input has it.
  - Other tools: the name and the input as JSON.
- The card shows each other key of the input as JSON below, with the label "Also in the request".
- Two or more calls: the title is "Claude waits on one of these".
- An `Agent` or `Task` call without a result, together with another call: the title is "Claude or a subagent waits. This may be the request:".
- The card names no call before a read that started after the change to blocked. Until then it says "Claude is waiting for your answer". After 3 seconds without such a read it says "Chat can't see the request. Check the terminal."
- No call, or only an `Agent` or `Task` call: "Chat can't see the request. Check the terminal."
- The card is at most 40% of the pane height and scrolls. The button "Answer in Terminal" always shows.
- An unknown input shape must not throw. Use the `obj`, `list` and `str` helpers.

## Part 2: facts line
- It is one line above the message box. It shows when Claude is idle or done, and only if it has a fact.
- "Since your last message:" then "N files edited here" (different paths in diff items), "N failures not fixed", and "Start of answer".
- A failure is a tool item with state `failed`. It is fixed if the same command succeeds later. A refused call does not count.
- Each fact is a button. It scrolls to its row: the first edit, the last open failure, the first text after the last tool call. "Start of answer" shows only if that place is above the visible part.
- Chat reads the transcript on each status change. The line shows after that read.
- If the last user message is not in memory, write "At least" before the counts.

## Part 3: quiet steps
- Adjacent tool and diff rows: 2 px apart. Before the final answer: 24 px. Before a user message: 32 px. A user message has a 3 px accent bar at the left.
- Diff cards start closed. The path, +N and -N show.
- A remark is a text item of one paragraph and under 200 characters, with a finished tool call directly after it. It gets 13 px and `--descriptionForeground`. Text before a waiting call is never dim. Set it with a class, not through `sig`.
- The final answer has 15 px. In a pane under 560 px it has 14 px.

## Part 4: honest rows
- A Bash row shows the real command, on one line with an ellipsis. The description is in the open row and in the `title`.
- "Exit 0 in 6 s" replaces "Passed in 6 s".
- The result text is directly after the label, not at the right edge.
- A failed row shows the last 3 output lines with text below it.
- New `ToolState` `refused`: the result has `is_error` and its text starts with "The user doesn't want to proceed with this tool use". The row says "You refused".

## Part 5: message queue
Claude Code has its own queue, but nothing outside can remove one message from it. Cowbell therefore holds the queue.
- While Claude works or is blocked, Enter adds the message to the queue of the pane and empties the box. If the queue has messages, a new message also goes to its end.
- The queue shows above the message box, one row for each message, in order: one line of text with an ellipsis, the full text in `title`, "Send now" and an X (`aria-label` "Remove from queue: <first 40 characters>").
- X removes only that message. The focus goes to the next X, or to the box.
- "Send now" sends that message at once. Claude then reads it during the turn. This keeps the present behavior for a message that must not wait.
- When Claude is idle or done for 1 second, Cowbell sends the first message. After a send, it waits until Claude worked and stopped again, or for 5 seconds if Claude does not start (some commands start no turn).
- A blocked, suspended or ended Claude gets no message. The rows still show without "Send now", and X still works.
- The queue has a title line: "Queue: 3" at the left, and "Sends one by one", "Waits for your answer" or "Stopped" at the right. The reason of a failed send is the last line of the queue, in the error color.
- Before each automatic send, Cowbell checks the session id. If the check fails, the message waits, a note says so, and Cowbell tries again after 2 seconds. If Claude was away and its id is unknown, the queue stops.
- A failed send keeps the message at its place, shows the reason, and stops the automatic send of this pane. Only "Send now" on the failed message or its X starts it again. A new message goes to the end, and the queue stays stopped. A success of another message does not start it. `send_unknown` and `prompt_not_sent` also stop it, because a second send can double the message.
- The queue also stops when Claude leaves the pane without a suspend, or when the session id changes, also after `/clear`. The reason is "Claude changed. Press Send now to continue." "Send now" on any message starts it again. A session id that is unknown or comes late does not stop it.
- The message leaves the queue only after the send succeeds. During the send, its row says "Sending" and has no X.
- The queue continues if the user closes the Chat or looks at another pane. It ends with its pane and with Cowbell. A snapshot without panes does not end it. The queue is in memory only.
- Only one send at a time for each pane: use the present `sending` set.
- Put the queue logic in a pure module, `src/chat/queue.ts`, with an injected clock, and test it alone.

## Part 6: zoom in the enlarged image
It applies to the dialog and to the preview beside the messages (`fullImage` in `chatView.ts`).
- A trackpad pinch zooms. WKWebView sends `gesturestart` and `gesturechange` with `scale`. Chromium sends `wheel` with `ctrlKey`. Handle both, and call `preventDefault`, so the page and the terminal text do not zoom.
- The range is from "fit" to 8 times "fit". The point under the pointer stays in place.
- A zoomed image scrolls with two fingers and moves with a drag. It never covers the title or the buttons.
- A double click changes between "fit" and 2.5 times "fit" at the pointer.
- The buttons "Zoom out", the percentage (a click gives "fit") and "Zoom in" are next to "Close". The keys `+`, `-` and `0` do the same while the focus is in the dialog or the preview. App shortcuts such as Cmd and `+` keep their present function.
- A new image starts at "fit". Closing frees the image as now.
- Put the math (clamp, scroll place for a zoom at a point) in a pure function with tests.

## Tests
- Pure: the queue (order, remove the middle one, no send while blocked, 1 second of idle, the 5 second case, a failure stops it, another Claude stops it, a pane that closes), `waiting` and `refused`, the facts, the remark rule, wrong input shapes.
- View: the card for each tool, X and its focus, no `innerHTML`, the closed diff, the draft and the scroll place after a redraw.
- Controller: working to blocked draws again, Enter while Claude works queues, a closed Chat still sends.

## Done
`cargo fmt --check`, clippy, `cargo test --workspace`, `npx tsc --noEmit` and `npx vitest run` pass. `llm_wiki/areas/chat.md` and `llm_wiki/CHANGELOG.md` agree with the code.
