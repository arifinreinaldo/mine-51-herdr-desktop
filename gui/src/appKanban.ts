// The kanban board of the focused workspace (it does not write `kanban.md`). UI state lives here, in memory only.

import { errorMessage, showErrorNotice } from "./appApi";
import type { CliAgent } from "./agentSuspend";
import { closeDiff } from "./appSourceControl";
import { diffViewEl, fileViewerEl, kanbanBadgeEl, kanbanBtn, kanbanViewEl, keyboardCapture, tabListEl } from "./appDom";
import { hideFileViewer } from "./appFiles";
import { appState } from "./appState";
import type { RawSnapshot } from "./appTypes";
import { listAgents, openCardClaude, planCard, showPlan, runCard, showCard, waitingCardIds } from "./kanbanPlan";
import { kanbanFinish, kanbanRead, type KanbanRead } from "./kanban/kanbanApi";
import { parseBoard, placeCards, type Card } from "./kanban/parse";
import { focusKeyboardCapture } from "./keyboard/focusCapture";
import { subscribeSnapshot } from "./snapshotBus";
import { closeFindBar } from "./ui/findBar";
import { isCardHeld, renderKanban, type KanbanViewModel } from "./ui/kanbanView";

const POLL_MS = 2000;

type Loaded = { kind: "loading" } | { kind: "ok"; data: KanbanRead } | { kind: "missing" } | { kind: "error"; message: string };

let root: string | null = null;
let workspaceId: string | null = null;
let tabId: string | null = null;
let loaded: Loaded = { kind: "loading" };
let renderedKey = "";
let reading = false; // a read is in flight: the poll waits

let agents: CliAgent[] = []; // `herdr agent list`: the snapshot has no session ids
let agentsKey = "";

/** Reads the session ids again when another agent starts to wait. Until then, and after a failed read, the tab name finds the card. */
async function refreshAgents(): Promise<void> {
  const waiting = (appState.snapshot?.agents ?? []).filter((a) => a.agent_status === "blocked");
  const key = waiting.map((a) => `${a.pane_id}:${a.state_change_seq}`).join(" ");
  if (loaded.kind !== "ok" || key === agentsKey) return;
  agentsKey = key;
  if (key === "") return;
  const list = await listAgents().catch((): CliAgent[] => []);
  if (key !== agentsKey) return; // a newer read runs
  agents = list;
  render();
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
    columns: placeCards(board, loaded.data.plans, workspaceId === null ? new Set() : waitingCardIds(board, loaded.data.plans, workspaceId, agents)),
  };
}

/** Updates the badge, and the board while it shows. It rebuilds nothing when the model did not change. */
function render(): void {
  void refreshAgents(); // it renders again when the ids arrive
  const model = viewModel();
  // A load keeps the badge: to hide it here replays its grow-in at each workspace switch.
  if (model.kind !== "loading") {
    const blocked = model.kind === "board" ? model.columns.blocked.length : 0;
    kanbanBadgeEl.textContent = String(blocked);
    kanbanBadgeEl.hidden = blocked === 0;
    kanbanBtn.setAttribute("aria-label", blocked === 0 ? "Kanban board" : `Kanban board, ${blocked} blocked`);
  }
  if (kanbanViewEl.hidden || isCardHeld(kanbanViewEl)) return; // the next poll draws it
  const key = JSON.stringify(model);
  if (key === renderedKey) return;
  renderedKey = key;
  const [at, workspace] = [root, workspaceId];
  const inTab = (action: typeof planCard) => (card: Card) => {
    if (at === null || workspace === null) return;
    closeKanban(); // the card's tab can be the tab under the board: then no tab switch closes it
    void action(card, at, workspace, loaded.kind === "ok" ? loaded.data.plans : []);
  };
  const onFinish = async (card: Card): Promise<void> => {
    if (at === null || card.id === null) return;
    kanbanViewEl.focus(); // a Finished card takes no focus
    await kanbanFinish(at, card.id).then(refresh, (err: unknown) => showErrorNotice(`The card did not move to Finished: ${errorMessage(err)}`));
  };
  renderKanban(kanbanViewEl, model, {
    onPlan: inTab(planCard),
    onSummary: inTab(showPlan),
    onRun: inTab(runCard),
    onShow: inTab(showCard),
    onOpen: inTab(openCardClaude),
    onFinish,
  });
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
