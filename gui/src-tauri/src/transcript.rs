//! Chat view: reads a Claude Code transcript (`~/.claude/projects/<slug>/<session-id>.jsonl`) and
//! the images that a chat shows. It also saves pasted images and shows files in their folder.
//!
//! Transcript text is private and untrusted. This module never logs it, and it cuts large data
//! before IPC: the page gets image positions, not image bytes.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{self, BufRead, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::Manager;

use crate::commands::ApiError;
use crate::files::regular_file;
use crate::flutter::api_error;
use crate::usage::{default_projects_dir, is_valid_session_id};
use crate::usage_history::{at_line_start, read_new_lines};

/// The most lines in one answer.
const PAGE_LINES: usize = 200;
/// The most lines in the answer of a search.
const MAX_FOUND: usize = 1000;
const MAX_STRING_BYTES: usize = 256 * 1024;
const HOOK_CHARS: usize = 1000;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
/// A small file can hold a huge picture. The page must not decode it.
const MAX_IMAGE_PIXELS: u64 = 50_000_000;
/// Pasted images older than this go at the next paste.
const KEEP_IMAGES: Duration = Duration::from_secs(30 * 86_400);
const CUT_NOTE: &str = "\n(Cut here. See it in Terminal.)";
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// Line types without chat content. An unlisted type shows as unknown only if it has a `message`.
const BOOKKEEPING: [&str; 25] = [
    "attachment",
    "system",
    "data-flow-records",
    "api-request",
    "api-request-blob",
    "last-prompt",
    "session-owner",
    "atis-latch",
    "mode",
    "api-request-route",
    "ai-title",
    "permission-mode",
    "queue-operation",
    "call-started",
    "file-history-snapshot",
    "file-history-delta",
    "tools-used",
    "cost-state",
    "bridge-session",
    "api-request-shape",
    "derived-from",
    "pr-link",
    "data-flow-incomplete",
    "artifact-autoreact-ledger",
    "summary",
];

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptChunk {
    /// The lines replace all lines that the page holds.
    pub replace: bool,
    /// The file has older lines that are not in this answer.
    pub more: bool,
    /// The file has newer lines that are not in this answer. Only a page around a line has this.
    pub newer: bool,
    /// The offset after the last complete line: the next `after`.
    pub end: u64,
    pub lines: Vec<TranscriptLine>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct TranscriptLine {
    pub offset: u64,
    /// `None`: a line that Cowbell cannot read.
    pub entry: Option<Value>,
}

/// The fields that decide whether a line is wanted. The rest is skipped without a copy.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    #[serde(rename = "type")]
    kind: Option<String>,
    subtype: Option<String>,
    is_meta: Option<bool>,
    is_sidechain: Option<bool>,
    is_compact_summary: Option<bool>,
    message: Option<IgnoredAny>,
    attachment: Option<AttachmentHead>,
}

#[derive(Deserialize)]
struct AttachmentHead {
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Deserialize)]
struct KindOnly {
    #[serde(rename = "type")]
    kind: String,
}

/// An attachment line of a file that the user mentioned with `@`.
#[derive(Deserialize)]
struct MentionedFile {
    attachment: MentionedContent,
}

#[derive(Deserialize)]
struct MentionedContent {
    content: KindOnly,
}

fn is_mentioned_image(line: &[u8]) -> bool {
    serde_json::from_slice::<MentionedFile>(line)
        .is_ok_and(|l| l.attachment.content.kind == "image")
}

/// Gives the line of a mentioned image the image block that a message has, so the rest of this file
/// handles both alike.
fn mentioned_image_as_block(entry: &mut Value) {
    if entry.pointer("/attachment/type").and_then(Value::as_str) != Some("file") {
        return;
    }
    let mut take = |path: &str| entry.pointer_mut(path).map(Value::take);
    let data = take("/attachment/content/file/base64");
    let media_type = take("/attachment/content/file/type");
    if let Some(entry) = entry.as_object_mut() {
        let source = json!({ "media_type": media_type, "data": data });
        let message = json!({ "content": [{ "type": "image", "source": source }] });
        entry.insert("message".into(), message);
    }
}

/// Whether the string at `pointer` of the line starts with `start`.
fn starts_with(line: &[u8], pointer: &str, start: &str) -> bool {
    serde_json::from_slice::<Value>(line).is_ok_and(|entry| {
        entry
            .pointer(pointer)
            .and_then(Value::as_str)
            .is_some_and(|text| text.starts_with(start))
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Class {
    Skip,
    Show,
    Unknown,
}

fn is_bookkeeping(kind: &str) -> bool {
    BOOKKEEPING.contains(&kind)
}

fn classify(line: &[u8]) -> Class {
    if line.trim_ascii().is_empty() {
        return Class::Skip;
    }
    let Ok(head) = serde_json::from_slice::<Head>(line) else {
        // Malformed, or a field has a new shape. A known bookkeeping line stays quiet.
        return match serde_json::from_slice::<KindOnly>(line) {
            Ok(only) if is_bookkeeping(&only.kind) => Class::Skip,
            _ => Class::Unknown,
        };
    };
    if [head.is_sidechain, head.is_compact_summary].contains(&Some(true)) {
        return Class::Skip;
    }
    let kind = head.kind.as_deref().unwrap_or("");
    if head.is_meta == Some(true) {
        // All meta lines are hidden, but the report of `/context`.
        return match kind == "user" && starts_with(line, "/message/content", "## Context Usage") {
            true => Class::Show,
            false => Class::Skip,
        };
    }
    let attachment = head.attachment.and_then(|a| a.kind);
    let subtype = head.subtype.as_deref().unwrap_or("");
    let system = |start: &str| starts_with(line, "/content", start);
    match kind {
        "user" | "assistant" => Class::Show,
        "system" if subtype == "compact_boundary" => Class::Show,
        // The page drops the output of /context: it is a picture with colour codes.
        "system"
            if subtype == "local_command"
                && (system("<command-name>/context</command-name>")
                    || system("<local-command-stdout>")) =>
        {
            Class::Show
        }
        "system" if matches!(subtype, "informational" | "scheduled_task_fire") => Class::Show,
        "attachment"
            if matches!(
                attachment.as_deref(),
                Some("queued_command" | "hook_system_message")
            ) =>
        {
            Class::Show
        }
        "attachment" if attachment.as_deref() == Some("file") && is_mentioned_image(line) => {
            Class::Show
        }
        kind if !is_bookkeeping(kind) && head.message.is_some() => Class::Unknown,
        _ => Class::Skip,
    }
}

fn read_error(e: io::Error) -> ApiError {
    let code = if e.kind() == io::ErrorKind::NotFound {
        "not_found"
    } else {
        "io_error"
    };
    api_error(code, e.to_string())
}

/// The newest `<projects>/<slug>/<session_id>.jsonl`.
fn find_transcript(projects: &Path, session_id: &str) -> Result<PathBuf, ApiError> {
    if !is_valid_session_id(session_id) {
        return Err(api_error("invalid_session", "Invalid session id"));
    }
    let root = projects.to_string_lossy();
    let mut newest = None;
    for entry in std::fs::read_dir(projects).map_err(read_error)?.flatten() {
        let rel = Path::new(&entry.file_name()).join(format!("{session_id}.jsonl"));
        if !projects.join(&rel).is_file() {
            continue;
        }
        let Ok((path, meta)) = regular_file(&root, &rel.to_string_lossy()) else {
            continue; // a link out of the projects folder
        };
        let found = (meta.modified().ok(), path);
        if newest.as_ref().is_none_or(|best| *best < found) {
            newest = Some(found);
        }
    }
    newest
        .map(|(_, path)| path)
        .ok_or_else(|| api_error("not_found", "No transcript for this session"))
}

/// The most rows of the `/resume` list.
const MAX_SESSIONS: usize = 50;
/// Claude writes the title of a session again and again, so the end of the file has it.
const TITLE_TAIL: u64 = 256 * 1024;
const MAX_TITLE_CHARS: usize = 120;

#[derive(Debug, Serialize)]
pub struct SessionRow {
    id: String,
    title: String,
    /// Milliseconds since 1970.
    modified: u64,
}

/// The title from the last lines: the name from `/rename`, else Claude's title, else the last prompt.
fn session_title(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(TITLE_TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut tail = Vec::new();
    file.take(TITLE_TAIL).read_to_end(&mut tail).ok()?;
    let mut found: [Option<String>; 3] = Default::default();
    // A line that the window cuts is not JSON, so it drops out.
    for line in tail.rsplit(|&b| b == b'\n') {
        if !line.starts_with(br#"{"type":""#) {
            continue;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let (rank, key) = match entry["type"].as_str() {
            Some("custom-title") => (0, "customTitle"),
            Some("ai-title") => (1, "aiTitle"),
            Some("last-prompt") => (2, "lastPrompt"),
            _ => continue,
        };
        if found[rank].is_none() {
            found[rank] = entry[key]
                .as_str()
                .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|t| !t.is_empty() && t != "/clear")
                .map(|t| t.chars().take(MAX_TITLE_CHARS).collect());
        }
        if found[0].is_some() {
            break;
        }
    }
    found.into_iter().flatten().next()
}

/// The other sessions in the folder of `session_id`, newest first. A Claude with no transcript
/// yet has only its `cwd`.
fn list_sessions(
    projects: &Path,
    session_id: Option<&str>,
    cwd: Option<&str>,
) -> Result<Vec<SessionRow>, ApiError> {
    let found = match session_id.map(|id| find_transcript(projects, id)) {
        Some(Ok(path)) => path.parent().and_then(Path::file_name).map(PathBuf::from),
        Some(Err(e)) if e.code != "not_found" => return Err(e),
        _ => None,
    };
    // ponytail: Claude shortens the folder name of a very long `cwd`; such a list is empty until
    // the session has a file.
    let folder = found.or_else(|| {
        cwd.filter(|c| !c.is_empty()).map(|c| {
            c.chars()
                .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
                .collect::<String>()
                .into()
        })
    });
    let Some(folder) = folder else {
        return Ok(Vec::new());
    };
    let entries = match std::fs::read_dir(projects.join(&folder)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(read_error(e)),
    };
    let root = projects.to_string_lossy();
    let mut files: Vec<(SystemTime, String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let id = name.to_str()?.strip_suffix(".jsonl")?;
            if !is_valid_session_id(id) || session_id == Some(id) {
                return None;
            }
            // Not a link out of the projects folder.
            let (path, meta) = regular_file(&root, &folder.join(&name).to_string_lossy()).ok()?;
            Some((meta.modified().ok()?, id.to_string(), path))
        })
        .collect();
    files.sort_by(|a, b| b.cmp(a));
    Ok(files
        .into_iter()
        .filter_map(|(modified, id, path)| {
            Some(SessionRow {
                title: session_title(&path)?,
                id,
                modified: modified.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64,
            })
        })
        .take(MAX_SESSIONS)
        .collect())
}

/// The last `PAGE_LINES` wanted lines after `after` and before `before`.
// ponytail: each page scans the whole file; keep a line index if 100 MB transcripts appear.
fn read_window(
    path: &Path,
    after: Option<u64>,
    before: Option<u64>,
) -> Result<TranscriptChunk, ApiError> {
    let len = std::fs::metadata(path).map_err(read_error)?.len();
    let resume = after.filter(|&n| n <= len && at_line_start(path, n));
    let start = resume.unwrap_or(0);
    let mut kept: VecDeque<(u64, Option<Vec<u8>>)> = VecDeque::new();
    let mut more = false;
    let mut offset = start;
    let mut end = start;
    read_new_lines(path, &mut end, |line| {
        let at = offset;
        offset += line.len() as u64;
        if before.is_some_and(|b| at >= b) {
            return;
        }
        let class = classify(line);
        if class == Class::Skip {
            return;
        }
        if kept.len() == PAGE_LINES {
            kept.pop_front();
            more = true;
        }
        kept.push_back((at, (class == Class::Show).then(|| line.to_vec())));
    })
    .map_err(read_error)?;
    let lines = kept
        .into_iter()
        .map(|(offset, raw)| TranscriptLine {
            offset,
            entry: raw
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .map(slim),
        })
        .collect();
    Ok(TranscriptChunk {
        replace: after.is_some() && (resume.is_none() || more),
        more,
        newer: false,
        end,
        lines,
    })
}

/// The page that has the line at `around` in its middle.
fn read_around(path: &Path, around: u64) -> Result<TranscriptChunk, ApiError> {
    let mut offset = around;
    let mut end = around;
    let mut wanted = 0;
    let mut stop = None;
    read_new_lines(path, &mut end, |line| {
        if stop.is_none() && classify(line) != Class::Skip {
            wanted += 1;
            if wanted > PAGE_LINES / 2 {
                stop = Some(offset);
            }
        }
        offset += line.len() as u64;
    })
    .map_err(read_error)?;
    let chunk = read_window(path, None, stop)?;
    Ok(TranscriptChunk {
        newer: stop.is_some(),
        ..chunk
    })
}

/// Whether the messages, the commands and the diffs of a line have all the words. It compares only
/// letters and digits, because the marks of Markdown do not show.
fn may_show(entry: &Value, words: &[String]) -> bool {
    let mut text = String::new();
    for pointer in ["/message/content", "/attachment/prompt", "/content"] {
        let content = entry.pointer(pointer);
        text.push_str(content.and_then(Value::as_str).unwrap_or_default());
        for block in content.and_then(Value::as_array).into_iter().flatten() {
            for part in ["/text", "/input/command", "/input/content"] {
                let part = block.pointer(part).and_then(Value::as_str);
                text.push_str(part.unwrap_or_default());
            }
        }
    }
    let patch = entry.pointer("/toolUseResult/structuredPatch");
    for hunk in patch.and_then(Value::as_array).into_iter().flatten() {
        text.push_str(&hunk["lines"].to_string());
    }
    // The output of a tool has no text that Find covers.
    if text.is_empty() {
        return false;
    }
    let text = text.to_lowercase();
    let text: String = text.chars().filter(|c| c.is_alphanumeric()).collect();
    words.iter().all(|word| text.contains(word.as_str()))
}

/// The newest lines that can show `query`. The page decides, because only it knows what Chat shows.
/// An edit gives the line of its call and the line of its result: the page needs both for a diff.
// ponytail: a query without a letter or a digit gives the newest lines, and a word that goes on
// after a link is not found.
fn search_lines(path: &Path, query: &str) -> Result<TranscriptChunk, ApiError> {
    let words: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect();
    let mut found: BTreeMap<u64, Value> = BTreeMap::new();
    // The edits without a result yet, by id.
    let mut edits: HashMap<String, (u64, Value)> = HashMap::new();
    let mut more = false;
    let mut offset = 0;
    let mut end = 0;
    read_new_lines(path, &mut end, |line| {
        let at = offset;
        offset += line.len() as u64;
        if classify(line) != Class::Show {
            return;
        }
        let Ok(entry) = serde_json::from_slice(line).map(slim) else {
            return;
        };
        let mut wanted = may_show(&entry, &words);
        let blocks = entry["message"]["content"].as_array();
        for block in blocks.into_iter().flatten() {
            let id = |key: &str| block[key].as_str().unwrap_or_default().to_string();
            if matches!(block["name"].as_str(), Some("Edit" | "Write")) {
                edits.insert(id("id"), (at, entry.clone()));
            } else if let Some((call_at, call)) = edits.remove(&id("tool_use_id")) {
                if wanted || may_show(&call, &words) {
                    found.insert(call_at, call);
                    wanted = true;
                }
            }
        }
        if wanted {
            found.insert(at, entry);
        }
        while found.len() > MAX_FOUND {
            found.pop_first();
            more = true;
        }
    })
    .map_err(read_error)?;
    let lines = found
        .into_iter()
        .map(|(offset, entry)| TranscriptLine {
            offset,
            entry: Some(entry),
        })
        .collect();
    Ok(TranscriptChunk {
        replace: false,
        more,
        newer: false,
        end,
        lines,
    })
}

/// Moves the named fields out of an object. Any other value gives an empty object.
fn pick(value: Option<Value>, keys: &[&str]) -> Map<String, Value> {
    let Some(Value::Object(mut from)) = value else {
        return Map::new();
    };
    keys.iter()
        .filter_map(|&key| Some((key.to_string(), from.remove(key)?)))
        .collect()
}

/// Calls `visit` for each content block of a message or a queued prompt, in document order. An
/// image block also gets its number. `slim` and `transcript_image` both count with this function.
fn walk_blocks(entry: &mut Value, visit: &mut impl FnMut(&mut Value, Option<usize>)) {
    fn walk(
        node: &mut Value,
        images: &mut usize,
        visit: &mut impl FnMut(&mut Value, Option<usize>),
    ) {
        match node {
            Value::Array(items) => items.iter_mut().for_each(|item| walk(item, images, visit)),
            Value::Object(_) => {
                if node["type"] == "image" {
                    visit(node, Some(*images));
                    *images += 1;
                    return;
                }
                visit(node, None);
                if let Some(content) = node.get_mut("content") {
                    walk(content, images, visit);
                }
            }
            _ => {}
        }
    }
    let mut images = 0;
    for pointer in ["/message/content", "/attachment/prompt"] {
        if let Some(root) = entry.pointer_mut(pointer) {
            walk(root, &mut images, visit);
        }
    }
}

fn cut_strings(value: &mut Value) {
    match value {
        Value::String(text) if text.len() > MAX_STRING_BYTES => {
            let mut end = MAX_STRING_BYTES;
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            text.truncate(end);
            text.push_str(CUT_NOTE);
        }
        Value::Array(items) => items.iter_mut().for_each(cut_strings),
        Value::Object(map) => map.values_mut().for_each(cut_strings),
        _ => {}
    }
}

/// Keeps only the fields that the page reads, without image data and thinking text.
fn slim(mut entry: Value) -> Value {
    mentioned_image_as_block(&mut entry);
    let mut out = pick(
        Some(entry),
        &[
            "type",
            "subtype",
            "timestamp",
            "origin",
            "isApiErrorMessage",
            "effort",
            "isMeta",
            "content",
            "message",
            "attachment",
            "toolUseResult",
        ],
    );
    let nested: [(&str, &[&str]); 3] = [
        ("message", &["role", "model", "content"]),
        (
            "attachment",
            &[
                "type",
                "prompt",
                "commandMode",
                "isMeta",
                "origin",
                "filename",
                "content",
                "hookEvent",
            ],
        ),
        (
            "toolUseResult",
            &[
                "type",
                "filePath",
                "structuredPatch",
                "interrupted",
                "backgroundTaskId",
            ],
        ),
    ];
    for (key, keys) in nested {
        if let Some(value) = out.remove(key).filter(Value::is_object) {
            out.insert(key.to_string(), Value::Object(pick(Some(value), keys)));
        }
    }
    let mut out = Value::Object(out);
    walk_blocks(&mut out, &mut |block, image| {
        if let Some(index) = image {
            // Not `block["source"]["media_type"].take()`: that panics when `source` is not an object.
            let media_type = block.pointer("/source/media_type").cloned();
            *block =
                json!({ "type": "image", "source": { "media_type": media_type, "index": index } });
        } else if block["type"] == "thinking" || block["type"] == "redacted_thinking" {
            *block = json!({ "type": block["type"].take() });
        }
    });
    // A note shows 300 characters, so the full text of a hook is not needed.
    if out["attachment"]["type"] == "hook_system_message" {
        if let Some(Value::String(text)) = out.pointer_mut("/attachment/content") {
            if let Some((end, _)) = text.char_indices().nth(HOOK_CHARS) {
                text.truncate(end);
            }
        }
    }
    cut_strings(&mut out);
    out
}

/// The image number `index` of the line at `offset`, as a data URL.
fn image_at(path: &Path, offset: u64, index: usize) -> Result<String, ApiError> {
    let missing = || api_error("not_found", "The transcript has no such image");
    if !at_line_start(path, offset) {
        return Err(missing());
    }
    let mut reader = io::BufReader::new(std::fs::File::open(path).map_err(read_error)?);
    reader.seek(SeekFrom::Start(offset)).map_err(read_error)?;
    let mut line = Vec::new();
    reader.read_until(b'\n', &mut line).map_err(read_error)?;
    let mut entry: Value = serde_json::from_slice(&line).map_err(|_| missing())?;
    mentioned_image_as_block(&mut entry);
    let mut source = None;
    walk_blocks(&mut entry, &mut |block, image| {
        if image == Some(index) {
            source = Some(block["source"].take());
        }
    });
    let source = source.ok_or_else(missing)?;
    let (Some(media_type), Some(data)) = (source["media_type"].as_str(), source["data"].as_str())
    else {
        return Err(not_an_image());
    };
    if !IMAGE_TYPES.contains(&media_type) {
        return Err(not_an_image());
    }
    let bytes = crate::clipboard::decode_clipboard_payload(data).ok_or_else(not_an_image)?;
    check_image(&bytes)?;
    Ok(format!("data:{media_type};base64,{}", data.trim()))
}

fn image_file(root: &str, path: &str) -> Result<Vec<u8>, ApiError> {
    let (path, meta) = regular_file(root, path)?;
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(api_error("too_large", "The image file is too large"));
    }
    let bytes = std::fs::read(path).map_err(read_error)?;
    check_image(&bytes)?;
    Ok(bytes)
}

fn not_an_image() -> ApiError {
    api_error("not_an_image", "Not an image that Cowbell can show")
}

fn check_image(bytes: &[u8]) -> Result<(), ApiError> {
    match image_size(bytes) {
        None | Some((0, _) | (_, 0)) => Err(not_an_image()),
        Some((w, h)) if u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS => {
            Err(api_error("too_large", "The image has too many pixels"))
        }
        Some(_) => Ok(()),
    }
}

/// Width and height from the header of a PNG, GIF, JPEG or WebP file.
fn image_size(b: &[u8]) -> Option<(u32, u32)> {
    let is = |at: usize, want: &[u8]| b.get(at..at + want.len()) == Some(want);
    let byte = |at: usize| b.get(at).map(|&v| u32::from(v));
    let le16 = |at: usize| Some(byte(at)? | byte(at + 1)? << 8);
    let le24 = |at: usize| Some(le16(at)? | byte(at + 2)? << 16);
    let be16 = |at: usize| Some(byte(at)? << 8 | byte(at + 1)?);
    let be32 = |at: usize| Some(be16(at)? << 16 | be16(at + 2)?);

    if is(0, b"\x89PNG\r\n\x1a\n") && is(12, b"IHDR") {
        return Some((be32(16)?, be32(20)?));
    }
    if is(0, b"GIF87a") || is(0, b"GIF89a") {
        // A browser grows the screen to the first frame, so that frame counts too.
        let (w, h) = (le16(6)?, le16(8)?);
        let flags = byte(10)?;
        let colors = if flags & 0x80 == 0 {
            0
        } else {
            3 << ((flags & 7) + 1)
        };
        let mut at = 13 + colors;
        while byte(at)? == 0x21 {
            at += 2;
            while byte(at)? != 0 {
                at += 1 + byte(at)? as usize;
            }
            at += 1;
        }
        if byte(at)? != 0x2c {
            return None;
        }
        let right = le16(at + 1)? + le16(at + 5)?;
        let bottom = le16(at + 3)? + le16(at + 7)?;
        return Some((w.max(right), h.max(bottom)));
    }
    if is(0, b"\xff\xd8") {
        let mut at = 2;
        loop {
            if byte(at)? != 0xff {
                return None;
            }
            match byte(at + 1)? {
                0xff => at += 1,               // a fill byte
                0x01 | 0xd0..=0xd7 => at += 2, // a marker without a length
                0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                    return Some((be16(at + 7)?, be16(at + 5)?));
                }
                0xd9 | 0xda => return None, // the end or the pixels, without a size
                _ => at += 2 + be16(at + 2)?.max(2) as usize,
            }
        }
    }
    if is(0, b"RIFF") && is(8, b"WEBP") {
        if is(12, b"VP8 ") && is(23, b"\x9d\x01\x2a") {
            return Some((le16(26)? & 0x3fff, le16(28)? & 0x3fff));
        }
        if is(12, b"VP8L") && is(20, b"\x2f") {
            let bits = le16(21)? | le16(23)? << 16;
            return Some(((bits & 0x3fff) + 1, (bits >> 14 & 0x3fff) + 1));
        }
        if is(12, b"VP8X") {
            return Some((le24(24)? + 1, le24(27)? + 1));
        }
    }
    None
}

/// Saves a pasted image in `dir` under a name that nobody else chooses.
fn save_image(dir: &Path, bytes: &[u8], now: SystemTime) -> Result<PathBuf, ApiError> {
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(api_error("too_large", "The image is too large"));
    }
    check_image(bytes)?;
    // `check_image` accepts only these four.
    let ext = match bytes[0] {
        0x89 => "png",
        b'G' => "gif",
        0xff => "jpg",
        _ => "webp",
    };
    crate::platform::create_private_dir(dir).map_err(read_error)?;
    if !std::fs::symlink_metadata(dir).map_err(read_error)?.is_dir() {
        return Err(api_error("io_error", "The image folder is a link"));
    }
    drop_old_images(dir, now);
    let secs = now.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    // ponytail: UTC, because std has no local time and a new crate is not worth it.
    let (year, month, day, h, m, s) =
        crate::statusline::civil_from_unix_utc(i64::try_from(secs).unwrap_or(0));
    for n in 1..1000 {
        let name = format!("pasted-{year:04}{month:02}{day:02}-{h:02}{m:02}{s:02}-{n}.{ext}");
        let path = dir.join(name);
        let mut file = match crate::platform::create_private_file(&path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => other.map_err(read_error)?,
        };
        if let Err(e) = file.write_all(bytes) {
            let _ = std::fs::remove_file(&path);
            return Err(read_error(e));
        }
        return Ok(path);
    }
    Err(api_error("io_error", "No free name for the image"))
}

/// Deletes old files in `dir`. The metadata is of the entry itself, so a link and its target stay.
fn drop_old_images(dir: &Path, now: SystemTime) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        let age = meta
            .modified()
            .ok()
            .and_then(|t| now.duration_since(t).ok());
        if meta.is_file() && age.is_some_and(|age| age > KEEP_IMAGES) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The file that a mention names: relative to `root`, or to `home` after `~`.
fn mentioned_file(root: &str, home: &Path, path: &str) -> Result<PathBuf, ApiError> {
    let in_home = path
        .strip_prefix('~')
        .filter(|rest| rest.is_empty() || rest.starts_with(['/', '\\']));
    let file = match in_home {
        Some(rest) => home.join(rest.trim_start_matches(['/', '\\'])),
        None => Path::new(root).join(path),
    };
    // Before any access: a UNC or device path can send the credentials of the user to a server.
    if !file.is_absolute() || !crate::platform::has_disk_prefix(&file) {
        return Err(api_error("bad_path", "Not a file on this computer"));
    }
    std::fs::symlink_metadata(&file).map_err(read_error)?;
    Ok(file)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| api_error("io_error", e.to_string()))?
}

#[tauri::command]
pub async fn transcript_read(
    session_id: String,
    after: Option<u64>,
    before: Option<u64>,
    around: Option<u64>,
) -> Result<TranscriptChunk, ApiError> {
    blocking(move || {
        let path = find_transcript(&default_projects_dir(), &session_id)?;
        match around {
            Some(at) => read_around(&path, at),
            None => read_window(&path, after, before),
        }
    })
    .await
}

#[tauri::command]
pub async fn transcript_search(
    session_id: String,
    query: String,
) -> Result<TranscriptChunk, ApiError> {
    blocking(move || {
        let path = find_transcript(&default_projects_dir(), &session_id)?;
        search_lines(&path, &query)
    })
    .await
}

#[tauri::command]
pub async fn transcript_sessions(
    session_id: Option<String>,
    cwd: Option<String>,
) -> Result<Vec<SessionRow>, ApiError> {
    blocking(move || {
        list_sessions(
            &default_projects_dir(),
            session_id.as_deref(),
            cwd.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn transcript_image(
    session_id: String,
    offset: u64,
    index: usize,
) -> Result<String, ApiError> {
    blocking(move || {
        let path = find_transcript(&default_projects_dir(), &session_id)?;
        image_at(&path, offset, index)
    })
    .await
}

#[tauri::command]
pub async fn chat_image_file(root: String, path: String) -> Result<tauri::ipc::Response, ApiError> {
    blocking(move || image_file(&root, &path).map(tauri::ipc::Response::new)).await
}

/// The raw body is the image. Gives the path of the saved file.
#[tauri::command]
pub async fn chat_save_pasted_image(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(not_an_image());
    };
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(api_error("too_large", "The image is too large"));
    }
    let bytes = bytes.clone();
    let cache = app.path().app_cache_dir().map_err(no_folder)?;
    blocking(move || {
        let path = save_image(&cache.join("chat-images"), &bytes, SystemTime::now())?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

/// Shows a mentioned file in Finder or Explorer. It never opens the file.
#[tauri::command]
pub async fn chat_reveal_file(
    app: tauri::AppHandle,
    root: String,
    path: String,
) -> Result<(), ApiError> {
    let home = app.path().home_dir().map_err(no_folder)?;
    blocking(move || crate::record::reveal(&app, &mentioned_file(&root, &home, &path)?)).await
}

fn no_folder(e: tauri::Error) -> ApiError {
    api_error("io_error", e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_root(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "cowbell-transcript-test-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(name: &str, text: &str) -> PathBuf {
        let path = temp_root(name).join("s.jsonl");
        std::fs::write(&path, text).unwrap();
        path
    }

    fn user(text: &str) -> String {
        json!({ "type": "user", "message": { "role": "user", "content": text } }).to_string() + "\n"
    }

    fn texts(chunk: &TranscriptChunk) -> Vec<&str> {
        chunk
            .lines
            .iter()
            .map(|l| {
                l.entry.as_ref().map_or("null", |e| {
                    e["message"]["content"].as_str().unwrap_or("other")
                })
            })
            .collect()
    }

    #[test]
    fn lists_the_other_sessions_of_the_folder_newest_first() {
        let projects = temp_root("sessions");
        let folder = projects.join("-a-b");
        std::fs::create_dir_all(&folder).unwrap();
        let line = |kind: &str, key: &str, text: &str| {
            format!("{{\"type\":\"{kind}\",\"{key}\":\"{text}\"}}\n")
        };
        let put = |id: &str, text: String, age: u64| {
            let path = folder.join(format!("{id}.jsonl"));
            std::fs::write(&path, text).unwrap();
            let file = std::fs::File::options().write(true).open(path).unwrap();
            file.set_modified(SystemTime::now() - Duration::from_secs(age))
                .unwrap();
        };
        put("now", line("ai-title", "aiTitle", "Current"), 0);
        let named =
            line("custom-title", "customTitle", "Named") + &line("ai-title", "aiTitle", "Auto");
        put("old", named, 100);
        put("new", line("last-prompt", "lastPrompt", "fix  it"), 10);
        put("cleared", line("last-prompt", "lastPrompt", "/clear"), 5);
        put("bad.id", line("ai-title", "aiTitle", "Bad"), 1);
        let rows = |id, cwd| -> Vec<(String, String)> {
            let list = list_sessions(&projects, id, cwd).unwrap();
            list.into_iter().map(|r| (r.id, r.title)).collect()
        };
        let want = [("new", "fix it"), ("old", "Named")].map(|(a, b)| (a.into(), b.into()));
        assert_eq!(rows(Some("now"), None), want);
        // No file for the session yet: the folder comes from the `cwd`.
        assert_eq!(rows(Some("none"), Some("/a/b")).len(), 3);
        assert!(rows(None, Some("/x")).is_empty());
        assert!(list_sessions(&projects, Some("../x"), None).is_err());
    }

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b
    }

    fn base64(bytes: &[u8]) -> String {
        const SYMBOLS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n =
                chunk.iter().fold(0u32, |n, &b| n << 8 | u32::from(b)) << (8 * (3 - chunk.len()));
            for i in 0..4 {
                if i <= chunk.len() {
                    out.push(SYMBOLS[(n >> (18 - 6 * i) & 63) as usize] as char);
                } else {
                    out.push('=');
                }
            }
        }
        out
    }

    fn image(media_type: &str, data: &str) -> Value {
        json!({ "type": "image", "source": { "type": "base64", "media_type": media_type, "data": data } })
    }

    #[test]
    fn a_partial_last_line_waits_for_its_newline() {
        let path = write("partial", &(user("one") + r#"{"type":"user","mess"#));
        let first = read_window(&path, None, None).unwrap();
        assert_eq!(texts(&first), ["one"]);
        assert_eq!(first.end, user("one").len() as u64);

        std::fs::write(&path, user("one") + &user("two")).unwrap();
        let next = read_window(&path, Some(first.end), None).unwrap();
        assert_eq!(texts(&next), ["two"]);
        assert_eq!(next.lines[0].offset, first.end);
        assert!(!next.replace && !next.more);
        let none = read_window(&path, Some(next.end), None).unwrap();
        assert_eq!((none.lines.len(), none.end), (0, next.end));
        assert!(!none.replace);
    }

    #[test]
    fn a_malformed_line_gives_a_null_entry() {
        let path = write("malformed", &format!("{{oops\n\n{}", user("ok")));
        assert_eq!(
            texts(&read_window(&path, None, None).unwrap()),
            ["null", "ok"]
        );
    }

    #[test]
    fn pages_from_the_tail_and_before_an_offset() {
        let all: String = (0..450).map(|i| user(&i.to_string())).collect();
        let path = write("pages", &all);
        let tail = read_window(&path, None, None).unwrap();
        assert_eq!((tail.lines.len(), tail.more), (PAGE_LINES, true));
        assert_eq!((texts(&tail)[0], texts(&tail)[199]), ("250", "449"));
        assert!(!tail.replace);

        let older = read_window(&path, None, Some(tail.lines[0].offset)).unwrap();
        assert_eq!((texts(&older)[0], texts(&older)[199]), ("50", "249"));
        assert!(older.more);
        let oldest = read_window(&path, None, Some(older.lines[0].offset)).unwrap();
        assert_eq!((oldest.lines.len(), oldest.more), (50, false));

        // More new lines than one page: the page must drop what it holds.
        let jump = read_window(&path, Some(0), None).unwrap();
        assert!(jump.replace && jump.more);
    }

    #[test]
    fn a_page_around_a_line_has_it_in_the_middle() {
        let all: Vec<String> = (0..450).map(|i| user(&i.to_string())).collect();
        let path = write("around", &all.concat());
        let page = |i: usize| read_around(&path, all[..i].concat().len() as u64).unwrap();

        let middle = page(200);
        assert_eq!(middle.lines.len(), PAGE_LINES);
        assert_eq!((texts(&middle)[0], texts(&middle)[100]), ("100", "200"));
        assert!(middle.more && middle.newer && !middle.replace);

        let first = page(0);
        assert_eq!((first.lines.len(), texts(&first)[0]), (100, "0"));
        assert!(!first.more && first.newer);

        // The page has the end of the file, so Chat can follow it from here.
        let last = page(449);
        assert_eq!((last.lines.len(), texts(&last)[199]), (PAGE_LINES, "449"));
        assert!(last.more && !last.newer);
        assert_eq!(last.end, all.concat().len() as u64);
    }

    #[test]
    fn a_search_gives_the_lines_that_can_show_the_words() {
        let line = |v: Value| v.to_string() + "\n";
        let claude = |block: Value| {
            line(
                json!({ "type": "assistant", "message": { "role": "assistant", "model": "opus", "content": [block] } }),
            )
        };
        let result = |id: &str, extra: Value| {
            line(
                json!({ "type": "user", "toolUseResult": extra, "message": { "role": "user", "content": [
                    { "type": "tool_result", "tool_use_id": id, "content": [{ "type": "text", "text": "output" }] },
                ] } }),
            )
        };
        let call = |id: &str, name: &str, input: Value| {
            claude(json!({ "type": "tool_use", "id": id, "name": name, "input": input }))
        };
        let lines = [
            user("Fix the **un**likely bug"),
            claude(json!({ "type": "text", "text": "See [the docs](http://x), please" })),
            call("b", "Bash", json!({ "command": "ls Folder" })),
            result("b", json!({})),
            call("e", "Edit", json!({ "file_path": "/a", "new_string": "x" })),
            result(
                "e",
                json!({ "structuredPatch": [{ "oldStart": 1, "lines": [" near", "+x"] }] }),
            ),
            call("w", "Write", json!({ "content": "fresh" })),
            result("w", json!({ "type": "create" })),
        ];
        let path = write("search", &lines.concat());
        let found = |query: &str| -> Vec<usize> {
            let chunk = search_lines(&path, query).unwrap();
            assert!(!chunk.more);
            let index =
                |at: u64| (0..lines.len()).find(|&i| lines[..i].concat().len() as u64 == at);
            chunk
                .lines
                .iter()
                .map(|l| index(l.offset).unwrap())
                .collect()
        };
        assert_eq!(found("UNLIKELY bug"), [0]);
        assert_eq!(found("docs, please"), [1]);
        assert_eq!(found("folder"), [2]);
        // The call and the result of an edit, also when only one of them has the word.
        assert_eq!(found("near"), [4, 5]);
        assert_eq!(found("fresh"), [6, 7]);
        for none in ["output", "assistant", "opus", "unlikely docs"] {
            assert!(found(none).is_empty(), "{none}");
        }
        // No letter or digit: the page checks each line that has text. The output of Bash has none.
        assert_eq!(found("=>"), [0, 1, 2, 4, 5, 6, 7]);
    }

    #[test]
    fn a_search_keeps_the_newest_lines() {
        let all: String = (0..=MAX_FOUND)
            .map(|i| user(&format!("word {i}")))
            .collect();
        let chunk = search_lines(&write("search-many", &all), "word").unwrap();
        assert_eq!((chunk.lines.len(), chunk.more), (MAX_FOUND, true));
        assert_eq!(texts(&chunk)[0], "word 1");
    }

    #[test]
    fn a_shorter_or_replaced_file_gives_replace() {
        let path = write("shrink", &(user("one") + &user("two")));
        let end = read_window(&path, None, None).unwrap().end;
        std::fs::write(&path, user("new")).unwrap();
        for after in [end, 5] {
            let chunk = read_window(&path, Some(after), None).unwrap();
            assert!(chunk.replace, "after {after}");
            assert_eq!(texts(&chunk), ["new"]);
        }
    }

    #[test]
    fn only_chat_lines_are_wanted() {
        let class = |v: Value| classify(v.to_string().as_bytes());
        let message = json!({ "role": "user", "content": "x" });
        for kind in ["api-request-blob", "ai-title", "progress-without-message"] {
            assert!(class(json!({ "type": kind })) == Class::Skip, "{kind}");
        }
        assert!(class(json!({ "type": "api-request-blob", "message": message })) == Class::Skip);
        assert!(class(json!({ "type": "mode", "isMeta": "odd" })) == Class::Skip);
        assert!(class(json!({ "type": "brand-new", "message": message })) == Class::Unknown);
        assert!(class(json!({ "type": "brand-new", "message": null })) == Class::Skip);
        assert!(class(json!({ "type": "user", "isMeta": "odd" })) == Class::Unknown);
        for flag in ["isMeta", "isSidechain", "isCompactSummary"] {
            let line = json!({ "type": "user", flag: true, "message": message });
            assert!(class(line) == Class::Skip, "{flag}");
        }
        assert!(class(json!({ "type": "system", "subtype": "compact_boundary" })) == Class::Show);
        assert!(class(json!({ "type": "system", "subtype": "other" })) == Class::Skip);
        let attachment =
            |kind: &str| json!({ "type": "attachment", "attachment": { "type": kind } });
        assert!(class(attachment("queued_command")) == Class::Show);
        assert!(class(attachment("other")) == Class::Skip);
    }

    /// The exact JSON that the page reads for `/context` and an unknown command (`parseTranscript`).
    #[test]
    fn a_long_hook_message_is_cut() {
        let hook = json!({ "type": "attachment", "attachment": { "type": "hook_system_message", "content": "é".repeat(HOOK_CHARS + 1) } });
        assert_eq!(slim(hook)["attachment"]["content"], "é".repeat(HOOK_CHARS));
    }

    #[test]
    fn the_page_gets_the_context_report_and_an_unknown_command() {
        let command =
            "<command-name>/context</command-name>\n   <command-message>context</command-message>";
        let lines = [
            json!({ "type": "system", "subtype": "local_command", "content": command, "uuid": "u" }),
            json!({ "type": "system", "subtype": "local_command", "content": "<local-command-stdout>\u{1b}[1mgrid</local-command-stdout>" }),
            json!({ "type": "user", "isMeta": true, "message": { "role": "user", "content": "## Context Usage\n\n**Model:** x" } }),
            json!({ "type": "user", "isMeta": true, "message": { "role": "user", "content": "Caveat: ## Context Usage" } }),
            json!({ "type": "system", "subtype": "informational", "content": "Unknown command: /nosuch", "level": "warning" }),
            json!({ "type": "system", "subtype": "informational", "content": "Other news" }),
            json!({ "type": "attachment", "attachment": { "type": "hook_system_message", "hookEvent": "Stop", "content": "note", "toolUseID": "x" } }),
        ];
        let text: String = lines.iter().map(|line| line.to_string() + "\n").collect();
        let chunk = read_window(&write("context", &text), None, None).unwrap();
        let entries: Vec<Value> = chunk.lines.into_iter().map(|l| l.entry.unwrap()).collect();
        assert_eq!(
            entries,
            [
                json!({ "type": "system", "subtype": "local_command", "content": command }),
                json!({ "type": "system", "subtype": "local_command", "content": "<local-command-stdout>\u{1b}[1mgrid</local-command-stdout>" }),
                json!({ "type": "user", "isMeta": true, "message": { "role": "user", "content": "## Context Usage\n\n**Model:** x" } }),
                json!({ "type": "system", "subtype": "informational", "content": "Unknown command: /nosuch" }),
                json!({ "type": "system", "subtype": "informational", "content": "Other news" }),
                json!({ "type": "attachment", "attachment": { "type": "hook_system_message", "hookEvent": "Stop", "content": "note" } }),
            ]
        );
    }

    /// The label in the message box has no other source.
    #[test]
    fn slim_keeps_the_model_and_the_effort() {
        let out = slim(json!({
            "type": "assistant",
            "effort": "medium",
            "message": { "role": "assistant", "model": "claude-opus-5-6", "id": "x", "content": [] },
        }));
        assert_eq!(
            out,
            json!({
                "type": "assistant",
                "effort": "medium",
                "message": { "role": "assistant", "model": "claude-opus-5-6", "content": [] },
            })
        );
    }

    #[test]
    fn slim_keeps_no_private_or_large_data() {
        let long = "é".repeat(MAX_STRING_BYTES);
        let out = slim(json!({
            "type": "user",
            "cwd": "SECRET",
            "message": { "role": "user", "id": "SECRET", "content": [
                { "type": "thinking", "thinking": "SECRET", "signature": "SECRET" },
                { "type": "redacted_thinking", "data": "SECRET" },
                { "type": "tool_result", "tool_use_id": "t1", "content": [image("image/png", "SECRET")] },
                image("image/jpeg", "SECRET"),
                { "type": "text", "text": long },
            ] },
            "toolUseResult": { "filePath": "/a", "originalFile": "SECRET", "structuredPatch": [], "file": { "base64": "SECRET" } },
        }));
        assert!(!out.to_string().contains("SECRET"));
        let content = &out["message"]["content"];
        assert_eq!(content[0], json!({ "type": "thinking" }));
        assert_eq!(
            content[2]["content"][0]["source"],
            json!({ "media_type": "image/png", "index": 0 })
        );
        assert_eq!(content[3]["source"]["index"], 1);
        assert_eq!(
            out["toolUseResult"],
            json!({ "filePath": "/a", "structuredPatch": [] })
        );
        let text = content[4]["text"].as_str().unwrap();
        assert!(text.ends_with(CUT_NOTE));
        assert!(text.len() <= MAX_STRING_BYTES + CUT_NOTE.len());
        // A result that is a plain string is not an object.
        assert!(slim(json!({ "type": "user", "toolUseResult": "x" }))
            .get("toolUseResult")
            .is_none());
        // Wrong shapes must not panic: a release build aborts on a panic.
        for source in [json!("x"), json!(1), json!([1]), json!(null)] {
            let block = json!({ "type": "image", "source": source });
            let out = slim(json!({ "type": "user", "message": { "content": [block] } }));
            assert_eq!(out["message"]["content"][0]["source"]["index"], 0);
        }
    }

    #[test]
    fn slim_and_transcript_image_count_alike() {
        let data = [png(1, 1), png(2, 2), png(3, 3)].map(|b| base64(&b));
        let line = json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "content": [image("image/png", &data[0]), image("image/png", &data[1])] },
            image("image/png", &data[2]),
        ] } });
        let path = write("image", &format!("{}{line}\n", user("first")));
        let chunk = read_window(&path, None, None).unwrap();
        let content = &chunk.lines[1].entry.as_ref().unwrap()["message"]["content"];
        let blocks = [
            &content[0]["content"][0],
            &content[0]["content"][1],
            &content[1],
        ];
        for (block, data) in blocks.iter().zip(&data) {
            let index = block["source"]["index"].as_u64().unwrap() as usize;
            let url = image_at(&path, chunk.lines[1].offset, index).unwrap();
            assert_eq!(url, format!("data:image/png;base64,{data}"));
        }
        let offset = chunk.lines[1].offset;
        for (offset, index) in [
            (offset, 3),
            (offset + 1, 0),
            (0, 0),
            (chunk.end, 0),
            (9999, 0),
        ] {
            let err = image_at(&path, offset, index).unwrap_err();
            assert_eq!(err.code, "not_found", "{offset} {index}");
        }
    }

    #[test]
    fn a_mentioned_image_shows_and_loads() {
        let file = |content: Value| json!({ "type": "attachment", "attachment": { "type": "file", "filename": "/a b/c.png", "displayPath": "SECRET", "content": content } });
        let data = base64(&png(4, 3));
        let good = file(
            json!({ "type": "image", "file": { "base64": data, "type": "image/png", "originalSize": 1 } }),
        );
        let text = file(json!({ "type": "text", "file": { "content": "SECRET" } }));
        let odd = file(json!("x"));
        let no_file = file(json!({ "type": "image", "file": 7 }));
        let path = write(
            "mention",
            &format!("{}{text}\n{odd}\n{good}\n{no_file}\n", user("see")),
        );
        let chunk = read_window(&path, None, None).unwrap();
        assert_eq!(chunk.lines.len(), 3);
        let shown = chunk.lines[1].entry.as_ref().unwrap();
        assert!(!shown.to_string().contains("SECRET") && !shown.to_string().contains(&data));
        assert_eq!(shown["attachment"]["filename"], "/a b/c.png");
        assert_eq!(shown["message"]["content"][0]["source"]["index"], 0);
        assert_eq!(
            image_at(&path, chunk.lines[1].offset, 0).unwrap(),
            format!("data:image/png;base64,{data}")
        );
        assert_eq!(
            image_at(&path, chunk.lines[2].offset, 0).unwrap_err().code,
            "not_an_image"
        );
    }

    #[test]
    fn a_bad_transcript_image_is_refused() {
        let code = |media_type: &str, data: &str| {
            let line =
                json!({ "type": "user", "message": { "content": [image(media_type, data)] } });
            let path = write("bad-image", &format!("{line}\n"));
            image_at(&path, 0, 0).unwrap_err().code
        };
        let good = base64(&png(1, 1));
        assert_eq!(code("image/svg+xml", &good), "not_an_image");
        assert_eq!(code("image/png", "*not base64*"), "not_an_image");
        assert_eq!(code("image/png", ""), "not_an_image");
        assert_eq!(code("image/png", &base64(b"text")), "not_an_image");
        assert_eq!(code("image/png", &base64(&png(10_000, 6_000))), "too_large");
    }

    #[test]
    fn finds_the_newest_transcript_by_id() {
        let projects = temp_root("find");
        for (slug, age) in [("old", 100), ("new", 0)] {
            std::fs::create_dir_all(projects.join(slug)).unwrap();
            let file = std::fs::File::create(projects.join(slug).join("abc.jsonl")).unwrap();
            file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(age))
                .unwrap();
        }
        let found = find_transcript(&projects, "abc").unwrap();
        assert!(found.ends_with("new/abc.jsonl"), "{found:?}");
        let code = |id: &str| find_transcript(&projects, id).unwrap_err().code;
        assert_eq!(code("other"), "not_found");
        for bad in ["../x", "", &"a".repeat(129)] {
            assert_eq!(code(bad), "invalid_session", "{bad:?}");
        }
        let gone = find_transcript(&projects.join("gone"), "abc").unwrap_err();
        assert_eq!(gone.code, "not_found");
    }

    #[test]
    fn image_files_stay_inside_the_root() {
        let base = temp_root("file");
        let root = base.join("project");
        std::fs::create_dir_all(root.join("dir.png")).unwrap();
        std::fs::write(root.join("a.png"), png(4, 3)).unwrap();
        std::fs::write(root.join("big.png"), png(10_000, 6_000)).unwrap();
        std::fs::write(root.join("text.png"), "text").unwrap();
        let outside = base.join("outside.png");
        std::fs::write(&outside, png(4, 3)).unwrap();

        let root_text = root.to_string_lossy();
        let read = |path: &str| image_file(&root_text, path).map_err(|e| e.code);
        assert_eq!(read("a.png"), Ok(png(4, 3)));
        assert_eq!(read(&root.join("a.png").to_string_lossy()), Ok(png(4, 3)));
        for (path, code) in [
            ("../outside.png", "outside_root"),
            (&*outside.to_string_lossy(), "outside_root"),
            ("text.png", "not_an_image"),
            ("dir.png", "not_a_file"),
            ("big.png", "too_large"),
            ("gone.png", "not_found"),
        ] {
            assert_eq!(read(path), Err(code.to_string()), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link.png")).unwrap();
            assert_eq!(read("link.png"), Err("outside_root".to_string()));
        }
        let sparse = std::fs::File::create(root.join("huge.png")).unwrap();
        sparse.set_len(MAX_IMAGE_BYTES + 1).unwrap();
        assert_eq!(read("huge.png"), Err("too_large".to_string()));
    }

    #[test]
    fn a_pasted_image_gets_a_private_file_with_a_name_from_its_date_and_type() {
        let dir = temp_root("paste").join("chat-images");
        let now = UNIX_EPOCH + Duration::from_secs(946_684_800 + 3_723); // 2000-01-01 01:02:03
        let gif = b"GIF89a\x01\0\x01\0\0\0\0\x2c\0\0\0\0\x01\0\x01\0".to_vec();
        let jpeg = b"\xff\xd8\xff\xc0\x00\x11\x08\x00\x01\x00\x01".to_vec();
        let webp = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x01\0\0\x01\0\0".to_vec();
        for (bytes, name) in [
            (png(4, 3), "pasted-20000101-010203-1.png"),
            (png(5, 3), "pasted-20000101-010203-2.png"),
            (gif, "pasted-20000101-010203-1.gif"),
            (jpeg, "pasted-20000101-010203-1.jpg"),
            (webp, "pasted-20000101-010203-1.webp"),
        ] {
            assert_eq!(save_image(&dir, &bytes, now).unwrap(), dir.join(name));
            assert_eq!(std::fs::read(dir.join(name)).unwrap(), bytes);
        }
        let mut huge = png(4, 3);
        huge.resize(MAX_IMAGE_BYTES as usize, 0);
        assert!(save_image(&dir, &huge, now).is_ok());
        huge.push(0);
        let count = std::fs::read_dir(&dir).unwrap().count();
        for (bytes, code) in [
            (&huge[..], "too_large"),
            (&png(10_000, 6_000)[..], "too_large"),
            (b"", "not_an_image"),
            (
                b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
                "not_an_image",
            ),
            (b"II*\0 a tiff", "not_an_image"),
        ] {
            assert_eq!(save_image(&dir, bytes, now).unwrap_err().code, code);
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), count);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&dir.join("pasted-20000101-010203-1.png")), 0o600);
        }
    }

    #[test]
    fn a_paste_drops_old_images_only() {
        let base = temp_root("cleanup");
        let dir = base.join("chat-images");
        std::fs::create_dir_all(dir.join("folder")).unwrap();
        let now = SystemTime::now();
        let make = |path: &Path, days: u64| {
            let file = std::fs::File::create(path).unwrap();
            file.set_modified(now - Duration::from_secs(days * 86_400))
                .unwrap();
        };
        make(&dir.join("old.png"), 31);
        make(&dir.join("new.png"), 29);
        make(&dir.join("folder").join("deep.png"), 90);
        make(&base.join("outside.png"), 90);
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("outside.png"), dir.join("link.png")).unwrap();
        save_image(&dir, &png(4, 3), now).unwrap();
        assert!(!dir.join("old.png").exists());
        assert!(dir.join("new.png").exists());
        assert!(dir.join("folder").join("deep.png").exists());
        assert!(base.join("outside.png").exists());
        #[cfg(unix)]
        {
            assert!(dir.join("link.png").exists());
            // The folder itself can be a link too.
            make(&dir.join("old.png"), 31);
            let linked = base.join("linked");
            std::os::unix::fs::symlink(&dir, &linked).unwrap();
            let refused = save_image(&linked, &png(4, 3), now).unwrap_err();
            assert_eq!(refused.code, "io_error");
            assert!(dir.join("old.png").exists());
        }
    }

    #[test]
    fn a_mention_names_a_file_in_the_project_or_the_home() {
        let base = temp_root("reveal");
        let (root, home) = (base.join("project"), base.join("home"));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(root.join("src").join("a b.ts"), "").unwrap();
        std::fs::write(home.join("n.txt"), "").unwrap();
        let root_text = root.to_string_lossy();
        let find = |path: &str| mentioned_file(&root_text, &home, path).map_err(|e| e.code);
        assert_eq!(find("src/a b.ts"), Ok(root.join("src").join("a b.ts")));
        assert_eq!(find("~/n.txt"), Ok(home.join("n.txt")));
        assert_eq!(find("~//n.txt"), Ok(home.join("n.txt")));
        let full = home.join("n.txt");
        assert_eq!(find(&full.to_string_lossy()), Ok(full.clone()));
        for missing in ["gone.ts", "~/gone", "~other/n.txt"] {
            assert_eq!(find(missing), Err("not_found".to_string()), "{missing}");
        }
        // No working folder is known.
        let no_root = |path: &str| mentioned_file("", &home, path).map_err(|e| e.code);
        assert_eq!(no_root("src/a.ts"), Err("bad_path".to_string()));
        assert_eq!(no_root(&full.to_string_lossy()), Ok(full.clone()));
        #[cfg(windows)]
        for remote in [
            r"\\server\share\a.txt",
            "//server/share/a.txt",
            r"\\?\UNC\server\share\a.txt",
            r"\\.\C:\a.txt",
        ] {
            assert_eq!(find(remote), Err("bad_path".to_string()), "{remote}");
        }
    }

    #[test]
    fn image_size_of_each_format() {
        // A 1 x 1 screen with 2 colors, one extension, then a frame of 300 x 200.
        let mut gif = b"GIF89a\x01\0\x01\0\x80\0\0abcdef".to_vec();
        gif.extend(b"\x21\xf9\x04\0\0\0\0\0\x2c\0\0\0\0\x2c\x01\xc8\0");
        // An APP0 segment of 4 bytes, a fill byte, then SOF2.
        let jpeg = b"\xff\xd8\xff\xe0\x00\x04ab\xff\xff\xc2\x00\x11\x08\x00\xc8\x01\x2c".to_vec();
        let vp8 = b"RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0\x9d\x01\x2a\x2c\x41\xc8\x00".to_vec();
        let bits: u32 = 299 | 199 << 14;
        let mut vp8l = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        vp8l.extend(bits.to_le_bytes());
        let vp8x = b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x2b\x01\0\xc7\0\0".to_vec();
        for (name, bytes) in [
            ("png", png(300, 200)),
            ("gif", gif),
            ("jpeg", jpeg),
            ("vp8", vp8),
            ("vp8l", vp8l),
            ("vp8x", vp8x),
        ] {
            assert_eq!(image_size(&bytes), Some((300, 200)), "{name}");
            for cut in 0..bytes.len() {
                assert_eq!(image_size(&bytes[..cut]), None, "{name} cut at {cut}");
            }
        }
        assert_eq!(image_size(b"\xff\xd8\xff\xda\x00\x02"), None);
        assert_eq!(check_image(&png(0, 5)).unwrap_err().code, "not_an_image");
    }
}
