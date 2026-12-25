// The Sessions centre (docs/session-centre-design.md): the status bar's
// `Sessions` button and its popover, listing every Claude pane in Cowbell.
// The actions reuse `requestSuspend` / `requestResume` (appAgentSuspend.ts)
// and `requestClosePane` (paneClose.ts). This module adds the focus after a
// resume, the memory read on open, and the confirm before a suspended pane closes.

import { sessionRows, sessionTabName, toMB, type SessionRow } from "./agentSuspend";
import { forgetSuspended, requestExitClaude, requestResume, requestSuspend } from "./appAgentSuspend";
import { invokeSafe } from "./appApi";
import { requireConnected } from "./appConnectionGuard";
import { canvas, overlayRoot, statusSessionsEl } from "./appDom";
import { tabLabel, workspaceLabel } from "./appLookups";
import { appState, seenDoneTabs } from "./appState";
import { focusAgentSequence } from "./appStatusBar";
import { requestClosePane } from "./paneClose";
import { IS_MAC } from "./shortcuts";
import { subscribeSnapshot } from "./snapshotBus";
import { openConfirmPopover } from "./ui/confirmPopover";
import { openSessionsPopover, type SessionsPopoverHandle } from "./ui/sessionsPopover";
import { paneCloseDecision } from "./workspace/paneClose";

/** MB per live pane, read once per open (`agent_private_bytes`). */
const liveMB = new Map<string, number | null>();
let handle: SessionsPopoverHandle | null = null;
/** Increments on each open: a memory reply or a reopen from an earlier open does nothing. */
let openGeneration = 0;

function currentRows(): SessionRow[] {
  const snap = appState.snapshot;
  // The status the status bar counts: a done in a tab the user has seen reads idle (appStatusBar.ts:34,47).
  const agents = (snap?.agents ?? []).map((a) => ({ ...a, agent_status: seenDoneTabs.effectiveStatus(a.tab_id, a.agent_status) }));
  return sessionRows(snap?.panes ?? [], agents, appState.settings.suspendedAgents, liveMB, (workspaceId, tabId) =>
    sessionTabName(workspaceLabel(workspaceId), tabLabel(tabId)),
  );
}

function paneExists(paneId: string): boolean {
  return appState.snapshot?.panes.some((p) => p.pane_id === paneId) ?? false;
}

async function resumeAndFocus(paneId: string): Promise<void> {
  const focusedAtClick = appState.snapshot?.focused_pane_id;
  if (!(await requestResume(paneId))) return;
  // The user moved focus during the resume: a jump now would send their typing into Claude.
  if (appState.snapshot?.focused_pane_id !== focusedAtClick) return;
  // Up to 60 s passed: read the pane's place now, not at the click.
  const pane = appState.snapshot?.panes.find((p) => p.pane_id === paneId);
  if (pane) await focusAgentSequence(pane);
}

function closeRow(row: SessionRow): void {
  // A missing pane would get `pane.close` and herdr's error (workspace/paneClose.ts:20-21): skip it.
  if (!paneExists(row.pane_id)) return;
  const snap = appState.snapshot;
  // Closing this pane would close the workspace: close only Claude and keep the tab.
  const keepPane =
    paneCloseDecision(row.pane_id, { panes: snap?.panes ?? [], tabs: snap?.tabs ?? [], agents: snap?.agents ?? [] }).kind === "closeTab";
  // A live row closes as it does today. No anchor: a row anchor would push a confirm below the window (confirmPopover.ts:56-59,174-176).
  if (row.status !== "suspended") {
    // A working or blocked Claude cannot take `/exit`: it keeps the close-workspace confirm.
    if (keepPane && (row.status === "idle" || row.status === "done")) void requestExitClaude(row.pane_id);
    else requestClosePane(row.pane_id);
    return;
  }
  // The record goes with the pane (reconcileSuspended), and with it the only way to resume.
  openConfirmPopover(overlayRoot, canvas, {
    titlePrefix: keepPane ? "Forget " : "Close ",
    titleName: row.title,
    titleSuffix: "?",
    detail: `${row.detail}. Cowbell forgets this suspended session. You cannot resume it from Cowbell after this.`,
    confirmLabel: keepPane ? "Forget session" : "Close pane",
    onConfirm: () => {
      if (!paneExists(row.pane_id)) return;
      if (!keepPane) {
        requestClosePane(row.pane_id);
        return;
      }
      forgetSuspended(row.pane_id);
      handle?.update(currentRows());
    },
  });
}

function openCentre(focusFirstRow = false): void {
  liveMB.clear();
  const generation = ++openGeneration;
  const rows = currentRows();
  statusSessionsEl.classList.add("is-open");
  handle = openSessionsPopover(overlayRoot, statusSessionsEl, rows, {
    onSuspend: (row) => void requestSuspend(row.pane_id),
    onResume: (row) => {
      // Close first: the dispose gives keyboard focus back to the terminal before the pane focus moves.
      handle?.close();
      void resumeAndFocus(row.pane_id);
    },
    onClosePane: closeRow,
    onFocusRow: (row) => {
      if (!requireConnected()) return;
      // The row can be older than the snapshot: read the pane's place now.
      const pane = appState.snapshot?.panes.find((p) => p.pane_id === row.pane_id);
      if (!pane) return;
      // Close first, as for Resume: the dispose gives keyboard focus back to the terminal.
      handle?.close();
      void focusAgentSequence(pane);
    },
    onClose: () => {
      handle = null;
      statusSessionsEl.classList.remove("is-open");
    },
    // A confirm, the auto-opened agent popover or any other overlay replaced the centre: bring it back, unless a newer open happened since.
    onSupersededReopen: () => {
      if (generation === openGeneration) openCentre();
    },
  });
  if (focusFirstRow) handle.focusFirst();
  // macOS measures nothing (platform_macos.rs): skip one `herdr pane process-info` run per row.
  if (IS_MAC) return;
  for (const row of rows) {
    if (row.status === "suspended") continue;
    void invokeSafe<number | null>("agent_private_bytes", { paneId: row.pane_id }).then((bytes) => {
      if (generation !== openGeneration || !handle) return;
      liveMB.set(row.pane_id, toMB(bytes));
      handle.update(currentRows());
    });
  }
}

export function toggleCentre(focusFirstRow: boolean): void {
  if (handle) handle.close();
  else openCentre(focusFirstRow);
}

export function wireSessionsCentre(): void {
  statusSessionsEl.addEventListener("click", () => toggleCentre(false));
  statusSessionsEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      // Also stops the Enter keypress from clicking the row button that now has focus.
      event.preventDefault();
      toggleCentre(true);
    }
  });
  subscribeSnapshot(() => {
    // After every snapshot handler and the rest of the appEvents listener: the suspend reconcile and seenDoneTabs are current.
    queueMicrotask(() => handle?.update(currentRows()));
  });
}
