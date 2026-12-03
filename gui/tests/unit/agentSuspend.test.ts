import { describe, expect, it } from "vitest";
import {
  type CliAgent,
  type SuspendedAgent,
  reconcileSuspended,
  renameSyncPlan,
  resumeBlockReason,
  resumeFailureText,
  sameCwd,
  sessionRows,
  sessionTabName,
  suspendBlockReason,
  suspendDetail,
  suspendEvents,
  suspendSnapshotReason,
  suspendedNotice,
  toMB,
  visibleSuspendedPaneIds,
} from "../../src/agentSuspend";
import type { RawAgent } from "../../src/appTypes";
import { MODIFIER_CONTROL } from "../../src/input/keymap";

const ID = "53ed52ed-6ecb-4216-95c4-8d7899d52363";
const NOW = 1_790_000_000_000;

function cliAgent(overrides: Partial<CliAgent> = {}): CliAgent {
  return {
    pane_id: "w1:p1",
    agent: "claude",
    agent_status: "idle",
    cwd: "C:\\proj",
    agent_session: { agent: "claude", kind: "id", value: ID },
    ...overrides,
  };
}

function record(overrides: Partial<SuspendedAgent> = {}): SuspendedAgent {
  return { sessionId: ID, cwd: "C:\\proj", title: "Fix the build", suspendedAt: NOW, freedMB: 600, exited: true, ...overrides };
}

const pane = (id: string) => ({ pane_id: id });

describe("suspendBlockReason", () => {
  it("allows idle and done", () => {
    expect(suspendBlockReason(cliAgent({ agent_status: "idle" }))).toBeNull();
    expect(suspendBlockReason(cliAgent({ agent_status: "done" }))).toBeNull();
  });

  it("names each block", () => {
    expect(suspendBlockReason(undefined)).toBe("Not a Claude Code pane");
    expect(suspendBlockReason(cliAgent({ agent: "codex" }))).toBe("Not a Claude Code pane");
    expect(suspendBlockReason(cliAgent({ agent_status: "working" }))).toBe("Claude is working");
    expect(suspendBlockReason(cliAgent({ agent_status: "blocked" }))).toBe("Claude is waiting for you");
    expect(suspendBlockReason(cliAgent({ agent_status: "unknown" }))).toBe("Claude is not idle");
    expect(suspendBlockReason(cliAgent({ agent_session: undefined }))).toBe("Claude has no session id yet");
    expect(suspendBlockReason(cliAgent({ agent_session: { agent: "claude", kind: "id", value: "-rf" } }))).toBe(
      "Claude has no session id yet",
    );
    expect(suspendBlockReason(cliAgent({ cwd: undefined }))).toBe("The pane folder is unknown");
  });
});

describe("suspendSnapshotReason", () => {
  it("rejects a pane without an agent name", () => {
    expect(suspendSnapshotReason({ agent: null, agent_status: "idle" })).toBe("Not a Claude Code pane");
  });
});

describe("suspendEvents", () => {
  it("clears the prompt and types /exit without Enter", () => {
    const events = suspendEvents((code, modifiers) => ({ code, modifiers }));
    expect(events).toHaveLength(66);
    expect(events[0]).toEqual({ code: { Char: "e" }, modifiers: MODIFIER_CONTROL });
    expect(events[1]).toEqual({ code: { Char: "u" }, modifiers: MODIFIER_CONTROL });
    expect(events[65]).toEqual({ TextCommit: "/exit" });
  });
});

describe("texts", () => {
  it("formats the confirm detail", () => {
    expect(suspendDetail(612)).toBe("Frees about 612 MB. Unsent text in the prompt is discarded.");
    expect(suspendDetail(null)).toBe("Frees its memory. Unsent text in the prompt is discarded.");
  });

  it("converts bytes to MB", () => {
    expect(toMB(641_728_512)).toBe(612);
    expect(toMB(null)).toBeNull();
  });

  it("formats the notice", () => {
    expect(suspendedNotice(record({ freedMB: 600 }))).toBe("Suspended Fix the build. Freed about 600 MB.");
    expect(suspendedNotice(record({ freedMB: null }))).toBe("Suspended Fix the build.");
  });
});

describe("reconcileSuspended", () => {
  it("flips an exit that happened", () => {
    const r = reconcileSuspended({ "w1:p1": record({ exited: false }) }, [pane("w1:p1")], [], NOW, new Set());
    expect(r.records["w1:p1"].exited).toBe(true);
    expect(r.exited).toEqual(["w1:p1"]);
    expect(r.changed).toBe(true);
  });

  it("keeps a record while Claude still runs in the pane", () => {
    const records = { "w1:p1": record({ exited: false }) };
    const r = reconcileSuspended(records, [pane("w1:p1")], [pane("w1:p1")], NOW, new Set());
    expect(r.changed).toBe(false);
    expect(r.records["w1:p1"]).toEqual(records["w1:p1"]);
  });

  it("drops resumed, malformed and gone records", () => {
    const records = {
      a: record(),
      b: record(),
      c: { sessionId: 7 } as unknown as SuspendedAgent,
      d: record(),
    };
    const r = reconcileSuspended(records, [pane("a"), pane("c"), pane("d")], [pane("a")], NOW, new Set());
    expect(Object.keys(r.records)).toEqual(["d"]);
    expect(r.changed).toBe(true);
  });

  it("drops a dormant record whose agent is still in the pane", () => {
    const r = reconcileSuspended(
      { "w1:p1": record({ exited: false, suspendedAt: NOW - 60_001 }) },
      [pane("w1:p1")],
      [pane("w1:p1")],
      NOW,
      new Set(),
    );
    expect(r.records).toEqual({});
  });

  it("drops, not flips, a late exit after the dormant window", () => {
    const r = reconcileSuspended(
      { "w1:p1": record({ exited: false, suspendedAt: NOW - 60_001 }) },
      [pane("w1:p1")],
      [],
      NOW,
      new Set(),
    );
    expect(r.records).toEqual({});
    expect(r.exited).toEqual([]);
  });

  it("drops a record with a non-number suspendedAt", () => {
    const bad = record({ suspendedAt: "x" as unknown as number });
    const r = reconcileSuspended({ "w1:p1": bad }, [pane("w1:p1")], [], NOW, new Set());
    expect(r.records).toEqual({});
  });

  it("leaves a record in keep unchanged", () => {
    const records = { "w1:p1": record() };
    const r = reconcileSuspended(records, [pane("w1:p1")], [pane("w1:p1")], NOW, new Set(["w1:p1"]));
    expect(r.records["w1:p1"]).toEqual(records["w1:p1"]);
    expect(r.changed).toBe(false);
  });
});

describe("visibleSuspendedPaneIds", () => {
  it("lists exited records without an agent", () => {
    const records = { a: record(), b: record({ exited: false }), c: record() };
    expect(visibleSuspendedPaneIds(records, [pane("c")])).toEqual(["a"]);
  });
});

describe("resumeBlockReason", () => {
  const shellPane = { cwd: "c:/proj/", foreground_cwd: null };

  it("allows a matching folder, with or without a trailing slash", () => {
    expect(resumeBlockReason(record(), shellPane, "w1:p1", [])).toBeNull();
  });

  it("names each block", () => {
    expect(resumeBlockReason(undefined, shellPane, "w1:p1", [])).toBe("No suspended Claude session for this pane");
    expect(resumeBlockReason(record(), undefined, "w1:p1", [])).toBe("The pane is gone");
    expect(resumeBlockReason(record(), shellPane, "w1:p1", [cliAgent()])).toBe("An agent already runs in this pane");
    expect(resumeBlockReason(record(), shellPane, "w1:p1", [cliAgent({ pane_id: "w2:p1" })])).toBe(
      "This Claude session already runs in another pane",
    );
    expect(resumeBlockReason(record(), { cwd: null, foreground_cwd: null }, "w1:p1", [])).toBe("The pane folder is unknown");
    expect(resumeBlockReason(record(), { cwd: "D:/other", foreground_cwd: null }, "w1:p1", [])).toBe(
      "Claude keeps this session in C:\\proj. Change to that folder in the pane, then resume.",
    );
  });
});

describe("sameCwd", () => {
  it("ignores slash form, trailing slash and case", () => {
    expect(sameCwd("C:\\Proj\\", "c:/proj")).toBe(true);
  });
});

describe("resumeFailureText", () => {
  it("maps the CLI error codes", () => {
    const busy = resumeFailureText({ code: "agent_pane_busy", message: "busy" });
    expect(busy).toMatch(/still runs/);
    expect(busy).not.toMatch(/text/);
    expect(resumeFailureText({ code: "timeout", message: "timed out waiting for agent startup" })).toMatch(/did not start in 60 s/);
    expect(resumeFailureText({ code: "x", message: "boom" })).toBe("Resume failed: boom");
  });

  it("adds the folder hint when Claude exits at the start", () => {
    const text = resumeFailureText({ code: "agent_start_failed", message: "agent process exited before becoming interactive" });
    expect(text).toMatch(/^Resume failed: agent process exited before becoming interactive\./);
    expect(text).toMatch(/wrong folder: cd to the folder Claude was suspended in, then resume/);
  });
});

describe("sessionRows", () => {
  function rawAgent(pane_id: string, agent: string): RawAgent {
    return {
      pane_id,
      workspace_id: "w1",
      tab_id: "w1:t1",
      agent_status: "idle",
      state_change_seq: 1,
      display_agent: agent,
      agent,
      name: null,
      title: "Fix the build",
      terminal_title_stripped: null,
    };
  }
  const pane = (id: string) => ({ pane_id: id, workspace_id: "w1", tab_id: "w1:t1" });
  const where = (w: string, t: string) => `${w}/${t}`;

  it("names a default tab workspace - index and keeps a renamed tab's name", () => {
    expect(sessionTabName("herdr", "2")).toBe("herdr - 2");
    expect(sessionTabName("herdr", "api")).toBe("api");
    expect(sessionTabName("herdr", "api 2")).toBe("api 2");
  });

  it("lists live Claude panes and suspended panes in pane order", () => {
    const rows = sessionRows(
      [pane("a"), pane("b"), pane("c"), pane("d")],
      [rawAgent("a", "claude"), rawAgent("b", "codex")],
      { c: record({ title: "Old" }) },
      new Map([["a", 512]]),
      where,
    );
    expect(rows.map((r) => r.pane_id)).toEqual(["a", "c"]);
    expect(rows[0]).toMatchObject({ title: "w1/w1:t1", detail: "Fix the build", status: "idle", mb: 512 });
    expect(rows[1]).toMatchObject({ title: "w1/w1:t1", detail: "Old", status: "suspended", mb: 600 });
  });

  it("shows a live row while Claude is still in the pane", () => {
    const dormant = sessionRows([pane("a")], [rawAgent("a", "claude")], { a: record({ exited: false }) }, new Map(), where);
    expect(dormant).toHaveLength(1);
    expect(dormant[0].status).toBe("idle");
    const back = sessionRows([pane("a")], [rawAgent("a", "claude")], { a: record() }, new Map(), where);
    expect(back).toHaveLength(1);
    expect(back[0].status).toBe("idle");
  });

  it("gives mb null for a malformed freedMB and for an unknown live MB", () => {
    const bad = record({ freedMB: "x" as unknown as number });
    expect(sessionRows([pane("c")], [], { c: bad }, new Map(), where)[0].mb).toBeNull();
    expect(sessionRows([pane("a")], [rawAgent("a", "claude")], {}, new Map(), where)[0].mb).toBeNull();
  });
});

describe("renameSyncPlan", () => {
  const live = (pane_id: string, tab_id: string, agent: string | null, agent_status: RawAgent["agent_status"] = "idle") => ({
    pane_id,
    tab_id,
    agent,
    agent_status,
  });
  const notSynced = "the tab name was not synced to the Claude app";

  it("types into the one idle or done Claude of the tab", () => {
    expect(renameSyncPlan([live("a", "t1", "claude")], "t1")).toEqual({ paneId: "a" });
    expect(renameSyncPlan([live("a", "t1", "claude", "done"), live("b", "t1", "codex")], "t1")).toEqual({ paneId: "a" });
  });

  it("returns null without a Claude in the tab", () => {
    expect(renameSyncPlan([], "t1")).toBeNull();
    expect(renameSyncPlan([live("a", "t2", "claude"), live("b", "t1", "codex"), live("c", "t1", null)], "t1")).toBeNull();
  });

  it("names a busy Claude", () => {
    expect(renameSyncPlan([live("a", "t1", "claude", "working")], "t1")).toEqual({ notice: `Claude is working: ${notSynced}` });
    expect(renameSyncPlan([live("a", "t1", "claude", "blocked")], "t1")).toEqual({ notice: `Claude is waiting for you: ${notSynced}` });
    expect(renameSyncPlan([live("a", "t1", "claude", "unknown")], "t1")).toEqual({ notice: `Claude is not idle: ${notSynced}` });
  });

  it("counts two Claudes in the tab", () => {
    expect(renameSyncPlan([live("a", "t1", "claude"), live("b", "t1", "claude")], "t1")).toEqual({
      notice: "2 Claude sessions in this tab: the name was not synced to the Claude app",
    });
  });
});
