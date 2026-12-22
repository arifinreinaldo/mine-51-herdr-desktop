# Claude usage bar and statusLine tap

## Purpose
The status bar shows Claude plan usage and the context use of the focused pane. A tap script in the Claude statusLine writes JSON files. Cowbell reads those files. The usage popover also shows the cost of each project. Cowbell computes that cost from the Claude Code transcripts.

## Key files
- `src-tauri/src/usage.rs` - `default_usage_path` = `~/.claude/herdr-usage.json`. `default_sessions_dir` = `~/.claude/herdr-usage/`. `default_projects_dir` = `~/.claude/projects/`. `parse_usage_json`. `is_valid_session_id`. `parse_session_json`. `read_sessions`. `read_usage_file`.
- `src-tauri/src/lib.rs` - `run_usage_poll_loop` checks the legacy file every 2 s. On a change it calls `read_sessions` and emits the `usage` event.
- `src/appEvents.ts` - listens to the `usage` event. `src/usage.ts` - `usageColor`, `formatUsage`, `worstActivePct`, `formatAsOfLabel`, `sessionForPane`, `fiveHourFullAt`, `limitAnswer`.
- `src/ui/statusbar.ts` - `renderUsageStatusItem`. It owns when the popover opens and closes.
- `src/ui/usagePopover.ts` - `openUsagePopover`, `renderUsageMeterInto`.
- `src/usageHistory.ts` - `loadUsageHistory`, `summarizeCost`, `costAnswer`.
- `src-tauri/src/usage_history.rs` - `usage_history` (command), `scan`, `reply`, `PRICES`.
- `src/appStatusBar.ts` - `renderUsageBarNow`, `wireUsageRefresh`.
- `src-tauri/src/statusline.rs` - the only code that writes `~/.claude/settings.json` (lines 1-5). `classify_command`, `install_tap`, `undo_tap`. Commands: `statusline_status`, `statusline_install`, `statusline_undo`.
- `src-tauri/resources/statusline/herdr-usage.ps1` and `herdr-usage.sh` - tap scripts. Windows embeds the `.ps1`, other systems the `.sh` (`TAP_SCRIPT` in `platform_win32.rs` and `platform_macos.rs`).
- `src/wizard/stepUsage.ts` - `renderUsageStep`, the setup step in the first-run wizard. It holds the `Update tap` button.
- `statusline.rs` also holds `TAP_VERSION_MARKER` and `installed_script_outdated`.
- Test: `scripts/test-statusline.ps1`, `tests/unit/usage.test.ts`, `tests/unit/usagePopover.test.ts`, `tests/unit/ui/statusbar.test.ts`, `tests/unit/ui/usagePopoverPanel.test.ts`, `tests/unit/usageHistory.test.ts`, and the tests in `usage_history.rs`.

## Session files
- The tap writes one file per Claude Code session: `~/.claude/herdr-usage/<session_id>.json`.
- Contract: `{"captured_at":<epoch s>,"pane_id":"<HERDR_PANE_ID>"|null,"session":<raw stdin object>}`.
- The id must match `^[A-Za-z0-9_-]{1,128}$`. Otherwise the tap writes no session file. `is_valid_session_id` applies the same rule.
- The pane rule is `^[A-Za-z0-9:_-]{1,128}$`. Otherwise `pane_id` is `null`.
- The tap writes a temporary file `<id>.json.tmp-<pid>`, then renames it. The ps1 tap writes only when stdin is a JSON object.
- The tap writes the session file before the legacy file. The poll loop wakes only on the legacy file mtime.
- `parse_session_json` uses `serde_json::Value` pointer lookups. A missing or retyped field becomes `None`. A non-object root gives `None`.
- Raw field names come from https://code.claude.com/docs/en/statusline: `cwd` (else `workspace.current_dir`), `model.display_name`, `effort.level`, `fast_mode`, `context_window.used_percentage`, `context_window.context_window_size`, `cost.total_*`.
- `read_sessions` uses the file mtime as age. Older than 24 h: the file is ignored but kept. Older than 7 d: the file is deleted.
- `read_sessions` touches only `<valid id>.json` and `<valid id>.json.tmp-*`. It never parses a `.tmp-*` file. It sorts the result by `session_id`.
- The `usage` event keeps its old fields. It adds `sessions`: an array of `SessionUsage` (`src/usage.ts`). `sessions` is empty with no session files.

## Pane mapping and display
- `sessionForPane` (`src/usage.ts`) picks the session in this order:
  1. The newest session with the same `pane_id`: kind `pane`.
  2. Exactly one session with the same normalized cwd: kind `cwd`.
  3. The newest session overall: kind `latest`.
- The cwd compare changes `\` to `/`, strips the trailing `/`, and lowercases. This can match falsely on case-sensitive paths.
- `renderUsageBarNow` passes `{ ...usage, session }` to `renderUsageStatusItem`. `wireUsageRefresh` re-renders when `focused_pane_id` changes.
- The ctx rule: `renderUsageStatusItem` shows `ctx NN%` for kinds `pane` and `cwd`. It hides ctx for kind `latest`, and when `context.used_pct` is `null`.
- The model rule: `renderUsageStatusItem` shows `model.display_name` (for example `Opus 5.5`) as a `.usage-model` badge. The badge is the first child, left of the pulse icon. It uses the same kinds as ctx. It hides when the trimmed name is empty.
- The popover answers two questions: will I hit my plan limit, and which project costs the most. It starts with one sentence for each.
- The section `Will I hit my limit?` has the 5-hour row and the Weekly row, each with a meter. It shows `as of Nm ago` from `captured_at`.
- The section `Cost by project` has the period buttons `Today`, `7 days` and `30 days`. The default is 30 days. Cowbell remembers the choice until the app quits.
- The popover does not show context, session cost or lines. The status item keeps the ctx badge and the model badge.

## No data, stale, forecast
- No `five_hour` window: the item shows `5h no data` and no meter. It never draws a 0% meter.
- `captured_at` older than `USAGE_STALE_SECONDS` (15 min) adds `is-stale` (dim) and the title `as of N m ago`.
- `recordUsageSamples` (called in `appEvents.ts`) keeps up to 3600 samples (`USAGE_SAMPLE_LIMIT`) per window in memory only.
- A repeated `captured_at` or an unchanged `used_pct` is ignored. A lower `used_pct` restarts the samples.
- `fiveHourFullAt` measures the pace from the oldest sample of the last 60 min up to now. That sample must be 10 min old or more.
- It gives a time only when the rate is above 0 and 100% comes before `resets_at`. Stale data gives no time.
- The weekly window has no forecast.
- `limitAnswer` gives one sentence. The first match wins: no data, weekly limit reached, 5-hour limit reached, forecast, stale, no recent activity.
- A `Yes:` sentence gets the blocked colour. A forecast also draws a hatched mark on the 5-hour meter.

## Cost by project
- `usage_history` reads every `.jsonl` below `~/.claude/projects/`, subagent files included.
- The project is the first folder (the slug). The label is the first `cwd` of a top-level transcript. With no label, the popover shows the slug.
- A scan reads only the new complete lines of each file. A last line without a newline waits for the next scan.
- One message has many lines. Each file cursor keeps its `message.id` values, and Cowbell counts an id once across all live files.
- Each `advisor_message` iteration is a separate unit under its own model. Top-level `usage` does not include it.
- The 1h cache write comes from the `message` iterations, else from the top-level field. It is at most the cache write total. The rest is 5m.
- The price key is the model id without the date suffix. A speed other than `standard` adds `@<speed>`, which has no price.
- A prompt (input + cache read + cache write) over 100,000 tokens adds `@long`. A key without an `@long` price uses the base price.
- Totals are tokens per UTC hour, project and price key. The frontend asks for the hours since 31 days ago (`since`) and groups them into local days.
- The store is `herdr-gui/usage-history.json` below `app_data_base()` (`%APPDATA%` on Windows). Totals stay after Claude deletes a transcript.
- The store is a cache. A corrupt file or another version logs a warning and starts empty, and the next save overwrites it. The deleted-transcript days are then lost.
- Update prices only in `PRICES`. Source: https://platform.claude.com/docs/en/about-claude/pricing, read 2026-12-14. A price change also re-prices old days.
- States: loading, error with `Retry`, no transcripts, no cost in the period, ranked projects. The top 5 show, and the rest fold into one row.

## Update tap
- Both tap scripts carry the line `herdr-usage-tap v3`. It is `TAP_VERSION_MARKER` in `statusline.rs`.
- `statusline_status` returns `scriptOutdated` when the installed script lacks the marker.
- The wizard step shows an `Update tap` button when the class is `herdr` and `scriptOutdated` is true. The button asks for consent, then runs `runInstall`.
- `install_tap` on class `herdr` copies the current script and sets statusLine. It makes no new backup.
- Bump the marker in both scripts and in `statusline.rs` on each script change.

## Edges
- Cowbell never reads `~/.claude/.credentials.json` (`src-tauri/src/usage.rs:5`, `statusline.rs:5`). The file tap replaces OAuth for terms-of-service reasons (`PRODUCT.md:29`).
- The install runs only after an explicit click.
- The `Update tap` button is the only way to refresh an installed script. It shows only when the marker is missing.
- `HERDR_PANE_ID` can be stale after `pane.move` or a herdr restart. The mapping then falls back to cwd or latest. A pane id reuse can show an old session (under 24 h).
- If the legacy file is missing or invalid, `renderUsageStatusItem` shows no ctx and no model badge. The item still opens the popover, which has the button `Set up usage tap`.
- Hover opens the popover, and pointer-out closes it after 150 ms.
- Click, Enter or Space pins it and moves the focus into it. A pinned popover ignores pointer-out.
- Esc inside, an outside click, or a second click on the item closes a pinned popover.
- `parse_session_json` returns `None` when `/session` is not a JSON object. A flat v2 file therefore never parses as an empty session.

## Privacy
- Each per-session file holds the raw `statusLine` JSON. It includes `cwd`, `transcript_path` and the workspace dirs.
- The file stays in `~/.claude`. Cowbell never sends it over the wire.
- `usage.rs` extracts only the whitelisted fields.
- From transcripts, Cowbell reads only token counts, model, speed, `cwd`, ids and timestamps. It never reads message content.
- The history store stays on this machine, and Cowbell sends nothing over the wire.
- Never put `~/.claude` under git.

## Deferred
- P3 is not built: prompt cache (warm, ttl, hit ratio) and `pr` (number, url, review state). The raw stdin already holds them. Only `usage.rs` and the frontend need changes.
