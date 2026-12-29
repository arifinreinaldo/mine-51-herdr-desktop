# Chat: a polished message box and message rows

Status: the user approved the design on 2026-12-29. Read `llm_wiki/areas/chat.md` first.

## Goal
The message box looks like a native macOS field, and the messages are easy to scan. The function stays the same, except for the parts with "new".

## Rules
- The theme variables of the app give all colors. Dark and light themes both work. Text has a contrast of 4.5:1 or more.
- Text keeps the full pane width. No avatar column beside the text.
- No new dependency. No change in `../src` (herdr core), the wire format or the CSP. Transcript text is `textContent` only.
- `setItems` keeps its redraw per item, the scroll anchor, the open rows and the focus.
- Motion is short (120 ms or less) and off with `prefers-reduced-motion`.

## Part 1: message box
- Radius 14 px, a raised background, a 1 px line. With the focus: an accent line and a soft 3 px ring.
- Text 14 px, line height 1.5. The box has the system font. The zoom of Chat still scales all of it.
- Bottom row: a round "Add files" button with a plus (new), then the note, the model label, then Send. The user took out the "Open Terminal" icon: the switch in the header does the same.
- Send is a round 28 px accent button with an arrow, and has the name "Send". It is gray and disabled when there is nothing to send. While Claude works or is blocked, or the queue has messages, it is a pill with an arrow and "Queue". During a send it says "Sending".
- "Add files" opens the native file dialog, more than one file at a time, and adds chips. Use what the app already has for a folder dialog. If the present plugins cannot do it, leave the button out and report it.
- An error shows in the bottom row with a warning icon, in the error color. The global notice must not cover Send while a Chat is visible.
- A line under the box, 12 px and dim: at the left "Claude is working" or "Messages wait until you answer". At the right, only while the box has text or files and the focus: "Return to send, Shift-Return for a new line" or "Return to queue". A narrow pane (under 480 px) hides the right part. The line keeps its height, so the box does not jump.

## Part 2: file tiles
- Radius 10 px, a 34 px picture or file icon, the name in one line, and under it the folder name, or "Pasted image".
- The X is a 20 px circle on the top right corner of the tile, always in view, with a hit area of 24 px or more. The focus goes to the next X after a removal.
- A redraw keeps the focus of a tile that stays.

## Part 3: attached trays
- The queue and the permission request sit on the top edge of the box, 12 px narrower at each side, with round top corners only. They have no gap to the box.
- Both at the same time: the request is next to the box and the queue is above it.
- The facts line stays above the trays.

## Part 4: drop (new)
- While files are over a Chat pane, its box has a dashed accent line and says "Drop to add 2 files". It goes away on leave, drop or Escape. Only the pane under the pointer shows it.
- A pane that cannot take files shows nothing.

## Part 5: message rows
- A user message, and the first item of Claude after it, has a head: a 22 px rounded square with "Y" or "C", then the name "You" or "Claude" in bold, then the local time (`14:31`) from the transcript entry. The full date is in `title`. No time in the entry: no time in the head.
- A day line ("Today", "Yesterday", else the date) shows before the first message of each day.
- A user message keeps a soft background, so it is easy to find. The left accent bar goes away.
- The pointer over a message gives a soft background. It shows a small tool bar at the top right with "Copy" (new), also with the keyboard focus inside. Copy gives the raw text of that message, through the existing clipboard helper, and then shows a check for a moment. Tool rows have no tool bar.
- The head and the day line are part of the item they belong to, or have their own key, so an older page above does not move the scroll place.

## Part 6: the queue during background agents (bug fix)
When Claude ends its turn and a background agent still runs, the terminal says "Waiting for 1 background agent to finish". Herdr then reports `working`, so the queue waits for a long time. Claude takes a message in this state and answers at once.
- A new read-only op of `herdr_cli` tells if Claude is ready: it runs `herdr agent explain <pane> --json` and reads `evaluated_rules`. Ready needs all of this: the three ids `background_agents_working`, `live_prompt_box` and `live_turn_working` are present, the first two match, the third does not, and no rule with the state `blocked` matches. An error, a missing id or an unknown shape is "no answer", not "not ready".
- Cowbell asks every 3 seconds while the status is `working` and the Chat is visible or the queue has a message that can go by itself. It asks every second in the 5 seconds after a send. A blocked Claude never counts as ready.
- Ready counts as idle for the queue. Directly before each send in this state, after the session check, Cowbell asks again. Only a fresh "ready" sends.
- After a send in this state, the status `working` does not show that Claude started. Only a valid "not ready" answer to a question asked after the send ended shows it. Then the next message waits for "ready" again. Without such an answer, it waits 5 seconds, as today. "No answer" never counts as started.
- A send to a ready Claude shows no "Queued. Claude reads it next." note. The facts line and the tool states keep the status of herdr.
- Known limit, for the wiki: a background MCP task (`background_mcp_task_working`) can stall the queue in the same way. Nobody tested it.
- The queue title says why it waits: "Sends when Claude finishes" in place of "Sends one by one".
- While Claude is ready, the line under the box says "Claude waits for a background agent", and Send says "Send".
- Enter with an empty queue sends at once when Claude is idle, done or ready. The 3 second question runs only for a queue, so Enter during `working` asks once at that moment: ready sends at once, all else goes to the queue. The box is locked during the question, for at most 1.5 seconds.
- Enter up to 5 seconds after a send still goes to the queue if Claude did not start yet, so two messages keep their order. As soon as Claude is ready or idle again after it worked, the rest goes by itself.
- A stopped queue makes each new message wait. So its title says "Stopped" in the error color, its reason shows, and it has a "Continue" button. "Continue" sends the first message, as "Send now" on it does.
- The queue title says why it waits: "Sends when Claude finishes" in place of "Sends one by one".

## Part 6b: edit a queued message (new)
- Each queue row has "Edit" (a pencil, `aria-label` "Edit: <first 40 characters>") before "Send now" and the X. The X still drops the message.
- "Edit" puts the message in the box, with its files and its quote. The box says "Editing a queued message" with "Cancel", and Send says "Save". The row stays at its place and says "Editing".
- "Save" or Enter puts the new text at the same place in the queue. "Cancel" or Escape changes nothing. Then the text that was in the box before comes back.
- The queue does not send the message during the edit, and it does not jump over it: it waits. The title says "Waits for your edit".
- An empty text cannot be saved. The X on the row during the edit drops the message and ends the edit.
- The edit ends without a change if the Chat closes. A message that Cowbell sends at this moment has no "Edit".
- An edit of a failed message clears its failure when the user saves it, because the user chose to send it again.

## Part 7: reply to a message (new)
- The tool bar of a message has "Reply" next to "Copy". It puts a quote card above the text in the message box: "Reply to Claude, 14:31", the first line of the quote, and an X. The focus goes to the box.
- If the user selected text inside that message, only the selection is the quote.
- A new Reply replaces the old one. Escape in the box does not remove it.
- Claude gets the quote as text before the message:
  `Replying to your message from 14:31:` (or `Replying to my message from 14:31:`), then each line of the quote with `> `, an empty line, and the text of the user. The quote has at most 1,000 characters; a longer one ends with ` [...]`. A quoted mention must not attach a file again: write each `@` at the start of the quote, or after a space or an opening mark, as `(at)`. A name without a separator, such as a file in the working folder, counts too.
- A quote alone is not a message: Send needs text or a file.
- The draft stays one string. `setDraft` makes the card again from this form at the start. A failed send, the queue and a closed Chat keep the quote. The queue row shows only the text of the user, with a reply icon.
- A sent message with this form shows the quote as a small card above the text. The card shows the full quote on hover. A click scrolls to the quoted message only if exactly one earlier message in memory, from the same author, holds the text of the quote. Else nothing moves.
- A message without a time: omit `from 14:31`. A text becomes a card only if the card gives exactly the same string again, so a similar text that the user pastes does not change.
- `sent()` and `withoutSent` compare the quote, the text and the files separately. A new Reply during a send must not leave the sent text in the box.
- The Reply button prevents the default of `mousedown`, because a click can clear the selection.
- A `/command` after a quote is plain text for Claude. The quote counts for the limit of 15,000 characters, and the error says so.
- Text in this form is data from the transcript: `textContent` only.

## Part 8: stop the task (new)
- In a Chat with the focus, Ctrl+C stops the present task of Claude. On macOS, Cmd+C does the same if no text is selected in the page or the box. With a selection, Cmd+C copies, as now. On Windows, Ctrl+C with a selection copies, and without one it stops. The key table is in `src/shortcuts.ts`, with the platform rules there.
- A round "Stop" button with a square shows to the left of Send while Claude works on a turn. Its `title` has the key.
- A new op of `herdr_cli`, `stop_claude`, takes the pane id. It asks `agent explain` first and sends one `esc` only if `live_turn_working` matches and no rule with the state `blocked` matches. Else it gives `not_working`, and nothing happens: a second Escape at an idle prompt can open another function of Claude, and at a permission request it refuses the request. It never sends Ctrl+C, because two of them close Claude.
- One stop at a time for each pane. A held key does not repeat it. The button says "Stopping" until the answer.
- After the key, the op waits up to 3 seconds until `live_turn_working` does not match, else it gives `stop_unknown`: "Claude did not stop. Check the terminal."
- If Claude did not answer yet, it puts the message back in the terminal prompt, and that draft blocks the next send. The op reads the prompt before and after the key, with `prompt_state`. If it was empty before and has a draft after, the op clears it with the clear keys that the rename uses, and gives `returned: true`. Chat then puts the last message that it sent in this turn back in the box, if the box is empty. If Chat does not know the text, the op must not clear it: the page tells the op if it knows the text.
- A stop pauses the queue of Cowbell, so the next message does not start at once: "You stopped Claude. Press Continue to send the next message." "Continue" and "Send now" start it again. An empty queue has no pause.
- A message that waits in the own queue of Claude (after "Send now") starts after the stop. That is how Claude works; write it in the wiki.
- With the permission card, Ctrl+C does nothing. The user answers in the terminal.

## Part 9: corrections after the review and the test with a real Claude
These rules replace the text of Parts 6 and 8 where they differ.
1. `stop_claude` gets the text of the last message (`text`, optional), not `known`. It clears the prompt only if the visible draft, without whitespace, is not empty and equals that text without whitespace, or is a part of it because the prompt shows only some lines. It compares again before each clear key. Else it clears nothing and gives `returned: false`. The decision is a pure function with tests. A draft that the user typed in the terminal is never cleared.
2. After a stop with a background agent, Claude shows no "Waiting for 1 background agent" line. Only `osc_title_working` and `live_prompt_box` match. `claude_ready` gives one of three words: `ready` (as in Part 6), `free` (`live_prompt_box` matches, `background_agents_working` and `live_turn_working` do not, no blocked rule matches), `busy`. `free` counts as ready after a successful stop from Chat, until a `busy` answer or a new send. Without such a stop, `free` counts only after two `free` answers in a row, at least 2 seconds apart. One `free` answer can be the short time before a turn draws. The question directly before a send accepts `free` only if `free` counted already.
3. `stop_claude` joins the guard for each pane that Suspend and rename use (`busy` in `src/appAgentSuspend.ts`), in both directions.
4. The permission card always shows at least two lines of the command: `.chat__footer.is-request` gets `min-height: calc(74px + 90px * var(--chat-zoom, 1))`, and the text box next to it gets `max-height: 3em`.
5. If Claude leaves during the question of Enter, the text stays in the box and nothing goes out.
6. A quote with U+2028 stays a card: split on `\n` only.
7. "Queued. Claude reads it next." goes away when Claude is ready, idle or done.
8. Notices during a Chat must not cover messages for a long time: put them back at their place, but above the message box.
9. Wiki: one row for `agent_suspend.rs` in `areas/chat.md`, the Stop section, and the new ops in `areas/agent-suspend.md`.

## Tests
Send in each state, the line under the box, tiles and focus, trays in order, the drop state per pane, heads and day lines (a day change, no time, an older page), Copy (raw text), the ready rules (each combination, a missing id, a wrong shape, blocked), the status always `working` over several sends, "no answer" and then ready within 5 seconds, ready that ends during the session check, a quoted `@README.md`, a Reply during a send, the queue during a background agent (one send for each turn), Enter in each state, "Continue", stop (each state, a selection, a held key, blocked, the text that comes back, the paused queue), the edit (save, cancel, the draft comes back, no send during it, the X during it, a closed Chat, files and a quote), the reply form (to a string and back, long, several lines, a mention inside, a selection, `/command` text), and no `innerHTML`. Keep the present tests; change one only when the design changes its fact.

## Done
fmt, clippy, `cargo test --workspace`, `npx tsc --noEmit` and `npx vitest run` pass. `llm_wiki/areas/chat.md` and `llm_wiki/CHANGELOG.md` agree with the code.
