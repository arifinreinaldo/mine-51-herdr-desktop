//! Kanban board: `<root>/kanban/kanban.md` and the plan files under `<root>/kanban/plans/`.
//! Every path goes through `files::confine`. The card lines are parsed in `src/kanban/parse.ts`.
//! The only write is `kanban_finish`: the status of one plan file. `kanban.md` is never written:
//! `kanban-refresh` rewrites the whole file to change its header lines, so a write at the same moment can be lost.

use crate::commands::ApiError;
use crate::files::confine;
use crate::flutter::api_error;
use serde::Serialize;
use sha1::{Digest, Sha1};
use std::io::Write;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_BOARD_BYTES: u64 = 1024 * 1024;
const MAX_PLAN_BYTES: u64 = 256 * 1024;

/// One plan file. The keys stay snake_case: `src/kanban/parse.ts` reads them as they are.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PlanSummary {
    pub id: String,
    pub status: Option<String>,
    /// The reason line of a blocked plan.
    pub blocked: Option<String>,
    /// The Claude session that works on the card. Only a valid id: it can go on a command line.
    pub session: Option<String>,
    pub steps_done: u32,
    pub steps_total: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct KanbanBoard {
    pub md: String,
    pub mtime_ms: u64,
    /// SHA-1 of `md`.
    pub hash: String,
    pub plans: Vec<PlanSummary>,
}

/// The text of a regular file inside the root. A size limit and the file type check keep a FIFO or a huge file out.
fn read_capped(root: &str, rel: &str, max: u64) -> Result<(String, u64), ApiError> {
    let path = confine(root, rel)?;
    let io = |e: std::io::Error| api_error("io_error", e.to_string());
    let meta = std::fs::metadata(&path).map_err(io)?;
    if !meta.is_file() {
        return Err(api_error("not_a_file", format!("Not a file: {rel}")));
    }
    if meta.len() > max {
        return Err(api_error("too_large", format!("File is too large: {rel}")));
    }
    let bytes = std::fs::read(&path).map_err(io)?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    Ok((String::from_utf8_lossy(&bytes).into_owned(), mtime_ms))
}

/// Front matter (`status`, `blocked`) and the `- [ ]` / `- [x]` lines of the `# Steps` section.
fn parse_plan(id: &str, text: &str) -> PlanSummary {
    let mut plan = PlanSummary {
        id: id.to_string(),
        ..PlanSummary::default()
    };
    let mut lines = text.lines().peekable();
    if lines.peek().is_some_and(|l| l.trim_end() == "---") {
        lines.next();
        for line in lines.by_ref() {
            if line.trim_end() == "---" {
                break;
            }
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = Some(value.trim().to_string()).filter(|v| !v.is_empty());
            match key.trim() {
                "status" => plan.status = value,
                "blocked" => plan.blocked = value,
                "session" => {
                    plan.session = value
                        .filter(|v| crate::usage::is_valid_session_id(v) && !v.starts_with('-'));
                }
                _ => {}
            }
        }
    }
    let mut in_steps = false;
    for line in lines {
        if let Some(heading) = line.strip_prefix('#') {
            in_steps = heading.trim_start_matches('#').trim() == "Steps";
            continue;
        }
        if !in_steps {
            continue;
        }
        let done = line.starts_with("- [x]") || line.starts_with("- [X]");
        if done || line.starts_with("- [ ]") {
            plan.steps_total += 1;
            plan.steps_done += u32::from(done);
        }
    }
    plan
}

fn read_plans(root: &str) -> Vec<PlanSummary> {
    let Ok(dir) = confine(root, "kanban/plans") else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut plans: Vec<PlanSummary> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let id = Path::new(&name).file_stem()?.to_str()?.to_string();
            if !name.ends_with(".md") {
                return None;
            }
            // A plan that cannot be read (a link out of the root, too large) does not hide the board.
            let (text, _) =
                read_capped(root, &format!("kanban/plans/{name}"), MAX_PLAN_BYTES).ok()?;
            Some(parse_plan(&id, &text))
        })
        .collect();
    plans.sort_by(|a, b| a.id.cmp(&b.id));
    plans
}

/// `not_found` when the project has no board.
fn read_board(root: &str) -> Result<KanbanBoard, ApiError> {
    // `confine` maps a missing file to `not_found`.
    let (md, mtime_ms) = read_capped(root, "kanban/kanban.md", MAX_BOARD_BYTES)?;
    let hash = Sha1::digest(md.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(KanbanBoard {
        md,
        mtime_ms,
        hash,
        plans: read_plans(root),
    })
}

#[tauri::command]
pub async fn kanban_read(root: String) -> Result<KanbanBoard, ApiError> {
    tokio::task::spawn_blocking(move || read_board(&root))
        .await
        .map_err(|e| api_error("fs_failed", e.to_string()))?
}

/// `text` with the front matter `status: done` changed to `finished`. `None` when the status is not `done`.
/// As in `parse_plan`, the last `status` line counts.
fn finished_text(text: &str) -> Option<String> {
    let mut lines = text.split_inclusive('\n');
    let first = lines.next().filter(|l| l.trim_end() == "---")?;
    let mut at = first.len();
    let mut status = None;
    for line in lines {
        if line.trim_end() == "---" {
            break;
        }
        if let Some((_, rest)) = line
            .split_once(':')
            .filter(|(key, _)| key.trim() == "status")
        {
            status = Some((at + line.len() - rest.trim_start().len(), rest.trim()));
        }
        at += line.len();
    }
    let (start, old) = status.filter(|(_, value)| *value == "done")?;
    Some(format!(
        "{}finished{}",
        &text[..start],
        &text[start + old.len()..]
    ))
}

/// Moves a Done card to Finished: the user accepted the work. Only the status value in the plan file changes.
// ponytail: an edit between the read and the rename is lost. A done plan has no writer; add a lock if one appears.
fn finish_plan(root: &str, id: &str) -> Result<(), ApiError> {
    if !crate::agent_suspend::valid_card_id(id) {
        return Err(api_error("invalid_id", "Invalid card id"));
    }
    let rel = format!("kanban/plans/{id}.md");
    let (text, _) = read_capped(root, &rel, MAX_PLAN_BYTES).map_err(|e| {
        if e.code == "not_found" {
            api_error("not_found", "The card has no plan file")
        } else {
            e
        }
    })?;
    // `read_capped` replaces bytes that are not UTF-8. Such a text must not go back to the file.
    if text.contains('\u{FFFD}') {
        return Err(api_error("not_utf8", "The plan file is not UTF-8"));
    }
    let Some(next) = finished_text(&text) else {
        return Err(api_error("not_done", "The plan is not done"));
    };
    let path = confine(root, &rel)?;
    // The name does not end with `.md`, so `read_plans` skips it.
    let tmp = path.with_extension(format!("md.tmp.{}", std::process::id()));
    // `create_new` does not follow a link that waits at this name: the write stays inside the root.
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut file| file.write_all(next.as_bytes()))
        .and_then(|()| std::fs::rename(&tmp, &path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written.map_err(|e| api_error("io_error", e.to_string()))
}

#[tauri::command]
pub async fn kanban_finish(root: String, id: String) -> Result<(), ApiError> {
    tokio::task::spawn_blocking(move || finish_plan(&root, &id))
        .await
        .map_err(|e| api_error("fs_failed", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_root(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "cowbell-kanban-test-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("kanban/plans")).unwrap();
        dir
    }

    #[test]
    fn plan_front_matter_and_steps() {
        let plan = parse_plan(
            "k1",
            "---\nstatus: blocked\nblocked: needs permission: cargo\n---\n# Goal\n- [ ] not a step\n# Steps\n- [x] S1\n- [ ] S2\n- [X] S3\n# Progress log\n- [ ] no\n",
        );
        assert_eq!(plan.status.as_deref(), Some("blocked"));
        assert_eq!(plan.blocked.as_deref(), Some("needs permission: cargo"));
        assert_eq!((plan.steps_done, plan.steps_total), (2, 3));
    }

    #[test]
    fn plan_session_is_a_valid_id_or_none() {
        let session = |v: &str| parse_plan("k1", &format!("---\nsession: {v}\n---\n")).session;
        assert_eq!(session("9a361126-95f4").as_deref(), Some("9a361126-95f4"));
        for bad in ["", "<claude session id>", "-x", "a b"] {
            assert_eq!(session(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn plan_without_front_matter() {
        let plan = parse_plan("k1", "# Steps\n- [ ] S1\n");
        assert_eq!(plan.status, None);
        assert_eq!((plan.steps_done, plan.steps_total), (0, 1));
    }

    #[test]
    fn board_with_plans() {
        let root = temp_root("board");
        std::fs::write(root.join("kanban/kanban.md"), "## Todo\n").unwrap();
        std::fs::write(root.join("kanban/plans/b.md"), "---\nstatus: done\n---\n").unwrap();
        std::fs::write(root.join("kanban/plans/a.md"), "# Steps\n- [x] S1\n").unwrap();
        std::fs::write(root.join("kanban/plans/note.txt"), "x").unwrap();
        let board = read_board(&root.to_string_lossy()).unwrap();
        assert_eq!(board.md, "## Todo\n");
        assert_eq!(board.hash.len(), 40);
        assert!(board.mtime_ms > 0);
        let ids: Vec<&str> = board.plans.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
    }

    #[test]
    fn missing_board_is_not_found() {
        let root = temp_root("missing");
        let err = read_board(&root.to_string_lossy()).unwrap_err();
        assert_eq!(err.code, "not_found");
    }

    #[cfg(unix)]
    #[test]
    fn link_out_of_the_root_is_refused() {
        let root = temp_root("link");
        let outside = temp_root("link-outside").join("secret.md");
        std::fs::write(&outside, "secret").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("kanban/kanban.md")).unwrap();
        let err = read_board(&root.to_string_lossy()).unwrap_err();
        assert_eq!(err.code, "outside_root");
    }

    #[test]
    fn finish_changes_only_the_status_value() {
        let before = "---\r\nid: k1\r\nstatus:  done \r\nsession: s-1\r\n---\r\n# Steps\r\n- [x] status: done\r\n";
        let after = finished_text(before).unwrap();
        assert_eq!(
            after,
            before.replacen("status:  done ", "status:  finished ", 1)
        );
        assert_eq!(parse_plan("k1", &after).status.as_deref(), Some("finished"));
        for other in [
            "---\nstatus: running\n---\n",
            "---\nstatus: done\nstatus: running\n---\n",
            "status: done\n",
            "",
        ] {
            assert_eq!(finished_text(other), None, "{other:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn finish_does_not_write_through_a_link() {
        let dir = temp_root("finish-link");
        let outside = temp_root("finish-link-outside").join("target");
        std::fs::write(&outside, "keep").unwrap();
        let plan = dir.join("kanban/plans/k1.md");
        std::fs::write(&plan, "---\nstatus: done\n---\n").unwrap();
        let tmp = plan.with_extension(format!("md.tmp.{}", std::process::id()));
        std::os::unix::fs::symlink(&outside, &tmp).unwrap();
        let root = dir.to_string_lossy();
        assert_eq!(finish_plan(&root, "k1").unwrap_err().code, "io_error");
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
        finish_plan(&root, "k1").unwrap(); // the failed try removed the link
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
    }

    #[test]
    fn finish_writes_the_plan_file_only() {
        let dir = temp_root("finish");
        let plans = dir.join("kanban/plans");
        std::fs::write(dir.join("kanban/kanban.md"), "## Todo\n").unwrap();
        std::fs::write(plans.join("k1.md"), "---\nstatus: done\n---\n# Goal\n").unwrap();
        std::fs::write(plans.join("k2.md"), b"---\nstatus: done\n---\n\xff").unwrap();
        let root = dir.to_string_lossy();
        finish_plan(&root, "k1").unwrap();
        let read = |p: PathBuf| std::fs::read_to_string(p).unwrap();
        assert_eq!(
            read(plans.join("k1.md")),
            "---\nstatus: finished\n---\n# Goal\n"
        );
        assert_eq!(read(dir.join("kanban/kanban.md")), "## Todo\n");
        let code = |id: &str| finish_plan(&root, id).unwrap_err().code;
        assert_eq!(code("k1"), "not_done");
        assert_eq!(code("k2"), "not_utf8");
        assert_eq!(code("k3"), "not_found");
        assert_eq!(code("../kanban"), "invalid_id");
        assert_eq!(std::fs::read_dir(&plans).unwrap().count(), 2); // no temporary file stays
    }
}
