# Command menu for "/" in Chat

The user approved this design on 2026-12-29. Picture: `.local/design/slash-menu.png`. This text wins over the picture.

## Goal

The user types `/` in the message box and picks a command or a skill. A command that opens its own screen does not leave the user in a Chat that shows nothing.

## Menu

- It opens when the message box starts with `/`, the caret is in that first word, and the text has no space or new line yet. It closes in all other cases.
- It has the width of the message box and sits above it. It shows 8 rows or fewer, then it scrolls. In a low pane it gets smaller and does not leave the pane.
- Groups: "Recent" (3 or fewer, only for `/` alone), "Commands", "Skills". A row has the name, a short description with an ellipsis, and a tag: "Menu" or "Opens Terminal".
- The filter ignores case. A name that starts with the text comes first, then a name with the text inside. The matched letters are blue. No match: "No command found".
- Arrow keys move, and the ends join. Tab fills in the name and a space. Enter runs the marked row. Esc closes the menu until the text changes, and does not stop Claude. A click runs a row. The focus stays in the text box.
- With no match, Enter sends the text as today. During an IME input, the keys do nothing here.
- An exact full name that the user typed runs with Enter, also if the menu is closed.
- Screen readers: the text box is a combobox, the menu a listbox, and `aria-activedescendant` names the row.

## List

- Built-in commands: a fixed list in `src/chat/commands.ts`, with our own short descriptions.
  - Opens Terminal: `/resume`, `/config`, `/status`, `/permissions`, `/hooks`, `/mcp`, `/memory`, `/usage`, `/rewind`, `/plugin`, `/skills`, `/tasks`, `/theme`, `/export`, `/add-dir`, `/ide`, `/help`.
  - Menu: `/model`, `/effort`. They open the model menu of Chat.
  - Text: `/clear`, `/compact`, `/context`, `/doctor`, `/init`, `/review`, `/rename`.
- Skills and own commands: a new Rust command reads the user folder, the project folder of the pane, and the plugins that are on. It returns only the name and the description.
  - Skills: `skills/<name>/SKILL.md`. Commands: `commands/**/*.md`. Folders: `~/.claude` and `<cwd>/.claude`. Links are normal here: `~/.claude/skills` is one.
  - Plugins: `~/.claude/plugins/installed_plugins.json` (version 2: `plugins` maps `name@market` to a list with `installPath`) and `enabledPlugins` in `~/.claude/settings.json`. The name is `/plugin:skill`.
  - Leave out a skill with `user-invocable: false`.
  - Limits: 1000 entries, 64 KiB for each file, the description cut at 200 characters. A broken file is left out. No new dependency for YAML: read only the plain keys of the front matter, also a folded description.
  - Read when the menu opens, not on a timer. Keep the last list for a pane, and show it until the new one is there.
- Names and descriptions are untrusted: `textContent` only. Do not log them, and do not log paths.
- "Recent" stays in the settings of Cowbell on this computer: names only, 3 or fewer.

## Run

- A command goes the same way as a message (`send_claude`), with all of its checks. It never goes to a busy Claude as a command that waits: while Claude works, the menu says "Wait until Claude finishes" for the "Opens Terminal" rows and for `/clear`. Other rows can go to the queue.
- The tags are only a hint. After each sent message that starts with `/`, Cowbell checks if the prompt of Claude is gone while no turn runs. Facts from a real Claude 2.1.358: herdr can say `idle`, `blocked` or `working` while such a screen is open, and `live_prompt_box` of `agent explain` does not match.
- If a screen is open, Chat switches the pane to Terminal with the focus. This is not a choice of the user (`terminals`). Chat comes back when the prompt box is there again, but not if the user picks Terminal in the header during that time.
- Do not poll for longer than needed: check only while such a command waits, once a second, and stop when the pane, the session or the app goes away. After 10 minutes, stop and stay in Terminal.
- After `/clear`, the session id changes while the status stays `idle`. Chat lists the sessions again right after the command and for 5 s, and shows the new session. The queue stops, as today.
- Cowbell does not list `/keybindings`, `/login` and `/logout`: they change files or the account.

## Tests

- Filter, order, keys, IME, Esc, exact name, no match, queue and busy rules.
- Rust: folders, links, broken files, limits, `user-invocable: false`, a plugin that is off, a folder that is missing.
- The Terminal switch and the way back, the user who picks Terminal, a lost pane, the time limit.
- `/clear` shows the new session.
- A look at 480, 840 and 1500 px and in a low pane, dark and light.

## Done when

- All checks pass, and the review has no open blocking finding.
- A real Claude in a throwaway session, through the real Rust commands: `/clear`, `/resume` and back, `/context`, `/model`, and one skill.
- No install, commit or push without the OK of the user.
