// Usage bar formatting (spec §6 "Usage bar"). Distinct from the Rust
// backend's `usage.rs`, which *parses* `~/.claude/herdr-usage.json` into a
// `UsageState`; this module only *formats* an already-parsed state (received
// from the backend as a JSON event) for display. Stubbed: formatting is
// application logic, left for the implementer.

export interface UsageWindow {
  used_pct: number;
  /** Unix epoch seconds. */
  resets_at: number;
}

export interface UsageState {
  five_hour: UsageWindow | null;
  seven_day: UsageWindow | null;
  /** Unix epoch seconds. */
  captured_at: number | null;
  status: "ok" | "missing" | "invalid";
  /** One entry per Claude Code session file the backend read, sorted by `session_id`. */
  sessions?: SessionUsage[];
  /** The focused pane's session; set only by `renderUsageBarNow`, never by the backend. */
  session?: SessionMatch | null;
}

export interface SessionUsage {
  session_id: string;
  pane_id: string | null;
  /** Unix epoch seconds. */
  captured_at: number | null;
  cwd: string | null;
  model: { display_name: string | null };
  effort_level: string | null;
  fast_mode: boolean | null;
  context: { used_pct: number | null; size: number | null };
  cost: {
    usd: number | null;
    duration_ms: number | null;
    api_duration_ms: number | null;
    lines_added: number | null;
    lines_removed: number | null;
  };
}

export interface SessionMatch {
  session: SessionUsage;
  kind: "pane" | "cwd" | "latest";
}

export type UsageColor = "normal" | "warning" | "danger";

/** Spec §6: "< 70 normal, 70-89 warning, >= 90 danger." */
export function usageColor(usedPct: number): UsageColor {
  if (usedPct >= 90) return "danger";
  if (usedPct >= 70) return "warning";
  return "normal";
}

function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h${minutes}m`;
  return `${minutes}m`;
}

/** Local time, not UTC (code review finding #11): the user reads this
 * against their own wall clock, not the server's. */
function formatClockTime(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()];
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${weekday} ${hh}:${mm}`;
}

function formatWindow(label: string, window: UsageWindow, now: number): string {
  if (window.resets_at < now) {
    return `${label} -- (reset)`;
  }
  const remaining = window.resets_at - now;
  const resetLabel = label === "5h" ? formatDuration(remaining) : formatClockTime(window.resets_at);
  return `${label} ${formatPct(window.used_pct)}% · resets ${resetLabel}`;
}

export function formatPct(pct: number): string {
  return Number.isInteger(pct) ? String(pct) : String(Math.round(pct * 10) / 10);
}

function formatAgo(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes}m ago`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h ago` : `${hours}h${minutes}m ago`;
}

/**
 * Formats the usage bar text, e.g.
 * `5h 14% · resets 1h52m │ 7d 1% · resets Thu 08:00 │ as of 3m ago`.
 *
 * - A window with `resets_at < now` shows as `5h -- (reset)`.
 * - `status: "missing"` -> `Claude usage: waiting for a Claude Code session`.
 * - `status: "invalid"` -> `Claude usage: unreadable file`.
 *
 * `now` is passed in (rather than read from `Date.now()` internally) so
 * this stays a pure, deterministically testable function.
 */
export function formatUsage(state: UsageState, now: number): string {
  if (state.status === "missing") {
    return "Claude usage: waiting for a Claude Code session";
  }
  if (state.status === "invalid") {
    return "Claude usage: unreadable file";
  }

  const segments: string[] = [];
  if (state.five_hour) {
    segments.push(formatWindow("5h", state.five_hour, now));
  }
  if (state.seven_day) {
    segments.push(formatWindow("7d", state.seven_day, now));
  }
  if (state.captured_at !== null) {
    segments.push(`as of ${formatAgo(now - state.captured_at)}`);
  }
  return segments.join(" │ ");
}

/**
 * The worst (highest) `used_pct` among windows that have **not** reset yet
 * (`resets_at >= now`), or 0 if there are none (code review finding #11:
 * the old colour computation counted an already-reset window's stale
 * `used_pct` toward the worst-case colour, even though it displays as
 * "-- (reset)" and no longer reflects real usage).
 */
export function worstActivePct(state: UsageState, now: number): number {
  const active = [state.five_hour, state.seven_day].filter(
    (window): window is UsageWindow => window !== null && window.resets_at >= now,
  );
  if (active.length === 0) return 0;
  return Math.max(...active.map((window) => window.used_pct));
}

// ---------------------------------------------------------------------------
// Status bar usage item + popover formatting (spec phase1.5 §7 "Usage
// component"/"popovers"). These format one row/label each, distinct from
// `formatUsage`'s single joined string above (kept for the status bar's
// always-visible 5-hour item), so the popover can lay each row out with its
// own meter.
// ---------------------------------------------------------------------------

/** The always-visible status bar item's percent + remaining time, e.g.
 * `"15% · 1h39m left"` (spec §7 "Left side": "5h, a 64x4px meter, then
 * `15% · 1h39m left`"), or `null` with no five-hour window. */
export function formatFiveHourStatusBarLabel(window: UsageWindow | null, now: number): string | null {
  if (!window) return null;
  if (window.resets_at < now) return "-- (reset)";
  return `${formatPct(window.used_pct)}% · ${formatDuration(window.resets_at - now)} left`;
}

type WindowKey = "five_hour" | "seven_day";

/** Under this many seconds both windows count down, and the popover marks the line. */
export const RESET_SOON_S = 3600;

/** When a window resets: `"in 1h39m"` for the 5-hour one, `"Sat 08:00"` (local time) for the weekly one until its last hour. */
export function formatReset(key: WindowKey, window: UsageWindow, now: number): string {
  const left = window.resets_at - now;
  if (key === "seven_day" && left >= RESET_SOON_S) return formatClockTime(window.resets_at);
  return `in ${left < 60 ? "<1m" : formatDuration(left)}`;
}

/** `"as of N m ago"` (spec §7 "the title 'Claude usage' + 'as of N m ago'"). */
export function formatAsOfLabel(capturedAt: number | null, now: number): string | null {
  if (capturedAt === null) return null;
  return `as of ${formatAgo(now - capturedAt)}`;
}

// ---------------------------------------------------------------------------
// Per-session usage (the focused pane's Claude Code session).
// ---------------------------------------------------------------------------

/** `\` -> `/`, no trailing `/`, lowercase. Lowercasing can false-match on case-sensitive paths. */
function normalizeCwd(cwd: string): string {
  return cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function newestFirst(a: SessionUsage, b: SessionUsage): number {
  return (b.captured_at ?? 0) - (a.captured_at ?? 0);
}

/** Pane id first (newest session wins), then exactly one session with the pane's cwd, then the newest overall. */
export function sessionForPane(
  sessions: readonly SessionUsage[],
  paneId: string | null,
  paneCwd: string | null,
): SessionMatch | null {
  if (sessions.length === 0) return null;
  if (paneId !== null) {
    const byPane = sessions.filter((s) => s.pane_id === paneId).sort(newestFirst);
    if (byPane.length > 0) return { session: byPane[0], kind: "pane" };
  }
  const wanted = paneCwd ? normalizeCwd(paneCwd) : "";
  if (wanted) {
    const byCwd = sessions.filter((s) => s.cwd !== null && normalizeCwd(s.cwd) === wanted);
    if (byCwd.length === 1) return { session: byCwd[0], kind: "cwd" };
  }
  return { session: [...sessions].sort(newestFirst)[0], kind: "latest" };
}

/** Captured data older than this (seconds) counts as stale: the status item
 * dims and says how old it is. */
export const USAGE_STALE_SECONDS = 15 * 60;

/** True once `now - capturedAt` exceeds `USAGE_STALE_SECONDS` (exactly 15
 * minutes is still fresh). No `captured_at` is not stale: nothing to age. */
export function isUsageStale(capturedAt: number | null, now: number): boolean {
  return capturedAt !== null && now - capturedAt > USAGE_STALE_SECONDS;
}

/** A plan limit at or above this percentage gives one warning per window. */
export const USAGE_WARN_PCT = 85;

/** The `resets_at` of the last window that gave a warning. */
export type UsageWarned = Partial<Record<WindowKey, number>>;

/** The limits to warn about now, and the new `warned`. A new reset time arms the warning again. */
export function usageWarnings(state: UsageState, warned: UsageWarned, now: number): { texts: string[]; warned: UsageWarned } {
  const texts: string[] = [];
  const next = { ...warned };
  for (const [key, name] of [["five_hour", "5-hour"], ["seven_day", "Weekly"]] as const) {
    const window = state[key];
    if (!window || window.resets_at < now || window.used_pct < USAGE_WARN_PCT) continue;
    if (Math.abs((warned[key] ?? 0) - window.resets_at) <= 60) continue; // sessions can round the reset time differently
    texts.push(`${name} limit at ${formatPct(window.used_pct)}%, resets ${formatReset(key, window, now)}`);
    next[key] = window.resets_at;
  }
  return { texts, warned: next };
}

export function formatCost(usd: number): string {
  return "$" + usd.toFixed(2);
}
