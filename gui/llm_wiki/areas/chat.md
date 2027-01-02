# Chat view

## Purpose
Chat shows the Claude Code session of a pane as messages, over the terminal of that pane. It reads the transcript file, and its message box sends messages to Claude.
The user answers the questions and the permission prompts of Claude with buttons in Chat, or in the terminal.

## Key files
- `src-tauri/src/transcript.rs` - seven commands. The first five only read.
  - `transcript_read(sessionId, after, before, around)` returns `{ replace, more, newer, end, lines }`. With `around`, the page has that line in the middle. `newer` says that the file goes on after the page.
  - `transcript_search(sessionId, query)` returns the newest 1,000 lines that can show the query. See "Find".
  - `transcript_sessions(sessionId, cwd)` returns the other sessions of the folder, for `/resume`.
  - `transcript_image(sessionId, offset, index)` returns a data URL.
  - `chat_image_file(root, path)` returns the bytes of an image file.
  - `chat_save_pasted_image` takes the image as a raw body and returns the path of the saved file.
  - `chat_reveal_file(root, path)` shows a file in Finder or Explorer. It never opens the file.
- `src/chat/transcript.ts` - pure: `parseTranscript` makes `ChatItem`s from lines.
- `src/chat/turn.ts` - pure: `pendingRequests` (what Claude waits for), `turnFacts`, `textRoles` (remark or answer), `rowMarks` (heads and day lines).
- `src/chat/answer.ts` - pure: `answerOf`, the options that Chat offers for the request on the screen.
- `src-tauri/src/claude_menu.rs` - `parse_menu`: the options on the screen of a Claude that waits.
- `src/chat/gitCard.ts` - pure: `gitCard`, the card of a commit and a push.
- `src/chat/shellSplit.ts` - pure: `splitShell`, the simple commands of a shell command.
- `src/chat/commands.ts` - pure: the built-in commands of the "/" menu, `menuGroups`, `waitsForClaude`.
- `src/chat/screenWatch.ts` - pure: `createScreenWatch`, the check after a "/" command.
- `src/ui/slashMenu.ts` - `createSlashMenu`: the "/" menu and its keys.
- `src-tauri/src/slash_menu.rs` - `chat_slash_commands(cwd)` returns `[{ name, description }]` of skills and own commands.
- `src/chat/live.ts` - pure: `liveState` (the live line), `stepText`, `maskSecrets`.
- `src/chat/queue.ts` - pure: `createChatQueue`, the messages that wait for Claude, by pane.
- `src/chat/mentions.ts` - pure: `mentionParts` finds file mentions, `splitDraft` and `joinDraft` change a draft to quote, text and files and back.
- `src/chat/reply.ts` - pure: the string form of a quote (`makeQuote`, `quoteForm`, `splitQuote`).
- `src-tauri/src/agent_suspend.rs` - `herdr_cli` with `send_claude` (`message_text`, `prompt_state`), `claude_ready` (`ClaudeRules`) and `stop_claude` (`is_returned`). See [[agent-suspend]].
- `src-tauri/src/folder_picker.rs` - `pick_files`, the file dialog of the add button.
- `src/chat/markdown.ts` - `renderMarkdown`, `codeCard`, `shortened`, `imagePaths`. The file viewer uses it too, with `onFileLink` for links to files. See [[files]].
- `src/ui/chatView.ts` - `createChatView`: header, messages, facts line, live line, queue, footer, message box, scroll place, image tiles.
- `src/chat/model.ts` - `modelUse` (the model and the effort from the transcript), `modelGroups`, `hasEffort`.
- `src/ui/modelMenu.ts` - `createModelLabel`: the label next to Send and its menu.
- `src/ui/zoomImage.ts` - `createZoomImage`: the enlarged image with its zoom.
- `src/dragDropFiles.ts` - a file drop on a pane with Chat goes to `addFilesToChat`.
- `src/appChat.ts` - the controller: `initChat`, `toggleChat`, `applyChatZoom`.
- `src/paneChrome/paneChrome.ts` - `onPaneBoxes` gives the position of each pane.
- `index.html` - `#chat-layer` (in `#terminal-wrap`).

## Open and close
- Chat is the first view of a Claude (`openByDefault`). It opens when a pane with Claude shows. A Claude with the status `unknown` or `blocked` stays in the terminal, because the user answers there. Chat opens after the answer, also after "Answer in Terminal".
- "Terminal" or the shortcut closes Chat. Then the pane keeps the terminal until the pane or Cowbell closes (`terminals`). It is not saved.
- The switch, `View ▸ Chat` or the shortcut `view.chat` toggles Chat for the focused pane. Each pane has its own Chat.
- Each Claude terminal without Chat has the switch `Chat | Terminal` at the top right, as the Chat header does (`syncSwitches`). It covers a small part of the terminal text. A pane of 300 px or less has no switch: use the menu or the shortcut.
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

## Live line
The line above the message box shows what Claude does (`docs/working-line-spec.md`). `drawLive` in `appChat.ts` gives the facts to `liveState`.

| State | Comes from |
|---|---|
| Step | status `working`, and the newest tool call of the last turn has no result |
| Thinking | the newest transcript line ends with a `thinking` block |
| Still working | `working`, no open call, a `busy` answer of `claude_ready` in the last 6 s, and no new line for 3 min |
| Background agent | `queue.background`: `claude_ready` says `ready`, or two `free` answers 2 s apart |
| Waits | the footer is `blocked` |
| Finished | `idle` or `done`, and the last turn has a reply and no stop note |
| Status not known | `lastConnectionStatus` is not `connected` |

- The total time starts at the last message of the user. "Worked for" ends at the last line of Claude. Without that message in memory, or after a task notification woke Claude, no time shows. A message that Claude reads during a turn starts the time again.
- The number of background agents is not known, because `claude_ready` gives one word. The line shows no number.
- Old lines (`newer`, a failed read, no read since a change) show "Working" without a step or a time.
- A Chat that shows again reads before it names a step.
- During the read after a turn, the line keeps its place without a text (`reading`). "Finished" stays.
- A reply with `isApiErrorMessage` gives no line.
- Only another kind of mark replaces the star, so its motion does not start again at each step.
- `stepOf` masks each call once. A mask that reads a name starts at the start of a word only, else 2,000 characters take a second.
- A `working` Claude that was just stopped shows no line.
- The 1 s timer runs only while a Chat on the screen counts a time, and the window shows. `is-still` stops the mark.
- `maskSecrets` hides header values, URL user names, key values, secret flags and known key forms in the step. It cannot know each form. The tool rows and the permission card show the full command.
- A screen reader reads `.chat__live-say` once for each state.

## Layout
- An answer (`is-answer`) has larger text and more space between its points than a remark. The styles are after `/* Markdown */` in `style.css`.
- The text column has a limit of 1020 px, times the zoom (`--chat-column`). `--chat-gutter` puts the header, the messages, the live line and the message box at one left edge.
- The header shows the name of the tab if the user gave it one and the tab has one pane (`tabName` in `appChat.ts`). Else it shows the task title of Claude.

## Message rows
- Each user message has a head with the time. Claude has a head on its first row after a user message. A line shows the day before the first row of each day.
- Heads and day lines are separate rows with their own keys. They hold no scroll place, because they can go when older messages load.
- A message has a tool bar on hover: "Reply" and "Copy". It sits above the message, so it covers none of its text. Copy takes the raw text of the transcript. A right click on a message opens a menu with the same actions, and with the selection if there is one (`addMessageMenu`).

## Pending request
- When Claude is blocked, the footer is a card with each `waiting` call after the last user message. The full command shows, and "Scroll to see all of it" shows while a part is out of view.
- An input with an unknown shape shows as JSON.
- In a low pane, the card keeps two lines of the command. The queue, the line under the box and then the box get smaller. The box scrolls, and its buttons stay in view.
- Without a call, or with only an `Agent` or `Task` call, the card says "Chat can't see the request. Check the terminal." A subagent writes in its own transcript.
- Each status change starts a read (`expectRead`). Only a read that started after the change makes `chat.fresh` true. Before that, the card says "Claude is waiting for your answer", and no facts show. After 3 s (`REQUEST_MS`) the card says "can't see".
- With an `Agent` or `Task` call that has no result, the title says that the call only may be the request. A background subagent has a result at once, so Chat cannot know that it waits.
- The card shows each other input key as JSON, so a new key of Claude Code is not hidden.
- A Chat on old messages (`newer`) names no request and no facts, because the last turn is not in memory.

## Answer in Chat
1. After each read of a blocked Chat, `readMenu` asks for the menu on the screen (`claude_menu`).
2. `answerOf` compares the screen with the waiting calls of the transcript. If they agree, the card shows the request of the transcript with the options.
   If they do not agree, the card shows the text of the prompt on the screen with the options.
3. A click sends `answer_claude` with the text of the dialog. Rust reads the screen again and sends the key only if the text is the same. Else the code is `menu_changed`, and no key went.
- The compare is necessary: a background agent can ask for one command while the transcript shows another one.
- The numbers have no fixed meaning. "3" can be "No" or "switch to auto mode". Never send a number that does not come from the screen. The only exception is 0 (`DISMISS`), which sends Escape.
- Chat shows the request of the transcript for `Bash`, `Write`, `Edit`, `AskUserQuestion` and `ExitPlanMode`. For another tool, a long diff or an unknown form, the card shows the prompt of the screen.
- If `parse_menu` cannot read the menu, the user answers in the terminal. Each blocked footer has the "Answer in Terminal" button.
- "Type something else" and "Tell Claude what to change" open a box in Chat. `type_answer` (`agent_suspend.rs`) sends the number, waits for the cursor, sends the text with `pane send-text`, and sends Enter only when the screen shows the text. The same option with a checkbox opens the terminal.
- A new question takes no click for 400 ms (`ARM_MS`), so a double click does not answer two questions.
- Claude Code does not always write the waiting call to the transcript before the answer (seen with `--setting-sources project`, and with a permission prompt for `settings.json`). The card then shows the prompt of the screen. Without a menu it says "can't see".
- The screens in `src-tauri/tests/fixtures/claude_menu` are from Claude Code 2.1.358.
- "Dismiss" sends Escape through the same check (number 0, `DISMISS`). It pauses the queue, as a stop does.
- A named session has its name, and maybe its tasks, below the keys (`is_session_tail`). Other text there means that the menu is old.

## Commit and push card
- The card reads only the command and its result in the transcript. Cowbell runs no git and does not poll the repository.
- The result comes at the end of the whole command. So `git commit && git push` shows one step until then.
- "Done" needs a proof: a line of git, or exit code 0 when no pipe, `;` or `||` can hide a failure. `git push | tail` ends with 0 also after a rejected push. Without a proof, the card says "not known".
- `splitShell` gives `null` for a command that it cannot read. Then no card shows. A git command in a loop, a condition or a function has no card.
- The card goes with the next message of the user. A failed card stays until the user closes it, or until a new commit or push.
- "Ask Claude to fix it" puts a message in the queue.

## Facts line
- It shows above the message box when Claude is idle or done: files edited, failures not fixed, start of the answer. Each one scrolls to its row.
- "Edited here" counts the edit tools only, not the files that a command or a subagent changes.
- A failure is fixed if the same command succeeds later. The description can differ.
- A background command that fails later does not count as a failure: its result only says that it started.

## Queue
- While Claude works on a turn or is blocked, Enter adds the message to the queue of the pane. A message also waits behind another one, and for 5 s after a send if Claude did not start.
- Cowbell holds the queue, because nothing outside Claude Code can remove one message from the queue of Claude.
- `runQueues` runs on each snapshot and each 250 ms while a message waits, also without a Chat. It sends the first message when Claude is idle or done for 1 s (`IDLE_MS`).
- After a send it waits until Claude worked and stopped, or 5 s if Claude does not start (`START_MS`).
- herdr also says `working` while only a background agent runs. Claude can take a message then. `claude_ready` reads the rules of `herdr agent explain`: `ready` means that `background_agents_working` and `live_prompt_box` match, and that `live_turn_working` and all `blocked` rules do not. All else is `busy`, or `free`. A missing rule or an error is "no answer".
- `free`: as `ready`, but without `background_agents_working`. After a stop with a background agent, Claude shows only its prompt. A turn looks the same for a short time before it draws. So `free` counts after a stop from Chat, or after two such answers with 2 s between them. The question directly before a send only confirms a `free` that counts already (`isFree` in `queue.ts`).
- Cowbell asks each 3 s (`READY_MS`) for a visible Chat or a waiting message, and each second in the 5 s after a send. It asks again directly before each automatic send, after the session check. Enter during `working` asks once and waits at most 1.5 s (`ENTER_MS`).
- After a send to a `working` Claude, the status does not show that Claude started. Only the answer `busy` to a question from after the send shows it (`sent.worked`). Do not set `worked` from the status there: two messages would go in one turn.
- A background MCP task (`background_mcp_task_working`) can hold the queue in the same way. `free` can solve this. Nobody tested it.
- If Claude leaves during the question of Enter, the text stays in the box.
- "Edit" puts a queued message in the message box. The message stays at its place, and no message goes before Save or Cancel. `beforeEdit` in `chatView.ts` keeps the draft. The edit ends without a change when the Chat closes.
- A stopped queue shows its reason and "Continue", which sends the first message.
- "Send now" sends one message at once. Claude then reads it during the turn. A blocked, suspended or ended Claude has no such button. Cmd+Return (Ctrl+Enter on Windows) does the same for the first message, when the message box is empty.
- A failed send keeps the message, shows the reason and stops the queue. Only a new send of the failed message, a saved edit of it or its X starts it again. After `send_unknown` or `prompt_not_sent`, look at the terminal first: a second send can double the message.
- Another Claude also stops the queue: Claude left the pane without a suspend, or the session id changed (`/clear` too). "Send now" or "Continue" starts it again.
- The snapshot has no session ids. `sendDue` therefore lists the agents before each automatic send. An unknown id does not stop the queue. If the list fails, the message waits, a note says so, and Cowbell tries again after 2 seconds. If Claude was away (suspended, or not in a snapshot), its known session must show again. If the id is unknown then, the queue stops.
- "Queued. Claude reads it next." goes away when Claude is ready, idle or done.
- If no visible Chat can show the reason, a notice shows it.
- The queue is in memory. It ends with its pane and with Cowbell. A snapshot without panes (a starting server) does not end it.
- Before each automatic send, `lastTurnFailed` reads the transcript. A command or a compaction after the error ends it (`failedLast`). After a reply with `isApiErrorMessage`, the queue stops until "Continue".

## Stop
- Ctrl+C in a Chat stops the turn of Claude. On macOS, Cmd+C does the same without a selection. On Windows, Ctrl+C with a selection copies. `isStopKey` in `src/shortcuts.ts` has the rules. The button left of Send does the same.
- The key is not in `SHORTCUTS`, so the router leaves it alone and the terminal keeps its Ctrl+C. The Chat view handles it.
- `stop_claude` sends one `esc`, and only if `live_turn_working` matches and no `blocked` rule matches. Otherwise it gives `not_working` and sends no key. It never sends Ctrl+C, because two of them close Claude.
- Then it waits up to 3 s for the end of the turn. After that it gives `stop_unknown`.
- If Claude did not answer yet, it puts the message back in the terminal prompt. Chat gives Rust the text of its last message (`turnText`) if the box is empty. Rust clears the prompt only if it was empty before, and if the draft is that text (`is_returned`). Then Chat puts the text in the box.
- The compare ignores whitespace. A part of the text counts only with 3 lines or more, because the prompt shows some lines of a long text. A shorter part can be a word that the user typed. A `[Pasted text #1]` placeholder stays in the terminal.
- `claimPane` (`src/appAgentSuspend.ts`) holds the pane during the stop, so the keys of a suspend, a resume or a rename do not mix with it.
- A stop pauses a queue with messages (`pause`), before the key goes. "Continue" and "Send now" start it again.
- A message in Claude's own queue (after "Send now" during a turn) starts after the stop. Then `stop_claude` can give `stop_unknown`, because a new turn runs.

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
- The user can type on during a send. `withoutSent` takes only the sent text and files out of the box.
- A failed send keeps the text and shows the reason. `SEND_ERRORS` in `appChat.ts` has the texts.
- `drafts` keeps the unsent text of a closed Chat until its pane closes or Cowbell stops.
- The add button opens the file dialog (`pick_files`). While files are over the pane, the box shows how many it takes (`showChatDrop`).
- Added files, dropped files and pasted images show as tiles above the text. A click on the name shows the file in its folder. X removes the tile, and Backspace in an empty box removes the last one.
- The draft is one string: the quote, the text, then a mention for each tile. `setDraft` makes tiles from the mentions at the end. So a mention that the user typed at the end is a tile after a close and a new open.
- The quote of a reply has the form `Replying to your message from 14:31:`, then lines with `> `, then an empty line. An empty quote line is `>`. A text is a quote only if `quoteForm` gives the same string again.
- A quote has at most 1,000 characters. An `@` that can start a file mention becomes `(at)`, or Claude would attach the file again.
- A click on the quote of a sent message goes to the quoted message if exactly one earlier message in memory has the text.
- The line under the box tells what Return does, and that messages wait for an answer. The live line tells the state of Claude.
- A mention is `@path`, or `@"path"` if the path has a space or another special character. A path with a quote or a new line cannot be a mention, so it goes in the text.
- A paste with an image and no text saves the image. A paste with text stays a normal paste, but the names of the pasted image files do not count as text. Send waits for the save.
- `chat_save_pasted_image` writes `pasted-<date>-<time>-<n>.<ext>` in `chat-images` of the app cache. The time is UTC. Only the user can read the file. Each paste deletes the files in this folder that are older than 30 days.
- `thumbs` in `chatView.ts` keeps the small pictures of the tiles until Cowbell stops.
- A user message and a queue row show the file name in place of a mention. In a user message the name is a link that calls `chat_reveal_file`. `@name` without a separator stays text. A package name such as `@scope/name` looks like a path, so it is a link too.
- macOS smart quotes change `"` while the user types. The box has `spellcheck` off, and `fixMentions` repairs the quotes of a mention at the send.
- When a new Claude Code refuses each message with "Claude is not at its prompt", start with `prompt_state`.

## Focus and input
- `appState.chatPanes` holds the panes whose Chat is visible. Only `appChat.ts` changes it.
- `focusedPaneShowsChat()` guards each path that sends input to the terminal: keys, paste, file drop, scroll and clear. A new input path needs the same guard.
- Copy Mode does nothing on a pane that shows Chat. Find opens the find bar of the Chat.
- `place()` adds the pane to `chatPanes` before it moves the focus. A blur can end an IME composition, and that text must not reach the terminal.
- Menus and dialogs give the focus to the keyboard capture when they close. `syncFocus` then moves it to the visible Chat.
- `syncFocus` does not take the focus from a text field, a dialog or a view that covers the pane.
- A notice shows above the message box and its trays (`placeNotices` in `src/appApi.ts`).
- `initChat` runs after `initSourceControl`, `initFiles` and `initKanban`. Their focus listeners must run first.

## Find
- The bar is in the Chat header, left of the Chat | Terminal switch. The file viewer has it at its top right.
- `pane.find` (Cmd+F, Ctrl+Shift+F) opens the bar in the Chat of the focused pane (`findInChat`, `openFind`). It is the bar of the file viewer (`createFindBar` in `src/ui/viewerFind.ts`).
- Find covers the whole session: the text of the user and of Claude, commands and diffs. It does not cover the output of tools, other tool rows, notes or the `@@` line of a hunk.
- The newest match is number 1. Enter, ↑ and the up button go to an older match. Shift+Enter, ↓ and the down button go to a newer one.
- The file has Markdown marks, and the screen does not. So `search_lines` (Rust) only picks the lines that can match, by letters and digits.
- `hitsIn` (`src/ui/chatView.ts`) builds the row of each item as Chat shows it, and finds the matches there. `FIND_BLOCKS` names the searched parts. It works 12 ms at a time (`SLICE_MS`), and it stops when the query changes.
- A match is the key of its item and a place in a block. The keys come from file offsets, so new messages do not change them.
- A match outside the lines in memory asks for the page around it (`onFindPage`), and the count shows "Loading…". `setItems` then goes to the match (`hitWaits`). "Newest messages" leaves that page.
- Esc, a new query and a sent message also leave the match. `onFindPage(null)` clears `chat.page`, and `read` drops a page that comes late. Else the old page replaces the newest messages.
- A window of old lines takes no new lines. `read` ignores "follow" when `chat.newer` is true.
- `onFind` reads the new lines after the search, so the newest match is in Chat. If another read runs then, `onFind` drops the lines that Chat did not read yet. Else Find takes them for lines that Chat hides.
- Find opens the row of the current match. It presses "Show all" only when the match is in the cut part.
- When the user opens a row or presses "Show all", a listener on the log marks the matches again. It waits for one task, because the row adds its text after the listener runs.
- Memory: the bar keeps at most 1,000 matches and no text. Esc, another session, a replaced file, or a Chat that leaves the screen closes the bar and drops them.
- The marks are one registry for the page, so a new find bar closes the open one.
- Limits: new messages count after the next change of the text, or after Cmd+F again. A query without a letter or a digit covers the newest 1,000 lines.

## Width
- The messages and the message box use the full width of the pane, with 16 px at each side.
- Under 560 px of pane width, a container query makes the padding smaller and hides the age. Under 480 px, the key hint under the box hides.
- An enlarged image opens in a dialog. With one pane in a window of 1500 px or more, it opens beside the messages (`.chat-preview`).
- Images show as thumbnails of 160 px or less. A click on the thumbnail or `Open` enlarges the image.
- An image that the user mentions with `@` is an `attachment` line of type `file` in the transcript. Rust gives it an image block, and `parseTranscript` adds it to the message.
- The enlarged image zooms from "fit" to 8 times "fit": pinch, Ctrl and the wheel, a double click, the buttons, and the keys `+`, `-` and `0`. It scrolls in its own box, `.chat-zoom`.
- WKWebView sends a pinch as `gesturestart` and `gesturechange`. Chromium sends `wheel` with `ctrlKey`. No other code in Cowbell handles a pinch.
- `Close`, another image, another session and the end of the Chat free the full-size image.

## "/" menu
The spec is `docs/slash-menu-spec.md`.
- The menu opens for one word that starts with "/". It does not open during the edit of a queued message.
- The built-in commands are a fixed list. A built-in command wins over a skill with the same name.
- Skills and own commands come from `~/.claude`, `<cwd>/.claude` and the plugins that are on. The first of a name wins. A folder below `commands` gives `folder:name`.
- Rust reads the list when the menu opens. `skills` in `appChat.ts` keeps the last list of a pane. One read runs at a time for a pane.
- One scan reads 5,000 folder entries at most, because links can make a tree without an end. The project folder comes last, so it cannot hide the others.
- A skill name and description are untrusted. Use `textContent`, and do not log them or a path.
- "Recent" is `settings.recentCommands`: 3 names or fewer.
- A run takes the quote out of the sent text, or the "/" is not first. The quote stays in the box. An "Opens Terminal" command and `/clear` leave the files in the box too.
- A queued message cannot be edited to such a command. The edit stays open.
- An "Opens Terminal" command and `/clear` never go to the queue. Chat shows "Wait until Claude finishes." This is true for 5 s after a send that starts no turn too.

## Screens of a command
Claude Code opens its own screen for commands such as `/resume`. herdr can say `idle`, `blocked` or `working` then, so only the rules tell it.
- After each sent text that starts with "/", `screens` asks `herdr_cli` with `claude_screen` once a second. The answer is `screen` (no turn and no `live_prompt_box`), `prompt` or `turn`.
- A `turn` answer or 5 other answers without `screen` end the check.
- On `screen`, the Chat of the pane closes and the terminal gets the focus. `terminals` does not change.
- The check goes on until `prompt` or `turn`. Then the Chat opens again.
- "Chat" or "Terminal" in the switch ends the check. So does a pane without Claude for more than 3 checks.
- After 10 minutes, the pane stays in the terminal (`terminals`).
- No queued message goes while the check runs.
- A permission request that shows during the first 5 checks, with no turn before it, also opens the terminal.
- `/resume` with no argument does not go to Claude. `showSessions` reads `transcript_sessions(sessionId, cwd)` (the other `.jsonl` files of the folder, newest first, at most 50) and shows them over the message box. A title comes from the last 256 KB of the file.
- A row sends `/resume <id>`, which switches with no screen, so no watch starts. `/resume <text>` that the user types keeps the watch.
- After `/clear` or a row, the session id changes while the status stays `idle`. `followSession` lists the sessions once a second for 5 s.
- The `/clear` record of a new session never shows as a message (`draw` in `appChat.ts`). With no other message, Chat shows "Cleared" with a trash can that shakes one time (`chat-trash` in `style.css`).

## Lines without a turn
Claude Code 2.1.358 writes these lines. `classify` in `transcript.rs` hides all other meta and system lines.
- `/context`: a `system/local_command` line shows as the message of the user. A meta `user` line that starts with `## Context Usage` shows as an answer. The output line with the colored grid stays hidden.
- One-line notes of 300 characters or less (`infoNote`): `system/informational`, `system/scheduled_task_fire`, the output of a command, and `hook_system_message`. A hook message with only other numbers shows once. The answer of `/model` and `/effort` is a card (`settingNote`, `ui/switchCard.ts`) in place of the command. It moves only when it is less than 10 s old and motion is not reduced: the card starts as a "You" box with a command that the card makes from the value, then particles form the symbol. One rAF loop does all of it, ends after 5 s and stops when the node leaves the DOM. An empty output (`/clear`) stays hidden.
- These items have `local`. `lastTurn` skips them, so the facts and the live line do not change.

## Motion
- A row that comes after the rows on the screen fades in (`setItems`). A first draw, an older page and a read with more than 12 new rows have no fade.
- A message that is new in the queue rises in (`setQueue`).
- Both use `animate` one time. A Chat that shows again does not play them again.
- The "new messages" pill and the card of a question rise in each time they show (`chat-rise` in `style.css`).
- The loading state waits 200 ms, then it fades in. A fast read shows none.
- On macOS, the "/" menu fades in, as the other menus do.
- With reduced motion, `noSweep` stops the `animate` calls. The `prefers-reduced-motion` rule for `*` in `style.css` stops the CSS motion.

## Security
- Transcript text is untrusted. Use `textContent` only, never `innerHTML`, and never put content in `href`.
- A web link is a `span` with `role="link"` that calls `open_external_url`. It takes only `http` and `https`.
- Do not log transcript text or messages. They are private. A message is an argument of the `herdr` process for a moment, so other programs of the same user can see it.
- Rust accepts only a valid session id, and refuses a path outside the projects folder.
- `chat_image_file` refuses a path outside the folder of the agent.
- `chat_reveal_file` takes any local path, because the user can mention any file. It refuses a UNC or device path before it touches the file system, because an access can send credentials.
- The page chooses no name and no folder for a pasted image. Rust reads the type from the bytes, and refuses a folder that is a link.
- Rust reads the size of an image from its header before the page decodes it. It accepts PNG, JPEG, GIF and WebP.
- An item that fails to draw shows a short note. The rest of the chat still shows.
- The transcript is untrusted: do not index a `Value` by key to change it (a wrong shape panics, and a release build aborts), and do not let a small text build many nodes.

## Limits
- A message has at most 15,000 characters, with its quote. The box has no menu for `@`.
- A user who types in the same pane from another herdr client during a send can mix the two texts.
- Memory: at most 600 lines for each Chat. A Chat that follows the end then keeps the newest 400. A Chat that leaves the screen keeps the newest 200. The buttons load older messages and go back to the newest.
- Memory: a thumbnail stays drawn during a scroll. A hidden Chat frees its thumbnails.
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
- Tests: `tests/unit/chat/`, `tests/unit/paneChrome/paneBoxes.test.ts`, Rust tests in `src-tauri/src/transcript.rs` and `agent_suspend.rs`.
- No unit test covers the menu item and the shortcut.
- `invokeSafe` hides the error code. Image loads use `invoke`, because the view reads `code`.

## Model and effort
- The label shows `message.model` and `effort` of the last reply. The answers of `/model` and `/effort` in the transcript change it before the next reply. Before the first reply, it uses the status line data (`usagePayload`), if there is any. Else it shows "Model" with no name, and the menu still opens.
- A `/clear` from Chat keeps the model and the effort in the label, because Claude keeps them. Each other change of the session forgets them.
- A tap script without the line `herdr-usage-tap v3` writes no session file. Then the status line data names no model. See [[usage-statusline]].
- `slim` in `transcript.rs` keeps only the listed fields. Add a field there when the page starts to read it, and test with the real `transcript_read`.
- After a change of the model, the effort is not known until the next reply. Then the label has no bars.
- A choice runs the op `set_claude` of `herdr_cli`. It types `/model <id>` or `/effort <level>` in an empty prompt of a Claude that does no turn. It waits up to 6 seconds for the answer below that command.
- Claude can ask "Switch model?", because the next reply reads the whole chat again. `set_claude` presses Enter only if "Yes" is selected. During this, Chat shows no permission card (`changing`), and no message goes out.
- Claude Code 2.1.358 saves both as the default for new sessions: `model`, and `modelSettings.<id>.effortLevel` for each model. `max` holds for the session only.
- `Haiku 4.5` takes `/effort`, but does not use it. Its replies have no `effort`. All other models of the list have the five levels.
- The list is `CLAUDE_MODELS` in `src/claudeModels.ts`. Add new models there, the newest of a family first. The other functions of that file have no user now.
