# Collapsing sidebar

Design, approved by the user on 2026-12-29: https://claude.ai/artifact/NwNGiukMfUbpsY1oLz1Puy
Start after the Chat view change is reviewed and committed. Both change `src/style.css` and `src/appSidebarResize.ts`.

## Behaviour
- The sidebar has two forms: open and a 56 px strip. It never hides completely.
- The toggle button is in the sidebar header, in both forms. The tab strip has no sidebar button.
- Each workspace has a 32 px icon in its color, with a unique code of two characters. Both forms show it, as in the design. It replaces the color bar and the status dot of the row.
- A mark on the corner of the icon shows blocked, working or done. Each status has its own shape and color, from the theme.
- Hover or keyboard focus on a row shows a label with the name, the status and the branch. An idle workspace shows no status.
- The strip also has the New Workspace button. It does not show the file tree or Source Control. Source Control opens the sidebar, as today.

| Window width | Closed | The toggle opens |
|---|---|---|
| 840 px and up | strip | the full sidebar, and saves that |
| under 840 px | strip | the drawer over the editor, saves nothing |

## Decisions
- `settings.sidebarVisible: false` now means the strip. There is no new setting and no migration.
- This replaces the 52 px rail, `data-initial` and the hidden form under 600 px. Without a tab strip button, a hidden sidebar has no way back for the mouse.
- The column width does not animate, unlike the design. Each frame of an animation would change the terminal size.
- The label is one element in `#overlay-root`, because `#sidebar` clips its content. It uses `textContent`.

## Codes
`workspaceCodes(labels)` in `src/workspace/codes.ts` is pure and gives one code for each label, in order.
1. Two or more words: the first character of the first two words. One word: its first two characters.
2. If the code is taken, keep the first character and try each later character of the label, then the digits 2 to 9.
3. Characters are code points, in upper case. A label without a letter or digit uses its first character. An empty label gives `?`.
The order of the sidebar decides who keeps a code, so a drag can change a code.

## Steps
1. `src/workspace/codes.ts` with tests: words, one word, clashes, emoji, empty, more than 9 equal labels.
2. Strip form: `src/ui/sidebar.ts`, `src/appSidebarPanel.ts`, `src/appSidebarResize.ts`, `index.html`, `src/appDom.ts`, `src/style.css`. Move the button. Remove the rail rules. Update the existing tests.
3. Hover label with tests: mouse, focus, scroll, rebuild of the rows, Esc, and no label when the sidebar is open.
4. Look in a browser with made-up data at 480, 600, 840 and 1500 px, dark and light.
5. Wiki: `areas/workspace-ui.md`, `CHANGELOG.md`.
6. Full checks, a review, then a commit of its own.

## Verify
`cargo fmt --check`, `cargo clippy --workspace -- -D warnings`, `cargo test --workspace`, `npx tsc --noEmit` and `npx vitest run` pass.
Manual, in the real app: toggle the sidebar several times. The terminal must change size once for each toggle, and typing must go to the terminal after it.
