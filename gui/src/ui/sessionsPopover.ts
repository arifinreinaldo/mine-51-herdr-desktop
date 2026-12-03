// The Sessions centre popover (`appSessions.ts`, docs/session-centre-design.md):
// one row per Claude pane, with Suspend or Resume, and Close. DOM only: the
// caller builds the rows (`sessionRows`, agentSuspend.ts) and owns the actions.

import type { SessionRow } from "../agentSuspend";
import { focusKeyboardCapture } from "../keyboard/focusCapture";
import { notifyOverlayClosed, openOverlay } from "./overlay";
import { createStatusDot, statusWord } from "./statusDot";

export interface SessionsPopoverCallbacks {
  onSuspend(row: SessionRow): void;
  onResume(row: SessionRow): void;
  onClosePane(row: SessionRow): void;
  /** A click on the row outside its buttons, or Enter or Space on the row itself. */
  onFocusRow(row: SessionRow): void;
  /** Fires from inside `dispose()`, however the popover closed. */
  onClose?(): void;
  /** Passed to `openOverlay`: runs once an overlay that replaced this popover closes (overlay.ts:15-23). */
  onSupersededReopen?(): void;
}

export interface SessionsPopoverHandle {
  close(): void;
  /** Rebuilds the rows when the pane ids, statuses or titles change. Otherwise it rewrites only the meta lines. */
  update(rows: readonly SessionRow[]): void;
  /** Focuses the first row button, or the popover itself when there is no row. */
  focusFirst(): void;
}

/** Line 2 of a row, e.g. "Fix the build · idle · about 512 MB". */
export function sessionMetaText(row: SessionRow): string {
  const word = row.status === "suspended" ? "suspended" : statusWord(row.status);
  const mb = row.mb ? `${row.status === "suspended" ? "freed about" : "about"} ${row.mb} MB` : null;
  return [row.detail, word, mb].filter(Boolean).join(" · ");
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.className = "btn";
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

function buildRowEl(row: SessionRow, callbacks: SessionsPopoverCallbacks): HTMLElement {
  const el = document.createElement("div");
  el.className = "session-row";
  el.dataset.paneId = row.pane_id;
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  // A button click bubbles here too: only a click outside the buttons focuses the pane.
  el.addEventListener("click", (event) => {
    if ((event.target as Element).closest("button")) return;
    callbacks.onFocusRow(row);
  });
  el.addEventListener("keydown", (event) => {
    if (event.target !== el || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    callbacks.onFocusRow(row);
  });
  const suspended = row.status === "suspended";
  // A suspended pane gets the hollow idle dot, named "suspended".
  const dot = createStatusDot(row.status === "suspended" ? "idle" : row.status);
  if (suspended) dot.setAttribute("aria-label", "suspended");
  const text = document.createElement("div");
  text.className = "session-row__text";
  const title = document.createElement("div");
  title.className = "session-row__title";
  title.textContent = row.title;
  const meta = document.createElement("div");
  meta.className = "session-row__meta";
  meta.textContent = sessionMetaText(row);
  text.append(title, meta);
  // The buttons and the row click keep this row object. A meta-only update can leave its `detail` and `mb` older; no callback reads them.
  const primary = suspended
    ? actionButton("Resume", () => callbacks.onResume(row))
    : actionButton("Suspend", () => callbacks.onSuspend(row));
  el.append(dot, text, primary, actionButton("Close", () => callbacks.onClosePane(row)));
  return el;
}

function renderRows(popover: HTMLElement, rows: readonly SessionRow[], callbacks: SessionsPopoverCallbacks): void {
  popover.textContent = "";
  const header = document.createElement("div");
  header.className = "sessions-popover__header";
  header.textContent = "CLAUDE SESSIONS";
  popover.appendChild(header);
  if (rows.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sessions-popover__empty";
    empty.textContent = "No Claude sessions in Cowbell.";
    popover.appendChild(empty);
    return;
  }
  for (const row of rows) popover.appendChild(buildRowEl(row, callbacks));
}

/** Opens the popover above `anchor` (the status bar's Sessions button). */
export function openSessionsPopover(
  overlayRoot: HTMLElement,
  anchor: HTMLElement,
  rows: readonly SessionRow[],
  callbacks: SessionsPopoverCallbacks,
): SessionsPopoverHandle {
  const popover = document.createElement("div");
  popover.className = "popover-layer sessions-popover";
  // Focus target when a rebuild removes the focused button, or when there is no row.
  popover.tabIndex = -1;
  const anchorRect = anchor.getBoundingClientRect();
  const rootRect = overlayRoot.getBoundingClientRect();
  popover.style.left = `${anchorRect.left - rootRect.left}px`;
  popover.style.bottom = `${rootRect.bottom - anchorRect.top + 4}px`;

  let disposed = false;
  let lastKey = "";
  function update(next: readonly SessionRow[]): void {
    if (disposed) return;
    // Ids, statuses and titles decide the buttons. Anything else only rewrites
    // the meta lines: a rebuild under the pointer can drop a click.
    const key = JSON.stringify(next.map((row) => [row.pane_id, row.status, row.title]));
    if (key === lastKey) {
      const metas = popover.querySelectorAll<HTMLElement>(".session-row__meta");
      for (const [i, row] of next.entries()) metas[i].textContent = sessionMetaText(row);
      return;
    }
    lastKey = key;
    const hadFocus = popover.contains(document.activeElement);
    renderRows(popover, next, callbacks);
    if (hadFocus) popover.focus();
  }
  update(rows);

  function focusFirst(): void {
    (popover.querySelector<HTMLElement>(".session-row button") ?? popover).focus();
  }

  // With focus on the terminal capture, the central router closes it on Esc (keyboard/routing.ts:142-150).
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const active = document.activeElement;
    if (!popover.contains(active) && !anchor.contains(active)) return;
    event.preventDefault();
    dispose();
  };
  document.addEventListener("keydown", onKeydown, true);
  // The anchor's own click toggles the popover: closing on its mousedown too would reopen it.
  const onOutsideClick = (event: MouseEvent) => {
    const target = event.target as Node;
    if (!popover.contains(target) && !anchor.contains(target)) dispose();
  };
  window.setTimeout(() => {
    if (!disposed) document.addEventListener("mousedown", onOutsideClick);
  }, 0);

  function dispose(): void {
    // A second dispose would move focus off a confirm that replaced this popover.
    if (disposed) return;
    disposed = true;
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("mousedown", onOutsideClick);
    popover.remove();
    notifyOverlayClosed(dispose);
    focusKeyboardCapture();
    callbacks.onClose?.();
  }
  // Before the append, as in `openConfirmPopover`: the overlay it closes moves focus.
  openOverlay(dispose, { onSupersededReopen: callbacks.onSupersededReopen });
  overlayRoot.appendChild(popover);
  return { close: dispose, update, focusFirst };
}
