# Chat: paste an image, and files as links

Status: requested by the user on 2026-12-29. Read `llm_wiki/areas/chat.md` first.

## Goal
The user pastes an image in the message box as in the terminal. A file shows as its name only, as in Teams. A click on the name shows the file in its folder.

## Rules
- Transcript text and file names are untrusted: `textContent` only, no `innerHTML`, no `href` from content. Nothing logs a path or a message.
- No new dependency. No change in `../src` (herdr core), the wire format or the CSP.
- A message to Claude keeps the present form of a mention: `@path` or `@"path with spaces"`.

## Part 1: paste an image
- A `paste` in the message box with an image and no text saves the image and adds it as a file chip. A paste with text stays a normal paste, but the names of the pasted image files do not count as text. Several images add several chips.
- The page takes the bytes from `clipboardData` and sends them as a raw body to a new Rust command, `chat_save_pasted_image`. The command accepts PNG, JPEG, GIF and WebP by their first bytes, up to 20 MB. It writes `pasted-<date>-<time>-<n>.<ext>` in a `chat-images` folder of the app cache, with access for the user only, and returns the path. The page does not choose a name or a folder.
- The command deletes files in this folder that are older than 30 days. It touches no other folder and follows no link.
- During the save, the note says "Adding the image" and Send waits. A failure shows a reason in the note and keeps the text.

## Part 2: file chips in the message box
- A dropped file and a pasted image show as a chip above the text: a file icon, the file name, and an X (`aria-label` "Remove <name>"). A pasted image also has a small thumbnail (40 px).
- `title` of the chip has the full path. A click on the name shows the file in its folder.
- A long name has an ellipsis in the middle or at the end, and keeps the extension in view. Many chips wrap, and scroll after three rows.
- At send, the text goes first and the mentions follow, with a space between them. A message with only chips is valid.
- The draft stays one string, so closed Chats, failed sends and the queue keep working. `setDraft` makes chips again from the mentions at the end of the string. A mention that the user types in the middle of the text stays text.
- The queue rows show `name` in place of `@path`.
- Backspace at the start of an empty box removes the last chip.

## Part 3: files in sent messages
- In a user message, each `@path` and `@"path"` with a `/` or `\\` shows as a link with the file name only. The `title` has the full path. The other text does not change. `@name` without a separator and an email address stay text.
- The mention of an image that has a thumbnail stays as a link too.
- A click calls a new Rust command, `chat_reveal_file(root, path)`. It resolves a relative path against the working folder of the Claude, and `~` against the home folder. It shows the file in Finder (`open -R`) or Explorer. It never opens or runs the file.
- The command refuses a UNC or device path on Windows before any access, because an access can send credentials. A missing file gives `not_found`, and the page says "Can't find <name>. It may have moved." in the existing notice.
- Use the existing code of `reveal_in_folder` for the platform call. Its own check for recordings stays.
- The links are buttons: Tab reaches them, and Enter works.

## Tests
- Rust: the image types, a wrong type, the size limit, the file name, the cleanup (an old file, a new file, a link), reveal path checks (relative, `~`, missing, UNC).
- Page: the mention parser (quotes, curly quotes, spaces, email, a mention at the end of a sentence with punctuation, Windows paths), draft to chips and back, a failed send keeps the chips, the queue row, a paste of text, of an image and of both, X and its focus.

## Done
fmt, clippy, `cargo test --workspace`, `npx tsc --noEmit` and `npx vitest run` pass. `llm_wiki/areas/chat.md` and `llm_wiki/CHANGELOG.md` agree with the code.
