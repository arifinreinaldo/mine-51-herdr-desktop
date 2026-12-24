// The tab of a kanban card. A click on a Todo card starts Claude there to write the plan (`plan_card` in
// `agent_suspend.rs`). A move to Doing makes Claude do the plan (`run_card`), in the planning session if it is open.
// A click on a Doing card shows its Claude, or resumes it.

import { invoke } from "@tauri-apps/api/core";
import { api, errorMessage, showErrorNotice, showInfoNotice } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { appState } from "./appState";
import type { CliAgent } from "./agentSuspend";
import type { Card } from "./kanban/parse";

const SHELL_STARTUP_GRACE_MS = 800; // as in `wizard/stepProviders.ts`
const BUSY_RETRIES = 10; // a slow shell profile reads as a running program
const LABEL_CHARS = 40;

const starting = new Set<string>();
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

const codeOf = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;

function tabLabel(title: string): string {
  const chars = [...title.trim()];
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}…` : chars.join("");
}

type Mode = "plan" | "run" | "show";
type CardOp = { op: "plan_card" } | { op: "run_card"; reuse: boolean; session_id: string | null };

const send = (op: CardOp, paneId: string, card: Card) => invoke("herdr_cli", { op: { ...op, pane_id: paneId, card_id: card.id, title: card.title } });

async function startClaude(op: CardOp, paneId: string, card: Card): Promise<void> {
  await sleep(SHELL_STARTUP_GRACE_MS);
  for (let attempt = 0; ; attempt++) {
    try {
      await send(op, paneId, card);
      return;
    } catch (err) {
      if (codeOf(err) !== "agent_pane_busy" || attempt >= BUSY_RETRIES) throw err;
      await sleep(500);
    }
  }
}

/** Starts Claude on the plan: the session of the plan file, or a new one that continues from the ticked steps. */
async function startRun(paneId: string, card: Card): Promise<void> {
  const op = { op: "run_card", reuse: false } as const;
  if (card.session !== null) {
    try {
      return await startClaude({ ...op, session_id: card.session }, paneId, card);
    } catch (err) {
      // These two mean that a program is in the pane. Another error: the session is gone (deleted, another computer).
      if (codeOf(err) === "agent_not_ready" || codeOf(err) === "agent_pane_busy") throw err;
      showInfoNotice("Could not resume the session of this card. Starting a new Claude from the plan file…");
    }
  }
  await startClaude({ ...op, session_id: null }, paneId, card);
}

/** The Claude that has the session of the card. It finds the tab also after a rename. The snapshot has no session ids. */
async function agentOfSession(card: Card): Promise<CliAgent | undefined> {
  if (card.session === null) return undefined;
  const list = await invoke<{ agents: CliAgent[] }>("herdr_cli", { op: { op: "agent_list" } });
  return list.agents.find((a) => a.agent_session?.value === card.session);
}

async function openCard(card: Card, root: string, workspaceId: string, mode: Mode): Promise<void> {
  if (!requireConnected()) return;
  if (card.id === null) return showErrorNotice("This card has no id, so it cannot have a plan");
  const key = `${workspaceId} ${card.id}`;
  if (starting.has(key)) return;
  starting.add(key);
  try {
    const label = tabLabel(card.title);
    const bySession = await agentOfSession(card);
    const tabId = bySession?.tab_id ?? appState.snapshot?.tabs.find((t) => t.workspace_id === workspaceId && t.label === label)?.tab_id;
    const claude = bySession ?? appState.snapshot?.agents.find((a) => a.tab_id === tabId && a.agent === "claude");
    if (tabId !== undefined) await api("tab.focus", { tab_id: tabId });
    if (tabId !== undefined && (mode === "plan" || (mode === "show" && claude))) return;
    // A card can be in Doing with no plan file: the user edited the board, and a Claude can work on it in another tab.
    if (mode !== "plan" && card.progress === null) {
      return showErrorNotice("This card has no plan file, so Cowbell cannot find or start its Claude");
    }
    if (claude) {
      if (claude.agent_status !== "idle" && claude.agent_status !== "done") {
        return showInfoNotice("Claude is still busy in this tab, so the plan was not started. Move the card again when it is idle.");
      }
      await send({ op: "run_card", reuse: true, session_id: null }, claude.pane_id, card);
      return;
    }
    let paneId = appState.snapshot?.panes.find((p) => p.tab_id === tabId)?.pane_id;
    if (tabId === undefined) {
      const created = await api<{ root_pane?: { pane_id?: string } }>("tab.create", { workspace_id: workspaceId, cwd: root, label, focus: true });
      if (created === undefined) return; // `api` showed the error
      paneId = created.root_pane?.pane_id;
    }
    if (!paneId) return showErrorNotice("Could not find the pane of the card: Claude was not started");
    showInfoNotice(`Starting Claude to ${mode === "plan" ? "plan" : "do"} "${label}"…`);
    if (mode === "plan") await startClaude({ op: "plan_card" }, paneId, card);
    else await startRun(paneId, card);
  } catch (err) {
    showErrorNotice(
      codeOf(err) === "agent_not_ready"
        ? mode === "plan"
          ? "Claude waits for an answer in the tab and did not get the card. Answer it, close the tab, then click the card again."
          : "Claude is not ready in the tab and did not get the card. Answer it there, then tell it to continue the plan."
        : `${mode === "plan" ? "Planning" : "The plan"} did not start: ${errorMessage(err)}`,
    );
  } finally {
    starting.delete(key);
  }
}

type CardAction = (card: Card, root: string, workspaceId: string) => Promise<void>;

/** Opens the planning tab of a card. A tab that is already open for the card gets the focus: no second Claude. */
export const planCard: CardAction = (card, root, workspaceId) => openCard(card, root, workspaceId, "plan");

/** Does the plan of a card. Claude sets `status: running` in the plan file, and that moves the card to Doing. */
export const runCard: CardAction = (card, root, workspaceId) => openCard(card, root, workspaceId, "run");

/** Shows the Claude that does the card, or resumes it when it is closed. It sends nothing to an open Claude. */
export const showCard: CardAction = (card, root, workspaceId) => openCard(card, root, workspaceId, "show");
