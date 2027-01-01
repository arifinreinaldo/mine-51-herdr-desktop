// The model and the effort of a Claude, for the label in the message box. Pure: no DOM, no Tauri.
// Each reply in the transcript names its model and its effort. `/model` and `/effort` write their answer there too.

import { CLAUDE_MODELS } from "../claudeModels";
import { list, obj, str, type TranscriptLine } from "./transcript";

export const EFFORTS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
  { id: "max", label: "Max" },
] as const;
export type Effort = (typeof EFFORTS)[number]["id"];

export interface ModelUse {
  /** For example `Opus 5.6`. Empty: the model is not known, and the label has no name. */
  model: string;
  /** `null`: not known, for example after a change of the model and before the next reply. */
  effort: Effort | null;
}

const NO_EFFORT = new Set(["Haiku 4.5"]);
export const SET_MODEL = /^(?:Set model to|Kept model as) `?([A-Z][A-Za-z]* \d+(?:\.\d+)?)/;
export const SET_EFFORT = /^Set effort level to ([a-z]+)/;

/** Claude takes an effort for this model, but does not use it. */
export function hasEffort(model: string): boolean {
  return !NO_EFFORT.has(model);
}

/** The newest model of each family first, then the older ones. */
export function modelGroups(): { newest: typeof CLAUDE_MODELS; older: typeof CLAUDE_MODELS } {
  const family = (label: string): string => label.split(" ")[0];
  const isNewest = (label: string): boolean => CLAUDE_MODELS.find((m) => family(m.label) === family(label))?.label === label;
  return { newest: CLAUDE_MODELS.filter((m) => isNewest(m.label)), older: CLAUDE_MODELS.filter((m) => !isNewest(m.label)) };
}

export function toEffort(value: unknown): Effort | null {
  return EFFORTS.find((e) => e.id === value)?.id ?? null;
}

/** `claude-haiku-4-5-20251001` is `Haiku 4.5`. `null`: not the id of a Claude model. */
function labelOf(id: string): string | null {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/.exec(id) ?? [];
  if (!family) return null;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

/** What the last lines say. `null`: they name no model and no effort. An empty model: only the effort is known. */
export function modelUse(lines: readonly TranscriptLine[]): ModelUse | null {
  let use: ModelUse | null = null;
  for (const { entry } of lines) {
    if (!entry || entry.isSidechain === true) continue;
    const message = obj(entry.message);
    if (entry.type === "assistant") {
      const model = labelOf(str(message.model));
      if (model) use = { model, effort: toEffort(entry.effort) };
      continue;
    }
    if (entry.type !== "user") continue;
    const content = typeof message.content === "string" ? message.content : str(obj(list(message.content)[0]).text);
    const output = /^\s*<local-command-stdout>([\s\S]*)/.exec(content)?.[1];
    if (output === undefined) continue;
    const model = SET_MODEL.exec(output)?.[1];
    if (model && model !== use?.model) use = { model, effort: null };
    const effort = toEffort(SET_EFFORT.exec(output)?.[1]);
    if (effort) use = { model: use?.model ?? "", effort };
  }
  return use;
}
