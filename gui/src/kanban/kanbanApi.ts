// The TypeScript side of `src-tauri/src/kanban.rs`. It rejects with `{ code, message }`; `not_found` means no board.

import { invoke } from "@tauri-apps/api/core";
import type { PlanSummary } from "./parse";

export interface KanbanRead {
  md: string;
  mtime_ms: number;
  hash: string;
  plans: PlanSummary[];
}

export function kanbanRead(root: string): Promise<KanbanRead> {
  return invoke<KanbanRead>("kanban_read", { root });
}

/** Moves a Done card to Finished in its plan file. `not_done`: the plan changed after the board was drawn. */
export function kanbanFinish(root: string, id: string): Promise<void> {
  return invoke("kanban_finish", { root, id });
}
