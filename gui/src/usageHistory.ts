// Cost by project for the usage popover. The backend `usage_history.rs` parses the
// transcripts and prices them; this module picks a period and ranks the projects.

import { invoke } from "@tauri-apps/api/core";
import { formatCost } from "./usage";

export interface HistoryRow {
  /** UTC hour key, `YYYY-MM-DDTHH`. */
  hour: string;
  project: string;
  usd: number;
  unpriced: number;
}

export interface HistoryReply {
  labels: Record<string, string>;
  rows: HistoryRow[];
}

export type CostPeriod = 1 | 7 | 30;

export interface ProjectCost {
  project: string;
  name: string;
  path: string | null;
  usd: number;
}

export interface CostSummary {
  projects: ProjectCost[];
  totalUsd: number;
  unpriced: number;
  hasAnyData: boolean;
}

export type CostLoad =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; summary: CostSummary };

/** Plain `invoke`, not `invokeSafe`: the panel shows its own error, so no toast. */
export function loadUsageHistory(nowMs = Date.now()): Promise<HistoryReply> {
  const since = new Date(nowMs - 31 * 86_400_000).toISOString().slice(0, 13);
  return invoke<HistoryReply>("usage_history", { since });
}

/** Local midnight, `period - 1` days back. */
export function periodStartMs(period: CostPeriod, nowMs: number): number {
  const date = new Date(nowMs);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (period - 1));
  return date.getTime();
}

export function projectName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function summarizeCost(reply: HistoryReply, period: CostPeriod, nowMs: number): CostSummary {
  const start = periodStartMs(period, nowMs);
  const usdByProject = new Map<string, number>();
  let totalUsd = 0;
  let unpriced = 0;
  for (const row of reply.rows) {
    // shortcut: an hour bucket counts by its UTC start, so half-hour time zones shift up to 30 min across local midnight; use finer buckets if that matters.
    if (Date.parse(`${row.hour}:00:00Z`) < start) continue;
    usdByProject.set(row.project, (usdByProject.get(row.project) ?? 0) + row.usd);
    totalUsd += row.usd;
    unpriced += row.unpriced;
  }
  const projects = [...usdByProject]
    .filter(([, usd]) => usd >= 0.005)
    .sort(([, a], [, b]) => b - a)
    .map(([project, usd]) => {
      const path = reply.labels[project] ?? null;
      return { project, name: path ? projectName(path) : project, path, usd };
    });
  const hasAnyData = reply.rows.length > 0 || Object.keys(reply.labels).length > 0;
  return { projects, totalUsd, unpriced, hasAnyData };
}

const PERIOD_PHRASE: Record<CostPeriod, string> = { 1: "today", 7: "in the last 7 days", 30: "in the last 30 days" };

/** The popover's one-sentence answer to "which project costs the most?". */
export function costAnswer(load: CostLoad, period: CostPeriod): string {
  if (load.state === "loading") return "Reading Claude transcripts…";
  if (load.state === "error") return "Cannot read Claude transcripts.";
  if (!load.summary.hasAnyData) return "No Claude transcripts on this machine yet.";
  const top = load.summary.projects[0];
  if (!top) return `No Claude cost ${PERIOD_PHRASE[period]}.`;
  return `${top.name} cost the most ${PERIOD_PHRASE[period]}: ${formatCost(top.usd)} est.`;
}
