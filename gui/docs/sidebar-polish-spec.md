# Sidebar polish: match the Chat look

The user approved this design on 2026-12-29. Three design reviewers agreed on the direction: a quiet channel list with soft rounded rows.
Picture: `.local/design/sidebar.png`. This text wins over the picture.

## Goal

The sidebar uses the same shapes and colours as Chat. Strong colour shows only the workspace badge and the status.

## Design

Use theme tokens only. Reuse the Chat colour mixes (`--chat-dim`, `--chat-blocked`). They exist only inside `.chat`, so lift them or repeat the mix.

| Part | Value |
|---|---|
| Row | 44px high, `margin: 0 8px 2px`, `padding: 4px 8px 4px 4px`, radius 8px, columns `16px 32px minmax(0, 1fr)`, gap 8px |
| Selected | `--foreground` 12% in `--sideBar-background`, with a 1px inset line at 18%. Name in `--foreground`, weight 600. No blue block |
| Hover | `--foreground` 5% in `--sideBar-background`, no line |
| Keyboard focus | 2px ring in `--foreground` |
| Name | 13px/18px, weight 400. Weight 600 when selected or blocked |
| Second line | 12px/16px, always one line. The branch ends in an ellipsis. The icon and the ahead/behind counts do not shrink |
| Attention | "blocked · 5m" and "done · 5m" replace the branch, as today. Colour: 50% status colour in `--foreground`, weight 500 |
| Status mark | 10px (8px today). The halo and the background of the done mark follow the fill of the row |
| Blocked | No left bar. The bold name, the larger mark and the coloured text show it |
| Claude mark | 11px, at the right end of the name line, `--descriptionForeground`. Hidden while the close button shows. Its label stays |
| Close button | 24px, radius 7px, right 8px, top 10px. It does not cover the name |
| Header | "Workspaces" in sentence case, 13px, weight 600, no letter spacing |
| Strip | The same fill as a 44px square around the badge |
| Motion | 100ms fade of the fill and the close button. Nothing with reduced motion |

## Do not change

Badge size, codes and workspace colours. Status shapes. The order from drag. The chevron and the file tree. Menus, rename and the close dialog. Keyboard paths and position shortcuts. The strip label, the drawer, source control and the footer action. No groups, and no row that moves by itself.

## Known traps

- `.ws-files` is inside `.ws`. Draw the fill on a 44px pseudo-element, so the fill does not go around an open file tree. Update the negative margins of `.ws-files`.
- `isolation` on `.ws` can trap the fixed rename field of the strip. Test the rename in the strip and in the drawer.
- A gap between rows can break the drop caret. Test the drag, or make the gap inside the row.
- The minimum height of `#sidebar-list` depends on the row height.
- In One Dark Pro the hover token and the selection token have the same colour. Do not use them for the fills.

## Done when

- All checks pass, with tests for the new markup.
- In a real browser with made-up data: normal, hover, selected, focused, blocked, done and working rows, an open file tree, a long name, a long branch, drag, rename, the strip and the drawer.
- In every built-in theme: text contrast is 4.5:1 or more, and selected, hover and focus look different. If selected is too weak, raise its mix. Do not add blue.
