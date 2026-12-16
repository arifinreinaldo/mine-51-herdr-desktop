//! Suspend and Resume of a Claude agent pane (`src/appAgentSuspend.ts`), and
//! the `/rename` that a Cowbell tab rename types into Claude (`renameTab`).
//!
//! The GUI client socket cannot call `agent.list`, `agent.start` or
//! `pane.process_info`: herdr marks them `client_shell = false` (herdr
//! `src/api/schema.rs:81,90,98`). So these commands run the herdr CLI, like
//! `engine::stop_server`. The webview passes typed operations only, never a
//! command line, and this module checks every value.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::Value;
use tokio::process::Command as AsyncCommand;

use crate::commands::ApiError;
use crate::engine::{apply_no_window, locate_herdr, run_output_with_timeout, EngineStatus};

/// `herdr agent start --timeout`: how long herdr waits for Claude to be ready.
const START_WAIT_MS: &str = "60000";
/// Longer than `START_WAIT_MS`, so herdr answers before `kill_on_drop` fires.
const START_TIMEOUT: Duration = Duration::from_secs(75);
/// 10 s for Claude to leave after `/exit`, the same limit as suspend.
const EXIT_POLL: Duration = Duration::from_millis(250);
const EXIT_POLLS: u32 = 40;
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);
/// The longest tab name, in chars, that `rename_claude` types as `/rename <name>`.
const MAX_RENAME_CHARS: usize = 100;
/// Ctrl+U presses that empty Claude's prompt: `PROMPT_CLEAR_KEYS` in `src/agentSuspend.ts`.
const PROMPT_CLEAR_KEYS: usize = 64;

/// The herdr binary, found once: `locate_herdr` runs `herdr --version` (up to
/// 3 s) on every call, and one suspend makes three CLI calls.
// shortcut: a herdr moved to another path while the GUI runs is not seen until restart, upgrade when that matters.
static HERDR_PATH: OnceLock<PathBuf> = OnceLock::new();

/// One CLI call: `{"op":"agent_list"}`,
/// `{"op":"resume_claude","pane_id":"w1:p2","session_id":"<uuid>"}` or
/// `{"op":"rename_claude","pane_id":"w1:p2","name":"<tab name>"}`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HerdrCliOp {
    AgentList,
    ResumeClaude { pane_id: String, session_id: String },
    RenameClaude { pane_id: String, name: String },
    ExitClaude { pane_id: String },
}

/// The tap's pane rule, with a first character that cannot start a CLI flag.
pub fn valid_pane_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'_' | b'-'))
}

/// herdr agent names: `[a-z][a-z0-9_-]{0,31}`, unique among live agents
/// (herdr `src/app/agents.rs:15-20,165`). The time makes each name new.
pub fn resume_agent_name(now_ms: u128) -> String {
    format!("cowbell-{now_ms:x}")
}

/// The tab name for `/rename`, trimmed, or why it is refused. herdr sends
/// it to Claude as a bracketed paste (herdr `src/app/api_helpers.rs:25-31`):
/// a CR or LF would submit early and can start a paid turn, and ESC can end
/// the paste.
pub fn rename_arg(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("the name is empty".into());
    }
    if name.chars().count() > MAX_RENAME_CHARS {
        return Err(format!(
            "the name is longer than {MAX_RENAME_CHARS} characters"
        ));
    }
    if name.chars().any(|c| c.is_control() || is_hidden_char(c)) {
        return Err("the name has a control or invisible character".into());
    }
    Ok(name)
}

/// Zero-width, bidi and line-separator characters: `is_control` misses them,
/// and they hide or reorder text in Claude's prompt.
fn is_hidden_char(c: char) -> bool {
    matches!(
        c,
        '\u{061C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// `herdr agent send-keys`: Ctrl+E, then 64 Ctrl+U, as `suspendEvents` does
/// (`src/agentSuspend.ts`). `agent prompt` types after a draft, and its Enter
/// would send both as one paid prompt.
pub fn clear_prompt_args(pane_id: &str) -> Vec<String> {
    let mut args: Vec<String> = ["agent", "send-keys", pane_id, "ctrl+e"]
        .into_iter()
        .map(String::from)
        .collect();
    args.resize(args.len() + PROMPT_CLEAR_KEYS, "ctrl+u".into());
    args
}

/// The rename op's CLI calls, in run order: the draft clear, then `/rename`.
/// A refused pane id or name gives `Err` and no call, so it clears no draft.
pub fn rename_calls(pane_id: &str, name: &str) -> Result<[Vec<String>; 2], String> {
    if !valid_pane_id(pane_id) {
        return Err(format!("invalid pane id: {pane_id}"));
    }
    // Fixed prefix: the name stays one `/rename` argument, never a flag or another command.
    let text = format!("/rename {}", rename_arg(name)?);
    Ok([
        clear_prompt_args(pane_id),
        vec!["agent".into(), "prompt".into(), pane_id.into(), text],
    ])
}

/// The exit op's CLI calls: the draft clear, then `/exit`. The pane stays.
pub fn exit_calls(pane_id: &str) -> Result<[Vec<String>; 2], String> {
    if !valid_pane_id(pane_id) {
        return Err(format!("invalid pane id: {pane_id}"));
    }
    Ok([
        clear_prompt_args(pane_id),
        vec![
            "agent".into(),
            "prompt".into(),
            pane_id.into(),
            "/exit".into(),
        ],
    ])
}

/// Why the rename keys must not go to `pane_id`, from the `agent list`
/// result, or `None`. The webview gate ran before `tab.rename` resolved, and
/// herdr does not refuse a working Claude, so the clear could eat its input.
pub fn rename_block_reason(list: &Value, pane_id: &str) -> Option<&'static str> {
    let agent = list["agents"]
        .as_array()
        .and_then(|agents| agents.iter().find(|a| a["pane_id"] == pane_id));
    match agent {
        Some(a) if a["agent"] == "claude" => match a["agent_status"].as_str() {
            Some("idle" | "done") => None,
            _ => Some("Claude is not idle"),
        },
        _ => Some("Claude is not in the pane"),
    }
}

/// The argv lists after the herdr binary, one per CLI call, in run order.
pub fn cli_args(op: &HerdrCliOp, name: &str) -> Result<Vec<Vec<String>>, String> {
    match op {
        HerdrCliOp::AgentList => Ok(vec![vec!["agent".into(), "list".into()]]),
        HerdrCliOp::ResumeClaude {
            pane_id,
            session_id,
        } => {
            if !valid_pane_id(pane_id) {
                return Err(format!("invalid pane id: {pane_id}"));
            }
            // The id follows `--resume` on Claude's command line: no leading `-`.
            if !crate::usage::is_valid_session_id(session_id) || session_id.starts_with('-') {
                return Err("invalid Claude session id".into());
            }
            Ok(vec![[
                "agent",
                "start",
                name,
                "--kind",
                "claude",
                "--pane",
                pane_id.as_str(),
                "--timeout",
                START_WAIT_MS,
                "--",
                "--resume",
                session_id.as_str(),
            ]
            .into_iter()
            .map(String::from)
            .collect()])
        }
        HerdrCliOp::RenameClaude { pane_id, name } => rename_calls(pane_id, name).map(Vec::from),
        HerdrCliOp::ExitClaude { pane_id } => exit_calls(pane_id).map(Vec::from),
    }
}

/// herdr prints the response JSON on stdout (exit 0), or an error JSON on
/// stderr (exit 1), one line each (herdr `src/cli.rs:730-737`).
pub fn parse_cli_output(success: bool, stdout: &[u8], stderr: &[u8]) -> Result<Value, ApiError> {
    if success {
        let response: Value = serde_json::from_slice(stdout).map_err(|err| ApiError {
            code: "herdr_cli_output".into(),
            message: format!("herdr printed no JSON: {err}"),
        })?;
        return Ok(response.get("result").cloned().unwrap_or(Value::Null));
    }
    let text = String::from_utf8_lossy(stderr).trim().to_string();
    if let Ok(response) = serde_json::from_str::<Value>(&text) {
        let code = response.pointer("/error/code").and_then(Value::as_str);
        let message = response.pointer("/error/message").and_then(Value::as_str);
        if let (Some(code), Some(message)) = (code, message) {
            return Err(ApiError {
                code: code.into(),
                message: message.into(),
            });
        }
    }
    Err(ApiError {
        code: "herdr_cli_failed".into(),
        message: if text.is_empty() {
            "herdr exited with an error".into()
        } else {
            text
        },
    })
}

async fn herdr_path() -> Result<PathBuf, ApiError> {
    if let Some(path) = HERDR_PATH.get() {
        return Ok(path.clone());
    }
    let EngineStatus::Found { path, .. } = locate_herdr().await else {
        return Err(ApiError {
            code: "not_installed".into(),
            message: "herdr is not installed".into(),
        });
    };
    // Only a found herdr is kept: a missing one is probed again on the next call.
    Ok(HERDR_PATH.get_or_init(|| path).clone())
}

async fn run_herdr(args: Vec<String>, timeout: Duration) -> Result<Value, ApiError> {
    let path = herdr_path().await?;
    // Inherits HERDR_SESSION / HERDR_SOCKET_PATH, so it reaches the GUI's server.
    let mut cmd = AsyncCommand::new(path);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_no_window(&mut cmd);
    let output = run_output_with_timeout(cmd, timeout)
        .await
        .map_err(|message| ApiError {
            code: "herdr_cli_failed".into(),
            message,
        })?;
    parse_cli_output(output.status.success(), &output.stdout, &output.stderr)
}

/// `herdr agent list`, `herdr agent start ... -- --resume <id>`, or
/// `herdr agent send-keys` then `herdr agent prompt <pane> "/rename <name>"`.
/// Returns the response `result` object of the last call.
#[tauri::command]
pub async fn herdr_cli(op: HerdrCliOp) -> Result<Value, ApiError> {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let calls = cli_args(&op, &resume_agent_name(now_ms)).map_err(|message| ApiError {
        code: "invalid_argument".into(),
        message,
    })?;
    let timeout = match op {
        HerdrCliOp::AgentList | HerdrCliOp::RenameClaude { .. } | HerdrCliOp::ExitClaude { .. } => {
            QUERY_TIMEOUT
        }
        HerdrCliOp::ResumeClaude { .. } => START_TIMEOUT,
    };
    // Only after `cli_args` accepted the pane id and the name: a refused name runs no call.
    if let HerdrCliOp::RenameClaude { pane_id, .. } | HerdrCliOp::ExitClaude { pane_id } = &op {
        let list = run_herdr(vec!["agent".into(), "list".into()], QUERY_TIMEOUT).await?;
        if let Some(reason) = rename_block_reason(&list, pane_id) {
            return Err(ApiError {
                code: "agent_not_ready".into(),
                message: reason.into(),
            });
        }
    }
    let mut result = Value::Null;
    // `?` stops at the first failed call: a failed clear types no `/rename`.
    for args in calls {
        result = run_herdr(args, timeout).await?;
    }
    if let HerdrCliOp::ExitClaude { pane_id } = &op {
        clear_after_exit(pane_id).await;
    }
    Ok(result)
}

/// Types `clear` in the pane's shell once Claude is gone, so its transcript
/// does not stay above the prompt. A Claude that does not leave gets no keys.
/// Best effort: `/exit` already went, so a failure here is only logged.
async fn clear_after_exit(pane_id: &str) {
    for _ in 0..EXIT_POLLS {
        tokio::time::sleep(EXIT_POLL).await;
        let list = match run_herdr(vec!["agent".into(), "list".into()], QUERY_TIMEOUT).await {
            Ok(list) => list,
            Err(e) => return tracing::warn!(error = %e.message, "pane not cleared after exit"),
        };
        if !claude_left(&list, pane_id) {
            continue;
        }
        let args = ["pane", "run", pane_id, "clear"].map(String::from).to_vec();
        match run_herdr(args, QUERY_TIMEOUT).await {
            // `pane run` prints nothing, which `run_herdr` reports as no JSON.
            Err(e) if e.code != "herdr_cli_output" => {
                tracing::warn!(error = %e.message, "pane not cleared after exit");
            }
            _ => {}
        }
        return;
    }
}

/// Whether the `agent list` result no longer has a Claude in `pane_id`.
pub fn claude_left(list: &Value, pane_id: &str) -> bool {
    list["agents"].as_array().is_some_and(|agents| {
        !agents
            .iter()
            .any(|a| a["pane_id"] == pane_id && a["agent"] == "claude")
    })
}

/// Private bytes of the pane's foreground process (Claude) and all of its
/// descendants (its MCP servers): the "about X MB" figure. Private bytes are
/// commit charge, not resident RAM, so the GUI always says "about". `None`
/// when unknown, and always on macOS and Linux.
#[tauri::command]
pub async fn agent_private_bytes(pane_id: String) -> Option<u64> {
    if !valid_pane_id(&pane_id) {
        return None;
    }
    let args = vec![
        "pane".into(),
        "process-info".into(),
        "--pane".into(),
        pane_id,
    ];
    let info = run_herdr(args, QUERY_TIMEOUT).await.ok()?;
    // Windows lists one foreground process: the top of the agent chain
    // (herdr `src/platform/windows.rs:1967-1972`).
    let pid = u32::try_from(
        info.pointer("/process_info/foreground_processes/0/pid")?
            .as_u64()?,
    )
    .ok()?;
    crate::platform::process_tree_private_bytes(pid)
}

/// Sums `bytes` over `root` and every descendant in `procs` (pid, parent pid).
/// `None` when `root` cannot be read; an unreadable descendant counts 0.
pub fn tree_sum(
    root: u32,
    procs: &[(u32, u32)],
    bytes: impl Fn(u32) -> Option<u64>,
) -> Option<u64> {
    let mut total = bytes(root)?;
    let mut seen = HashSet::from([root]);
    let mut queue = vec![root];
    while let Some(parent) = queue.pop() {
        for &(pid, ppid) in procs {
            if ppid == parent && seen.insert(pid) {
                total += bytes(pid).unwrap_or(0);
                queue.push(pid);
            }
        }
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "53ed52ed-6ecb-4216-95c4-8d7899d52363";

    fn resume(pane_id: &str, session_id: &str) -> HerdrCliOp {
        HerdrCliOp::ResumeClaude {
            pane_id: pane_id.into(),
            session_id: session_id.into(),
        }
    }

    #[test]
    fn agent_list_argv() {
        assert_eq!(
            cli_args(&HerdrCliOp::AgentList, "n").unwrap(),
            [["agent", "list"]]
        );
    }

    #[test]
    fn resume_argv_is_exact() {
        let calls = cli_args(&resume("w1W:p1", ID), "cowbell-1").unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0],
            [
                "agent",
                "start",
                "cowbell-1",
                "--kind",
                "claude",
                "--pane",
                "w1W:p1",
                "--timeout",
                "60000",
                "--",
                "--resume",
                ID
            ]
        );
    }

    #[test]
    fn resume_rejects_bad_values() {
        for (pane, id) in [
            ("-x", "abc"),
            ("w1 p1", "abc"),
            ("", "abc"),
            ("w1:p1", "-abc"),
            ("w1:p1", "a b"),
            ("w1:p1", ""),
        ] {
            assert!(cli_args(&resume(pane, id), "n").is_err(), "{pane:?} {id:?}");
        }
    }

    #[test]
    fn webview_json_shapes_deserialize() {
        let list: HerdrCliOp = serde_json::from_str(r#"{"op":"agent_list"}"#).unwrap();
        assert!(matches!(list, HerdrCliOp::AgentList));
        let resume: HerdrCliOp =
            serde_json::from_str(r#"{"op":"resume_claude","pane_id":"w1:p2","session_id":"abc"}"#)
                .unwrap();
        assert!(matches!(
            resume,
            HerdrCliOp::ResumeClaude { ref pane_id, ref session_id } if pane_id == "w1:p2" && session_id == "abc"
        ));
    }

    #[test]
    fn agent_name_follows_herdr_rule() {
        let name = resume_agent_name(1_790_000_000_000);
        assert!(name.len() <= 32);
        assert!(name.starts_with("cowbell-"));
        assert!(name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    }

    #[test]
    fn parse_cli_output_cases() {
        let ok = br#"{"id":"cli:agent:list","result":{"agents":[],"type":"agent_list"}}"#;
        assert_eq!(
            parse_cli_output(true, ok, b"").unwrap()["type"],
            "agent_list"
        );
        let err = br#"{"id":"x","error":{"code":"agent_pane_busy","message":"busy"}}"#;
        let e = parse_cli_output(false, b"", err).unwrap_err();
        assert_eq!(
            (e.code.as_str(), e.message.as_str()),
            ("agent_pane_busy", "busy")
        );
        let usage = parse_cli_output(false, b"", b"Usage: herdr agent ...").unwrap_err();
        assert_eq!(usage.code, "herdr_cli_failed");
    }

    fn rename(pane_id: &str, name: &str) -> HerdrCliOp {
        HerdrCliOp::RenameClaude {
            pane_id: pane_id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn rename_argv_is_exact() {
        assert_eq!(
            cli_args(&rename("w1W:p1", "  Fix the build  "), "n").unwrap()[1],
            ["agent", "prompt", "w1W:p1", "/rename Fix the build"]
        );
        // The whole name stays one argument after the fixed prefix.
        for (name, text) in [
            ("-x", "/rename -x"),
            ("/clear", "/rename /clear"),
            ("\"q\" C:\\dir", "/rename \"q\" C:\\dir"),
            ("Café 修正 🚀", "/rename Café 修正 🚀"),
        ] {
            assert_eq!(cli_args(&rename("w1:p1", name), "n").unwrap()[1][3], text);
        }
        assert!(cli_args(&rename("w1:p1", &"é".repeat(100)), "n").is_ok());
    }

    #[test]
    fn rename_rejects_bad_values() {
        let long = "a".repeat(101);
        for (pane, name) in [
            ("-x", "ok"),
            ("w1 p1", "ok"),
            ("w1:p1", ""),
            ("w1:p1", "   "),
            ("w1:p1", "a\nb"),
            ("w1:p1", "a\rb"),
            ("w1:p1", "a\x1b[201~b"),
            ("w1:p1", "a\tb"),
            ("w1:p1", "a\u{7f}b"),
            ("w1:p1", "a\u{85}b"),
            ("w1:p1", "a\u{200b}b"),
            ("w1:p1", "a\u{200f}b"),
            ("w1:p1", "a\u{2028}b"),
            ("w1:p1", "a\u{202e}b"),
            ("w1:p1", "a\u{2066}b"),
            ("w1:p1", "a\u{feff}b"),
            ("w1:p1", long.as_str()),
        ] {
            assert!(
                cli_args(&rename(pane, name), "n").is_err(),
                "{pane:?} {name:?}"
            );
        }
    }

    #[test]
    fn clear_prompt_argv_is_exact() {
        let args = clear_prompt_args("w1:p1");
        assert_eq!(args.len(), 68);
        assert_eq!(args[..4], ["agent", "send-keys", "w1:p1", "ctrl+e"]);
        assert!(args[4..].iter().all(|key| key == "ctrl+u"));
    }

    #[test]
    fn exit_calls_clear_then_exit() {
        let calls = exit_calls("w1:p1").unwrap();
        assert_eq!(calls[0], clear_prompt_args("w1:p1"));
        assert_eq!(calls[1], ["agent", "prompt", "w1:p1", "/exit"]);
        assert!(exit_calls("-x").is_err());
    }

    #[test]
    fn claude_left_only_when_the_pane_has_no_claude() {
        let list = serde_json::json!({"agents": [{"pane_id": "w1:p1", "agent": "claude"}]});
        assert!(!claude_left(&list, "w1:p1"));
        assert!(claude_left(&list, "w1:p2"));
        // No agent array: unknown, so nothing is typed.
        assert!(!claude_left(&Value::Null, "w1:p1"));
    }

    #[test]
    fn rename_calls_clear_then_prompt() {
        let calls = cli_args(&rename("w1:p1", "Fix"), "n").unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0], clear_prompt_args("w1:p1"));
        assert_eq!(calls[0][..4], ["agent", "send-keys", "w1:p1", "ctrl+e"]);
        assert_eq!(calls[0].len(), 4 + PROMPT_CLEAR_KEYS);
        assert!(calls[0][4..].iter().all(|key| key == "ctrl+u"));
        assert_eq!(calls[1], ["agent", "prompt", "w1:p1", "/rename Fix"]);
    }

    #[test]
    fn rename_calls_refuse_before_any_call() {
        assert!(rename_calls("w1:p1", "a\nb").is_err());
        assert!(rename_calls("-x", "ok").is_err());
        assert!(cli_args(&rename("w1:p1", ""), "n").is_err());
    }

    #[test]
    fn rename_block_reason_needs_an_idle_claude_in_the_pane() {
        let list = |agent: &str, status: &str| {
            serde_json::json!({"type": "agent_list", "agents": [
                {"pane_id": "w1:p9", "agent": "claude", "agent_status": "idle"},
                {"pane_id": "w1:p1", "agent": agent, "agent_status": status},
            ]})
        };
        assert_eq!(rename_block_reason(&list("claude", "idle"), "w1:p1"), None);
        assert_eq!(rename_block_reason(&list("claude", "done"), "w1:p1"), None);
        for status in ["working", "blocked", "unknown", ""] {
            assert_eq!(
                rename_block_reason(&list("claude", status), "w1:p1"),
                Some("Claude is not idle"),
                "{status:?}"
            );
        }
        let not_there = Some("Claude is not in the pane");
        assert_eq!(
            rename_block_reason(&list("codex", "idle"), "w1:p1"),
            not_there
        );
        assert_eq!(
            rename_block_reason(&list("claude", "idle"), "w1:p2"),
            not_there
        );
        assert_eq!(
            rename_block_reason(&serde_json::json!({}), "w1:p1"),
            not_there
        );
        assert_eq!(rename_block_reason(&Value::Null, "w1:p1"), not_there);
    }

    #[test]
    fn rename_json_shape_deserializes() {
        let op: HerdrCliOp =
            serde_json::from_str(r#"{"op":"rename_claude","pane_id":"w1:p2","name":"Fix"}"#)
                .unwrap();
        assert!(matches!(
            op,
            HerdrCliOp::RenameClaude { ref pane_id, ref name } if pane_id == "w1:p2" && name == "Fix"
        ));
    }

    #[test]
    fn tree_sum_walks_descendants_once() {
        let procs = [(2, 1), (3, 2), (4, 1), (9, 7), (1, 3)];
        assert_eq!(
            tree_sum(1, &procs, |pid| Some(u64::from(pid) * 10)),
            Some(100)
        );
        assert_eq!(tree_sum(1, &procs, |pid| (pid != 3).then_some(5)), Some(15));
        assert_eq!(tree_sum(1, &procs, |_| None), None);
    }
}
