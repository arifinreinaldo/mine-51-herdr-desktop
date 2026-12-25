// @vitest-environment jsdom
//
// The auto-opened agent list (`appDoneNotifications.ts`): each alert opens it once, it never replaces an open overlay,
// and it does not change a list that the user opened or pinned.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentForDetection } from "../../../src/notifications/doneDetector";

const mocks = vi.hoisted(() => ({
  invokeSafe: vi.fn(),
  bounceDock: vi.fn(),
  openOrRefreshAgentPopover: vi.fn(),
  playCowbell: vi.fn(),
  closer: vi.fn(),
  appState: {
    snapshot: null,
    windowFocused: true,
    agentPopoverCloser: null as (() => void) | null,
    agentPopoverAutoOpened: false,
    settings: { blockedAlerts: true, agentListPinned: false },
  },
}));

vi.mock("../../../src/appApi", () => ({ invokeSafe: mocks.invokeSafe }));
vi.mock("../../../src/macShell", () => ({ bounceDock: mocks.bounceDock }));
vi.mock("../../../src/appStatusBar", () => ({ openOrRefreshAgentPopover: mocks.openOrRefreshAgentPopover }));
vi.mock("../../../src/appLookups", () => ({ workspaceLabel: (id: string) => id, tabLabel: (id: string) => id }));
vi.mock("../../../src/notifications/cowbellSound", () => ({ playCowbell: mocks.playCowbell }));
vi.mock("../../../src/appState", async () => {
  const { HighlightCardStack } = await vi.importActual<typeof import("../../../src/notifications/doneDetector")>(
    "../../../src/notifications/doneDetector",
  );
  return {
    appState: mocks.appState,
    highlightCards: new HighlightCardStack(),
    hoveredHighlightPaneIds: new Set<string>(),
    doneToastDedup: { shouldShow: () => true },
    seenDoneTabs: { isSeen: () => false },
  };
});

let notifications: typeof import("../../../src/appDoneNotifications");
let state: typeof import("../../../src/appState");
let overlay: typeof import("../../../src/ui/overlay");

beforeEach(async () => {
  vi.resetModules(); // the pending alert and the timer are module state
  vi.resetAllMocks();
  vi.useFakeTimers();
  notifications = await import("../../../src/appDoneNotifications");
  state = await import("../../../src/appState");
  overlay = await import("../../../src/ui/overlay");
  state.highlightCards.prune(() => true);
  state.hoveredHighlightPaneIds.clear();
  Object.assign(mocks.appState, { windowFocused: true, agentPopoverCloser: null, agentPopoverAutoOpened: false });
  mocks.appState.settings.agentListPinned = false;
  mocks.closer.mockImplementation(() => {
    mocks.appState.agentPopoverCloser = null;
  });
  mocks.openOrRefreshAgentPopover.mockImplementation((autoOpened: boolean) => {
    mocks.appState.agentPopoverCloser = mocks.closer;
    mocks.appState.agentPopoverAutoOpened = autoOpened;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function done(pane_id = "w1:p1"): AgentForDetection {
  return { pane_id, workspace_id: "w1", tab_id: "w1:t1", agent_status: "done", state_change_seq: 2 };
}

describe("the auto-opened agent list", () => {
  it("opens once for a transition and closes after 8100 ms", () => {
    notifications.handleDoneTransitions([done()]);
    expect(mocks.openOrRefreshAgentPopover.mock.calls).toEqual([[true]]);
    vi.advanceTimersByTime(8099);
    expect(mocks.closer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.closer).toHaveBeenCalledTimes(1);
  });

  it("does not replace another overlay, but keeps the card and the sound", () => {
    const dispose = vi.fn();
    overlay.openOverlay(dispose);
    notifications.handleDoneTransitions([done()]);
    expect(mocks.openOrRefreshAgentPopover).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(state.highlightCards.list()).toHaveLength(1);
    expect(mocks.playCowbell).toHaveBeenCalledTimes(1);
  });

  it("does not reopen or close the list that the user opened", () => {
    mocks.appState.agentPopoverCloser = mocks.closer;
    notifications.handleDoneTransitions([done()]);
    expect(mocks.openOrRefreshAgentPopover).not.toHaveBeenCalled();
    expect(mocks.appState.agentPopoverAutoOpened).toBe(false);
    vi.advanceTimersByTime(9000);
    expect(mocks.closer).not.toHaveBeenCalled();
  });

  it("restarts the timer for a second transition and does not reopen", () => {
    notifications.handleDoneTransitions([done()]);
    vi.advanceTimersByTime(5000);
    notifications.handleDoneTransitions([done("w1:p2")]);
    expect(mocks.openOrRefreshAgentPopover).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(8099);
    expect(mocks.closer).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.closer).toHaveBeenCalledTimes(1);
  });

  it("does not open without a pending alert, also when a card waits", () => {
    state.highlightCards.push(done(), Date.now());
    notifications.autoOpenAgentList();
    expect(mocks.openOrRefreshAgentPopover).not.toHaveBeenCalled();
  });

  it("opens on focus for a transition that came while unfocused", () => {
    mocks.appState.windowFocused = false;
    notifications.handleDoneTransitions([done()]);
    mocks.appState.windowFocused = true;
    notifications.autoOpenAgentList();
    expect(mocks.openOrRefreshAgentPopover.mock.calls).toEqual([[true]]);
  });

  it("stays open while pinned", () => {
    mocks.appState.settings.agentListPinned = true;
    notifications.handleDoneTransitions([done()]);
    vi.advanceTimersByTime(9000);
    expect(mocks.closer).not.toHaveBeenCalled();
  });

  it("does not open while unfocused and sends the toast", () => {
    mocks.appState.windowFocused = false;
    notifications.handleDoneTransitions([done()]);
    expect(mocks.openOrRefreshAgentPopover).not.toHaveBeenCalled();
    expect(mocks.invokeSafe).toHaveBeenCalledWith("notify_agent_done", expect.objectContaining({ workspace: "w1", tab: "w1:t1" }));
  });

  it("does not open a second time for an alert that it showed", () => {
    notifications.handleDoneTransitions([done()]);
    mocks.closer();
    notifications.autoOpenAgentList();
    expect(mocks.openOrRefreshAgentPopover).toHaveBeenCalledTimes(1);
  });

  it("opens after the overlay that blocked it is closed", () => {
    overlay.openOverlay(vi.fn());
    notifications.handleDoneTransitions([done()]);
    overlay.closeActiveOverlay();
    notifications.autoOpenAgentList();
    expect(mocks.openOrRefreshAgentPopover.mock.calls).toEqual([[true]]);
  });

  it("does not open for a blocked alert that the user's own list showed", () => {
    overlay.openOverlay(vi.fn());
    notifications.handleDoneTransitions([done()]);
    overlay.closeActiveOverlay();
    mocks.appState.agentPopoverCloser = mocks.closer; // the user opens the list
    notifications.pruneHighlightCards(); // the next snapshot
    mocks.closer();
    highlightWaits();
    notifications.autoOpenAgentList();
    expect(mocks.openOrRefreshAgentPopover).not.toHaveBeenCalled();
  });
});

/** Puts a card back: `pruneHighlightCards` drops the card of an agent that the empty mock snapshot does not have. */
function highlightWaits(): void {
  state.highlightCards.push(done(), Date.now());
}
