import { describe, expect, it, vi } from "vitest";
import {
  CLAUDE_MODELS,
  IDLE_MODEL_SWITCH,
  modelMenuItems,
  modelSwitchBlockReason,
  modelSwitchEvents,
  nextModelSwitch,
  type ModelPick,
} from "../../src/claudeModels";
import type { SessionUsage } from "../../src/usage";

const key = (code: unknown, modifiers: number) => ({ code, modifiers });
const NOTE = "Also saved as the default for new sessions";
const NOT_CLAUDE = "The focused pane is not running Claude Code";
const BUSY = "Wait until Claude is idle";

describe("CLAUDE_MODELS", () => {
  it("has 13 unique ids, each one safe to type", () => {
    const ids = CLAUDE_MODELS.map((m) => m.id);
    expect(ids).toHaveLength(13);
    expect(new Set(ids).size).toBe(13);
    for (const id of ids) expect(modelSwitchEvents(id, key)).not.toBeNull();
  });

  it("leaves out Mythos", () => {
    expect(CLAUDE_MODELS.filter((m) => /mythos/i.test(`${m.id} ${m.label}`))).toEqual([]);
  });
});

describe("modelSwitchEvents", () => {
  it("is Ctrl+E, 64 Ctrl+U, then the /model text, with no Enter", () => {
    expect(modelSwitchEvents("claude-sonnet-5", key)).toEqual([
      { code: { Char: "e" }, modifiers: 2 },
      ...Array.from({ length: 64 }, () => ({ code: { Char: "u" }, modifiers: 2 })),
      { TextCommit: "/model claude-sonnet-5" },
    ]);
  });

  it("refuses an id that is not claude-[a-z0-9-]+", () => {
    for (const id of ["", "claude-", "Claude-opus-5", "gpt-5", "claude-opus-5 --x", "claude-opus-5\r", "claude-opus-5\n", "claude-opus;rm", "claude_opus"]) {
      expect(modelSwitchEvents(id, key)).toBeNull();
    }
  });
});

describe("modelSwitchBlockReason", () => {
  it("allows a Claude agent that is idle or done", () => {
    expect(modelSwitchBlockReason({ agent: "claude", agent_status: "idle" })).toBeNull();
    expect(modelSwitchBlockReason({ agent: "claude", agent_status: "done" })).toBeNull();
  });

  it("blocks a Claude agent that is working, blocked or unknown", () => {
    for (const agent_status of ["working", "blocked", "unknown"] as const) {
      expect(modelSwitchBlockReason({ agent: "claude", agent_status })).toBe(BUSY);
    }
  });

  it("blocks a pane with no agent or another agent", () => {
    expect(modelSwitchBlockReason(undefined)).toBe(NOT_CLAUDE);
    expect(modelSwitchBlockReason({ agent: null, agent_status: "idle" })).toBe(NOT_CLAUDE);
    expect(modelSwitchBlockReason({ agent: "codex", agent_status: "idle" })).toBe(NOT_CLAUDE);
  });
});

describe("modelMenuItems", () => {
  it("checks only the model whose label equals the trimmed badge text", () => {
    const items = modelMenuItems(" Sonnet 5 ", false, vi.fn());
    expect(items.filter((i) => i.checked).map((i) => i.id)).toEqual(["claude-sonnet-5"]);
  });

  it("checks nothing for an unknown name", () => {
    expect(modelMenuItems("Opus 5.5 (1M context)", false, vi.fn()).some((i) => i.checked)).toBe(false);
  });

  it("separates the families and ends with the disabled default note", () => {
    const items = modelMenuItems("", false, vi.fn());
    expect(items.filter((i) => i.separatorBefore).map((i) => i.label)).toEqual(["Sonnet 5.5", "Haiku 5.5", "Fable 5.2", NOTE]);
    expect(items[items.length - 1]).toMatchObject({ id: "default-note", label: NOTE, disabled: true });
    expect(items.filter((i) => !i.disabled)).toHaveLength(13);
  });

  it("disables every item when blocked", () => {
    expect(modelMenuItems("", true, vi.fn()).every((i) => i.disabled)).toBe(true);
  });

  it("passes the model id to onPick", () => {
    const onPick = vi.fn();
    modelMenuItems("", false, onPick).find((i) => i.id === "claude-haiku-4-5")?.onSelect?.();
    expect(onPick).toHaveBeenCalledWith("claude-haiku-4-5");
  });
});

describe("nextModelSwitch", () => {
  const sonnet: ModelPick = { paneId: "w1:p1", id: "claude-sonnet-5" };
  const haiku: ModelPick = { paneId: "w1:p1", id: "claude-haiku-4-5" };
  const tapSession = (pane_id: string | null, display_name: string): SessionUsage => ({
    session_id: "s",
    pane_id,
    captured_at: 1,
    cwd: "/repo",
    model: { display_name },
    effort_level: null,
    fast_mode: null,
    context: { used_pct: null, size: null },
    cost: { usd: null, duration_ms: null, api_duration_ms: null, lines_added: null, lines_removed: null },
  });

  it("ignores a failure from an older send", () => {
    const state = { running: sonnet, queued: haiku };
    expect(nextModelSwitch(state, { type: "failed", pick: { ...sonnet } })).toEqual({ state, send: null, notice: null });
  });

  it("ends a switch with nothing queued silently, on a timeout or a confirm", () => {
    const state = { running: sonnet, queued: null };
    const idle = { state: IDLE_MODEL_SWITCH, send: null, notice: null };
    expect(nextModelSwitch(state, { type: "timeout" })).toEqual(idle);
    expect(nextModelSwitch(state, { type: "usage", sessions: [tapSession("w1:p1", "Sonnet 5")] })).toEqual(idle);
  });

  it("does not confirm from a session that the tap did not tie to the pane", () => {
    const state = { running: sonnet, queued: haiku };
    expect(nextModelSwitch(state, { type: "usage", sessions: [tapSession(null, "Sonnet 5")] }).state).toBe(state);
  });
});
