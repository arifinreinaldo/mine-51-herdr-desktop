//! Per-project Claude cost from the local transcripts in `~/.claude/projects/`.
//! The store keeps hourly token totals; a read prices them.
//!
//! This module never reads message content and never sends anything over the
//! wire.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::{self, BufRead, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::commands::ApiError;

const STORE_VERSION: u32 = 1;

/// The Haiku 5.5 long tier on the pricing page; "prompt" = input + cache read +
/// cache write.
const LONG_PROMPT_TOKENS: u64 = 100_000;

/// Hover spam sends many commands; one scan runs at a time.
static SCAN_LOCK: Mutex<()> = Mutex::new(());

/// USD per million tokens: [input, cache write 5m, cache write 1h, cache read, output].
/// Source: https://platform.claude.com/docs/en/about-claude/pricing ("Model pricing"), read 2026-12-14.
/// Update prices here. Totals are stored as tokens, so the next read re-prices all history.
/// "seen" ids appeared in local transcripts on 2026-12-14; the others follow the naming pattern, unverified.
const PRICES: &[(&str, [f64; 5])] = &[
    ("claude-fable-5-2", [8.0, 10.0, 16.0, 0.20, 40.0]), // seen
    ("claude-fable-5-1", [10.0, 12.5, 20.0, 0.25, 50.0]), // seen
    ("claude-fable-5", [10.0, 12.5, 20.0, 1.0, 50.0]),
    ("claude-opus-5-5", [4.0, 5.0, 8.0, 0.20, 20.0]), // seen
    ("claude-opus-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-8", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-7", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-6", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-1", [15.0, 18.75, 30.0, 1.50, 75.0]),
    ("claude-opus-4", [15.0, 18.75, 30.0, 1.50, 75.0]),
    ("claude-sonnet-5-5", [2.0, 2.5, 4.0, 0.10, 10.0]), // seen
    ("claude-sonnet-5", [2.0, 2.5, 4.0, 0.20, 10.0]),
    ("claude-sonnet-4-6", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-sonnet-4-5", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-sonnet-4", [3.0, 3.75, 6.0, 0.30, 15.0]),
    ("claude-haiku-5-5", [0.10, 0.125, 0.20, 0.01, 0.50]), // seen; prompts up to 100k tokens
    ("claude-haiku-5-5@long", [0.50, 0.625, 1.0, 0.05, 2.50]), // prompts over 100k tokens
    ("claude-haiku-4-5", [1.0, 1.25, 2.0, 0.10, 5.0]),     // seen as claude-haiku-4-5-20251001
];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Tokens {
    messages: u64,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write_5m: u64,
    cache_write_1h: u64,
}

impl Tokens {
    fn add(&mut self, other: &Tokens) {
        // Saturating: the counts come from transcript files, and a panic here repeats on every scan.
        self.messages = self.messages.saturating_add(other.messages);
        self.input = self.input.saturating_add(other.input);
        self.output = self.output.saturating_add(other.output);
        self.cache_read = self.cache_read.saturating_add(other.cache_read);
        self.cache_write_5m = self.cache_write_5m.saturating_add(other.cache_write_5m);
        self.cache_write_1h = self.cache_write_1h.saturating_add(other.cache_write_1h);
    }
}

/// How far one transcript was read, and the message ids it held. The ids leave
/// with the file, so the dedupe set needs no age window.
#[derive(Debug, Default, Serialize, Deserialize)]
struct FileCursor {
    offset: u64,
    ids: BTreeSet<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Store {
    version: u32,
    /// Keyed by the path relative to the projects dir.
    files: BTreeMap<String, FileCursor>,
    /// Project slug to the first `cwd` of a top-level transcript.
    labels: BTreeMap<String, String>,
    /// UTC hour, then project slug, then price key.
    hours: BTreeMap<String, BTreeMap<String, BTreeMap<String, Tokens>>>,
}

#[derive(Debug, Serialize)]
struct HourRow {
    hour: String,
    project: String,
    usd: f64,
    unpriced: u64,
}

#[derive(Debug, Serialize)]
pub struct HistoryReply {
    labels: BTreeMap<String, String>,
    rows: Vec<HourRow>,
}

#[derive(Deserialize)]
struct RawLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    cwd: Option<String>,
    message: Option<RawMessage>,
}

#[derive(Deserialize)]
struct RawMessage {
    id: Option<String>,
    model: Option<String>,
    usage: Option<RawUsage>,
}

/// `message.usage`, and also each entry of its `iterations` (`type` and `model`
/// are set only there).
#[derive(Deserialize)]
struct RawUsage {
    #[serde(rename = "type")]
    kind: Option<String>,
    model: Option<String>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_creation: Option<RawCacheCreation>,
    speed: Option<String>,
    iterations: Option<Vec<RawUsage>>,
}

impl RawUsage {
    fn one_hour(&self) -> u64 {
        self.cache_creation
            .as_ref()
            .and_then(|c| c.ephemeral_1h_input_tokens)
            .unwrap_or(0)
    }
}

#[derive(Deserialize)]
struct RawCacheCreation {
    ephemeral_1h_input_tokens: Option<u64>,
}

fn default_store_path() -> PathBuf {
    crate::settings::app_data_base()
        .join("herdr-gui")
        .join("usage-history.json")
}

/// The store is a cache of the transcripts: a corrupt file or another version
/// starts empty, and the next save overwrites it.
fn load_store(path: &Path) -> io::Result<Store> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Store::default()),
        Err(e) => return Err(e),
    };
    match serde_json::from_slice::<Store>(&bytes) {
        Ok(store) if store.version == STORE_VERSION => Ok(store),
        other => {
            tracing::warn!(
                path = %path.display(),
                error = ?other.err(),
                "usage history store unreadable, starting empty"
            );
            Ok(Store::default())
        }
    }
}

fn save_store(path: &Path, store: &mut Store) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    store.version = STORE_VERSION;
    let json = serde_json::to_vec(store).map_err(io::Error::other)?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let tmp = path.with_extension(format!("json.tmp.{}.{nanos}", std::process::id()));
    let written = std::fs::write(&tmp, json).and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        // Each name is unique, so a leftover file is never reused.
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// Every `.jsonl` file below `dir`. Symlinks are not followed.
fn list_transcripts(dir: &Path, out: &mut Vec<PathBuf>) -> io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            if let Err(e) = list_transcripts(&path, out) {
                tracing::warn!(path = %path.display(), error = %e, "cannot list transcripts");
            }
        } else if kind.is_file() && path.extension().is_some_and(|x| x == "jsonl") {
            out.push(path);
        }
    }
    Ok(())
}

/// Calls `on_line` for each complete line after `offset` and moves `offset`
/// past it. A last line without `\n` (a live session still writes it) stays.
pub(crate) fn read_new_lines(
    path: &Path,
    offset: &mut u64,
    mut on_line: impl FnMut(&[u8]),
) -> io::Result<()> {
    let mut reader = io::BufReader::new(std::fs::File::open(path)?);
    reader.seek(SeekFrom::Start(*offset))?;
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line)?;
        if !line.ends_with(b"\n") {
            return Ok(());
        }
        on_line(&line);
        *offset += read as u64;
    }
}

/// Whether `offset` is the start of the file or follows a newline. A read
/// error counts as yes, so an unreadable file is not rewound.
pub(crate) fn at_line_start(path: &Path, offset: u64) -> bool {
    let Some(previous) = offset.checked_sub(1) else {
        return true;
    };
    let mut byte = [0];
    std::fs::File::open(path)
        .and_then(|mut file| {
            file.seek(SeekFrom::Start(previous))?;
            file.read_exact(&mut byte)
        })
        .map_or(true, |()| byte == *b"\n")
}

/// Adds what the transcripts gained since the last scan. Returns whether the
/// store changed.
fn scan(projects: &Path, store: &mut Store) -> io::Result<bool> {
    let mut paths = Vec::new();
    match list_transcripts(projects, &mut paths) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    // Built before the cursors are pruned: a renamed file must not count again.
    let mut seen: HashSet<String> = store
        .files
        .values()
        .flat_map(|c| c.ids.iter().cloned())
        .collect();
    // A cursor goes only when its file is gone. A folder that fails to list
    // must keep its cursors, or the next scan counts its files again.
    let before = store.files.len();
    store
        .files
        .retain(|key, _| !matches!(projects.join(key).try_exists(), Ok(false)));
    let mut changed = store.files.len() != before;

    for path in paths {
        let Ok(relative) = path.strip_prefix(projects) else {
            continue;
        };
        let Ok(len) = std::fs::metadata(&path).map(|m| m.len()) else {
            continue;
        };
        let key = relative.to_string_lossy().into_owned();
        if len == store.files.get(&key).map_or(0, |c| c.offset) {
            continue;
        }
        let slug = relative
            .iter()
            .next()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let top_level = relative.components().count() == 2;

        let mut cursor = store.files.remove(&key).unwrap_or_default();
        // A replaced file can be longer: then the offset is not at a line end.
        if len < cursor.offset || !at_line_start(&path, cursor.offset) {
            cursor.offset = 0;
            changed = true;
        }
        let start = cursor.offset;
        let ids = &mut cursor.ids;
        if let Err(e) = read_new_lines(&path, &mut cursor.offset, |line| {
            ingest(store, ids, &mut seen, &slug, top_level, line)
        }) {
            tracing::warn!(path = %path.display(), error = %e, "cannot read transcript");
        }
        changed |= cursor.offset != start;
        store.files.insert(key, cursor);
    }
    Ok(changed)
}

/// The UTC hour `"YYYY-MM-DDTHH"` of a transcript timestamp.
fn hour_key(timestamp: &str) -> Option<&str> {
    let hour = timestamp.get(..13)?;
    let b = hour.as_bytes();
    (b[4] == b'-' && b[7] == b'-' && b[10] == b'T').then_some(hour)
}

/// Adds one complete transcript line. `ids` belong to the file that holds the
/// line; `seen` is every id of every live file.
fn ingest(
    store: &mut Store,
    ids: &mut BTreeSet<String>,
    seen: &mut HashSet<String>,
    slug: &str,
    top_level: bool,
    line: &[u8],
) {
    let Ok(line) = std::str::from_utf8(line) else {
        return;
    };
    if !line.contains("\"assistant\"") {
        return;
    }
    let Ok(raw) = serde_json::from_str::<RawLine>(line) else {
        return;
    };
    if raw.kind.as_deref() != Some("assistant") {
        return;
    }
    let Some(hour) = raw.timestamp.as_deref().and_then(hour_key) else {
        return;
    };
    if top_level && !store.labels.contains_key(slug) {
        if let Some(cwd) = raw.cwd.filter(|c| !c.is_empty()) {
            store.labels.insert(slug.to_owned(), cwd);
        }
    }
    let Some(message) = raw.message else { return };
    if let Some(id) = message.id {
        let repeated = !seen.insert(id.clone());
        ids.insert(id);
        if repeated {
            return;
        }
    }
    let Some(usage) = message.usage else { return };

    let iterations = usage.iterations.as_deref().unwrap_or_default();
    // The top-level 1h split does not always add up; the executor iterations do.
    let mut split = iterations
        .iter()
        .filter(|i| i.kind.as_deref() == Some("message"))
        .map(RawUsage::one_hour)
        .peekable();
    let one_hour = if split.peek().is_some() {
        split.fold(0, u64::saturating_add)
    } else {
        usage.one_hour()
    };
    let executor = billable(
        message.model.as_deref(),
        usage.speed.as_deref(),
        &usage,
        one_hour,
    );
    // Advisor tokens are not part of the top-level usage.
    let advisors = iterations
        .iter()
        .filter(|i| i.kind.as_deref() == Some("advisor_message"))
        .filter_map(|i| billable(i.model.as_deref(), None, i, i.one_hour()));
    for (key, unit) in executor.into_iter().chain(advisors) {
        store
            .hours
            .entry(hour.to_owned())
            .or_default()
            .entry(slug.to_owned())
            .or_default()
            .entry(key)
            .or_default()
            .add(&unit);
    }
}

/// One billable unit as `(price key, tokens)`. `None` for a synthetic or
/// all-zero unit.
fn billable(
    model: Option<&str>,
    speed: Option<&str>,
    usage: &RawUsage,
    one_hour: u64,
) -> Option<(String, Tokens)> {
    let model = model.unwrap_or("unknown");
    let input = usage.input_tokens.unwrap_or(0);
    let output = usage.output_tokens.unwrap_or(0);
    let cache_read = usage.cache_read_input_tokens.unwrap_or(0);
    let cache_write = usage.cache_creation_input_tokens.unwrap_or(0);
    if model == "<synthetic>" || (input, output, cache_read, cache_write) == (0, 0, 0, 0) {
        return None;
    }
    let cache_write_1h = one_hour.min(cache_write);
    let tokens = Tokens {
        messages: 1,
        input,
        output,
        cache_read,
        cache_write_5m: cache_write - cache_write_1h,
        cache_write_1h,
    };
    // shortcut: the long tier applies per request, but the executor's top-level
    // usage sums its iterations; test each iteration if @long over-counts.
    let prompt = input.saturating_add(cache_read).saturating_add(cache_write);
    Some((price_key(model, speed, prompt), tokens))
}

/// The model id without its `-YYYYMMDD` suffix, plus `@<speed>` for a
/// non-standard speed and `@long` for a long prompt.
fn price_key(model: &str, speed: Option<&str>, prompt: u64) -> String {
    let base = match model.rsplit_once('-') {
        Some((base, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => base,
        _ => model,
    };
    let mut key = base.to_owned();
    if let Some(speed) = speed.filter(|s| !s.is_empty() && *s != "standard") {
        key.push('@');
        key.push_str(speed);
    }
    if prompt > LONG_PROMPT_TOKENS {
        key.push_str("@long");
    }
    key
}

/// The exact key, else the key without `@long`.
fn price(key: &str) -> Option<&'static [f64; 5]> {
    let find = |k: &str| PRICES.iter().find(|(id, _)| *id == k).map(|(_, p)| p);
    find(key).or_else(|| find(key.strip_suffix("@long")?))
}

fn reply(store: &Store, since: &str) -> HistoryReply {
    let mut rows = Vec::new();
    for (hour, projects) in store.hours.range(since.to_owned()..) {
        for (project, keys) in projects {
            let (mut usd, mut unpriced) = (0.0, 0);
            for (key, t) in keys {
                let Some(rates) = price(key) else {
                    unpriced += t.messages;
                    continue;
                };
                let counts = [
                    t.input,
                    t.cache_write_5m,
                    t.cache_write_1h,
                    t.cache_read,
                    t.output,
                ];
                usd += counts
                    .iter()
                    .zip(rates)
                    .map(|(n, rate)| *n as f64 * rate)
                    .sum::<f64>()
                    / 1e6;
            }
            if usd > 0.0 || unpriced > 0 {
                rows.push(HourRow {
                    hour: hour.clone(),
                    project: project.clone(),
                    usd,
                    unpriced,
                });
            }
        }
    }
    HistoryReply {
        labels: store.labels.clone(),
        rows,
    }
}

fn run(projects: &Path, store_path: &Path, since: &str) -> Result<HistoryReply, ApiError> {
    let _guard = SCAN_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let started = Instant::now();
    let io_error = |path: &Path, e: io::Error| ApiError {
        code: "io_error".to_owned(),
        message: format!("Cannot read {}: {e}", path.display()),
    };
    let mut store = load_store(store_path).map_err(|e| io_error(store_path, e))?;
    let changed = scan(projects, &mut store).map_err(|e| io_error(projects, e))?;
    if changed {
        if let Err(e) = save_store(store_path, &mut store) {
            tracing::warn!(path = %store_path.display(), error = %e, "cannot save usage history");
        }
    }
    tracing::info!(
        files = store.files.len(),
        changed,
        elapsed_ms = started.elapsed().as_millis() as u64,
        "usage history scan"
    );
    Ok(reply(&store, since))
}

/// Cost per project and UTC hour, for rows with `hour >= since`.
#[tauri::command]
pub async fn usage_history(since: String) -> Result<HistoryReply, ApiError> {
    tokio::task::spawn_blocking(move || {
        run(
            &crate::usage::default_projects_dir(),
            &default_store_path(),
            &since,
        )
    })
    .await
    .map_err(|e| ApiError {
        code: "internal".to_owned(),
        message: e.to_string(),
    })?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// Unique empty dir per test; the caller removes it.
    fn temp_dir(test: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "herdr-gui-test-history-{}-{test}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// One compact assistant transcript line.
    fn assistant(id: &str, model: &str, usage: Value) -> String {
        let line = json!({
            "type": "assistant",
            "timestamp": "2026-12-14T08:15:00.000Z",
            "cwd": "C:\\repo",
            "message": {"id": id, "model": model, "usage": usage},
        });
        format!("{line}\n")
    }

    /// An Opus 5.5 line with 10 input tokens.
    fn small(id: &str) -> String {
        assistant(id, "claude-opus-5-5", json!({"input_tokens": 10}))
    }

    fn write(root: &Path, file: &str, text: &str) {
        let path = root.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn scanned(root: &Path) -> Store {
        let mut store = Store::default();
        scan(root, &mut store).unwrap();
        store
    }

    /// Tokens per price key, summed over all hours and projects.
    fn by_key(store: &Store) -> BTreeMap<String, Tokens> {
        let mut total = BTreeMap::<String, Tokens>::new();
        for (key, tokens) in store.hours.values().flat_map(|p| p.values()).flatten() {
            total.entry(key.clone()).or_default().add(tokens);
        }
        total
    }

    fn messages(store: &Store) -> u64 {
        by_key(store).values().map(|t| t.messages).sum()
    }

    #[test]
    fn dedups_repeated_lines_of_one_message() {
        let root = temp_dir("repeat");
        write(&root, "p/a.jsonl", &small("m1").repeat(3));
        let expected = Tokens {
            messages: 1,
            input: 10,
            ..Tokens::default()
        };
        assert_eq!(by_key(&scanned(&root))["claude-opus-5-5"], expected);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn skips_an_unreadable_timestamp_and_counts_each_line_without_an_id() {
        let root = temp_dir("edges");
        let bad_time = small("m1").replace("2026-12-14T08:15:00.000Z", "not-a-timestamp");
        let no_id = small("m2").replace("\"id\":\"m2\",", "");
        write(&root, "p/a.jsonl", &(bad_time + &no_id.repeat(2)));
        assert_eq!(messages(&scanned(&root)), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn dedups_a_message_copied_into_a_second_file() {
        let root = temp_dir("copy");
        write(&root, "p/a.jsonl", &small("m1"));
        write(&root, "p/b.jsonl", &small("m1"));
        assert_eq!(messages(&scanned(&root)), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_copy_stays_deduped_after_the_source_file_is_deleted() {
        let root = temp_dir("orphan");
        write(&root, "p/a.jsonl", &small("m1"));
        write(&root, "p/b.jsonl", &small("m1"));
        let mut store = scanned(&root);
        std::fs::remove_file(root.join("p/a.jsonl")).unwrap();
        write(&root, "p/c.jsonl", &small("m1"));
        scan(&root, &mut store).unwrap();
        assert_eq!(messages(&store), 1);
        assert_eq!(store.files.len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn counts_advisor_iterations_under_their_own_model() {
        let root = temp_dir("advisor");
        let usage = json!({"input_tokens": 10, "iterations": [
            {"type": "message", "input_tokens": 10},
            {"type": "advisor_message", "model": "claude-opus-5-5", "input_tokens": 7, "output_tokens": 3},
        ]});
        write(
            &root,
            "p/a.jsonl",
            &assistant("m1", "claude-sonnet-5-5", usage),
        );
        let total = by_key(&scanned(&root));
        assert_eq!(total["claude-sonnet-5-5"].input, 10);
        assert_eq!(total["claude-opus-5-5"].input, 7);
        assert_eq!(total["claude-opus-5-5"].output, 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn takes_the_1h_split_from_executor_iterations_and_clamps_it() {
        let root = temp_dir("split");
        let one_hour = |n: u64| json!({"ephemeral_1h_input_tokens": n});
        let from_iterations = json!({
            "cache_creation_input_tokens": 100,
            "cache_creation": one_hour(5),
            "iterations": [
                {"type": "message", "cache_creation": one_hour(30)},
                {"type": "message", "cache_creation": one_hour(20)},
            ],
        });
        let clamped = json!({
            "cache_creation_input_tokens": 10,
            "iterations": [{"type": "message", "cache_creation": one_hour(40)}],
        });
        let top_level = json!({"cache_creation_input_tokens": 8, "cache_creation": one_hour(3)});
        let text = assistant("m1", "a", from_iterations)
            + &assistant("m2", "b", clamped)
            + &assistant("m3", "c", top_level);
        write(&root, "p/a.jsonl", &text);
        let total = by_key(&scanned(&root));
        let split = |key: &str| (total[key].cache_write_5m, total[key].cache_write_1h);
        assert_eq!(split("a"), (50, 50));
        assert_eq!(split("b"), (0, 10));
        assert_eq!(split("c"), (5, 3));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tags_long_prompts_and_prices_haiku_long_tier() {
        let root = temp_dir("long");
        // Each iteration is under the limit; their top-level sum is over it.
        let over = json!({"input_tokens": 60_000, "cache_read_input_tokens": 40_001, "iterations": [
            {"type": "message", "input_tokens": 30_000, "cache_read_input_tokens": 20_000},
            {"type": "message", "input_tokens": 30_000, "cache_read_input_tokens": 20_001},
        ]});
        let at_limit = json!({"input_tokens": 100_000});
        let text = assistant("m1", "claude-haiku-5-5", over)
            + &assistant("m2", "claude-haiku-5-5", at_limit);
        write(&root, "p/a.jsonl", &text);
        let total = by_key(&scanned(&root));
        assert_eq!(total["claude-haiku-5-5@long"].input, 60_000);
        assert_eq!(total["claude-haiku-5-5"].input, 100_000);
        assert_eq!(price("claude-haiku-5-5@long").unwrap()[0], 0.50);
        assert_eq!(price("claude-sonnet-5-5@long"), price("claude-sonnet-5-5"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn strips_a_date_suffix_and_skips_synthetic_and_zero_units() {
        let root = temp_dir("skip");
        let text = assistant(
            "m1",
            "claude-haiku-4-5-20251001",
            json!({"input_tokens": 1}),
        ) + &assistant("m2", "<synthetic>", json!({"input_tokens": 5}))
            + &assistant("m3", "claude-opus-5-5", json!({"input_tokens": 0}));
        write(&root, "p/a.jsonl", &text);
        let keys: Vec<_> = by_key(&scanned(&root)).into_keys().collect();
        assert_eq!(keys, ["claude-haiku-4-5"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_non_standard_speed_is_unpriced() {
        let root = temp_dir("speed");
        let fast = json!({"input_tokens": 10, "speed": "fast"});
        write(
            &root,
            "p/a.jsonl",
            &assistant("m1", "claude-opus-5-5", fast),
        );
        let rows = reply(&scanned(&root), "").rows;
        assert_eq!((rows[0].usd, rows[0].unpriced), (0.0, 1));
        assert_eq!(price_key("m", Some("standard"), 0), "m");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn opus_5_5_one_million_of_each_category_costs_37_20() {
        let root = temp_dir("cost");
        let usage = json!({
            "input_tokens": 1_000_000,
            "output_tokens": 1_000_000,
            "cache_read_input_tokens": 1_000_000,
            "cache_creation_input_tokens": 2_000_000,
            "cache_creation": {"ephemeral_1h_input_tokens": 1_000_000},
            "speed": "standard",
        });
        write(
            &root,
            "p/a.jsonl",
            &assistant("m1", "claude-opus-5-5", usage),
        );
        let rows = reply(&scanned(&root), "").rows;
        assert!((rows[0].usd - 37.2).abs() < 1e-9, "{}", rows[0].usd);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn leaves_a_partial_last_line_for_the_next_scan() {
        let root = temp_dir("partial");
        let (first, second) = (small("m1"), small("m2"));
        write(&root, "p/a.jsonl", &(first.clone() + second.trim_end()));
        let mut store = scanned(&root);
        assert_eq!(messages(&store), 1);
        assert_eq!(
            store.files.values().next().unwrap().offset,
            first.len() as u64
        );
        write(&root, "p/a.jsonl", &(first + &second));
        scan(&root, &mut store).unwrap();
        assert_eq!(messages(&store), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rereads_a_truncated_file_without_double_counting() {
        let root = temp_dir("truncated");
        write(&root, "p/a.jsonl", &(small("m1") + &small("m2")));
        let mut store = scanned(&root);
        write(&root, "p/a.jsonl", &small("m1"));
        assert!(scan(&root, &mut store).unwrap());
        assert_eq!(messages(&store), 2);
        write(&root, "p/a.jsonl", &(small("m1") + &small("m3")));
        scan(&root, &mut store).unwrap();
        assert_eq!(messages(&store), 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_unchanged_file_reports_no_change() {
        let root = temp_dir("unchanged");
        write(&root, "p/a.jsonl", &small("m1"));
        let mut store = Store::default();
        assert!(scan(&root, &mut store).unwrap());
        assert!(!scan(&root, &mut store).unwrap());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn labels_a_project_from_its_top_level_file_only() {
        let root = temp_dir("labels");
        write(&root, "p/s/subagents/agent.jsonl", &small("m1"));
        let mut store = scanned(&root);
        assert!(store.labels.is_empty());
        assert_eq!(reply(&store, "").rows[0].project, "p");
        write(&root, "p/s.jsonl", &small("m2"));
        scan(&root, &mut store).unwrap();
        assert_eq!(store.labels["p"], "C:\\repo");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_renamed_folder_is_not_counted_again() {
        let root = temp_dir("renamed");
        write(&root, "p/a.jsonl", &small("m1"));
        let mut store = scanned(&root);
        // Twice: the second rename proves the moved cursor kept the ids.
        for (from, to) in [("p", "q"), ("q", "r")] {
            std::fs::rename(root.join(from), root.join(to)).unwrap();
            scan(&root, &mut store).unwrap();
        }
        assert_eq!(messages(&store), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rereads_a_file_replaced_by_a_longer_one() {
        let root = temp_dir("replaced");
        write(&root, "p/a.jsonl", &small("m1"));
        let mut store = scanned(&root);
        write(&root, "p/a.jsonl", &(small("second") + &small("third")));
        scan(&root, &mut store).unwrap();
        assert_eq!(messages(&store), 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn keeps_hours_after_the_transcripts_are_deleted() {
        let root = temp_dir("kept");
        let (projects, store_path) = (root.join("projects"), root.join("data/history.json"));
        write(&projects, "p/a.jsonl", &small("m1"));
        let before = run(&projects, &store_path, "").unwrap().rows[0].usd;
        std::fs::remove_dir_all(projects.join("p")).unwrap();
        let after = run(&projects, &store_path, "").unwrap();
        assert_eq!(after.rows[0].usd, before);
        assert!(load_store(&store_path).unwrap().files.is_empty());
        assert_eq!(std::fs::read_dir(root.join("data")).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reply_filters_by_since_and_sums_per_project() {
        let root = temp_dir("since");
        let later = |id: &str| small(id).replace("T08:", "T09:");
        write(&root, "p/a.jsonl", &(small("m1") + &later("m2")));
        write(&root, "p/s/subagents/x.jsonl", &later("m3"));
        write(&root, "q/a.jsonl", &later("m4"));
        let store = scanned(&root);
        assert_eq!(reply(&store, "").rows.len(), 3);
        let rows = reply(&store, "2026-12-14T09").rows;
        let seen: Vec<_> = rows
            .iter()
            .map(|r| (r.hour.as_str(), r.project.as_str()))
            .collect();
        assert_eq!(seen, [("2026-12-14T09", "p"), ("2026-12-14T09", "q")]);
        assert!((rows[0].usd - 2.0 * rows[1].usd).abs() < 1e-12);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_projects_dir_is_empty_not_an_error() {
        let root = temp_dir("missing");
        let mut store = Store::default();
        assert!(!scan(&root.join("nope"), &mut store).unwrap());
        assert!(reply(&store, "").rows.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    #[ignore = "reads the real ~/.claude/projects"]
    fn live_totals() {
        let until = std::env::var("HERDR_USAGE_UNTIL").unwrap_or_else(|_| "9999".to_owned());
        let total = |store: &Store| {
            reply(store, "")
                .rows
                .iter()
                .filter(|r| r.hour < until)
                .fold((0.0, 0), |(usd, n), r| (usd + r.usd, n + r.unpriced))
        };
        let started = Instant::now();
        let store = scanned(&crate::usage::default_projects_dir());
        println!("scan_ms {}", started.elapsed().as_millis());
        let (usd, unpriced) = total(&store);
        println!("total {usd:.2} unpriced {unpriced}");
        // Read-only: the app's own store covers the offset, cursor and reload path.
        let (usd, unpriced) = total(&load_store(&default_store_path()).unwrap());
        println!("store_total {usd:.2} unpriced {unpriced}");
    }
}
