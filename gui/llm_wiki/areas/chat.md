# Chat view

## Purpose
Chat shows the Claude Code session of a pane as messages, over the terminal of that pane. It reads the transcript file, and its message box sends messages to Claude.
The user answers the questions and the permission prompts of Claude in the terminal. Chat has buttons that go there.

## Key files
- `src-tauri/src/transcript.rs` - three read-only commands.
  - `transcript_read(sessionId, after, before)` returns `{ replace, more, end, lines }`.
  - `transcript_image(sessionId, offset, index)` returns a data URL.
  - `chat_image_file(root, path)` returns the bytes of an image file.
- `src/chat/transcript.ts` - pure: `parseTranscript` makes `ChatItem`s from lines.
- `src/chat/turn.ts` - pure: `pendingRequests` (what Claude waits for), `turnFacts`, `textRoles` (remark or answer).
- `src/chat/queue.ts` - pure: `createChatQueue`, the messages that wait for Claude, by pane.
- `src/chat/markdown.ts` - `renderMarkdown`, `codeCard`, `shortened`, `imagePaths`.
- `src/ui/chatView.ts` - `createChatView`: header, messages, facts line, queue, footer, message box, scroll place, image tiles.
- `src/ui/zoomImage.ts` - `createZoomImage`: the enlarged image with its zoom.
- `src-tauri/src/agent_suspend.rs` - `HerdrCliOp::SendClaude`, `message_text`, `prompt_state`: the send.
- `src/dragDropFiles.ts` - a file drop on a pane with Chat goes to `addFilesToChat`.
- `src/appChat.ts` - the controller: `initChat`, `toggleChat`, `applyChatZoom`.
- `src/paneChrome/paneChrome.ts` - `onPaneBoxes` gives the position of each pane.
- `index.html` - `#chat-btn` (in `#tab-strip`, after `#kanban-btn`), `#chat-layer` (in `#terminal-wrap`).

## Open and close
- The button, `View ▸ Chat` or the shortcut `view.chat` toggles Chat for the focused pane. Each pane has its own Chat.
- Each Claude terminal without Chat has the switch `Chat | Terminal` at the top right, as the Chat header does (`syncSwitches`). It covers a small part of the terminal text. A pane of 300 px or less has no switch.
- The shortcut is Cmd+Shift+L on macOS and Ctrl+Shift+L on Windows.
- Chat opens in a pane that runs Claude, or in a pane with a suspended Claude. In another pane a notice shows.
- If kanban, a file or a diff covers the pane, the toggle closes the cover. An open Chat stays open.
- The toggle does nothing while a dialog is open.
- Chat closes with its pane. Cowbell saves nothing: after a restart, no Chat is open.
- The terminal below Chat keeps its size, so a toggle sends no `resize`.

## Data
1. The controller gets the session id from `herdr agent list` (`listAgents`). A suspended pane uses its record in `settings.suspendedAgents`.
2. `find_transcript` finds `~/.claude/projects/<slug>/<session-id>.jsonl`. If two folders have the file, the newest one wins.
3. The first read returns the last 200 lines with content. Each later read starts at the byte offset `end`.
4. `replace: true` means that the file is not the same file, or that more than 200 new lines came. The controller then drops its old lines.
- A visible Chat reads every 1.5 s. A hidden Chat, a hidden window and a Chat on old messages do not read.
- The controller lists the sessions on open, on a new `state_change_seq` and on a window focus. It does not list on a timer.
- `more` is valid only for a read that starts at the beginning of the file. A read with `after` does not tell if older lines exist.
- Rust skips the line types in `BOOKKEEPING`. Another type without a `message` does not show. A bad line or an unknown message type shows as unknown content.
- When Claude Code changes its format, start with `BOOKKEEPING` and `parseTranscript`.

## Turns
- A tool call without a result is `running` while Claude works, `waiting` while Claude is blocked, and `none` in other cases.
- `refused`: the result is an error that starts with `REFUSED` (in `transcript.ts`). When a refused command shows as "Failed", start there.
- A row shows the real command. The description of Claude is in the `title` and in the open row. A failed row also shows its last 3 output lines.
- Diffs start closed. `setItems` keeps the open state of a row.
- `textRoles` gives the classes `is-remark` (dim) and `is-answer` (larger). They are not in `sig`, so a change draws no node again. The last turn has an answer only when Claude stopped.
- A rule that cannot decide shows the content.

## Pending request
- When Claude is blocked, the footer is a card with each `waiting` call after the last user message. The full command shows, and "Scroll to see all of it" shows while a part is out of view.
- An input with an unknown shape shows as JSON.
- Without a call, or with only an `Agent` or `Task` call, the card says "Chat can't see the request. Check the terminal." A subagent writes in its own transcript.
- Each status change starts a read (`expectRead`). Only a read that started after the change makes `chat.fresh` true. Before that, the card says "Claude is waiting for your answer", and no facts show. After 3 s (`REQUEST_MS`) the card says "can't see".
- With an `Agent` or `Task` call that has no result, the title says that the call only may be the request. A background subagent has a result at once, so Chat cannot know that it waits.
- The card shows each other input key as JSON, so a new key of Claude Code is not hidden.
- A Chat on old messages (`newer`) names no request and no facts, because the last turn is not in memory.

## Facts line
- It shows above the message box when Claude is idle or done: files edited, failures not fixed, start of the answer. Each one scrolls to its row.
- "Edited here" counts the edit tools only, not the files that a command or a subagent changes.
- A failure is fixed if the same command succeeds later. The description can differ.
- A background command that fails later does not count as a failure: its result only says that it started.

## Queue
- While Claude works or is blocked, Enter adds the message to the queue of the pane. A message also waits behind another one, and for 5 s after a send if Claude did not start.
- Cowbell holds the queue, because nothing outside Claude Code can remove one message from the queue of Claude.
- `runQueues` runs on each snapshot and each 250 ms while a message waits, also without a Chat. It sends the first message when Claude is idle or done for 1 s (`IDLE_MS`).
- After a send it waits until Claude worked and stopped, or 5 s if Claude does not start (`START_MS`).
- "Send now" sends one message at once. Claude then reads it during the turn. A blocked, suspended or ended Claude has no such button.
- A failed send keeps the message, shows the reason and stops the queue. Only "Send now" on the failed message or its X starts it again. After `send_unknown` or `prompt_not_sent`, look at the terminal first: a second send can double the message.
- Another Claude also stops the queue: Claude left the pane without a suspend, or the session id changed (`/clear` too). "Send now" on any message starts it again.
- The snapshot has no session ids. `sendDue` therefore lists the agents before each automatic send. An unknown id does not stop the queue. If the list fails, the message waits, a note says so, and Cowbell tries again after 2 seconds. If Claude was away (suspended, or not in a snapshot), its known session must show again. If the id is unknown then, the queue stops.
- If no visible Chat can show the reason, a notice shows it.
- The queue is in memory. It ends with its pane and with Cowbell. A snapshot without panes (a starting server) does not end it.

## Message box
- The box shows while Claude is idle, works or is blocked. A suspended or ended Claude shows the footer with its button instead. The text stays.
- Enter sends, or adds to the queue. Shift+Enter makes a new line.
- `sendMessage` calls `herdr_cli` with `send_claude`. `agent.prompt` is not open to the GUI connection, so the call uses the herdr CLI.
- Rust reads the prompt of Claude first, with `agent read --source recent --format ansi`. It sends only into an empty prompt. `agent prompt` types after a draft, and its Enter sends both.
- `prompt_state` looks for a `❯` line between two rules. Dim text is a hint of Claude, other text is a draft. A dialog, the shell mode or a new layout gives `Unknown`, and Rust refuses.
- `--source detection` has no styles, so do not use it here. `--source visible` depends on the scroll place.
- `message_text` removes control characters: ESC can end the bracketed paste. It adds a space after a message with `@`, because the file picker of Claude takes the Enter after `@path`. It does the same after a final `\`, because `\` and Enter make a new line.
- After the send, Rust reads the prompt again for 2 s. Text that stays there gives `prompt_not_sent`.
- herdr finishes a send that it started, also after a timeout of the CLI. Such a result gives `send_unknown`, and the note tells the user to look first.
- The user can type on during a send. `withoutSent` takes only the sent text out of the box.
- A failed send keeps the text and shows the reason. `SEND_ERRORS` in `appChat.ts` has the texts.
- `drafts` keeps the unsent text of a closed Chat until its pane closes or Cowbell stops.
- A dropped file goes in as `@path`, or as `@"path"` if the path has a space or another special character.
- macOS smart quotes change `"` while the user types. The box has `spellcheck` off, and `fixMentions` repairs the quotes of a mention at the send.
- When a new Claude Code refuses each message with "Claude is not at its prompt", start with `prompt_state`.

## Focus and input
- `appState.chatPanes` holds the panes whose Chat is visible. Only `appChat.ts` changes it.
- `focusedPaneShowsChat()` guards each path that sends input to the terminal: keys, paste, file drop, scroll and clear. A new input path needs the same guard.
- Find and Copy Mode do nothing on a pane that shows Chat.
- `place()` adds the pane to `chatPanes` before it moves the focus. A blur can end an IME composition, and that text must not reach the terminal.
- Menus and dialogs give the focus to the keyboard capture when they close. `syncFocus` then moves it to the visible Chat.
- `syncFocus` does not take the focus from a text field, a dialog or a view that covers the pane.
- `initChat` runs after `initSourceControl`, `initFiles` and `initKanban`. Their focus listeners must run first.

## Width
- The messages and the message box use the full width of the pane, with 16 px at each side.
- Under 560 px of pane width, a container query makes the padding smaller and hides the age.
- An enlarged image opens in a dialog. With one pane in a window of 1500 px or more, it opens beside the messages (`.chat-preview`).
- Images show as thumbnails of 160 px or less. A click on the thumbnail or `Open` enlarges the image.
- An image that the user mentions with `@` is an `attachment` line of type `file` in the transcript. Rust gives it an image block, and `parseTranscript` adds it to the message.
- The enlarged image zooms from "fit" to 8 times "fit": pinch, Ctrl and the wheel, a double click, the buttons, and the keys `+`, `-` and `0`. It scrolls in its own box, `.chat-zoom`.
- WKWebView sends a pinch as `gesturestart` and `gesturechange`. Chromium sends `wheel` with `ctrlKey`. No other code in Cowbell handles a pinch.
- `Close`, another image, another session and the end of the Chat free the full-size image.

## Security
- Transcript text is untrusted. Use `textContent` only, never `innerHTML`, and never put content in `href`.
- A web link is a `span` with `role="link"` that calls `open_external_url`. It takes only `http` and `https`.
- Do not log transcript text or messages. They are private. A message is an argument of the `herdr` process for a moment, so other programs of the same user can see it.
- Rust accepts only a valid session id, and refuses a path outside the projects folder.
- `chat_image_file` refuses a path outside the folder of the agent.
- Rust reads the size of an image from its header before the page decodes it. It accepts PNG, JPEG, GIF and WebP.
- An item that fails to draw shows a short note. The rest of the chat still shows.
- The transcript is untrusted: do not index a `Value` by key to change it (a wrong shape panics, and a release build aborts), and do not let a small text build many nodes.

## Limits
- A message has at most 15,000 characters. The box takes no pasted images, and has no menu for `/` or `@`.
- A user who types in the same pane from another herdr client during a send can mix the two texts.
- Memory: at most 600 lines for each Chat. A Chat that follows the end then keeps the newest 400. The buttons load older messages and go back to the newest.
- A text value over 256 KiB is cut, with a note.
- Images over 20 MB or 50 megapixels do not show.
- A message with more than 20 images shows the others after a click.
- After a rewind, the transcript keeps the earlier prompts, and Chat shows all of them.
- A session change while Claude is idle can show late. Examples are `/clear` or `/resume` from another herdr client. Chat changes after the next status change, a window focus or a new open.
- Without a session id from the Claude integration of herdr, Chat stays on "Nothing here yet".
- An image path with a space in a message of Claude gets no preview button.
- Claude Code writes no image to the transcript for a mention in a queued message, so that message has no thumbnail.
- Each read of older messages scans the whole file. 25 MB takes about 10 ms.

## Edges
- Tests: `tests/unit/chat/`, `tests/unit/paneChrome/paneBoxes.test.ts`, Rust tests in `src-tauri/src/transcript.rs`.
- No unit test covers the menu item and the shortcut.
- `invokeSafe` hides the error code. Image loads use `invoke`, because the view reads `code`.
