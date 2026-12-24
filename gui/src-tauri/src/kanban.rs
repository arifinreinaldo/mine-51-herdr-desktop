//! Kanban board, read-only: `<root>/kanban/kanban.md` and the plan files under `<root>/kanban/plans/`.
//! Every path goes through `files::confine`. The card lines are parsed in `src/kanban/parse.ts`.

use crate::commands::ApiError;
use crate::files::confine;
use crate::flutter::api_error;
use serde::Serialize;
use sha1::{Digest, Sha1};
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
}
