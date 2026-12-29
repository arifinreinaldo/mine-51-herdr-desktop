// @vitest-environment jsdom
//
// The suspend / resume flow (`appAgentSuspend.ts`): CLI calls, save order, key order, snapshot reconcile.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuspendedAgent } from "../../src/agentSuspend";
import { claimPane, renameTab, requestResume, requestSuspend, wireAgentSuspend } from "../../src/appAgentSuspend";
import { errorNoticesEl } from "../../src/appDom";
import type { RawAgent, RawSnapshot } from "../../src/appTypes";
import { publishSnapshot } from "../../src/snapshotBus";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  appState: { snapshot: null as unknown, settings: { suspendedAgents: {} as Record<string, unknown>, syncTabNameToClaude: true } },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => mocks.invoke(...args) }));
vi.mock("../../src/appDom", () => ({
  overlayRoot: document.createElement("div"),
  canvas: document.createElement("canvas"),
  errorNoticesEl: document.createElement("div"),
}));
vi.mock("../../src/appState", () => ({ appState: mocks.appState, persistSettings: vi.fn() }));
vi.mock("../../src/appTerminalInput", () => ({
  keyEvent: (code: unknown, modifiers: number) => ({ code, modifiers }),
}));
vi.mock("../../src/appConnectionGuard", () => ({ requireConnected: () => true }));
// A microtask, not a direct call: `requestSuspend` releases `busy` in its `finally`, so a direct call would reach `runSuspend` too early.
vi.mock("../../src/ui/confirmPopover", () => ({
  openConfirmPopover: (_root: unknown, _anchor: unknown, options: { onConfirm: () => void }) => {
    queueMicrotask(() => options.onConfirm());
    return () => {};
  },
}));

const P = "w1:p1";
const ID = "53ed52ed-6ecb-4216-95c4-8d7899d52363";

function rawAgent(status: RawAgent["agent_status"]): RawAgent {
  return {
    pane_id: P,
    workspace_id: "w1",
    tab_id: "w1:t1",
    agent_status: status,
    state_change_seq: 1,
    display_agent: "claude",
    agent: "claude",
    name: null,
    title: "Fix the build",
    terminal_title_stripped: null,
  };
}

function cliAgent() {
  return { pane_id: P, agent: "claude", agent_status: "idle", cwd: "C:\\proj", agent_session: { agent: "claude", kind: "id", value: ID } };
}

function snapshotWith(agents: RawAgent[]): RawSnapshot {
  return {
    panes: [{ pane_id: P, workspace_id: "w1", tab_id: "w1:t1", cwd: "C:\\proj", foreground_cwd: null }],
    agents,
    focused_pane_id: P,
  } as unknown as RawSnapshot;
}

function exitedRecord(): SuspendedAgent {
  return { sessionId: ID, cwd: "C:\\proj", title: "Fix the build", suspendedAt: Date.now(), freedMB: 600, exited: true };
}

const saved: Array<{ settings: { suspendedAgents: Record<string, SuspendedAgent> } }> = [];

function record(): SuspendedAgent | undefined {
  return mocks.appState.settings.suspendedAgents[P] as SuspendedAgent | undefined;
}

function noticeText(): string {
  return errorNoticesEl.textContent ?? "";
}

function callIndex(cmd: string): number {
  return mocks.invoke.mock.calls.findIndex((c) => c[0] === cmd);
}

function callsOf(cmd: string): unknown[][] {
  return mocks.invoke.mock.calls.filter((c) => c[0] === cmd);
}

function defaultInvoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  if (cmd === "herdr_cli" && (args?.op as { op: string }).op === "agent_list") return Promise.resolve({ agents: [cliAgent()] });
  if (cmd === "agent_private_bytes") return Promise.resolve(641_728_512);
  // Copy at call time: the settings object is mutated later.
  if (cmd === "settings_set") saved.push(JSON.parse(JSON.stringify(args)));
  return Promise.resolve(null);
}

/** Runs a suspend up to just after the Enter key. */
async function suspendThroughEnter(): Promise<void> {
  void requestSuspend(P);
  await vi.advanceTimersByTimeAsync(400);
}

wireAgentSuspend();

beforeEach(() => {
  vi.useFakeTimers();
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(defaultInvoke);
  saved.length = 0;
  mocks.appState.settings.suspendedAgents = {};
  mocks.appState.settings.syncTabNameToClaude = true;
  mocks.appState.snapshot = snapshotWith([rawAgent("idle")]);
  errorNoticesEl.textContent = "";
});

afterEach(() => {
  vi.useRealTimers();
});

describe("requestSuspend", () => {
  it("saves the record before the first key, then types /exit and Enter", async () => {
    await suspendThroughEnter();

    expect(callIndex("settings_set")).toBeGreaterThanOrEqual(0);
    expect(callIndex("settings_set")).toBeLessThan(callIndex("send_input"));
    const sends = callsOf("send_input");
    expect(sends).toHaveLength(2);
    expect((sends[1][1] as { events: unknown[] }).events).toEqual([{ code: "Enter", modifiers: 0 }]);
    expect(saved[0].settings.suspendedAgents[P]).toMatchObject({ sessionId: ID, exited: false });

    publishSnapshot(snapshotWith([]));
    expect(record()?.exited).toBe(true);
    expect(noticeText()).toContain("Suspended Fix the build. Freed about 612 MB.");
  });

  it("focuses the pane before the first key: herdr drops keys for a pane the client does not view", async () => {
    await suspendThroughEnter();

    const order = mocks.invoke.mock.calls
      .filter((c) => c[0] === "api" || c[0] === "send_input")
      .map((c) => (c[0] === "api" ? (c[1] as { method: string }).method : c[0]));
    expect(order).toEqual(["workspace.focus", "tab.focus", "pane.focus", "send_input", "send_input"]);
    expect(mocks.invoke).toHaveBeenCalledWith("api", { method: "workspace.focus", params: { workspace_id: "w1" } });
    expect(mocks.invoke).toHaveBeenCalledWith("api", { method: "tab.focus", params: { tab_id: "w1:t1" } });
    expect(mocks.invoke).toHaveBeenCalledWith("api", { method: "pane.focus", params: { pane_id: P } });
    publishSnapshot(snapshotWith([])); // Claude exits: clears the module's exit timer for the next test
  });

  it("sends no key and forgets the record when the pane left the snapshot", async () => {
    mocks.appState.snapshot = { ...snapshotWith([rawAgent("idle")]), panes: [] } as unknown as RawSnapshot;
    await suspendThroughEnter();

    expect(callsOf("settings_set")).toHaveLength(1);
    expect(callsOf("api")).toHaveLength(0);
    expect(callsOf("send_input")).toHaveLength(0);
    expect(record()).toBeUndefined();
  });

  it("forgets the record when send_input fails", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "send_input" ? Promise.reject({ code: "x", message: "boom" }) : defaultInvoke(cmd, args),
    );
    await suspendThroughEnter();

    expect(record()).toBeUndefined();
    expect(noticeText()).toContain("boom");
  });

  it("sends no key and keeps no record when the save fails", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "settings_set" ? Promise.reject({ code: "x", message: "disk full" }) : defaultInvoke(cmd, args),
    );
    await suspendThroughEnter();

    expect(callsOf("send_input")).toHaveLength(0);
    expect(record()).toBeUndefined();
    expect(noticeText()).toContain("could not be saved");
  });

  it("sends no key when Claude turned working while the confirm was open", async () => {
    let lists = 0;
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "herdr_cli") {
        lists += 1;
        return Promise.resolve({ agents: [{ ...cliAgent(), agent_status: lists === 1 ? "idle" : "working" }] });
      }
      return defaultInvoke(cmd, args);
    });
    await suspendThroughEnter();

    expect(callsOf("send_input")).toHaveLength(0);
    expect(record()).toBeUndefined();
  });

  it("does not send Enter when the agent turns blocked inside the 300 ms gap", async () => {
    void requestSuspend(P);
    await vi.advanceTimersByTimeAsync(100);
    expect(callsOf("send_input")).toHaveLength(1);
    mocks.appState.snapshot = snapshotWith([rawAgent("blocked")]);
    publishSnapshot(mocks.appState.snapshot as RawSnapshot);
    await vi.advanceTimersByTimeAsync(400);

    expect(callsOf("send_input")).toHaveLength(1);
    expect(record()).toBeUndefined();
    expect(noticeText()).toMatch(/Suspend stopped.*\/exit may still be typed/);
  });

  it("keeps the record when a snapshot has no panes at all", async () => {
    mocks.appState.settings.suspendedAgents = { [P]: exitedRecord() };
    publishSnapshot({ panes: [], agents: [], focused_pane_id: null } as unknown as RawSnapshot);

    expect(record()).toBeDefined();
  });

  it("stops when the agent list fails", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "herdr_cli" ? Promise.reject({ code: "herdr_cli_failed", message: "no herdr" }) : defaultInvoke(cmd, args),
    );
    await suspendThroughEnter();

    expect(callsOf("settings_set")).toHaveLength(0);
    expect(callsOf("send_input")).toHaveLength(0);
  });

  it("forgets the record when Claude turns working in the exit window", async () => {
    await suspendThroughEnter();
    publishSnapshot(snapshotWith([rawAgent("working")]));

    expect(record()).toBeUndefined();
    expect(noticeText()).toMatch(/got the text as a prompt/);
  });

  it("keeps a dormant record when Claude does not exit in 10 s", async () => {
    await suspendThroughEnter();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(noticeText()).toMatch(/did not exit in 10 s/);
    expect(record()?.exited).toBe(false);
  });
});

describe("requestResume", () => {
  function emptyListInvoke(resume: () => Promise<unknown>) {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      const op = (args?.op as { op: string } | undefined)?.op;
      if (cmd === "herdr_cli" && op === "agent_list") return Promise.resolve({ agents: [] });
      if (cmd === "herdr_cli" && op === "resume_claude") return resume();
      return defaultInvoke(cmd, args);
    });
  }

  it("resumes with an empty agent list", async () => {
    mocks.appState.snapshot = snapshotWith([]);
    mocks.appState.settings.suspendedAgents = { [P]: exitedRecord() };
    emptyListInvoke(() => Promise.resolve(null));

    expect(await requestResume(P)).toBe(true);

    expect(mocks.invoke).toHaveBeenCalledWith("herdr_cli", { op: { op: "resume_claude", pane_id: P, session_id: ID } });
    expect(record()).toBeUndefined();
  });

  it("keeps the record while a resume runs and after it fails", async () => {
    mocks.appState.snapshot = snapshotWith([]);
    mocks.appState.settings.suspendedAgents = { [P]: exitedRecord() };
    let fail!: (err: unknown) => void;
    emptyListInvoke(() => new Promise((_resolve, reject) => (fail = reject)));

    const first = requestResume(P);
    await vi.advanceTimersByTimeAsync(0);

    publishSnapshot(snapshotWith([rawAgent("idle")]));
    expect(record()).toBeDefined();
    expect(noticeText()).toContain("Resuming Fix the build…");

    expect(await requestResume(P)).toBe(false);
    expect(noticeText()).toContain("Still resuming Fix the build…");

    fail({ code: "agent_start_failed", message: "agent process exited before becoming interactive" });
    expect(await first).toBe(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(record()).toBeDefined();
    expect(Array.from(errorNoticesEl.children).some((el) => el.textContent === "Resuming Fix the build…")).toBe(false);
    expect(noticeText()).toContain("Resume failed: agent process exited before becoming interactive");
  });
});

describe("claimPane", () => {
  it("stops a suspend and a rename until the release", async () => {
    const release = claimPane(P)!;
    expect(claimPane(P)).toBeNull();
    await suspendThroughEnter();
    await renameTab("w1:t1", "x");
    expect([callsOf("send_input"), callsOf("herdr_cli")]).toEqual([[], []]);
    release();
    await renameTab("w1:t1", "x");
    expect(callsOf("herdr_cli")).toHaveLength(1);
  });

  it("gives no pane during a suspend and a rename", async () => {
    const rename = renameTab("w1:t1", "x");
    await vi.advanceTimersByTimeAsync(0);
    await rename;
    await suspendThroughEnter();
    expect(claimPane(P)).toBeNull(); // Claude did not exit yet
    publishSnapshot(snapshotWith([]));
    await vi.advanceTimersByTimeAsync(0);
    const release = claimPane(P);
    expect(release).not.toBeNull();
    release?.();
  });
});

describe("renameTab", () => {
  const T = "w1:t1";

  function renameCalls(): unknown[][] {
    return callsOf("herdr_cli").filter((c) => (c[1] as { op: { op: string } }).op.op === "rename_claude");
  }

  it("renames the tab first, then types /rename into its one idle Claude", async () => {
    await renameTab(T, "Fix the build");

    expect(mocks.invoke.mock.calls).toEqual([
      ["api", { method: "tab.rename", params: { tab_id: T, label: "Fix the build" } }],
      ["herdr_cli", { op: { op: "rename_claude", pane_id: P, name: "Fix the build" } }],
    ]);
  });

  it("only renames the tab when the sync setting is off", async () => {
    mocks.appState.settings.syncTabNameToClaude = false;
    mocks.appState.snapshot = snapshotWith([rawAgent("working")]);
    await renameTab(T, "Fix the build");

    expect(mocks.invoke.mock.calls).toEqual([["api", { method: "tab.rename", params: { tab_id: T, label: "Fix the build" } }]]);
    expect(noticeText()).toBe("");
  });

  it("types nothing when tab.rename fails", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "api" ? Promise.reject({ code: "tab_not_found", message: "tab w1:t1 not found" }) : defaultInvoke(cmd, args),
    );
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("tab w1:t1 not found");
  });

  it("shows the busy notice and types nothing for a working Claude", async () => {
    mocks.appState.snapshot = snapshotWith([rawAgent("working")]);
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("Claude is working: the tab name was not synced to the Claude app");
  });

  it("shows the count and types nothing for two Claudes in the tab", async () => {
    mocks.appState.snapshot = snapshotWith([rawAgent("idle"), { ...rawAgent("idle"), pane_id: "w1:p2" }]);
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("2 Claude sessions in this tab");
  });

  it("does nothing more for a tab without Claude", async () => {
    await renameTab("w1:t2", "x");

    expect(callsOf("api")).toHaveLength(1);
    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toBe("");
  });

  it("reads the status after tab.rename resolves", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "api") mocks.appState.snapshot = snapshotWith([rawAgent("working")]);
      return defaultInvoke(cmd, args);
    });
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
  });

  it("types once for two quick renames of the same tab", async () => {
    await Promise.all([renameTab(T, "a"), renameTab(T, "b")]);

    expect(renameCalls()).toHaveLength(1);
    expect(noticeText()).toContain("Claude is busy with another action: the tab name was not synced to the Claude app");
  });

  it("types nothing while a suspend waits for Claude to exit", async () => {
    await suspendThroughEnter();
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    publishSnapshot(snapshotWith([])); // Claude exits: clears the module's exit timer for the next test
  });

  it("names a failed sync", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "herdr_cli"
        ? Promise.reject({ code: "agent_not_ready", message: "agent w1:p1 is no longer the pane foreground process" })
        : defaultInvoke(cmd, args),
    );
    await renameTab(T, "x");

    expect(noticeText()).toContain("The tab name was not synced to the Claude app: agent w1:p1 is no longer the pane foreground process");
  });
});
