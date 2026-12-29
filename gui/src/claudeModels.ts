// The model badge's picker (status bar usage item): the model catalog and
// the pure helpers that gate and build a `/model <id>` switch. No Claude
// CLI command lists models, and Cowbell never reads
// `~/.claude/.credentials.json` (`src-tauri/src/usage.rs:5`), so the
// catalog is static.

import type { RawAgent } from "./appTypes";
import { MODIFIER_CONTROL } from "./input/keymap";
import type { MenuItemSpec } from "./ui/menu";
import { sessionForPane, type SessionUsage } from "./usage";

/** From the claude-api model table (cached 2026-11-03) and Claude Code 2.1.358, Mythos left out.
 * `label` equals the statusLine `model.display_name`; that marks the current model. */
export const CLAUDE_MODELS: readonly { id: string; label: string }[] = [
  { id: "claude-opus-5-6", label: "Opus 5.6" },
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-opus-5", label: "Opus 5" },
  { id: "claude-opus-4-8", label: "Opus 4.8" },
  { id: "claude-opus-4-7", label: "Opus 4.7" },
  { id: "claude-opus-4-6", label: "Opus 4.6" },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-sonnet-5", label: "Sonnet 5" },
  { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-haiku-4-5", label: "Haiku 4.5" },
  { id: "claude-fable-5-2", label: "Fable 5.2" },
  { id: "claude-fable-5-1", label: "Fable 5.1" },
  { id: "claude-fable-5", label: "Fable 5" },
];

/** Each Ctrl+U deletes to the line start, or joins the line above at a line
 * start. 64 presses empty about 32 lines before the cursor. Extra presses on
 * an empty prompt do nothing. */
const PROMPT_CLEAR_KEYS = 64;

/** Why `/model` must not be typed into this pane now, or `null`. While
 * Claude works, typed text becomes a message; `blocked` has a prompt open. */
export function modelSwitchBlockReason(agent: Pick<RawAgent, "agent" | "agent_status"> | undefined): string | null {
  if (agent?.agent !== "claude") return "The focused pane is not running Claude Code";
  if (agent.agent_status !== "idle" && agent.agent_status !== "done") return "Wait until Claude is idle";
  return null;
}

/** The `send_input` events that empty Claude's prompt and type
 * `/model <id>`, without Enter: the caller sends Enter after a pause.
 * `null` when `id` is not `claude-[a-z0-9-]+`, because the id is typed into
 * a terminal. `key` is `keyEvent` from `appTerminalInput.ts`, passed in so
 * this module stays free of the terminal input graph. */
export function modelSwitchEvents(id: string, key: (code: unknown, modifiers: number) => unknown): unknown[] | null {
  if (!/^claude-[a-z0-9-]+$/.test(id)) return null;
  const ctrl = (char: string) => key({ Char: char }, MODIFIER_CONTROL);
  // shortcut: Ctrl+E reaches only the end of the cursor's line, so draft lines after the cursor survive and trail the id (Claude then rejects the model name), upgrade when Claude Code gets a clear-input key.
  return [ctrl("e"), ...Array.from({ length: PROMPT_CLEAR_KEYS }, () => ctrl("u")), { TextCommit: `/model ${id}` }];
}

/** One item per model with a separator between families, then the
 * default-for-new-sessions note. The item whose label equals the trimmed
 * `current` (the badge text) is checked. `blocked` disables every model. */
export function modelMenuItems(current: string, blocked: boolean, onPick: (id: string) => void): MenuItemSpec[] {
  const family = (label: string) => label.split(" ")[0];
  const items: MenuItemSpec[] = CLAUDE_MODELS.map((model, i) => ({
    id: model.id,
    label: model.label,
    checked: model.label === current.trim(),
    disabled: blocked,
    separatorBefore: i > 0 && family(model.label) !== family(CLAUDE_MODELS[i - 1].label),
    onSelect: () => onPick(model.id),
  }));
  // Claude Code itself writes the pick to `~/.claude/settings.json`.
  items.push({ id: "default-note", label: "Also saved as the default for new sessions", disabled: true, separatorBefore: true });
  return items;
}

/** One pick: the pane to type into and the model id. */
export interface ModelPick {
  paneId: string;
  id: string;
}

/** `running` was typed into its pane and the tap has not confirmed it yet.
 * `queued` is the one pick that waits for `running`; the latest pick wins. */
export interface ModelSwitchState {
  running: ModelPick | null;
  queued: ModelPick | null;
}

export type ModelSwitchEvent =
  | { type: "pick"; pick: ModelPick; current: string }
  | { type: "usage"; sessions: readonly SessionUsage[] }
  | { type: "timeout" }
  | { type: "failed"; pick: ModelPick };

export interface ModelSwitchStep {
  state: ModelSwitchState;
  /** The pick to type now, or `null`. */
  send: ModelPick | null;
  notice: string | null;
}

export const IDLE_MODEL_SWITCH: ModelSwitchState = { running: null, queued: null };

/** The menu label of a model id, or the id itself when the catalog lacks it. */
export function modelLabel(id: string): string {
  return CLAUDE_MODELS.find((m) => m.id === id)?.label ?? id;
}

/** The trimmed `model.display_name` of the newest session that the tap tied
 * to `paneId`, or `null`. A cwd or latest match does not count. */
function paneModelLabel(sessions: readonly SessionUsage[], paneId: string): string | null {
  const match = sessionForPane(sessions, paneId, null);
  return match?.kind === "pane" ? match.session.model.display_name?.trim() || null : null;
}

/** The model switch queue. A switch runs from the pick until the tap reports
 * its model for its pane. Until then Claude can show "Switch model?", and
 * typed keys go into that dialog (digits in an id select its options), so a
 * time limit is no done signal. A pick in that time waits; the latest pick
 * wins. Pure: the caller owns the timer and the input. */
export function nextModelSwitch(state: ModelSwitchState, event: ModelSwitchEvent): ModelSwitchStep {
  const { running, queued } = state;
  switch (event.type) {
    case "pick": {
      const label = modelLabel(event.pick.id);
      // Also keeps a same-model switch from being confirmed at once.
      if (label === event.current.trim()) return { state, send: null, notice: `Already on ${label}` };
      if (running) {
        const notice = `${label} will switch after ${modelLabel(running.id)} is set`;
        return { state: { running, queued: event.pick }, send: null, notice };
      }
      return { state: { running: event.pick, queued: null }, send: event.pick, notice: null };
    }
    case "usage": {
      if (!running || paneModelLabel(event.sessions, running.paneId) !== modelLabel(running.id)) {
        return { state, send: null, notice: null };
      }
      if (!queued) return { state: IDLE_MODEL_SWITCH, send: null, notice: null };
      // Confirmed: the queued pick goes through "pick" again and gets the same-model check.
      const current = paneModelLabel(event.sessions, queued.paneId) ?? "";
      return nextModelSwitch(IDLE_MODEL_SWITCH, { type: "pick", pick: queued, current });
    }
    case "timeout": {
      if (!running) return { state, send: null, notice: null };
      const notice = queued ? `${modelLabel(running.id)} was not confirmed; dropped the queued ${modelLabel(queued.id)}` : null;
      return { state: IDLE_MODEL_SWITCH, send: null, notice };
    }
    case "failed": {
      // A failure from an older send must not end a newer switch.
      if (running !== event.pick) return { state, send: null, notice: null };
      return { state: IDLE_MODEL_SWITCH, send: null, notice: queued ? `Dropped the queued ${modelLabel(queued.id)}` : null };
    }
  }
}
