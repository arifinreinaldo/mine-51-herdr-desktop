import { describe, expect, it } from "vitest";
import type { AgentRow } from "../../src/agents";
import { nextAttentionTarget, sortAgents } from "../../src/agents";

function agent(overrides: Partial<AgentRow>): AgentRow {
  return {
    pane_id: "w1:p1",
    workspace_id: "w1",
    tab_id: "w1:t1",
    agent_status: "idle",
    state_change_seq: 0,
    ...overrides,
  };
}

describe("sortAgents", () => {
  it("orders by status priority: blocked > working > done > idle > unknown", () => {
    const input = [
      agent({ pane_id: "unknown", agent_status: "unknown", state_change_seq: 1 }),
      agent({ pane_id: "idle", agent_status: "idle", state_change_seq: 1 }),
      agent({ pane_id: "done", agent_status: "done", state_change_seq: 1 }),
      agent({ pane_id: "working", agent_status: "working", state_change_seq: 1 }),
      agent({ pane_id: "blocked", agent_status: "blocked", state_change_seq: 1 }),
    ];
    const sorted = sortAgents(input).map((a) => a.pane_id);
    expect(sorted).toEqual(["blocked", "working", "done", "idle", "unknown"]);
  });

  it("breaks ties within the same status by state_change_seq descending", () => {
    const input = [
      agent({ pane_id: "older", agent_status: "working", state_change_seq: 5 }),
      agent({ pane_id: "newer", agent_status: "working", state_change_seq: 9 }),
      agent({ pane_id: "oldest", agent_status: "working", state_change_seq: 1 }),
    ];
    const sorted = sortAgents(input).map((a) => a.pane_id);
    expect(sorted).toEqual(["newer", "older", "oldest"]);
  });

  it("does not mutate the input array", () => {
    const input = [agent({ pane_id: "a", state_change_seq: 1 }), agent({ pane_id: "b", state_change_seq: 2 })];
    const originalOrder = input.map((a) => a.pane_id);
    sortAgents(input);
    expect(input.map((a) => a.pane_id)).toEqual(originalOrder);
  });

  it("an empty list sorts to an empty list", () => {
    expect(sortAgents([])).toEqual([]);
  });
});

describe("nextAttentionTarget", () => {
  const ids = (a: AgentRow | undefined) => a?.pane_id;
  const noAge = () => undefined;
  const ages = (m: Record<string, number>) => (id: string) => m[id];
  const b1 = agent({ pane_id: "b1", agent_status: "blocked" });
  const b2 = agent({ pane_id: "b2", agent_status: "blocked" });
  const d1 = agent({ pane_id: "d1", agent_status: "done" });
  const d2 = agent({ pane_id: "d2", agent_status: "done" });

  it("returns undefined when there is no candidate", () => {
    expect(nextAttentionTarget([], null, noAge)).toBeUndefined();
  });

  it("never picks idle or working agents", () => {
    const rows = [agent({ pane_id: "i", agent_status: "idle" }), agent({ pane_id: "w", agent_status: "working" }), agent({ pane_id: "u", agent_status: "unknown" })];
    expect(nextAttentionTarget(rows, null, noAge)).toBeUndefined();
  });

  it("picks blocked before done", () => {
    expect(ids(nextAttentionTarget([d1, b1], null, noAge))).toBe("b1");
  });

  it("orders oldest first within each group", () => {
    const age = ages({ b1: 10, b2: 500, d1: 20, d2: 900 });
    const rows = [b1, b2, d1, d2];
    expect(ids(nextAttentionTarget(rows, null, age))).toBe("b2");
    expect(ids(nextAttentionTarget(rows, "b2", age))).toBe("b1");
    expect(ids(nextAttentionTarget(rows, "b1", age))).toBe("d2");
    expect(ids(nextAttentionTarget(rows, "d2", age))).toBe("d1");
  });

  it("sorts an unknown age as the oldest", () => {
    expect(ids(nextAttentionTarget([b1, b2], null, ages({ b1: 99999 })))).toBe("b2");
  });

  it("keeps input order on ties", () => {
    expect(ids(nextAttentionTarget([b2, b1], null, ages({ b1: 5, b2: 5 })))).toBe("b2");
    expect(ids(nextAttentionTarget([b2, b1], null, noAge))).toBe("b2");
  });

  it("moves from candidate 0 to candidate 1", () => {
    expect(ids(nextAttentionTarget([b1, b2, d1], "b1", noAge))).toBe("b2");
  });

  it("wraps from the last candidate to the first", () => {
    expect(ids(nextAttentionTarget([b1, b2, d1], "d1", noAge))).toBe("b1");
  });

  it("picks the first candidate when the focused pane is not one", () => {
    expect(ids(nextAttentionTarget([b1, d1], "elsewhere", noAge))).toBe("b1");
    expect(ids(nextAttentionTarget([b1, d1], null, noAge))).toBe("b1");
  });

  it("returns undefined when the only candidate is already focused", () => {
    expect(nextAttentionTarget([b1], "b1", noAge)).toBeUndefined();
  });
});
