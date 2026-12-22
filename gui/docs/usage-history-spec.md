# SPEC: usage history in the Cowbell usage popover

## Amendments (Opus spec review, 2026-12-14; THESE SUPERSEDE the text below)
1. Live check 1: `live_totals` also reads the real `usage-history.json` read-only and prints its total for `hour < until`. After live check 2, that total equals the fresh-scan total within $0.01. This covers the offset, cursor and reload path.
2. Step 6 verify: save `git diff -U0 src/ui/statusbar.ts` before the step. After the step, the bodies of those hunks are unchanged. Do not use `git diff --stat` for this.
3. Steps 1-2 verify: no `| grep` or `| tail` on cargo commands, or `set -o pipefail`.
4. Before step 1, run `npm run check` once in `gui/` and record the baseline.
5. Step 2 `save_store`: the temporary file name uses pid and nanoseconds, as `settings.rs` does.
6. The store is a cache. A corrupt store: log a warning, start empty, overwrite. No rename-aside, no never-overwrite error, and no tests for them.
7. `@long` tier test uses the summed iterations: add a `shortcut:` comment (pricing is per request).
8. Step 5: `escapableFromOutside: !pinned`, as the pinned agent popover does.
9. The open risk about Haiku cache tokens in the prompt length is closed: the pricing page counts them.
10. Step 10: the CHANGELOG section sits next to the uncommitted `2026-12-09` section. A commit needs `git add -p` with a manual edit.

## goal
The usage popover answers two questions and nothing else:
1. Will I hit my plan limit, and when?
2. Which project costs the most (today, 7 days or 30 days)?

## deliverables

**New files:**
- `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/usage_history.rs`: transcript scan, persisted hourly token totals, price table, the `usage_history` command, and its tests.
- `C:/Users/Reinaldo/Backend/herdr/gui/src/usageHistory.ts`: loads the history, picks the period, ranks projects, writes the cost sentence.
- `C:/Users/Reinaldo/Backend/herdr/gui/src/ui/usagePopover.ts`: the new popover (moved out of `statusbar.ts`).
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usageHistory.test.ts`
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/ui/usagePopoverPanel.test.ts`

**Clean files to change:**
- `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/usage.rs`: add `default_projects_dir`.
- `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/lib.rs`: add the module line and register the command.
- `C:/Users/Reinaldo/Backend/herdr/gui/src/usage.ts`: add the 5-hour forecast and the limit sentence; delete dead helpers.
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usage.test.ts`
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usagePopover.test.ts`: delete tests of removed helpers.
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/themes/contrast.test.ts`
- `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/areas/usage-statusline.md`
- `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/code_map.md`

**Dirty files (from the other batch) that this work must touch.** Keep the edits to the usage hunks only. If you commit, stage them with `git add -p`.
- `C:/Users/Reinaldo/Backend/herdr/gui/src/ui/statusbar.ts`: usage section only, lines 106–404. The other batch's hunks are in the agent-count and agent-popover code.
- `C:/Users/Reinaldo/Backend/herdr/gui/src/style.css`: the `#status-usage.is-actionable` rules at lines 961–970 and the `/* Usage popover */` block at lines 1283–1326 only.
- `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/ui/statusbar.test.ts`: usage describes only.
- `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/CHANGELOG.md`: add one new section at the top.

**Must stay untouched:**
- herdr core (repo-root `src/`).
- These dirty files: `appStatusBar.ts`, which already passes `onSetup`; `appEvents.ts`; `settings.rs`; `commands.rs`; `platform_win32.rs`; `platform_macos.rs`; `notify.rs`; `conn.rs`; `memory.rs`.
- `Cargo.toml`, `Cargo.lock` and `package.json`: no new dependency.
- `capabilities/*.json`: app commands need no ACL, per `capabilities/default.json`.
- `docs/next`, `CHANGELOG.md` and the repo-root README.

Do not commit unless the user asks.

## contracts

**Tauri command.** Source: the existing `ApiError` (`commands.rs:185-189`, pub fields). Tauri 2 converts argument names to camelCase; the evidence is `needs_you` ↔ `needsYou` at `src/appDoneNotifications.ts:89`.
```rust
#[tauri::command]
pub async fn usage_history(since: String) -> Result<HistoryReply, ApiError>
```
JS call: `invoke<HistoryReply>("usage_history", { since })`.
- `since` is a UTC hour key `"YYYY-MM-DDTHH"`, for example `new Date(Date.now() - 31*86_400_000).toISOString().slice(0, 13)`.
- Rows are returned when `hour >= since` (string compare).

**Reply JSON:**
```json
{ "labels": { "<slug>": "<first cwd of a top-level transcript>" },
  "rows": [ { "hour": "2026-12-14T08", "project": "<slug>", "usd": 1.2345, "unpriced": 0 } ] }
```

**Errors** (`ApiError {code, message}`):
- `"io_error"` when the projects folder exists but cannot be listed.
- `"io_error"` when the store file cannot be read (not NotFound) or cannot be moved aside.
- `"internal"` on a `spawn_blocking` join error.
- A missing `~/.claude/projects` is NOT an error. It gives the stored rows only.

**Store file:** `crate::settings::app_data_base().join("herdr-gui").join("usage-history.json")`. That is `%APPDATA%\herdr-gui\usage-history.json` on Windows and `~/Library/Application Support/herdr-gui/` on macOS (`settings.rs:130-134`, `platform_*.rs:28`). Schema:
```json
{ "version": 1,
  "files":  { "<path relative to projects dir>": { "offset": 123, "ids": ["msg_…"] } },
  "labels": { "<slug>": "<cwd>" },
  "hours":  { "2026-12-14T08": { "<slug>": { "<price key>": { "messages":1,"input":0,"output":0,"cache_read":0,"cache_write_5m":0,"cache_write_1h":0 } } } } }
```

**Transcript fields read.** All verified live on 2026-12-14:
- Top level: `type`, `timestamp` (24-character ISO UTC ending in `Z`), `cwd`.
- `message.id`, `message.model`.
- `message.usage.{input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation.ephemeral_1h_input_tokens, speed, iterations[]}`.
- `iterations[].{type: "message"|"advisor_message", model (advisor only), input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation.ephemeral_1h_input_tokens}`.

**Price table.** It lives in `usage_history.rs`, and this table is the one place to update prices.
- Source: https://platform.claude.com/docs/en/about-claude/pricing, "Model pricing" table, read 2026-12-14.
- Ids marked "seen" appeared in local transcripts. The others follow the `claude-<family>-<major>-<minor>` pattern and are unverified. A wrong id only makes its messages unpriced, and the footnote shows the count.
- Copy this exactly:
```rust
/// USD per million tokens: [input, cache write 5m, cache write 1h, cache read, output].
/// Source: https://platform.claude.com/docs/en/about-claude/pricing ("Model pricing"), read 2026-12-14.
/// Update prices here. Totals are stored as tokens, so the next read re-prices all history.
/// "seen" ids appeared in local transcripts on 2026-12-14; the others follow the naming pattern, unverified.
const PRICES: &[(&str, [f64; 5])] = &[
    ("claude-fable-5-2", [8.0, 10.0, 16.0, 0.20, 40.0]),       // seen
    ("claude-fable-5-1", [10.0, 12.5, 20.0, 0.25, 50.0]),      // seen
    ("claude-fable-5", [10.0, 12.5, 20.0, 1.0, 50.0]),
    ("claude-opus-5-5", [4.0, 5.0, 8.0, 0.20, 20.0]),          // seen
    ("claude-opus-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-8", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-7", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-6", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-1", [15.0, 18.75, 30.0, 1.50, 75.0]),
    ("claude-opus-4", [15.0, 18.75, 30.0, 1.50, 75.0]),
    ("claude-sonnet-5-5", [2.0, 2.5, 4.0, 0.10, 10.0]),        // seen
    ("claude-sonnet-5", [2.0, 2.5, 4.0, 0.20, 10.0]),
    ("claude-sonnet-4-6", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-sonnet-4-5", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-sonnet-4", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-haiku-5-5", [0.10, 0.125, 0.20, 0.01, 0.50]),     // seen; prompts up to 100k tokens
    ("claude-haiku-5-5@long", [0.50, 0.625, 1.0, 0.05, 2.50]), // prompts over 100k tokens
    ("claude-haiku-4-5", [1.0, 1.25, 2.0, 0.10, 5.0]),         // seen as claude-haiku-4-5-20251001
];
```
Mythos, fast mode and US-only `inference_geo` (1.1x) are left out. A non-standard speed becomes unpriced.

**TS exports.** Signatures are exact. Bodies are in the steps.
- `src/usage.ts`:
  - `PACE_WINDOW_SECONDS = 3600`
  - `PACE_MIN_SPAN_SECONDS = 600`
  - `fiveHourFullAt(samples: readonly UsageSample[], window: UsageWindow, capturedAt: number|null, now: number): number|null`
  - `fiveHourFullAtNow(window: UsageWindow|null, capturedAt: number|null, now: number): number|null`
  - `interface LimitAnswer { text: string; hit: boolean }`
  - `limitAnswer(usage: UsageState, fullAt: number|null, now: number): LimitAnswer`
- `src/usageHistory.ts`:
  - `HistoryRow`, `HistoryReply`
  - `CostPeriod = 1|7|30`
  - `ProjectCost {project, name, path: string|null, usd}`
  - `CostSummary {projects, totalUsd, unpriced, hasAnyData}`
  - `CostLoad = {state:"loading"} | {state:"error"; message} | {state:"ready"; summary}`
  - `loadUsageHistory(nowMs?)`, `periodStartMs(period, nowMs)`, `projectName(path)`, `summarizeCost(reply, period, nowMs)`, `costAnswer(load, period)`
- `src/ui/usagePopover.ts`:
  - `renderUsageMeterInto(container, className, pct): HTMLElement`
  - `openUsagePopover(overlayRoot, anchor, usage, now, options: UsagePopoverOptions): () => void`
  - `interface UsagePopoverOptions { pinned: boolean; onSetup?(): void; onEnter?(): void; onLeave?(): void; onEscape?(): void; onClose?(): void }`

## edge cases
- **Missing `~/.claude/projects`.** Returns an empty walk and the stored hours still show. The home dir falls back as in `usage.rs:120-128`.
- **Live session writing a partial last line.** A chunk without a trailing `\n` is not consumed and the offset stays before it. Live: this session appended during every scan.
- **File shrank below its saved offset.** Re-read from 0. The file's saved `ids` prevent double counting.
- **One message on many lines.** Live: 18,228 ids repeat inside one file, up to 27 lines each, with identical usage. Dedupe by `message.id`.
- **Copied history.** Live: 59 ids appear in two files (resume/fork). The global seen set is the union of all live files' `ids`.
- **Copy outlives its source.** When the source transcript is deleted, its ids leave the set, but the copy keeps the same ids in its own cursor. It is still not double counted.
- **`iterations` missing.** Live: 34 lines. Use top-level fields only.
- **`<synthetic>` model.** Live: 12 lines. Skip it, and do not count it as unpriced. Also skip any unit whose token fields are all zero.
- **Date-suffixed model id.** Live: `claude-haiku-4-5-20251001`. Strip `-\d{8}`.
- **`speed` other than `"standard"`.** Live: none, all 52,687 are standard. The key gets `@<speed>`, which makes it unpriced.
- **Corrupt store or wrong `version`.** Rename it to `usage-history.json.corrupt-<unix secs>`, then start empty. If the rename fails, return an error and never overwrite. A read error other than NotFound also returns an error and never overwrites. Reason: the file is the only copy of days older than the transcripts.
- **Status `ok` with both windows null** (the status item shows "5h no data", `statusbar.ts:359-362`). Show the answer "No limit data from Claude Code yet." and no setup button.
- **5-hour window past `resets_at`.** The row shows `-- (reset)` (`usage.ts:163-167`) and there is no forecast.
- **`used_pct` clamped to 100** (`usage.rs:150-152`). A value `>= 100` counts as reached.
- **Stale data.** `USAGE_STALE_SECONDS` is 900 (`usage.ts:252`): no forecast.
- **A lower pct restarts the samples** (`usage.ts:281`).
- **Samples live in memory only** (`usage.ts:300`). After an app restart, there is no forecast for 10 minutes or more.
- **Popover closed before the history resolves.** Check `popover.isConnected` before rendering.
- **Hover spam opens many scans.** A static `SCAN_LOCK` serializes them.
- **Dev and release builds share `%APPDATA%\herdr-gui`.** The last writer wins. Each file write is self-consistent (cursors and totals together), so there is no double count.
- **Half-hour UTC offsets.** An hour bucket is credited by its UTC start, so up to 30 min can shift across local midnight. Mark it with a `shortcut:` comment.
- **A project with only subagent files left.** It has no label, so the UI shows the slug.
- **Long project names.** Ellipsis plus `title` = full path.
- **Temp-dir sessions are separate projects** (for example `...-remember-summarizer-cwd--…`). That is correct ("all sessions"); they usually fold into "N more projects".

## counterintuitive (each verified)
1. **Scale.** 916 `.jsonl`, 1.93 GB: 544 MB top-level plus 1,375 MB in `<slug>/<session>/subagents/*.jsonl`. Two thirds of assistant lines are subagent lines (`isSidechain` true 35,346 of 52,466). They are not copies of parent lines, since only 59 ids cross files. Include subagents.
2. **Advisor tokens are outside top-level `usage`.** In 2,494 messages with several iterations, top-level input and output equal the sum of the `type:"message"` iterations. In the 482 deduped advisor messages, cache read and cache write also equal that sum. Add each `type:"advisor_message"` iteration under its own `model` (live: `claude-opus-5-5`).
3. **Top-level `cache_creation.{5m,1h}` does not always add up to `cache_creation_input_tokens`.** 483 messages fail, 468 of them with advisor iterations. The executor iterations' own splits add up to the total in all but 1. Rule, per billable unit:
   - total = that unit's `cache_creation_input_tokens`.
   - 1h for the executor unit = the sum of `iterations[type=="message"].cache_creation.ephemeral_1h_input_tokens` when such entries exist, else the top-level `cache_creation.ephemeral_1h_input_tokens`.
   - 1h for an advisor unit = its own `ephemeral_1h_input_tokens`.
   - Clamp 1h to the total, then 5m = total − 1h.
4. **The Haiku 5.5 long tier is common.** 710 of 1,216 unique requests have input + cache read + cache write over 100,000 tokens. Their rate is 5x. Tag `@long` per request in the store key (any model) and price with a fallback to the base key. That keeps price edits retroactive.
5. **Cache reads are not 0.1x.** Opus and Sonnet 5.5 read at 0.05x of input, and Fable 5.1 and 5.2 at 0.025x. Table values come straight from the page, not from a multiplier.
6. **Project = slug folder, not the per-line `cwd`.** For 190 of 190 top-level files, the slug equals the first `cwd` with every non-alphanumeric character turned into `-`. Later `cwd` values move into subfolders on 13,692 lines. 155 subagents start in a different `cwd` from their parent. The slug key also credits subagents to the parent project with no extra code. The label is the first `cwd` of a top-level file.
7. **No timezone in Rust.** Timestamps are UTC. Rust std has no local timezone and the crate has no chrono or time dependency. Bucket by `timestamp[..13]`, the UTC hour, which needs no date math. TS rolls hours into local days, and its `Date` handles DST. Measured: 893 hour rows against 308 day rows per 30 days.
8. **Prefilter on `"assistant"`.** Then confirm the parsed top-level `type`. The exact `"type":"assistant"` also had 0 misses, but the looser match survives spacing changes. Release timing: 1.2 s for 1.93 GB with the loose filter, 1.4–1.8 s with the exact one (files already in memory). No byte progress is needed.
9. **Dedupe state lives per file.** Each cursor stores the ids its file contained. When Claude deletes a transcript, its ids go with it, so there is no date math and no age window.
10. **Current UI facts:**
    - Missing or invalid status only opens setup (`statusbar.ts:298-315, 329-342`).
    - Focus opens and blur closes (`statusbar.ts:284-285`), so Tab cannot reach buttons.
    - The router closes an overlay on Esc only while the terminal capture has focus (`keyboard/routing.ts:139-150`), so a pinned popover needs its own Esc handler.
11. **The old ETA overstates pace.** `addUsageSample` drops flat readings (`usage.ts:278-284`), and `formatBurnEta` measures first to last rising sample. The new forecast measures from the oldest sample of the last hour up to `now`, at the current reading.
12. **Decision: the THIS PANE / LAST ACTIVE SESSION block and the statusline `Today` row leave the popover.** "Nothing else"; a second "today" figure would contradict the transcript cost. The status item keeps the ctx and model badges.
13. **Contrast.** `herdr.danger` is under 3:1 on `editorHoverWidget.background` in Dark Modern, One Dark Pro and Dracula (2.80–2.97). `herdr.status.blocked` is 6.25–9.92 in all six bundled themes. Draw the hatch with blocked over the popover background.

## rejected alternative
Local-day buckets computed in Rust from a UTC offset sent by the frontend. It lost for three reasons:
- DST changes and travel shift ingested days.
- It needs calendar math in Rust with no date crate.
- The offset becomes part of the stored data.

UTC hour keys are a 13-character slice, the frontend `Date` handles DST, and the cost is about 3x the rows (still under 1k per month).

## acceptance

**Offline:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && npm run check
```
This runs fmt, clippy `-D warnings`, `cargo test --workspace`, `tsc --noEmit` and `vitest run`. Expected: exit 0.

**Live check 1: data parity to the cent.** The cutoff hour removes drift from sessions that are still writing.
1. Save the script below as `<your scratchpad>/ref_until.py`.
2. Run:
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui
U=$(python -c "import datetime;print(datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H'))")
HERDR_USAGE_UNTIL=$U cargo test -p herdr-gui live_totals -- --ignored --nocapture 2>&1 | grep -E "^(total|scan_ms)"
python -I <your scratchpad>/ref_until.py "$U"
```
Expected: both print `total <usd> unpriced <n>` with the same `unpriced` and usd within $0.01. `scan_ms` comes from a debug build and is for information only. Per-project totals may differ only for the 59 cross-file ids. Do not hardcode a baseline: the totals move every hour. On 2026-12-14 with cutoff `2026-12-14T08`, the script printed `total 1952.49 unpriced 0`.
```python
# Reference total for the usage_history live check: python -I ref_until.py <UTC hour, e.g. 2026-12-14T09>
# Sums assistant messages before the cutoff hour. Prints one line and no transcript content.
import json, os, re, sys
UNTIL = sys.argv[1]
P = {  # USD per MTok: input, cache write 5m, cache write 1h, cache read, output. Same table as usage_history.rs.
    "claude-fable-5-2": (8, 10, 16, 0.20, 40), "claude-fable-5-1": (10, 12.5, 20, 0.25, 50),
    "claude-fable-5": (10, 12.5, 20, 1, 50), "claude-opus-5-5": (4, 5, 8, 0.20, 20),
    "claude-opus-5": (5, 6.25, 10, 0.50, 25), "claude-opus-4-8": (5, 6.25, 10, 0.50, 25),
    "claude-opus-4-7": (5, 6.25, 10, 0.50, 25), "claude-opus-4-6": (5, 6.25, 10, 0.50, 25),
    "claude-opus-4-5": (5, 6.25, 10, 0.50, 25), "claude-opus-4-1": (15, 18.75, 30, 1.50, 75),
    "claude-opus-4": (15, 18.75, 30, 1.50, 75), "claude-sonnet-5-5": (2, 2.5, 4, 0.10, 10),
    "claude-sonnet-5": (2, 2.5, 4, 0.20, 10), "claude-sonnet-4-6": (3, 3.75, 6, 0.30, 15),
    "claude-sonnet-4-5": (3, 3.75, 6, 0.30, 15), "claude-sonnet-4": (3, 3.75, 6, 0.30, 15),
    "claude-haiku-5-5": (0.10, 0.125, 0.20, 0.01, 0.50), "claude-haiku-5-5@long": (0.50, 0.625, 1, 0.05, 2.50),
    "claude-haiku-4-5": (1, 1.25, 2, 0.10, 5),
}
root = os.path.expanduser("~/.claude/projects")
seen, usd, unpriced = set(), 0.0, 0
def g(d, k): return (d or {}).get(k) or 0
def add(model, speed, u, h1):
    global usd, unpriced
    total = g(u, "cache_creation_input_tokens"); h1 = min(h1, total)
    t = (g(u, "input_tokens"), total - h1, h1, g(u, "cache_read_input_tokens"), g(u, "output_tokens"))
    if model == "<synthetic>" or not any(t): return
    key = re.sub(r"-\d{8}$", "", model or "unknown")
    if speed and speed != "standard": key += "@" + speed
    if t[0] + t[1] + t[2] + t[3] > 100_000: key += "@long"
    p = P.get(key) or (P.get(key[:-5]) if key.endswith("@long") else None)
    if p is None: unpriced += 1
    else: usd += sum(a * b for a, b in zip(t, p)) / 1e6
for dp, _, fns in os.walk(root):
    for fn in fns:
        if not fn.endswith(".jsonl"): continue
        with open(os.path.join(dp, fn), encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if not line.endswith("\n") or '"assistant"' not in line: continue
                o = json.loads(line); ts = o.get("timestamp") or ""
                if o.get("type") != "assistant" or len(ts) < 13: continue
                m = o.get("message") or {}; u = m.get("usage") or {}; mid = m.get("id")
                if mid in seen: continue
                if mid: seen.add(mid)
                if ts[:13] >= UNTIL: continue
                its = u.get("iterations") if isinstance(u.get("iterations"), list) else []
                ex = [x for x in its if x.get("type") == "message"]
                h1 = sum(g(x.get("cache_creation"), "ephemeral_1h_input_tokens") for x in ex) if ex else g(u.get("cache_creation"), "ephemeral_1h_input_tokens")
                add(m.get("model"), u.get("speed"), u, h1)
                for x in its:
                    if x.get("type") == "advisor_message":
                        add(x.get("model"), None, x, g(x.get("cache_creation"), "ephemeral_1h_input_tokens"))
print(f"total {usd:.2f} unpriced {unpriced}")
```

**Live check 2: GUI.** About 5 minutes.
1. Run `npm run tauri dev`.
2. Hover the usage item. The popover opens. The cost section shows "Reading Claude transcripts…" on the first open of the app run, then ranked rows.
3. Click the item. Focus moves into the popover, Tab reaches the period buttons, and Today / 7 days / 30 days changes the rows with no new "Reading". Esc closes it and focus lands on the usage item.
4. Check that `%APPDATA%\herdr-gui\usage-history.json` exists.
5. Check that `%LOCALAPPDATA%\herdr-gui\logs\herdr-gui.log` has a line `usage history scan` with `elapsed_ms`.
6. Rename `~/.claude/herdr-usage.json` temporarily. The item reads "Claude usage: waiting", and a click opens the panel with "Set up usage tap" and live cost. Restore the file.

## ui direction
- **Direction:** 1 "Popover, grown" (`docs/usage-history-directions.html`), with the council fixes overriding the mockup.
- **Tone** (from the mockup): Energy 3/10 (only a real hit raises colour), Completeness 9/10, Density 7/10, Weight 3/10 (hairlines, no cards), Formality 8/10 (money and time stated plainly).
- **Skeleton:**
  - Width 340px, `max-height: min(520px, calc(100vh - 80px))`, scrolls. Anchored as today (right and bottom of the item).
  - Answers block: two one-sentence lines (limit, cost). The limit line gets `.is-hit` (blocked colour, 600 weight) when it says "Yes".
  - Section "Will I hit my limit?" with `as of Nm ago` on the right:
    - 5-hour row: `62% · resets in 2h10m`, then a meter. When a forecast exists, a hatched mark runs from used% to 100%.
    - Weekly row: `41% · resets Thu 09:00`, then a meter with no mark.
    - No limit data: a hint line, plus the `Set up usage tap` button (`btn btn--primary`) when the status is missing or invalid.
  - Divider (`--editorHoverWidget-border`).
  - Section "Cost by project" with period buttons on the right: `Today | 7 days | 30 days`, `role=group`, `aria-pressed`, default 30 and remembered for the app run.
    - Top 5 projects: name (ellipsis, `title` = path), amount (nowrap, tabular-nums), share bar relative to the top project.
    - Then `N more projects` with the summed amount.
    - Footnote.
- **Type:** inherited 12px UI font, `font-variant-numeric: tabular-nums` on amounts and percents, footnote 11px.
- **Colours** (tokens only, no hex):
  - `--foreground`; `--descriptionForeground` (hints, footnote, header meta).
  - `--herdr-status-working` (meters).
  - `--herdr-status-blocked` (Yes line, projection hatch). The hatch is `repeating-linear-gradient(135deg, var(--herdr-status-blocked) 0 2px, var(--editorHoverWidget-background) 2px 4px)`, so its contrast is exactly blocked against the hover background, at least 6.25:1.
  - `--errorForeground` (error text).
  - `--list-activeSelectionBackground` / `--list-activeSelectionForeground` (pressed period).
  - `--list-hoverBackground` (project row hover).
  - `--focusBorder` (`:focus-visible` outline).
- **States** (all must render; answer line / body):

| State | Answer line | Body |
|---|---|---|
| full | "Yes: 5-hour full around 16:26 at the recent pace." or a "No forecast…" line | ranked rows and footnote |
| loading (no cached reply this app run) | "Reading Claude transcripts…" | `role=status`: "Reading Claude transcripts…" / "The first read takes longest." |
| no transcripts at all | "No Claude transcripts on this machine yet." | "Projects appear after your first Claude session." |
| no cost in period | "No Claude cost today." / "…in the last 7 days." | "No Claude cost in this period." |
| error | "Cannot read Claude transcripts." | `role=alert`: the ApiError message / "Limits are still live. Saved totals are kept." / `Retry` (`btn`) |
| no limit data (missing) | "No limit data yet." | "Claude's statusline sends it after a reply." + setup button |
| no limit data (invalid) | "Limit data is unreadable." | same hint + setup button |
| ok with no windows | "No limit data from Claude Code yet." | no button |
| 100% reached | "Yes: 5-hour limit reached, resets in 1h12m." | — |
| weekly-only hit | "Yes: weekly limit reached, resets Thu 09:00." (wins over 5-hour) | — |
| stale samples | "No forecast: last limit data 42m ago." | — |
| idle / no forecast | "No forecast: not enough recent activity." | — |

- **Footnote:** "Estimate from local Claude transcripts, not your bill." Append " N message(s) unpriced (unknown model)." when N > 0.
- **Interaction:**
  - Hover opens unpinned, and pointer-out closes after 150 ms (as today).
  - Click, Enter or Space opens pinned: focus moves to the popover root (`role=dialog`, `aria-label="Claude usage"`, `tabIndex=-1`).
  - Pinned ignores pointer-out. An outside mousedown (not popover, not item) closes it. Esc inside closes it and focuses the item. Click or Enter on the item while pinned closes it.
  - The item has `role=button`, `aria-haspopup=dialog` and `aria-expanded`.
  - Focus and blur on the item do nothing.

## smallest-change check
- Step 1: `home_dir` is private, so one 3-line function beside `default_sessions_dir` beats changing visibility or adding a second home lookup.
- Step 2: a new module is unavoidable, because nothing parses transcripts or persists totals. It reuses `serde_json`, `tracing`, `ApiError`, `settings::app_data_base` and the temp-dir test pattern from `usage.rs`, with no new crate and no platform code.
- Step 3: the forecast must replace the ETA, which overstates pace and projects weekly. Adding beside the old code keeps every step compiling.
- Step 4: cost ranking is new logic. It is a pure module so it can be tested without the DOM.
- Step 5: the popover must be rewritten anyway. A new file keeps the dirty `statusbar.ts` diff small.
- Step 6: the interaction fixes (pin, Esc, no-data open) live in `wireUsageItemInteractions`; there is no smaller place.
- Step 7: pure deletion of helpers made dead by step 6.
- Step 8: the CSS for the new elements, and deletion of now-dead rules.
- Step 9: one test proves the 3:1 requirement for every bundled theme.
- Step 10: the wiki rule in the gui `CLAUDE.md`.

## Steps

### step 1: add the transcripts folder path
- **files:** `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/usage.rs`
- **edit:** old text:
```rust
pub fn default_sessions_dir() -> PathBuf {
    home_dir().join(".claude").join("herdr-usage")
}
```
new text:
```rust
pub fn default_sessions_dir() -> PathBuf {
    home_dir().join(".claude").join("herdr-usage")
}

/// `~/.claude/projects/`: Claude Code transcripts, one folder per project.
pub fn default_projects_dir() -> PathBuf {
    home_dir().join(".claude").join("projects")
}
```
- **lines:** +5
- **exec:** mechanical. The exact anchor and text are given.
- **verify:** `cd C:/Users/Reinaldo/Backend/herdr/gui && cargo check -p herdr-gui 2>&1 | tail -1`. Expected: `Finished ...`.

### step 2: transcript scan, store, pricing and command (Rust)
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/usage_history.rs` (new)
  - `C:/Users/Reinaldo/Backend/herdr/gui/src-tauri/src/lib.rs`
- **edit, `lib.rs`:**
  - `pub mod usage;` → `pub mod usage;` + newline + `pub mod usage_history;`
  - In `invoke_handler`, `            statusline::statusline_undo,` → the same line + newline + `            usage_history::usage_history,`
- **edit, `usage_history.rs`.** Module doc: per-project Claude cost from local transcripts; never reads message content; never sends anything over the wire.
  - **Types** (serde derive). Keep them private except the command:
    - `Tokens {messages, input, output, cache_read, cache_write_5m, cache_write_1h: u64}`
    - `FileCursor {offset: u64, ids: BTreeSet<String>}`
    - `Store {version: u32, files: BTreeMap<String, FileCursor>, labels: BTreeMap<String,String>, hours: BTreeMap<String, BTreeMap<String, BTreeMap<String, Tokens>>>}`
    - `HourRow {hour, project, usd: f64, unpriced: u64}` and `HistoryReply {labels, rows}`
    - Raw serde structs for the line, every number `Option<u64>` so a `null` does not reject the line:
      - `RawLine {type→kind, timestamp, cwd, message}`
      - `RawMessage {id, model, usage}`
      - `RawUsage {input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation: Option<{ephemeral_1h_input_tokens}>, speed, iterations: Option<Vec<RawIteration>>}`
      - `RawIteration {type→kind, model, the same 4 token fields, cache_creation}`
  - **Constants:**
    - `STORE_VERSION: u32 = 1`
    - `LONG_PROMPT_TOKENS: u64 = 100_000` (comment: the Haiku 5.5 long tier on the pricing page; "prompt" = input + cache read + cache write)
    - `static SCAN_LOCK: std::sync::Mutex<()> = Mutex::new(())`
    - `PRICES` exactly as in contracts.
  - **`fn default_store_path() -> PathBuf`:** `crate::settings::app_data_base().join("herdr-gui").join("usage-history.json")`
  - **`fn load_store(path) -> std::io::Result<Store>`:**
    - NotFound → `Store::default()`.
    - Any other read error → `Err`.
    - Parse error or `version != STORE_VERSION` → `tracing::warn!`, rename to `<file>.corrupt-<unix secs>` (a rename error → `Err`), then `Ok(Store::default())`.
  - **`fn save_store(path, &Store) -> io::Result<()>`:** `create_dir_all(parent)`, set `version = STORE_VERSION`, `serde_json::to_vec` (compact), write `<path>.tmp`, `rename` over.
  - **`fn scan(projects: &Path, store: &mut Store) -> io::Result<bool>`.** Returns whether anything changed.
    - R1: Walk recursively with `DirEntry::file_type` (no symlink follow). Keep regular files ending `.jsonl`. Key = relative path (`to_string_lossy`), slug = first component, top-level = exactly 2 components. NotFound on the root → empty walk. Another error on the root → `Err`. An error in a subfolder → warn and skip it.
    - R2: Drop cursors whose file is gone (changed = true).
    - R3: `seen` = union of all cursors' `ids`.
    - R4: Per file: `len` from metadata. Skip when `len == offset`. `len < offset` → `offset = 0`, keep `ids`. Seek to `offset`, `BufReader::read_until(b'\n')`, and stop at EOF or a chunk without a trailing `\n` (partial, not consumed). For each complete line, `offset += n` and changed = true. On an I/O error, warn, keep the offset of the last complete line, and go to the next file.
    - R5, per line:
      - `str::from_utf8`, else skip.
      - `contains("\"assistant\"")`, else skip.
      - `serde_json::from_str::<RawLine>`, else skip.
      - `kind == Some("assistant")`, else skip.
      - The hour key `ts[..13]` needs `len >= 13`, `b[4]==b'-'`, `b[7]==b'-'`, `b[10]==b'T'`, else skip.
      - If top-level, the slug has no label and `cwd` is non-empty → insert the label.
      - If `message.id` is Some: when it is in `seen`, insert it into this cursor's `ids` and skip the line; else insert it into both and continue. Messages without an id are counted with no dedupe.
    - R6, units:
      - Executor unit = top-level usage, `model = message.model` or `"unknown"`, `speed = usage.speed`, with the 1h rule from counterintuitive item 3.
      - Each `iterations[type=="advisor_message"]` is a unit: `model = iteration.model` or `"unknown"`, speed None, its own total and 1h.
      - Skip a unit when `model == "<synthetic>"` or input, output, cache read and cache write total are all 0.
    - R7, key = `price_key(model, speed, input + cache_read + cache_write_total)`:
      - Strip the `-\d{8}` suffix.
      - Push `@<speed>` when speed is Some and not `"standard"`.
      - Push `@long` when prompt > `LONG_PROMPT_TOKENS`.
      - Then `hours[hour][slug][key] += unit`, with `messages += 1`.
  - **`fn price(key) -> Option<&[f64;5]>`:** the exact key, else `key.strip_suffix("@long")`. Cost = `(input*p0 + w5m*p1 + w1h*p2 + read*p3 + output*p4) / 1e6`.
  - **`fn reply(store, since) -> HistoryReply`:**
    - For each `hours.range(since..)` and each slug: `usd` = sum of the priced keys, `unpriced` = sum of `messages` of unpriced keys.
    - Skip the row when both are 0.
    - `labels = store.labels.clone()`.
  - **`fn run(projects, store_path, since) -> Result<HistoryReply, ApiError>`:**
    - Lock `SCAN_LOCK` (`unwrap_or_else(PoisonError::into_inner)`).
    - `load_store` (`Err` → `ApiError{code:"io_error", message: format!("Cannot read {}: {e}", path.display())}`).
    - `scan` (same mapping with the projects path).
    - If changed, `save_store`; on error, `tracing::warn!` and still reply.
    - `tracing::info!(files, changed, elapsed_ms, "usage history scan")`.
  - **Command:** `tokio::task::spawn_blocking(move || run(&crate::usage::default_projects_dir(), &default_store_path(), &since)).await` with a join error → `ApiError{code:"internal",..}`.
  - No `unwrap()` outside tests.
  - **Tests** in `#[cfg(test)] mod tests`. Use a unique temp dir per test as in `usage.rs:409-417`, and a helper that writes compact assistant lines:
    - `dedups_repeated_lines_of_one_message`
    - `dedups_a_message_copied_into_a_second_file`
    - `a_copy_stays_deduped_after_the_source_file_is_deleted`
    - `counts_advisor_iterations_under_their_own_model`
    - `takes_the_1h_split_from_executor_iterations_and_clamps_it`
    - `tags_long_prompts_and_prices_haiku_long_tier`: Sonnet `@long` falls back to the base price.
    - `strips_a_date_suffix_and_skips_synthetic_and_zero_units`
    - `a_non_standard_speed_is_unpriced`
    - `opus_5_5_one_million_of_each_category_costs_37_20`: 4 + 5 + 8 + 0.2 + 20.
    - `leaves_a_partial_last_line_for_the_next_scan`
    - `rereads_a_truncated_file_without_double_counting`
    - `an_unchanged_file_reports_no_change`
    - `labels_a_project_from_its_top_level_file_only`
    - `keeps_hours_after_the_transcripts_are_deleted`
    - `a_corrupt_store_is_moved_aside_not_overwritten`
    - `reply_filters_by_since_and_sums_per_project`
    - `a_missing_projects_dir_is_empty_not_an_error`
    - `#[ignore = "reads the real ~/.claude/projects"] fn live_totals()`:
      - `until = env HERDR_USAGE_UNTIL` or `"9999"`.
      - Scan `default_projects_dir()` into `Store::default()` with no save.
      - Sum `reply(&store, "")` rows with `hour < until`.
      - `println!("scan_ms {}")` and `println!("total {usd:.2} unpriced {n}")`.
- **lines:** about +430 (about 230 code and 200 tests), +2 in `lib.rs`
- **exec:** judgment. New file, serde shapes, error mapping and test fixtures are the executor's to write.
- **verify:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && cargo test -p herdr-gui usage_history 2>&1 | grep "test result" && cargo clippy -p herdr-gui -- -D warnings 2>&1 | tail -1
```
Expected: `test result: ok. 17 passed; 0 failed; 1 ignored` (the count may differ, but 0 failed and 1 ignored), then `Finished ...`.

### step 3: 5-hour forecast and limit sentence (added beside the old ETA for now)
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src/usage.ts`
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usage.test.ts`
- **edit, `usage.ts`.** Append after `burnEtaFor`:
  - `PACE_WINDOW_SECONDS = 60 * 60`, `PACE_MIN_SPAN_SECONDS = 10 * 60`.
  - `fiveHourFullAt`:
    - Return null if `capturedAt === null`, `isUsageStale(capturedAt, now)`, `window.resets_at < now` or `window.used_pct >= 100`.
    - `first = samples.find(s => s.t >= now - PACE_WINDOW_SECONDS)`. Return null if there is none or `now - first.t < PACE_MIN_SPAN_SECONDS`.
    - `rate = (window.used_pct - first.pct) / (now - first.t)`. Return null if `<= 0`.
    - `fullAt = now + (100 - window.used_pct) / rate`. Return it when `< window.resets_at`, else null.
    - Doc comment, one line: the pace ends at `now`, because flat readings are dropped and idle sends none.
  - `fiveHourFullAtNow(window, capturedAt, now)` reads `usageSamples.five_hour` and returns null with no window.
  - Private `formatHourMinute(epochSeconds)` → local `"HH:MM"`.
  - `limitAnswer`: first match wins. "Active" = `resets_at >= now`. Strings are exact:
    1. `status==="missing"` → `"No limit data yet."`
    2. `status==="invalid"` → `"Limit data is unreadable."`
    3. Both windows null → `"No limit data from Claude Code yet."`
    4. Weekly active and `>= 100` → `` `Yes: weekly limit reached, resets ${formatClockTime(resets_at)}.` `` (hit)
    5. 5-hour active and `>= 100` → `` `Yes: 5-hour limit reached, resets in ${formatDuration(resets_at - now)}.` `` (hit)
    6. `fullAt !== null` → `` `Yes: 5-hour full around ${formatHourMinute(fullAt)} at the recent pace.` `` (hit)
    7. `captured_at !== null` and stale → `` `No forecast: last limit data ${formatAgo(now - captured_at)}.` ``
    8. Otherwise `"No forecast: not enough recent activity."`
- **edit, `usage.test.ts`.** Add `describe("fiveHourFullAt")`:
  - Projects within the window. Example: 10% at now−1200 and current 30% gives 1%/min, so full at now+4200.
  - null for a span under 10 min.
  - null for samples older than 1 h.
  - null for flat (rate 0).
  - null after the reset.
  - null when stale.
  - null at 100%.
  - Idle time lowers the pace: the same samples with `now` 20 min later give a later `fullAt` or null.
- **edit, `usage.test.ts`.** Add `describe("limitAnswer")`: one case per row above. The weekly hit wins when both windows are at 100. The Yes texts name the window.
- **lines:** about +55 in `usage.ts`, about +90 in tests
- **exec:** judgment. New logic and tests.
- **verify:** `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/usage.test.ts && npx tsc --noEmit`. Expected: all tests pass; tsc prints nothing.

### step 4: cost period, ranking and sentence (TS)
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src/usageHistory.ts` (new)
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usageHistory.test.ts` (new)
- **edit.** Header comment: the backend `usage_history.rs` parses and prices; this module picks a period and ranks.
  - `import { invoke } from "@tauri-apps/api/core"`. Do NOT use `invokeSafe`, because it raises a toast; the panel shows its own error.
  - `loadUsageHistory(nowMs = Date.now())` → `invoke<HistoryReply>("usage_history", { since: new Date(nowMs - 31 * 86_400_000).toISOString().slice(0, 13) })`
  - `periodStartMs(period, nowMs)`: local midnight `period - 1` days back (`setHours(0,0,0,0)`, then `setDate(getDate() - (period - 1))`).
  - `projectName(path)`: last non-empty segment split on `/` or `\`.
  - `summarizeCost(reply, period, nowMs)`:
    - Keep rows with `Date.parse(`${row.hour}:00:00Z`) >= periodStartMs(...)`. Add the comment `// shortcut: an hour bucket counts by its UTC start, so half-hour time zones shift up to 30 min across local midnight; use finer buckets if that matters.`
    - Sum `usd` per project and `unpriced` overall.
    - Keep projects with `usd >= 0.005`, sorted descending.
    - `name = labels[project] ? projectName(labels[project]) : project`, `path = labels[project] ?? null`.
    - `hasAnyData = rows.length > 0 || labels non-empty`.
  - `costAnswer(load, period)`. Phrases: 1 → `"today"`, 7 → `"in the last 7 days"`, 30 → `"in the last 30 days"`.
    - loading → `"Reading Claude transcripts…"`
    - error → `"Cannot read Claude transcripts."`
    - `!hasAnyData` → `"No Claude transcripts on this machine yet."`
    - No projects → `` `No Claude cost ${phrase}.` ``
    - Else `` `${top.name} cost the most ${phrase}: ${formatCost(top.usd)} est.` `` (`formatCost` from `./usage`)
- **Tests** (mock `@tauri-apps/api/core` as in `tests/unit/openLocalPath.test.ts:6`):
  - `loadUsageHistory` sends the 13-character `since`.
  - The period filter on local-day edges (build rows with `new Date(y,m,d,h).toISOString().slice(0,13)`).
  - Ranking and the 0.005 cut.
  - The unpriced sum.
  - Missing label → slug.
  - `projectName` for `C:\a\b\`, `/x/y` and `y`.
  - Every `costAnswer` branch.
- **lines:** about +75, tests about +110
- **exec:** judgment. New module.
- **verify:** `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/usageHistory.test.ts && npx tsc --noEmit`. Expected: pass; no tsc output.

### step 5: the new popover
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src/ui/usagePopover.ts` (new)
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/ui/usagePopoverPanel.test.ts` (new)
- **edit.** Build the skeleton, states and strings from `ui direction`. Specifics:
  - Export `renderUsageMeterInto(container, className, pct): HTMLElement`: the same body as `statusbar.ts:110-117`, but it returns the meter.
  - The popover meters get `role="meter"`, `aria-valuemin=0`, `aria-valuemax=100`, `aria-valuenow`, and `aria-label` "5-hour used" or "Weekly used".
  - The 5-hour meter gets `<u aria-hidden="true" style="left:<used>%">` when `fiveHourFullAtNow(...)` is not null.
  - Reuse `formatFiveHourPopoverRow`, `formatWeeklyPopoverRow`, `formatAsOfLabel`, `limitAnswer`, `fiveHourFullAtNow` and `formatCost` from `../usage`, and the step 4 exports.
  - Module state: `let lastReply: HistoryReply | null = null; let period: CostPeriod = 30;`.
    - On open, render the cost section from `lastReply` if present, else loading.
    - Then call `loadUsageHistory()`. On resolve, set `lastReply`. On reject, use `{state:"error", message}`: take `message` from the error object inline. Do not import `appApi`, because it pulls in `appDom`.
    - Render only if `popover.isConnected`.
  - `Retry` sets loading and loads again.
  - Period buttons update `period` and the `aria-pressed` attributes, then re-render only the cost body and answer, with no IPC. The buttons are not recreated, so focus stays.
  - Ranked rows: top 5, then `` `${n} more project${n === 1 ? "" : "s"}` `` with the summed amount. Classes: `__name` (`title` = path), `__amount`, and a share bar via `renderUsageMeterInto(..., "usage-popover__bar", usd / top * 100)`.
  - Setup button (`btn btn--primary`, text `Set up usage tap`): only when `options.onSetup` exists and the status is missing or invalid. On click, close the popover, then call `onSetup()`.
  - Root: `className = "popover-layer usage-popover"`, `role="dialog"`, `aria-label="Claude usage"`, `tabIndex=-1`. Position it as `statusbar.ts:182-187` does.
  - `mouseenter` / `mouseleave` → `onEnter` / `onLeave`.
  - A keydown on the popover with Escape → `preventDefault()`, `stopPropagation()`, `options.onEscape?.()`.
  - If `pinned`: after appending, call `popover.focus()`, and register a document `mousedown` (deferred with `setTimeout 0`, as `statusbar.ts:765-772` does). It disposes when the target is outside both the popover and the anchor.
  - `dispose`: remove listeners, `popover.remove()`, `notifyOverlayClosed`, `focusKeyboardCapture()`, `onClose`. Register with `openOverlay(dispose)` (default `escapableFromOutside`).
  - Class names (the contract with step 8): `usage-popover__answers`, `__answer` (`.is-hit`), `__section`, `__header`, `__row`, `__name`, `__amount`, `__bar` (with `> i` and `> u`), `__period`, `__hint`, `__error`, `__foot`.
- **Tests** (jsdom; `vi.mock("@tauri-apps/api/core")`; `vi.resetModules()` and a dynamic import per test so the module cache resets; `vi.setSystemTime` for the clock). Cover:
  - every row of the states table;
  - the amount element has class `__amount`;
  - a long name has `title`;
  - the period switch does not call `invoke` again and keeps `document.activeElement` on the button;
  - the footnote with N unpriced;
  - `isConnected`: close before resolve and expect no throw;
  - the setup button calls `onSetup` once and closes;
  - pinned focuses the root;
  - Escape calls `onEscape`;
  - an outside mousedown closes a pinned popover;
  - a mousedown on the anchor does not close it;
  - no text "THIS PANE", "ACCOUNT" or "Today$".
- **lines:** about +230, tests about +220
- **exec:** judgment. New UI file and new tests.
- **verify:** `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/ui/usagePopoverPanel.test.ts && npx tsc --noEmit`. Expected: pass; no tsc output.

### step 6: rewire the status item (pin, Esc, no-data opens the panel)
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src/ui/statusbar.ts` (dirty: usage section only)
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/ui/statusbar.test.ts` (dirty: usage describes only)
- **edit, `statusbar.ts`:**
  - Delete lines 110–218: `renderUsageMeterInto`, `UsagePopoverCallbacks`, `appendUsageBlock`, `appendUsageRow`, `appendBurnEta`, `openUsagePopover`.
  - Add `import { openUsagePopover, renderUsageMeterInto } from "./usagePopover";`.
  - Remove the now-unused imports from `../usage` (`noUnusedLocals` is on): `burnEtaFor`, `formatCost`, `formatFiveHourPopoverRow`, `formatContextRow`, `formatCostRow`, `formatLinesRow`, `formatSessionHeader`, `formatWeeklyPopoverRow`, `todayCost`.
  - `UsageItemState` gains `pinned: boolean` and `onSetup?: () => void`.
  - The `scheduleUsageClose` timer closes only when `!state.pinned`.
  - Rewrite `wireUsageItemInteractions`:
    - `open(pinned)`: cancel the close timer; if open with the same pinned value, return; else close the current one, set `state.pinned`, then call `openUsagePopover(..., { pinned, onSetup: state.onSetup, onEnter: cancel, onLeave: () => { if (!state.pinned) scheduleUsageClose(state); }, onEscape: () => { state.closePopover?.(); el.focus(); }, onClose: () => { state.closePopover = null; state.pinned = false; el.setAttribute("aria-expanded", "false"); } })`. Then set `aria-expanded` to `"true"`.
    - `mouseenter` / `mouseleave`: as today, using `open(false)`.
    - `click`: `state.closePopover && state.pinned ? close : open(true)`.
    - `keydown`: Enter or Space → `preventDefault` plus the click logic; Escape → close if open.
    - Remove the `focus` and `blur` listeners.
    - Set `role="button"` and `aria-haspopup="dialog"` once here.
  - Delete `setupWired` and `makeSetupAction`.
  - In `renderUsageStatusItem`:
    - Drop `"is-actionable"` from `classList.remove` and drop `el.removeAttribute("role")`.
    - The missing and invalid branches keep their labels, then sync state and wire (no early return before wiring). Move the `usageItemState` get / set / wire block into a small helper called from every branch, which also stores `onSetup`.
- **edit, `statusbar.test.ts`:**
  - Add `vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));` and `el.tabIndex = 0` in `beforeEach`.
  - Replace `it("keyboard focus opens the popover and blur closes it")` with:
    - "focus alone opens nothing; Enter opens it pinned with focus inside"
    - "Esc inside a pinned popover closes it and focuses the item"
    - "a pinned popover ignores mouseleave; an outside mousedown closes it"
    - "hover then click pins instead of closing"
  - Keep "click toggles…".
  - Delete `describe("usage popover Today cost row")` (lines 131–157).
  - Replace `describe("renderUsageStatusItem: no data yet opens the setup dialog")` (lines 218–257) with "missing or unreadable data still opens the panel":
    - A click opens the popover with "No limit data yet."
    - The setup button calls `onSetup` once and closes it.
    - Re-renders do not stack (one click → one popover).
    - Invalid status shows "Limit data is unreadable."
    - No `onSetup` → no setup button.
  - Replace `describe("renderUsageStatusItem: popover blocks")` (lines 367–397) with one test: the text contains "Will I hit my limit?", "5-hour", "Weekly" and "Cost by project", and does not contain "THIS PANE", "LAST ACTIVE SESSION" or "ACCOUNT".
- **lines:** `statusbar.ts` about −150 / +60; tests about −75 / +70
- **exec:** judgment. A rewrite of interaction logic inside a dirty file.
- **verify:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/ui/statusbar.test.ts tests/unit/ui/usagePopoverPanel.test.ts tests/unit/usagePopover.test.ts && npx tsc --noEmit
```
Expected: pass; no tsc output. `git diff --stat src/ui/statusbar.ts` shows no hunks outside lines 1–25 and 106–404.

### step 7: delete the dead helpers and their tests
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/src/usage.ts`
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usage.test.ts`
  - `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/usagePopover.test.ts`
- **edit, `usage.ts`.** Delete `USAGE_ETA_MIN_SPAN_SECONDS`, `formatBurnEta`, `burnEtaFor`, `formatTokens`, `formatSessionHeader`, `formatContextRow`, `formatCostRow`, `formatLinesRow`, `localDay` and `todayCost`. Keep `formatCost`, `sessionForPane`, the samples code and every other export.
- **edit, `usage.test.ts`.**
  - Remove the `formatBurnEta` import.
  - In `describe("burn-rate ETA")`, delete the `it` blocks titled: "projects 100% from two samples", "shows nothing for flat usage", "shows nothing when 100% would land after the window resets", "shows nothing with one sample or a span under 2 minutes", "returns no ETA when the projected hit time is already past", "returns no ETA from stale samples".
  - Rename the describe to `"usage samples"`, and drop its `const window` if it is unused.
- **edit, `usagePopover.test.ts`.**
  - Delete `describe("session formatters")`, the `const epoch` line and `describe("todayCost")`.
  - Remove the imports `formatContextRow`, `formatCostRow`, `formatLinesRow`, `formatSessionHeader`, `formatTokens` and `todayCost`.
- **lines:** about −90 / −45 / −75
- **exec:** judgment. Several deletions with `noUnusedLocals` fallout.
- **verify:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/usage.test.ts tests/unit/usagePopover.test.ts && ! grep -rnE "formatBurnEta|burnEtaFor|todayCost|formatSessionHeader|formatContextRow|formatCostRow|formatLinesRow|formatTokens|USAGE_ETA_MIN_SPAN_SECONDS" src tests
```
Expected: tests pass; grep prints nothing; exit 0.

### step 8: popover CSS
- **files:** `C:/Users/Reinaldo/Backend/herdr/gui/src/style.css` (dirty: the two named regions only)
- **edit:**
  - Replace the three `#status-usage.is-actionable*` rules (lines 961–970) with `#status-usage { cursor: pointer; }`.
  - Inside the `/* Usage popover */` block (lines 1283–1326, before `/* Agent popover */`):
    - `.usage-popover`: `width: 340px; max-height: min(520px, calc(100vh - 80px)); overflow: auto;`
    - Delete `.usage-popover__eta`.
    - `.usage-popover__bar`: add `position: relative`.
    - Add rules for the step 5 class names, using only the tokens in `ui direction`:
      - `__answer.is-hit` uses blocked and 600 weight.
      - `__section + __section` gets a top hairline (`--editorHoverWidget-border`) and 10px spacing.
      - `__row`: `gap: 10px`.
      - `__name`: `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`.
      - `__amount`: `white-space: nowrap; flex: none; font-variant-numeric: tabular-nums`.
      - `__bar > u`: `position: absolute; top: 0; bottom: 0; right: 0; text-decoration: none; background: repeating-linear-gradient(135deg, var(--herdr-status-blocked) 0 2px, var(--editorHoverWidget-background) 2px 4px)`.
      - `__period button`, plus `[aria-pressed="true"]` using the list selection tokens.
      - `.usage-popover button:focus-visible`: `outline: 1px solid var(--focusBorder)`.
      - `.usage-popover:focus`: `outline: none`.
      - `__hint` and `__foot` (11px) use `--descriptionForeground`.
      - `__error` uses `--errorForeground`.
- **lines:** about +65 / −20
- **exec:** judgment. CSS authoring.
- **verify:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && awk '/^\/\* Usage popover \*\//,/^\/\* Agent popover \*\//' src/style.css | grep -cE "#[0-9a-fA-F]{3,8}\b"; grep -c "is-actionable\|usage-popover__eta" src/style.css
```
Expected: `0` then `0`.

### step 9: projection mark contrast test
- **files:** `C:/Users/Reinaldo/Backend/herdr/gui/tests/unit/themes/contrast.test.ts`
- **edit:** append at the end of the file:
```ts

// Usage popover: the projection hatch alternates the blocked colour with the popover background.
describe("usage projection mark", () => {
  for (const theme of BUILT_IN_THEMES) {
    it(`${theme.label}: herdr.status.blocked on editorHoverWidget.background is at least 3:1`, () => {
      const mark = resolveThemeColor("herdr.status.blocked", theme.colors, DARK_MODERN_COLORS)!;
      const bg = resolveThemeColor("editorHoverWidget.background", theme.colors, DARK_MODERN_COLORS)!;
      expect(contrastRatio(mark, bg)).toBeGreaterThanOrEqual(3);
    });
  }
});
```
- **lines:** +11
- **exec:** mechanical. The exact text is given, and the helpers already exist in the file.
- **verify:** `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/themes/contrast.test.ts`. Expected: pass, including 6 new tests (measured 6.25–9.92:1).

### step 10: wiki
- **files:**
  - `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/areas/usage-statusline.md`
  - `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/code_map.md`
  - `C:/Users/Reinaldo/Backend/herdr/gui/llm_wiki/CHANGELOG.md` (dirty: new top section only)
- **edit, `usage-statusline.md`.** Write in ASD-STE100 style, as the page already is.
  - Key files: add `usage_history.rs` (`usage_history`, `scan`, `reply`, `PRICES`), `src/usageHistory.ts` and `src/ui/usagePopover.ts`, and the new tests.
  - Replace the popover bullets in "Pane mapping and display" (ACCOUNT, THIS PANE, Today).
  - Replace the ETA and `Today` bullets in "No data, stale, ETA, Today" with the forecast rule (60-min window, 10-min span, pace to `now`, no weekly projection) and the answer sentences.
  - New section "Cost by project":
    - transcripts path and subagents;
    - slug = project, label = first top-level `cwd`;
    - per-file `ids` dedupe and the advisor iterations;
    - the 1h split rule and the `@long` / `@speed` keys;
    - UTC hour buckets and `since`;
    - the store path and corrupt-file move;
    - where to update `PRICES` (source URL and date);
    - the states.
  - Edges: the no-data item now opens the panel with `Set up usage tap`; the pin / Esc / outside-click rules.
  - Privacy: Cowbell reads only token counts, model, `cwd`, ids and timestamps from transcripts. The store stays in `%APPDATA%\herdr-gui`, and Cowbell sends nothing over the wire.
- **edit, `code_map.md`.** In row 19, add `src/usageHistory.ts`, `src/ui/usagePopover.ts` and `src-tauri/src/usage_history.rs`.
- **edit, `CHANGELOG.md`.** Insert `## 2026-12-14 - usage history: limits answer and cost by project` above the `## 2026-12-09` heading, with one line per change and its page.
- **lines:** about +45 / −15
- **exec:** judgment. Prose in the wiki's conventions.
- **verify:**
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && grep -c "usage_history" llm_wiki/areas/usage-statusline.md llm_wiki/code_map.md llm_wiki/CHANGELOG.md && grep -cE "at this pace|THIS PANE|burn-rate" llm_wiki/areas/usage-statusline.md
```
Expected: each of the first three counts is ≥ 1, and the last count is `0`.

## overall verify
```bash
cd C:/Users/Reinaldo/Backend/herdr/gui && npm run check
```
Expected: exit 0. Then run live checks 1 and 2 from `acceptance`.

## open risks / not verified
- **macOS compile is not checked locally.** No platform code changes and the module is std plus serde only; CI (`gui.yml`, macOS and Windows) must pass.
- **First-scan time** in debug builds (`tauri dev`) and from a cold disk is not measured. Release with the files in memory takes 1.2–1.8 s for 1.93 GB.
- **Model ids I could not check.** Ids not seen locally come from the naming pattern, so a wrong id shows up as unpriced. Fast-mode messages count as unpriced, and US-only routing (1.1x) is ignored.
- **The long-prompt definition is an assumption.** I take it as input + cache read + cache write over 100k. It decides the Haiku 5.5 tier (5x price, 58% of Haiku requests).
- **Store growth.** About 900 hour rows a month, plus an id list for each live transcript (about 0.8 MB now). Hours are never pruned, which is intended: history must outlive the transcripts.
- **One rare double count remains.** A message id that appears in a new file after its original file was deleted is counted twice.
- **The price table is a 2026-12-14 snapshot.** It needs manual updates in `usage_history.rs`.
- **Shipped behavior removed** (decision 12): the THIS PANE block and the statusline-cost `Today` row.

I skipped byte progress in the loading state (the parse is fast), a scan at app start, throttling repeated scans, and fast-mode prices. I could not check the macOS build or debug-build scan time, and the parity script has not been run against a Rust build yet.
