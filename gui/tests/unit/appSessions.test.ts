// @vitest-environment jsdom
//
// The Sessions centre (`appSessions.ts`): memory read, resume and focus, close confirms, reopen, refresh, keyboard open.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuspendedAgent } from "../../src/agentSuspend";
import { overlayRoot, statusSessionsEl } from "../../src/appDom";
import { wireSessionsCentre } from "../../src/appSessions";
import type { RawAgent, RawSnapshot } from "../../src/appTypes";
import { publishSnapshot } from "../../src/snapshotBus";
import { closeActiveOverlay, isOverlayOpen, notifyOverlayClosed, openOverlay } from "../../src/ui/overlay";

const mocks = vi.hoisted(() => ({
  requestResume: vi.fn(),
  requestSuspend: vi.fn(),
  requestExitClaude: vi.fn(),
  forgetSuspended: vi.fn(),
  focusAgentSequence: vi.fn(),
  requestClosePane: vi.fn(),
  invokeSafe: vi.fn(),
  requireConnected: vi.fn(),
  labels: {} as Record<string, string>,
  appState: { snapshot: null as unknown, settings: { suspendedAgents: {} as Record<string, unknown> } },
}));

vi.mock("../../src/appAgentSuspend", () => ({
  requestResume: mocks.requestResume,
  requestSuspend: mocks.requestSuspend,
  requestExitClaude: mocks.requestExitClaude,
  forgetSuspended: mocks.forgetSuspended,
}));
vi.mock("../../src/appStatusBar", () => ({ focusAgentSequence: mocks.focusAgentSequence }));
vi.mock("../../src/paneClose", () => ({ requestClosePane: mocks.requestClosePane }));
vi.mock("../../src/appApi", () => ({ invokeSafe: mocks.invokeSafe }));
vi.mock("../../src/appConnectionGuard", () => ({ requireConnected: mocks.requireConnected }));
vi.mock("../../src/appState", () => ({
  appState: mocks.appState,
  seenDoneTabs: { effectiveStatus: (_tab: string, s: unknown) => s },
}));
vi.mock("../../src/appLookups", () => ({
  workspaceLabel: (id: string) => mocks.labels[id] ?? id,
  tabLabel: (id: string) => mocks.labels[id] ?? id,
}));
vi.mock("../../src/appDom", () => ({
  overlayRoot: document.createElement("div"),
  statusSessionsEl: document.createElement("div"),
  canvas: document.createElement("canvas"),
}));

const P = "w1:p1";
const Q = "w1:p2";
const ID = "53ed52ed-6ecb-4216-95c4-8d7899d52363";

const record: SuspendedAgent = { sessionId: ID, cwd: "C:\\proj", title: "Old task", suspendedAt: Date.now(), freedMB: 600, exited: true };

function claudeIn(pane_id: string): RawAgent {
  return {
    pane_id,
    workspace_id: "w1",
    tab_id: "w1:t1",
    agent_status: "idle",
    state_change_seq: 1,
    display_agent: "claude",
    agent: "claude",
    name: null,
    title: "Fix the build",
    terminal_title_stripped: null,
  };
}

function pane(id: string, workspace_id = "w1", tab_id = "w1:t1") {
  return { pane_id: id, workspace_id, tab_id, cwd: "C:\\proj", foreground_cwd: null, focused: false };
}

function snapshot(panes = [pane(P), pane(Q)], agents: RawAgent[] = [claudeIn(Q)]): RawSnapshot {
  return { panes, agents } as unknown as RawSnapshot;
}

function centre(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".sessions-popover");
}

function rowEl(paneId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.session-row[data-pane-id="${paneId}"]`);
}

function button(paneId: string, label: string): HTMLButtonElement | undefined {
  return Array.from(rowEl(paneId)?.querySelectorAll("button") ?? []).find((b) => b.textContent === label);
}

function meta(paneId: string): string {
  return rowEl(paneId)?.querySelector(".session-row__meta")?.textContent ?? "";
}

const flush = () => new Promise((r) => setTimeout(r, 0));

wireSessionsCentre();

beforeAll(() => {
  document.body.append(overlayRoot, statusSessionsEl);
});

beforeEach(() => {
  for (const fn of [mocks.requestResume, mocks.requestSuspend, mocks.focusAgentSequence, mocks.requestClosePane, mocks.requestExitClaude, mocks.forgetSuspended, mocks.invokeSafe, mocks.requireConnected]) {
    fn.mockReset();
  }
  mocks.requireConnected.mockReturnValue(true);
  mocks.invokeSafe.mockResolvedValue(641_728_512);
  mocks.requestResume.mockResolvedValue(true);
  mocks.appState.snapshot = snapshot();
  mocks.appState.settings.suspendedAgents = { [P]: record };
});

afterEach(() => {
  // Closing a confirm reopens the centre (counterintuitive 13).
  while (isOverlayOpen()) closeActiveOverlay();
});

describe("Sessions centre", () => {
  it("reads memory for live rows only, and an MB reply keeps the buttons", async () => {
    statusSessionsEl.click();
    const before = button(Q, "Suspend");
    expect(mocks.invokeSafe).toHaveBeenCalledTimes(1);
    expect(mocks.invokeSafe).toHaveBeenCalledWith("agent_private_bytes", { paneId: Q });
    await vi.waitFor(() => expect(meta(Q)).toContain("about 612 MB"));
    expect(button(Q, "Suspend")).toBe(before);
    expect(meta(P)).toContain("freed about 600 MB");
    expect(statusSessionsEl.classList.contains("is-open")).toBe(true);
  });

  it("focuses the pane after a successful resume", async () => {
    statusSessionsEl.click();
    button(P, "Resume")!.click();
    expect(centre()).toBeNull();
    await vi.waitFor(() =>
      expect(mocks.focusAgentSequence).toHaveBeenCalledWith(expect.objectContaining({ pane_id: P, workspace_id: "w1", tab_id: "w1:t1" })),
    );
  });

  it("does not focus after a failed resume", async () => {
    mocks.requestResume.mockResolvedValue(false);
    statusSessionsEl.click();
    button(P, "Resume")!.click();
    await flush();
    expect(mocks.requestResume).toHaveBeenCalledWith(P);
    expect(mocks.focusAgentSequence).not.toHaveBeenCalled();
  });

  it("focuses the pane's place at success, not at the click", async () => {
    let resolve: (ok: boolean) => void = () => {};
    mocks.requestResume.mockImplementation(() => new Promise<boolean>((r) => (resolve = r)));
    statusSessionsEl.click();
    button(P, "Resume")!.click();
    mocks.appState.snapshot = snapshot([pane(P, "w2", "w2:t1"), pane(Q)]);
    resolve(true);
    await vi.waitFor(() =>
      expect(mocks.focusAgentSequence).toHaveBeenCalledWith(expect.objectContaining({ pane_id: P, workspace_id: "w2", tab_id: "w2:t1" })),
    );
  });

  it("does not focus when the user moved focus while the resume ran", async () => {
    let resolve: (ok: boolean) => void = () => {};
    mocks.requestResume.mockImplementation(() => new Promise<boolean>((r) => (resolve = r)));
    mocks.appState.snapshot = { ...snapshot(), focused_pane_id: Q };
    statusSessionsEl.click();
    button(P, "Resume")!.click();
    mocks.appState.snapshot = { ...snapshot([pane(P), pane(Q), pane("w1:p3")]), focused_pane_id: "w1:p3" };
    resolve(true);
    await flush();
    await flush();
    expect(mocks.requestResume).toHaveBeenCalledWith(P);
    expect(mocks.focusAgentSequence).not.toHaveBeenCalled();
  });

  it("uses the shared flows for live rows", () => {
    statusSessionsEl.click();
    button(Q, "Suspend")!.click();
    expect(mocks.requestSuspend).toHaveBeenCalledWith(Q);
    button(Q, "Close")!.click();
    expect(mocks.requestClosePane).toHaveBeenCalledWith(Q);
    expect(document.querySelector(".confirm-popover")).toBeNull();
  });

  it("exits Claude and keeps the pane when the row is the workspace's last pane", () => {
    mocks.appState.snapshot = { ...snapshot([pane(Q)]), tabs: [{ tab_id: "w1:t1", workspace_id: "w1" }] };
    statusSessionsEl.click();
    button(Q, "Close")!.click();
    expect(mocks.requestExitClaude).toHaveBeenCalledWith(Q);
    expect(mocks.requestClosePane).not.toHaveBeenCalled();
  });

  it("keeps the close confirm for a working Claude on the last pane", () => {
    const busyAgent: RawAgent = { ...claudeIn(Q), agent_status: "working" };
    mocks.appState.snapshot = { ...snapshot([pane(Q)], [busyAgent]), tabs: [{ tab_id: "w1:t1", workspace_id: "w1" }] };
    statusSessionsEl.click();
    button(Q, "Close")!.click();
    expect(mocks.requestClosePane).toHaveBeenCalledWith(Q);
    expect(mocks.requestExitClaude).not.toHaveBeenCalled();
  });

  it("forgets a suspended last-pane row without closing the pane", () => {
    mocks.appState.snapshot = { ...snapshot([pane(P)], []), tabs: [{ tab_id: "w1:t1", workspace_id: "w1" }] };
    statusSessionsEl.click();
    button(P, "Close")!.click();
    document.querySelector<HTMLButtonElement>(".confirm-popover .btn--danger")!.click();
    expect(mocks.forgetSuspended).toHaveBeenCalledWith(P);
    expect(mocks.requestClosePane).not.toHaveBeenCalled();
  });

  it("names a row by the tab, or workspace - index for a default tab", () => {
    mocks.labels = { w1: "herdr", "w1:t1": "2" };
    statusSessionsEl.click();
    expect(rowEl(Q)?.querySelector(".session-row__title")?.textContent).toBe("herdr - 2");
    mocks.labels = {};
  });

  it("confirms before a suspended row closes, and the centre comes back", () => {
    statusSessionsEl.click();
    button(P, "Close")!.click();
    const confirm = document.querySelector(".confirm-popover");
    expect(confirm).not.toBeNull();
    expect(confirm?.textContent).toContain("w1:t1");
    expect(confirm?.textContent).toContain("Old task");
    expect(centre()).toBeNull();
    expect(mocks.requestClosePane).not.toHaveBeenCalled();
    document.querySelector<HTMLButtonElement>(".confirm-popover .btn--danger")!.click();
    expect(mocks.requestClosePane).toHaveBeenCalledTimes(1);
    expect(mocks.requestClosePane).toHaveBeenCalledWith(P);
    expect(centre()).not.toBeNull();
    expect(statusSessionsEl.classList.contains("is-open")).toBe(true);
  });

  it("keeps the pane on cancel, and the centre comes back", () => {
    statusSessionsEl.click();
    button(P, "Close")!.click();
    expect(document.querySelector(".confirm-popover")).not.toBeNull();
    document.querySelector<HTMLButtonElement>(".confirm-popover .btn")!.click();
    expect(mocks.requestClosePane).not.toHaveBeenCalled();
    expect(centre()).not.toBeNull();
  });

  it("skips a pane that left the snapshot", () => {
    statusSessionsEl.click();
    button(P, "Close")!.click();
    expect(document.querySelector(".confirm-popover")).not.toBeNull();
    mocks.appState.snapshot = snapshot([pane(Q)]);
    document.querySelector<HTMLButtonElement>(".confirm-popover .btn--danger")!.click();
    expect(mocks.requestClosePane).not.toHaveBeenCalled();
  });

  it("comes back after an overlay that replaced it closes", () => {
    statusSessionsEl.click();
    const other = () => notifyOverlayClosed(other);
    openOverlay(other);
    expect(centre()).toBeNull();
    other();
    expect(centre()).not.toBeNull();
  });

  it("does not bring back a closed centre from a stale reopen", async () => {
    statusSessionsEl.click();
    button(P, "Close")!.click();
    statusSessionsEl.click();
    expect(centre()).not.toBeNull();
    expect(document.querySelector(".confirm-popover")).toBeNull();
    statusSessionsEl.click();
    await flush();
    expect(centre()).toBeNull();
  });

  it("refreshes on a snapshot and toggles closed on a second click", async () => {
    statusSessionsEl.click();
    const next = snapshot([pane(P), pane(Q)], []);
    mocks.appState.snapshot = next;
    publishSnapshot(next);
    await vi.waitFor(() => expect(rowEl(Q)).toBeNull());
    expect(rowEl(P)).not.toBeNull();
    statusSessionsEl.click();
    expect(centre()).toBeNull();
  });

  it("focuses the pane's current place on a row click and closes the centre", () => {
    statusSessionsEl.click();
    // The pane moved after the open, with no snapshot publish: the click must read the place again.
    mocks.appState.snapshot = snapshot([pane(P), pane(Q, "w2", "w2:t1")]);
    rowEl(Q)!.querySelector<HTMLElement>(".session-row__title")!.click();
    expect(mocks.focusAgentSequence).toHaveBeenCalledTimes(1);
    expect(mocks.focusAgentSequence).toHaveBeenCalledWith(expect.objectContaining({ pane_id: Q, workspace_id: "w2", tab_id: "w2:t1" }));
    expect(centre()).toBeNull();
    expect(statusSessionsEl.classList.contains("is-open")).toBe(false);
  });

  it("focuses a suspended row's pane on a row click", () => {
    statusSessionsEl.click();
    rowEl(P)!.click();
    expect(mocks.focusAgentSequence).toHaveBeenCalledWith(expect.objectContaining({ pane_id: P, workspace_id: "w1", tab_id: "w1:t1" }));
    expect(centre()).toBeNull();
  });

  it("does nothing on a row click when the pane is gone", () => {
    statusSessionsEl.click();
    mocks.appState.snapshot = snapshot([pane(P)]);
    rowEl(Q)!.click();
    expect(mocks.focusAgentSequence).not.toHaveBeenCalled();
    expect(centre()).not.toBeNull();
  });

  it("does nothing on a row click while herdr is not connected", () => {
    mocks.requireConnected.mockReturnValue(false);
    statusSessionsEl.click();
    rowEl(Q)!.click();
    expect(mocks.requireConnected).toHaveBeenCalled();
    expect(mocks.focusAgentSequence).not.toHaveBeenCalled();
    expect(centre()).not.toBeNull();
  });

  it("does not focus or close on a button click inside the row", () => {
    statusSessionsEl.click();
    button(Q, "Suspend")!.click();
    expect(mocks.requestSuspend).toHaveBeenCalledWith(Q);
    expect(mocks.focusAgentSequence).not.toHaveBeenCalled();
    expect(centre()).not.toBeNull();
  });

  it("focuses the first row button on a keyboard open", () => {
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    statusSessionsEl.dispatchEvent(ev);
    expect(centre()).not.toBeNull();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button(P, "Resume"));
  });
});
