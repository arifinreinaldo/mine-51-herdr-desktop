//! Chat view: reads a Claude Code transcript (`~/.claude/projects/<slug>/<session-id>.jsonl`) and
//! the images that a chat shows. Everything here is read-only.
//!
//! Transcript text is private and untrusted. This module never logs it, and it cuts large data
//! before IPC: the page gets image positions, not image bytes.

use std::collections::VecDeque;
use std::io::{self, BufRead, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::de::IgnoredAny;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::commands::ApiError;
use crate::files::regular_file;
use crate::flutter::api_error;
use crate::usage::{default_projects_dir, is_valid_session_id};
use crate::usage_history::{at_line_start, read_new_lines};

/// The most lines in one answer.
const PAGE_LINES: usize = 200;
const MAX_STRING_BYTES: usize = 256 * 1024;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
/// A small file can hold a huge picture. The page must not decode it.
const MAX_IMAGE_PIXELS: u64 = 50_000_000;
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
    if [head.is_meta, head.is_sidechain, head.is_compact_summary].contains(&Some(true)) {
        return Class::Skip;
    }
    let attachment = head.attachment.and_then(|a| a.kind);
    match head.kind.as_deref().unwrap_or("") {
        "user" | "assistant" => Class::Show,
        "system" if head.subtype.as_deref() == Some("compact_boundary") => Class::Show,
        "attachment" if attachment.as_deref() == Some("queued_command") => Class::Show,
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
            "message",
            "attachment",
            "toolUseResult",
        ],
    );
    let nested: [(&str, &[&str]); 3] = [
        ("message", &["role", "content"]),
        (
            "attachment",
            &[
                "type",
                "prompt",
                "commandMode",
                "isMeta",
                "origin",
                "filename",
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
) -> Result<TranscriptChunk, ApiError> {
    blocking(move || {
        let path = find_transcript(&default_projects_dir(), &session_id)?;
        read_window(&path, after, before)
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
