import { describe, expect, it } from "vitest";
import {
  DoneToastDedup,
  DoneTransitionDetector,
  HighlightCardStack,
  isHighlightCardStale,
  shouldAlert,
  type AgentForDetection,
} from "../../../src/notifications/doneDetector";

function agent(overrides: Partial<AgentForDetection>): AgentForDetection {
  return {
    pane_id: "p1",
    workspace_id: "w1",
    tab_id: "t1",
    agent_status: "working",
    state_change_seq: 1,
    ...overrides,
  };
}

describe("DoneTransitionDetector", () => {
  it("never fires on the very first snapshot (no baseline yet)", () => {
    const detector = new DoneTransitionDetector();
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 5 })]);
    expect(transitions).toEqual([]);
  });

  it("fires when an agent transitions to done with a higher seq", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "working", state_change_seq: 1 })]);
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 2 })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0].pane_id).toBe("p1");
  });

  it("does not fire if the seq did not increase", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "working", state_change_seq: 5 })]);
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 5 })]);
    expect(transitions).toEqual([]);
  });

  it("does not fire from done to done", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "done", state_change_seq: 1 })]);
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 2 })]);
    expect(transitions).toEqual([]);
  });

  it("ignores an agent whose pane has disappeared", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ pane_id: "p1", agent_status: "blocked", state_change_seq: 1 })]);
    // p1 is gone entirely from the next snapshot.
    const transitions = detector.diff([]);
    expect(transitions).toEqual([]);
  });

  it("resetBaseline() takes no snapshot and never reports a transition on the snapshot right after it (finding #8)", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "working", state_change_seq: 1 })]);
    detector.resetBaseline();
    // The first diff after a reset only re-seeds the baseline -- it must
    // never fire, even though "done" differs from the pre-reset "working".
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 2 })]);
    expect(transitions).toEqual([]);
  });

  it("resets cleanly on a boot_id change scenario: the snapshot right after a reset only seeds; a later genuine transition still fires (finding #8)", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "blocked", state_change_seq: 1 })]);
    detector.resetBaseline();
    const firstAfterReset = detector.diff([agent({ agent_status: "working", state_change_seq: 2 })]);
    expect(firstAfterReset).toEqual([]);
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 3 })]);
    expect(transitions).toHaveLength(1);
  });

  it("resetBaseline is idempotent and safe to call with no prior baseline", () => {
    const detector = new DoneTransitionDetector();
    detector.resetBaseline();
    detector.resetBaseline();
    const transitions = detector.diff([agent({ agent_status: "done", state_change_seq: 1 })]);
    expect(transitions).toEqual([]);
  });

  it("handles multiple agents independently by pane_id", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([
      agent({ pane_id: "p1", agent_status: "working", state_change_seq: 1 }),
      agent({ pane_id: "p2", agent_status: "blocked", state_change_seq: 1 }),
    ]);
    const transitions = detector.diff([
      agent({ pane_id: "p1", agent_status: "done", state_change_seq: 2 }),
      agent({ pane_id: "p2", agent_status: "blocked", state_change_seq: 1 }),
    ]);
    expect(transitions.map((t) => t.pane_id)).toEqual(["p1"]);
  });

  it("fires when an agent goes from working to blocked", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "working", state_change_seq: 1 })]);
    const transitions = detector.diff([agent({ agent_status: "blocked", state_change_seq: 2 })]);
    expect(transitions.map((t) => t.agent_status)).toEqual(["blocked"]);
  });

  it("does not fire from blocked to blocked, even with a higher seq", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "blocked", state_change_seq: 1 })]);
    expect(detector.diff([agent({ agent_status: "blocked", state_change_seq: 2 })])).toEqual([]);
  });

  it("fires on each entry into blocked (blocked, working, blocked)", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "working", state_change_seq: 1 })]);
    expect(detector.diff([agent({ agent_status: "blocked", state_change_seq: 2 })])).toHaveLength(1);
    expect(detector.diff([agent({ agent_status: "working", state_change_seq: 3 })])).toEqual([]);
    expect(detector.diff([agent({ agent_status: "blocked", state_change_seq: 4 })])).toHaveLength(1);
  });

  it("fires from done to blocked", () => {
    const detector = new DoneTransitionDetector();
    detector.diff([agent({ agent_status: "done", state_change_seq: 1 })]);
    expect(detector.diff([agent({ agent_status: "blocked", state_change_seq: 2 })])).toHaveLength(1);
  });
});

describe("HighlightCardStack", () => {
  it("caps at 3 cards, newest first", () => {
    const stack = new HighlightCardStack();
    stack.push(agent({ pane_id: "p1" }), 0);
    stack.push(agent({ pane_id: "p2" }), 1);
    stack.push(agent({ pane_id: "p3" }), 2);
    stack.push(agent({ pane_id: "p4" }), 3);
    const ids = stack.list().map((c) => c.transition.pane_id);
    expect(ids).toEqual(["p4", "p3", "p2"]);
  });

  it("has no timeout: stays until pruned", () => {
    const stack = new HighlightCardStack();
    stack.push(agent({ pane_id: "p1" }), 0);
    stack.prune(() => false);
    expect(stack.list()).toHaveLength(1);
    stack.prune((card) => card.transition.pane_id === "p1");
    expect(stack.list()).toHaveLength(0);
  });

  it("keeps one card per pane", () => {
    const stack = new HighlightCardStack();
    stack.push(agent({ pane_id: "p1", state_change_seq: 2 }), 0);
    stack.push(agent({ pane_id: "p2", state_change_seq: 1 }), 1);
    stack.push(agent({ pane_id: "p1", state_change_seq: 4 }), 2);
    expect(stack.list().map((c) => [c.transition.pane_id, c.transition.state_change_seq])).toEqual([
      ["p1", 4],
      ["p2", 1],
    ]);
  });

  it("sorts a blocked card first so newer dones never evict it", () => {
    const stack = new HighlightCardStack();
    stack.push(agent({ pane_id: "p1", agent_status: "blocked" }), 0);
    stack.push(agent({ pane_id: "p2", agent_status: "done" }), 1);
    stack.push(agent({ pane_id: "p3", agent_status: "done" }), 2);
    stack.push(agent({ pane_id: "p4", agent_status: "done" }), 3);
    expect(stack.list().map((c) => c.transition.pane_id)).toEqual(["p1", "p4", "p3"]);
  });
});

describe("shouldAlert", () => {
  const never = () => false;
  it("alerts for a done that is not seen", () => {
    expect(shouldAlert(agent({ agent_status: "done" }), true, null, never)).toBe(true);
  });

  it("does not alert for a done that is seen", () => {
    expect(shouldAlert(agent({ agent_status: "done" }), true, null, () => true)).toBe(false);
  });

  it("does not alert for a blocked with the setting off", () => {
    expect(shouldAlert(agent({ agent_status: "blocked" }), false, "t2", never)).toBe(false);
  });

  it("does not alert for a blocked whose tab is in front", () => {
    expect(shouldAlert(agent({ agent_status: "blocked", tab_id: "t1" }), true, "t1", never)).toBe(false);
  });

  it("alerts for a blocked in another tab", () => {
    expect(shouldAlert(agent({ agent_status: "blocked", tab_id: "t1" }), true, "t2", never)).toBe(true);
  });

  it("alerts for a blocked while no tab is in front (window unfocused)", () => {
    expect(shouldAlert(agent({ agent_status: "blocked", tab_id: "t1" }), true, null, never)).toBe(true);
  });
});

describe("isHighlightCardStale", () => {
  const card = { transition: agent({ pane_id: "p1", tab_id: "t1", agent_status: "done" }), firedAt: 0 };

  it("is stale when the pane is gone", () => {
    expect(isHighlightCardStale(card, undefined, null)).toBe(true);
  });

  it("is stale when the agent left the card's status", () => {
    expect(isHighlightCardStale(card, { agent_status: "working", tab_id: "t1" }, null)).toBe(true);
  });

  it("is stale when the card's tab is in front", () => {
    expect(isHighlightCardStale(card, { agent_status: "done", tab_id: "t1" }, "t1")).toBe(true);
  });

  it("is not stale with the same status and another tab in front or none", () => {
    expect(isHighlightCardStale(card, { agent_status: "done", tab_id: "t1" }, "t2")).toBe(false);
    expect(isHighlightCardStale(card, { agent_status: "done", tab_id: "t1" }, null)).toBe(false);
  });
});

// Terminal-parity spec P1 #13: the same dedup key `appDoneNotifications.ts`
// checks from both the snapshot-driven detector and `SemanticNotification`.
describe("DoneToastDedup", () => {
  it("shows the first time a pane_id/seq pair is seen", () => {
    const dedup = new DoneToastDedup();
    expect(dedup.shouldShow("p1", 5)).toBe(true);
  });

  it("suppresses a repeat of the exact same pane_id/seq pair", () => {
    const dedup = new DoneToastDedup();
    expect(dedup.shouldShow("p1", 5)).toBe(true);
    expect(dedup.shouldShow("p1", 5)).toBe(false);
  });

  it("a higher seq for the same pane is a genuinely new transition", () => {
    const dedup = new DoneToastDedup();
    expect(dedup.shouldShow("p1", 5)).toBe(true);
    expect(dedup.shouldShow("p1", 6)).toBe(true);
  });

  it("different panes never collide", () => {
    const dedup = new DoneToastDedup();
    expect(dedup.shouldShow("p1", 5)).toBe(true);
    expect(dedup.shouldShow("p2", 5)).toBe(true);
  });
});
