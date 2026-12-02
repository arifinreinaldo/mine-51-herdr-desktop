//! Suspend and Resume of a Claude agent pane (`src/appAgentSuspend.ts`).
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
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);

/// The herdr binary, found once: `locate_herdr` runs `herdr --version` (up to
/// 3 s) on every call, and one suspend makes three CLI calls.
// shortcut: a herdr moved to another path while the GUI runs is not seen until restart, upgrade when that matters.
static HERDR_PATH: OnceLock<PathBuf> = OnceLock::new();

/// One CLI call: `{"op":"agent_list"}` or
/// `{"op":"resume_claude","pane_id":"w1:p2","session_id":"<uuid>"}`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HerdrCliOp {
    AgentList,
    ResumeClaude { pane_id: String, session_id: String },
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

/// The argv after the herdr binary.
pub fn cli_args(op: &HerdrCliOp, name: &str) -> Result<Vec<String>, String> {
    match op {
        HerdrCliOp::AgentList => Ok(vec!["agent".into(), "list".into()]),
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
            Ok([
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
            .collect())
        }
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

/// `herdr agent list`, or `herdr agent start ... -- --resume <id>`. Returns
/// the response `result` object.
#[tauri::command]
pub async fn herdr_cli(op: HerdrCliOp) -> Result<Value, ApiError> {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let args = cli_args(&op, &resume_agent_name(now_ms)).map_err(|message| ApiError {
        code: "invalid_argument".into(),
        message,
    })?;
    let timeout = match op {
        HerdrCliOp::AgentList => QUERY_TIMEOUT,
        HerdrCliOp::ResumeClaude { .. } => START_TIMEOUT,
    };
    run_herdr(args, timeout).await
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
            ["agent", "list"]
        );
    }

    #[test]
    fn resume_argv_is_exact() {
        let args = cli_args(&resume("w1W:p1", ID), "cowbell-1").unwrap();
        assert_eq!(
            args,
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
