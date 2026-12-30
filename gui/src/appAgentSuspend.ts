// Suspend / Resume of one Claude pane, and the `/rename` a tab rename types into Claude: the flow around the pure layer in `agentSuspend.ts`.

import { invoke } from "@tauri-apps/api/core";
import { agentTaskTitle } from "./agentText";
import {
  reconcileSuspended,
  renameSyncPlan,
  resumeBlockReason,
  resumeFailureText,
  suspendBlockReason,
  suspendDetail,
  suspendedNotice,
  suspendEvents,
  suspendSnapshotReason,
  toMB,
  type CliAgent,
} from "./agentSuspend";
import { api, errorMessage, invokeOk, invokeSafe, showErrorNotice, showInfoNotice } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { canvas, errorNoticesEl, overlayRoot } from "./appDom";
import { appState, persistSettings } from "./appState";
import { focusAgentSequence } from "./appStatusBar";
import { keyEvent } from "./appTerminalInput";
import type { RawSnapshot } from "./appTypes";
import { saveSettings } from "./settings";
import { subscribeSnapshot } from "./snapshotBus";
import { openConfirmPopover } from "./ui/confirmPopover";

const SUBMIT_DELAY_MS = 300;
const EXIT_TIMEOUT_MS = 10_000;
const exitTimers = new Map<string, number>();
const busy = new Set<string>();
const resuming = new Set<string>();

/** Takes the pane for an action that sends keys to Claude, for example the stop of a Chat. Gives the release, or
 * `null` when another action has the pane: the keys of two actions must not mix. */
export function claimPane(paneId: string): (() => void) | null {
  if (busy.has(paneId) || exitTimers.has(paneId) || resuming.has(paneId)) return null;
  busy.add(paneId);
  return () => void busy.delete(paneId);
}

function agentInPane(paneId: string) {
  return appState.snapshot?.agents.find((a) => a.pane_id === paneId);
}

/** `undefined` means the CLI failed (`invokeSafe` already showed the error). `[]` is a valid answer. */
async function liveAgents(): Promise<CliAgent[] | undefined> {
  return (await invokeSafe<{ agents: CliAgent[] }>("herdr_cli", { op: { op: "agent_list" } }))?.agents;
}

export function forgetSuspended(paneId: string): void {
  window.clearTimeout(exitTimers.get(paneId));
  exitTimers.delete(paneId);
  const records = { ...appState.settings.suspendedAgents };
  delete records[paneId];
  appState.settings.suspendedAgents = records;
  persistSettings();
}

export async function requestSuspend(paneId: string): Promise<void> {
  if (!requireConnected() || busy.has(paneId)) return;
  if (exitTimers.has(paneId)) {
    showInfoNotice("Claude is already closing in this pane");
    return;
  }
  const quick = suspendSnapshotReason(agentInPane(paneId));
  if (quick) {
    showInfoNotice(quick);
    return;
  }
  busy.add(paneId);
  try {
    const [agents, bytes] = await Promise.all([liveAgents(), invokeSafe<number | null>("agent_private_bytes", { paneId })]);
    if (agents === undefined) return; // CLI failed; [] is a valid answer
    const reason = suspendBlockReason(agents.find((a) => a.pane_id === paneId));
    if (reason) {
      showInfoNotice(reason);
      return;
    }
    const title = agentTaskTitle(agentInPane(paneId)) ?? "Claude";
    const freedMB = toMB(bytes);
    openConfirmPopover(overlayRoot, canvas, {
      titlePrefix: "Suspend ",
      titleName: title,
      titleSuffix: "?",
      detail: suspendDetail(freedMB),
      confirmLabel: "Suspend",
      onConfirm: () => void runSuspend(paneId, title, freedMB),
    });
  } finally {
    busy.delete(paneId);
  }
}

async function runSuspend(paneId: string, title: string, freedMB: number | null): Promise<void> {
  if (busy.has(paneId) || exitTimers.has(paneId)) return;
  busy.add(paneId);
  try {
    // Re-check: Claude can start work while the confirm is open.
    const agents = await liveAgents();
    if (agents === undefined) return; // CLI failed; [] is a valid answer
    const agent = agents.find((a) => a.pane_id === paneId);
    const reason = suspendSnapshotReason(agentInPane(paneId)) ?? suspendBlockReason(agent);
    const sessionId = agent?.agent_session?.value;
    const cwd = agent?.cwd;
    if (reason || !sessionId || !cwd) {
      showInfoNotice(reason ?? "Claude has no session id yet");
      return;
    }
    // Same tick, no await in between: herdr clears the session id when Claude exits (herdr src/terminal/state.rs:551-560).
    exitTimers.set(paneId, window.setTimeout(() => onExitTimeout(paneId), EXIT_TIMEOUT_MS));
    appState.settings.suspendedAgents = {
      ...appState.settings.suspendedAgents,
      [paneId]: { sessionId, cwd, title, suspendedAt: Date.now(), freedMB, exited: false },
    };
    try {
      await saveSettings(appState.settings);
    } catch (err) {
      showErrorNotice(`Not suspended: the session id could not be saved (${errorMessage(err)})`);
      forgetSuspended(paneId);
      return;
    }
    // herdr drops key presses for a pane the client does not view (herdr src/server/headless.rs:2394-2424): show it first.
    const pane = appState.snapshot?.panes.find((p) => p.pane_id === paneId);
    if (!pane) {
      forgetSuspended(paneId);
      return;
    }
    await focusAgentSequence(pane);
    // onSnapshot forgets the pane when Claude turns working: send nothing more then.
    if (!exitTimers.has(paneId)) return;
    if (!safeToType(paneId) || !(await invokeOk("send_input", { paneId, events: suspendEvents(keyEvent) }))) {
      forgetSuspended(paneId);
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, SUBMIT_DELAY_MS));
    if (!exitTimers.has(paneId)) return;
    if (!safeToType(paneId)) {
      forgetSuspended(paneId);
      // The first batch already typed `/exit`: the user must know it may still sit in the prompt.
      showInfoNotice("Suspend stopped: Claude is no longer idle. Check the pane's prompt: /exit may still be typed there.");
      return;
    }
    if (!(await invokeOk("send_input", { paneId, events: [keyEvent("Enter", 0)] }))) forgetSuspended(paneId);
  } finally {
    busy.delete(paneId);
  }
}

/** Re-check right before each key batch: the gates ran before the save await and the 300 ms gap, and Claude may have turned working or blocked since. */
function safeToType(paneId: string): boolean {
  return exitTimers.has(paneId) && suspendSnapshotReason(agentInPane(paneId)) === null;
}

/** The record stays dormant; `reconcileSuspended` drops it after `DORMANT_MS`. */
function onExitTimeout(paneId: string): void {
  exitTimers.delete(paneId);
  if (appState.settings.suspendedAgents[paneId]?.exited !== false) return;
  showErrorNotice(
    "Claude did not exit in 10 s. A dialog in the pane may have taken the keys. Resume shows only if Claude exits within 1 minute.",
  );
}

/** `true` only when herdr started Claude with `--resume`: the Sessions centre then focuses the pane (`appSessions.ts`). */
export async function requestResume(paneId: string): Promise<boolean> {
  if (!requireConnected()) return false;
  if (resuming.has(paneId)) {
    showInfoNotice(`Still resuming ${appState.settings.suspendedAgents[paneId]?.title ?? "Claude"}…`);
    return false;
  }
  if (busy.has(paneId)) return false;
  busy.add(paneId);
  try {
    const agents = await liveAgents();
    if (agents === undefined) return false; // CLI failed; [] is a valid answer
    const record = appState.settings.suspendedAgents[paneId];
    const pane = appState.snapshot?.panes.find((p) => p.pane_id === paneId);
    const reason = resumeBlockReason(record, pane, paneId, agents);
    if (reason || !record) {
      showInfoNotice(reason ?? "No suspended Claude session for this pane");
      return false;
    }
    // Sticky until the CLI returns: `showInfoNotice` removes itself after 4 s (appApi.ts:8), and herdr waits up to 60 s.
    const pending = document.createElement("div");
    pending.className = "error-notice info-notice";
    pending.textContent = `Resuming ${record.title}…`;
    errorNoticesEl.appendChild(pending);
    // reconcileSuspended skips the pane until the CLI answers: a Claude that starts and exits again must not take the record with it.
    resuming.add(paneId);
    try {
      await invoke("herdr_cli", { op: { op: "resume_claude", pane_id: paneId, session_id: record.sessionId } });
      forgetSuspended(paneId);
      return true;
    } catch (err) {
      showErrorNotice(resumeFailureText(err));
      return false;
    } finally {
      resuming.delete(paneId);
      pending.remove();
    }
  } finally {
    busy.delete(paneId);
  }
}

/** Exit Claude and keep its pane: the Sessions centre's Close on the workspace's last pane, and the × of Chat. `onStart` runs when `/exit` goes to the pane, not when it is refused. */
export async function requestExitClaude(paneId: string, onStart?: () => void): Promise<void> {
  if (!requireConnected()) return;
  if (busy.has(paneId) || exitTimers.has(paneId) || resuming.has(paneId)) {
    showInfoNotice("Claude is busy with another action in this pane");
    return;
  }
  const reason = suspendSnapshotReason(agentInPane(paneId));
  if (reason) {
    showInfoNotice(`${reason}: Claude was not closed`);
    return;
  }
  busy.add(paneId);
  onStart?.();
  try {
    // The CLI, as in `renameTab`: the pane can be in a tab the GUI does not view.
    await invoke("herdr_cli", { op: { op: "exit_claude", pane_id: paneId } });
  } catch (err) {
    showErrorNotice(`Claude was not closed: ${errorMessage(err)}`);
  } finally {
    busy.delete(paneId);
  }
}

function onSnapshot(snapshot: RawSnapshot): void {
  // A starting server sends no panes: it must not drop every record.
  if (snapshot.panes.length === 0) return;
  // A draft after the cursor can turn `/exit` into a prompt (the Ctrl+E limit in `suspendEvents`): a turn starts, and nothing is suspended.
  for (const id of [...exitTimers.keys()]) {
    if (snapshot.agents.some((a) => a.pane_id === id && a.agent_status === "working")) {
      forgetSuspended(id);
      showErrorNotice("Not suspended: Claude got the text as a prompt and started a turn. Check the pane.");
    }
  }
  const result = reconcileSuspended(appState.settings.suspendedAgents, snapshot.panes, snapshot.agents, Date.now(), resuming);
  if (!result.changed) return;
  appState.settings.suspendedAgents = result.records;
  persistSettings();
  for (const id of result.exited) {
    if (exitTimers.has(id)) showInfoNotice(suspendedNotice(result.records[id]));
  }
  for (const [id, timer] of exitTimers) {
    if (result.records[id]?.exited !== false) {
      window.clearTimeout(timer);
      exitTimers.delete(id);
    }
  }
}

export function wireAgentSuspend(): void {
  subscribeSnapshot(onSnapshot);
}

/** The one commit path of an inline tab rename: the tab strip (double-click,
 * context menu) and F2 / `Tab ▸ Rename Tab…` (appMenuBar.ts). After
 * `tab.rename` it types `/rename <label>` into the tab's one idle Claude, so
 * the Claude app thread (Remote Control) gets the same name. Renames from the
 * herdr CLI, the TUI or another client never come here: the GUI gets no
 * `tab.renamed` event. */
export async function renameTab(tabId: string, label: string): Promise<void> {
  if (!requireConnected()) return;
  // `undefined`: `invokeSafe` already showed the error. A failed rename types nothing.
  if ((await api("tab.rename", { tab_id: tabId, label })) === undefined) return;
  // Opt-in: the draft clear before `/rename` is not verified live, and a failed clear sends the draft as a paid prompt.
  if (!appState.settings.syncTabNameToClaude) return;
  // Read after the await, right before typing: Claude may have started work, or a second Claude may have joined the tab.
  const plan = renameSyncPlan(appState.snapshot?.agents ?? [], tabId);
  if (!plan) return;
  if ("notice" in plan) {
    showInfoNotice(plan.notice);
    return;
  }
  const { paneId } = plan;
  // A suspend, resume or earlier rename of this pane is in flight: its keys must not mix with these.
  if (busy.has(paneId) || exitTimers.has(paneId) || resuming.has(paneId)) {
    showInfoNotice("Claude is busy with another action: the tab name was not synced to the Claude app");
    return;
  }
  busy.add(paneId);
  try {
    // The CLI, not `send_input`: herdr drops `send_input` keys for a pane the GUI does not view (herdr src/server/headless.rs:2394-2424).
    await invoke("herdr_cli", { op: { op: "rename_claude", pane_id: paneId, name: label } });
  } catch (err) {
    showErrorNotice(`The tab name was not synced to the Claude app: ${errorMessage(err)}`);
  } finally {
    busy.delete(paneId);
  }
}
