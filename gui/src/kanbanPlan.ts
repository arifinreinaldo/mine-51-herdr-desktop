// The Claude of a kanban card. A click on a Todo card focuses its tab. Without a tab, it starts Claude to write the
// plan (`plan_card` in `agent_suspend.rs`). A move to Doing makes Claude do the plan (`run_card`), in the planning
// session if it is open. A click on a Doing card shows its Claude, or resumes it. A click on a draft, Blocked or Done
// card never sends a prompt.

import { invoke } from "@tauri-apps/api/core";
import { api, errorMessage, showErrorNotice, showInfoNotice } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { appState } from "./appState";
import type { CliAgent } from "./agentSuspend";
import type { RawAgent } from "./appTypes";
import { COLUMNS, type Board, type Card, type PlanSummary } from "./kanban/parse";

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

type Mode = "plan" | "run" | "show" | "open" | "summary";
type CardOp =
  | { op: "plan_card" }
  | { op: "summarize_card" }
  | { op: "run_card"; reuse: boolean; session_id: string | null }
  | { op: "resume_claude"; session_id: string };

const run = (session_id: string | null): CardOp => ({ op: "run_card", reuse: false, session_id });
/** Opens the saved session. It sends no prompt. */
const resume = (session_id: string): CardOp => ({ op: "resume_claude", session_id });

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

/** Starts Claude with the saved session of the card. Without one, or when it is gone, it starts `fresh`. `null`: no new Claude. */
async function startSession(paneId: string, card: Card, saved: (id: string) => CardOp, fresh: CardOp | null): Promise<void> {
  if (card.session !== null) {
    try {
      return await startClaude(saved(card.session), paneId, card);
    } catch (err) {
      // These two mean that a program is in the pane. Another error: the session is gone (deleted, another computer).
      if (fresh === null || codeOf(err) === "agent_not_ready" || codeOf(err) === "agent_pane_busy") throw err;
      showInfoNotice("Could not resume the session of this card. Starting a new Claude from the plan file…");
    }
  }
  if (fresh !== null) await startClaude(fresh, paneId, card);
}

/** `herdr agent list`: the snapshot has no session ids. */
export async function listAgents(): Promise<CliAgent[]> {
  return (await invoke<{ agents: CliAgent[] }>("herdr_cli", { op: { op: "agent_list" } })).agents;
}

/**
 * The tab of a card and the Claude in it. The session of the plan file decides, also after a tab rename. The tab name is
 * the fallback, only in the workspace of the board. It skips a Claude that has the session of another card: two cards
 * can have the same name.
 */
export function findCard(
  card: Card,
  workspaceId: string,
  agents: readonly CliAgent[],
  plans: readonly PlanSummary[],
): { tabId?: string; claude?: Pick<RawAgent, "pane_id" | "agent_status"> } {
  const bySession = card.session === null ? undefined : agents.find((a) => a.agent_session?.value === card.session);
  if (bySession) return { tabId: bySession.tab_id, claude: bySession };
  // ponytail: two cards with one name and no session share a tab. A card id in the herdr tab would split them.
  const taken = new Set(plans.filter((p) => p.id !== card.id).map((p) => p.session));
  const label = tabLabel(card.title);
  for (const tab of appState.snapshot?.tabs ?? []) {
    if (tab.workspace_id !== workspaceId || tab.label !== label) continue;
    const claude = appState.snapshot?.agents.find((a) => a.tab_id === tab.tab_id && a.agent === "claude");
    const session = agents.find((a) => a.pane_id === claude?.pane_id)?.agent_session?.value;
    if (session !== undefined && taken.has(session)) continue;
    return { tabId: tab.tab_id, claude };
  }
  return {};
}

/** The ids of the cards whose Claude waits for the user. */
export function waitingCardIds(board: Board, plans: readonly PlanSummary[], workspaceId: string, agents: readonly CliAgent[]): Set<string> {
  const ids = new Set<string>();
  const panes = new Set((appState.snapshot?.agents ?? []).filter((a) => a.agent_status === "blocked").map((a) => a.pane_id));
  if (panes.size === 0) return ids;
  const sessions = new Map(plans.map((p) => [p.id, p.session]));
  for (const card of COLUMNS.flatMap((c) => board.columns[c])) {
    if (card.id === null) continue;
    const { claude } = findCard({ ...card, session: sessions.get(card.id) ?? null }, workspaceId, agents, plans);
    if (claude && panes.has(claude.pane_id)) ids.add(card.id);
  }
  return ids;
}

async function openCard(card: Card, root: string, workspaceId: string, plans: readonly PlanSummary[], mode: Mode): Promise<void> {
  if (!requireConnected()) return;
  if (card.id === null) return showErrorNotice("This card has no id, so it cannot have a plan");
  const key = `${workspaceId} ${card.id}`;
  if (starting.has(key)) return;
  starting.add(key);
  try {
    const label = tabLabel(card.title);
    const { tabId, claude } = findCard(card, workspaceId, await listAgents(), plans);
    if (tabId !== undefined) await api("tab.focus", { tab_id: tabId });
    if (tabId !== undefined && (mode === "plan" || (claude && mode !== "run"))) return;
    if (mode === "open" && card.session === null) {
      return showInfoNotice("The Claude of this card is closed and its plan file has no session to open again. Nothing was started.");
    }
    // A card can be in Doing with no plan file: the user edited the board, and a Claude can work on it in another tab.
    if ((mode === "run" || mode === "show") && card.progress === null) {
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
    const reopens = mode === "open" || (mode === "summary" && card.session !== null);
    const task = mode === "plan" ? "plan" : mode === "summary" ? "show the plan of" : "do";
    showInfoNotice(reopens ? `Opening the Claude of "${label}" again…` : `Starting Claude to ${task} "${label}"…`);
    if (mode === "open") await startSession(paneId, card, resume, null);
    else if (mode === "summary") await startSession(paneId, card, resume, { op: "summarize_card" });
    else if (mode === "plan") await startClaude({ op: "plan_card" }, paneId, card);
    else await startSession(paneId, card, run, run(null));
  } catch (err) {
    const failed = mode === "plan" ? "Planning did not start" : mode === "open" || mode === "summary" ? "The Claude of this card did not open" : "The plan did not start";
    showErrorNotice(
      codeOf(err) !== "agent_not_ready"
        ? `${failed}: ${errorMessage(err)}`
        : mode === "plan"
          ? "Claude waits for an answer in the tab and did not get the card. Answer it, close the tab, then click the card again."
          : mode === "open" || mode === "summary"
            ? "Claude is not ready in the tab. Answer it there."
            : "Claude is not ready in the tab and did not get the card. Answer it there, then tell it to continue the plan.",
    );
  } finally {
    starting.delete(key);
  }
}

type CardAction = (card: Card, root: string, workspaceId: string, plans: readonly PlanSummary[]) => Promise<void>;

/** Todo: focuses the tab of the card. Without one, it opens a tab and starts a Claude that writes the plan. It never resumes a session. */
export const planCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "plan");

/** Planned: shows the Claude, or opens its saved session. Without one, a new Claude shows the plan. It does not do the work. */
export const showPlan: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "summary");

/** Does the plan of a card. Claude sets `status: running` in the plan file, and that moves the card to Doing. */
export const runCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "run");

/** Shows the Claude that does the card, or resumes it when it is closed. It sends nothing to an open Claude. */
export const showCard: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "show");

/** Blocked and Done: shows the Claude, or opens its saved session. It never sends a prompt and never starts a new Claude. */
export const openCardClaude: CardAction = (card, root, workspaceId, plans) => openCard(card, root, workspaceId, plans, "open");
