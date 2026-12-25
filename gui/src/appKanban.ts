// The kanban board of the focused workspace (it does not write the board). UI state lives here, in memory only.

import { errorMessage } from "./appApi";
import { closeDiff } from "./appSourceControl";
import { diffViewEl, fileViewerEl, kanbanBadgeEl, kanbanBtn, kanbanViewEl, keyboardCapture, tabListEl } from "./appDom";
import { hideFileViewer } from "./appFiles";
import { appState } from "./appState";
import type { RawSnapshot } from "./appTypes";
import { planCard, runCard, showCard } from "./kanbanPlan";
import { kanbanRead, type KanbanRead } from "./kanban/kanbanApi";
import { parseBoard, placeCards, type Card } from "./kanban/parse";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { subscribeSnapshot } from "./snapshotBus";
import { closeFindBar } from "./ui/findBar";
import { renderKanban, type KanbanViewModel } from "./ui/kanbanView";

const POLL_MS = 2000;

type Loaded = { kind: "loading" } | { kind: "ok"; data: KanbanRead } | { kind: "missing" } | { kind: "error"; message: string };

let root: string | null = null;
let workspaceId: string | null = null;
let tabId: string | null = null;
let loaded: Loaded = { kind: "loading" };
let renderedKey = "";
let reading = false; // a read is in flight: the poll waits

function blockedTabs(): Set<string> {
  return new Set((appState.snapshot?.agents ?? []).filter((a) => a.agent_status === "blocked").map((a) => a.tab_id));
}

function viewModel(): KanbanViewModel {
  if (root === null) return { kind: "noWorkspace" };
  const project = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  if (loaded.kind === "loading") return { kind: "loading" };
  if (loaded.kind === "error") return { kind: "error", message: loaded.message };
  if (loaded.kind === "missing") return { kind: "noBoard", project };
  const board = parseBoard(loaded.data.md);
  return {
    kind: "board",
    project,
    checked: board.checked,
    error: board.error,
    columns: placeCards(board, loaded.data.plans, blockedTabs()),
  };
}

/** Updates the badge, and the board while it shows. It rebuilds nothing when the model did not change. */
function render(): void {
  const model = viewModel();
  const blocked = model.kind === "board" ? model.columns.blocked.length : 0;
  kanbanBadgeEl.textContent = String(blocked);
  kanbanBadgeEl.hidden = blocked === 0;
  kanbanBtn.setAttribute("aria-label", blocked === 0 ? "Kanban board" : `Kanban board, ${blocked} blocked`);
  if (kanbanViewEl.hidden) return;
  const key = JSON.stringify(model);
  if (key === renderedKey) return;
  renderedKey = key;
  const [at, workspace] = [root, workspaceId];
  const inTab = (action: typeof planCard) => (card: Card) => {
    if (at === null || workspace === null) return;
    closeKanban(); // the card's tab can be the tab under the board: then no tab switch closes it
    void action(card, at, workspace);
  };
  renderKanban(kanbanViewEl, model, { onPlan: inTab(planCard), onRun: inTab(runCard), onShow: inTab(showCard) });
}

async function refresh(): Promise<void> {
  const at = root;
  if (at === null || reading) return;
  reading = true;
  let next: Loaded;
  try {
    next = { kind: "ok", data: await kanbanRead(at) };
  } catch (err) {
    next = (err as { code?: string })?.code === "not_found" ? { kind: "missing" } : { kind: "error", message: errorMessage(err) };
  }
  reading = false;
  if (at !== root) return void refresh(); // the workspace changed during the read
  loaded = next;
  render();
}

function openKanban(): void {
  closeDiff(false);
  hideFileViewer();
  closeFindBar(); // the find bar sits under the board (z-index)
  kanbanViewEl.hidden = false;
  kanbanBtn.setAttribute("aria-pressed", "true");
  renderedKey = "";
  render();
  kanbanViewEl.focus();
  void refresh();
}

export function closeKanban(): void {
  if (kanbanViewEl.hidden) return;
  const hadFocus = kanbanViewEl.contains(document.activeElement); // read first: hiding blurs to body
  kanbanViewEl.hidden = true;
  kanbanViewEl.textContent = "";
  kanbanBtn.setAttribute("aria-pressed", "false");
  if (hadFocus || document.activeElement === kanbanBtn) focusKeyboardCapture();
}

export function toggleKanban(): void {
  if (!kanbanViewEl.hidden) return closeKanban();
  if (document.querySelector(".modal-backdrop, .wizard-backdrop")) return; // the board would take the focus from the dialog
  openKanban();
}

function onSnapshot(snapshot: RawSnapshot): void {
  const focused = snapshot.workspaces.find((w) => w.focused);
  const nextId = focused?.workspace_id ?? null;
  const nextRoot = focused?.new_workspace_cwd ?? null;
  // A tab switch inside the workspace is a move to the terminal. A workspace switch keeps the board and swaps it.
  if (nextId === workspaceId && snapshot.focused_tab_id !== tabId) closeKanban();
  workspaceId = nextId;
  tabId = snapshot.focused_tab_id;
  if (nextRoot !== root) {
    root = nextRoot;
    loaded = { kind: "loading" };
    void refresh();
  }
  render(); // an agent status change moves cards
}

export function initKanban(): void {
  kanbanBtn.addEventListener("click", toggleKanban);
  kanbanViewEl.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    closeKanban();
    focusKeyboardCapture();
  });
  // Popovers, menus and modals give the terminal focus when they close. Keys must not reach a terminal under the board.
  keyboardCapture.addEventListener("focus", () => {
    if (!kanbanViewEl.hidden) kanbanViewEl.focus();
  });
  tabListEl.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button === 0) closeKanban();
    },
    true,
  );
  // The file viewer and the diff share #terminal-wrap: when one of them shows, the board closes.
  const others = new MutationObserver(() => {
    if (!fileViewerEl.hidden || !diffViewEl.hidden) closeKanban();
  });
  for (const el of [fileViewerEl, diffViewEl]) others.observe(el, { attributes: true, attributeFilter: ["hidden"] });
  // ponytail: a full read each tick (plan files change without kanban.md); stat first if it shows in a profile.
  window.setInterval(() => {
    if (!document.hidden) void refresh();
  }, POLL_MS);
  subscribeSnapshot(onSnapshot);
}
