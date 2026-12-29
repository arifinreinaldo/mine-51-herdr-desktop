//! The skills and own commands of Claude for the "/" menu of Chat (`src/chat/commands.ts`).
//! Only the name and the description leave this module. It logs no name and no path.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

const MAX_ENTRIES: usize = 1000;
const MAX_FILE_BYTES: u64 = 64 * 1024;
/// The two JSON files of Claude grow with each plugin.
const MAX_JSON_BYTES: u64 = 4 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS: usize = 200;
const MAX_NAME_CHARS: usize = 128;
/// The most folder entries of one scan. Links can make a tree without an end.
const MAX_VISITS: usize = 5000;
/// A link can make a cycle of folders.
const MAX_DEPTH: usize = 4;

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SlashCommand {
    name: String,
    description: String,
}

struct Found {
    list: Vec<SlashCommand>,
    names: HashSet<String>,
    /// The folder entries that the scan can still read.
    visits: usize,
}

impl Found {
    /// The paths in a folder, sorted. A missing folder has none.
    fn entries(&mut self, dir: &Path) -> Vec<PathBuf> {
        let Ok(read) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut paths: Vec<PathBuf> = read
            .take(self.visits)
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .collect();
        self.visits -= paths.len();
        paths.sort();
        paths
    }

    /// The first of a name wins: the user folder comes before the project folder.
    fn add(&mut self, name: String, file: &Path) {
        if self.list.len() >= MAX_ENTRIES || !valid_name(&name) || self.names.contains(&name) {
            return;
        }
        let Some((description, invocable)) =
            read_text(file, MAX_FILE_BYTES).and_then(|text| front_matter(&text))
        else {
            return;
        };
        self.names.insert(name.clone());
        if invocable {
            self.list.push(SlashCommand { name, description });
        }
    }

    /// `skills/<name>/SKILL.md` and `commands/**/*.md` below `base`.
    fn folder(&mut self, base: &Path, prefix: &str) {
        for path in self.entries(&base.join("skills")) {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                self.add(format!("{prefix}{name}"), &path.join("SKILL.md"));
            }
        }
        self.commands(&base.join("commands"), prefix, 0);
    }

    fn commands(&mut self, dir: &Path, prefix: &str, depth: usize) {
        for path in self.entries(dir) {
            if self.list.len() >= MAX_ENTRIES {
                return;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if path.is_dir() {
                if depth < MAX_DEPTH {
                    self.commands(&path, &format!("{prefix}{name}:"), depth + 1);
                }
            } else if let Some(stem) = name.strip_suffix(".md") {
                self.add(format!("{prefix}{stem}"), &path);
            }
        }
    }

    /// The plugins that `settings.json` has on. The name is `plugin:skill`.
    fn plugins(&mut self, user: &Path) {
        let json = |path: PathBuf| -> Option<Value> {
            serde_json::from_str(&read_text(&path, MAX_JSON_BYTES)?).ok()
        };
        let installed = json(user.join("plugins").join("installed_plugins.json"));
        let settings = json(user.join("settings.json"));
        let (Some(installed), Some(settings)) = (installed, settings) else {
            return;
        };
        if installed.get("version").and_then(Value::as_u64) != Some(2) {
            return;
        }
        let Some(enabled) = settings.get("enabledPlugins").and_then(Value::as_object) else {
            return;
        };
        for (key, on) in enabled {
            let path = installed
                .get("plugins")
                .and_then(|plugins| plugins.get(key))
                .and_then(|installs| installs.get(0))
                .and_then(|install| install.get("installPath"))
                .and_then(Value::as_str)
                .map(PathBuf::from);
            let plugin = key.split('@').next().unwrap_or_default();
            if on.as_bool() == Some(true) && valid_name(plugin) {
                if let Some(path) = path.filter(|p| is_local(p)) {
                    self.folder(&path, &format!("{plugin}:"));
                }
            }
        }
    }
}

/// A name goes to the terminal of Claude as `/name`.
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name.chars().count() <= MAX_NAME_CHARS
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

/// Before any access: a UNC or device path can send the credentials of the user to a server.
fn is_local(path: &Path) -> bool {
    path.is_absolute() && crate::platform::has_disk_prefix(path)
}

/// The first `max` bytes of a file as UTF-8, or `None`. A link is normal.
fn read_text(path: &Path, max: u64) -> Option<String> {
    // Not a pipe or a device: an open can wait there.
    if !std::fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(max)
        .read_to_end(&mut bytes)
        .ok()?;
    match std::str::from_utf8(&bytes) {
        Ok(text) => Some(text.to_string()),
        // The limit can cut the last character.
        Err(e) if e.error_len().is_none() && bytes.len() as u64 == max => {
            Some(String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned())
        }
        Err(_) => None,
    }
}

/// `description` and `user-invocable` from the plain keys of the front matter. A file without front
/// matter has no description. `None`: the front matter has no end.
fn front_matter(text: &str) -> Option<(String, bool)> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Some((String::new(), true));
    }
    let mut block = Vec::new();
    loop {
        let line = lines.next()?;
        if line.trim_end() == "---" {
            break;
        }
        block.push(line);
    }
    let mut description = String::new();
    let mut invocable = true;
    for (i, line) in block.iter().enumerate() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        match key {
            "description" => {
                let first = value.trim();
                // `>` and `|` start a block. Its text is on the lines with an indent.
                let mut parts = vec![if first.starts_with(['>', '|']) {
                    ""
                } else {
                    first
                }];
                let rest = block[i + 1..]
                    .iter()
                    .take_while(|l| l.trim().is_empty() || l.starts_with([' ', '\t']));
                parts.extend(rest.map(|l| l.trim()));
                parts.retain(|part| !part.is_empty());
                let joined = parts.join(" ");
                let plain = if first.starts_with(['>', '|']) {
                    joined.as_str()
                } else {
                    uncomment(&joined)
                };
                description = cut(&unquote(plain));
            }
            "user-invocable" => invocable = unquote(uncomment(value.trim())) != "false",
            _ => {}
        }
    }
    Some((description, invocable))
}

/// Without a ` #` comment. In a quoted value, only a comment after the last quote goes.
fn uncomment(value: &str) -> &str {
    let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) else {
        return value.split(" #").next().unwrap_or_default().trim_end();
    };
    match value.rfind(quote) {
        Some(end) if end > 0 && value[end + 1..].trim_start().starts_with('#') => &value[..=end],
        _ => value,
    }
}

fn unquote(value: &str) -> String {
    let inner = |quote: char| value.strip_prefix(quote)?.strip_suffix(quote);
    if let Some(text) = inner('"') {
        text.replace("\\\"", "\"").replace("\\\\", "\\")
    } else if let Some(text) = inner('\'') {
        text.replace("''", "'")
    } else {
        value.to_string()
    }
}

fn cut(text: &str) -> String {
    text.chars()
        .take(MAX_DESCRIPTION_CHARS)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

/// `user`: the `.claude` folder of the user. `cwd`: the folder of the pane.
fn list(user: &Path, cwd: Option<&Path>) -> Vec<SlashCommand> {
    let mut found = Found {
        list: Vec::new(),
        names: HashSet::new(),
        visits: MAX_VISITS,
    };
    found.folder(user, "");
    found.plugins(user);
    // Last: a bad project folder must not hide the others.
    if let Some(cwd) = cwd.filter(|p| is_local(p)) {
        found.folder(&cwd.join(".claude"), "");
    }
    found.list
}

#[tauri::command]
pub async fn chat_slash_commands(cwd: Option<String>) -> Vec<SlashCommand> {
    tokio::task::spawn_blocking(move || {
        list(
            &crate::statusline::claude_dir(),
            cwd.as_deref().map(Path::new),
        )
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_root(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "cowbell-slash-test-{name}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(path: PathBuf, text: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn skill(base: &Path, name: &str, front: &str) {
        let text = format!("---\n{front}\n---\nBody\n");
        put(
            base.join("skills").join(name).join("SKILL.md"),
            text.as_bytes(),
        );
    }

    fn names(list: &[SlashCommand]) -> Vec<&str> {
        list.iter().map(|c| c.name.as_str()).collect()
    }

    /// The exact JSON that the page reads (`SlashCommand` in `src/chat/commands.ts`).
    #[test]
    fn the_page_gets_the_name_and_the_description() {
        let user = temp_root("json");
        skill(
            &user,
            "demo",
            "name: other\ndescription: \"Say \\\"hi\\\"\"",
        );
        put(user.join("commands/git/push.md"), b"Push it\n");
        assert_eq!(
            serde_json::to_string(&list(&user, None)).unwrap(),
            r#"[{"name":"demo","description":"Say \"hi\""},{"name":"git:push","description":""}]"#
        );
    }

    #[test]
    fn descriptions_can_be_folded_quoted_or_long() {
        let user = temp_root("yaml");
        skill(
            &user,
            "a",
            "description: >-\n  First line\n  second line\n\n  third\nallowed-tools: x",
        );
        skill(&user, "b", "description: 'It''s fine'");
        skill(&user, "c", "description: A plain value\n  that goes on");
        skill(&user, "d", &format!("description: {}", "é".repeat(300)));
        let all = list(&user, None);
        assert_eq!(all[0].description, "First line second line third");
        assert_eq!(all[1].description, "It's fine");
        assert_eq!(all[2].description, "A plain value that goes on");
        assert_eq!(all[3].description.chars().count(), MAX_DESCRIPTION_CHARS);
    }

    #[test]
    fn broken_hidden_and_oversized_files_are_left_out() {
        let user = temp_root("broken");
        skill(&user, "off", "description: x\nuser-invocable: false");
        skill(&user, "bad name", "description: x");
        put(user.join("skills/open/SKILL.md"), b"---\ndescription: x\n");
        put(user.join("skills/binary/SKILL.md"), b"\xff\xfe\x00");
        std::fs::create_dir_all(user.join("skills/empty")).unwrap();
        std::fs::create_dir_all(user.join("skills/folder/SKILL.md")).unwrap();
        put(user.join("commands/notes.txt"), b"x");
        // The front matter is at the start, so a long file shows. A cut character is not an error.
        let mut long = b"---\ndescription: long\n---\n".to_vec();
        long.resize(MAX_FILE_BYTES as usize - 1, b'a');
        long.extend("é".as_bytes());
        put(user.join("commands/long.md"), &long);
        let all = list(&user, None);
        assert_eq!(names(&all), ["long"]);
        assert_eq!(all[0].description, "long");
    }

    #[test]
    fn a_missing_folder_and_a_relative_cwd_give_nothing() {
        let root = temp_root("missing");
        assert!(list(&root.join("none"), Some(&root.join("also none"))).is_empty());
        assert!(list(&root, Some(Path::new("."))).is_empty());
    }

    #[test]
    fn the_project_adds_to_the_user_and_the_user_wins() {
        let (user, cwd) = (temp_root("user"), temp_root("project"));
        skill(&user, "same", "description: user");
        skill(&cwd.join(".claude"), "same", "description: project");
        skill(&cwd.join(".claude"), "own", "description: project");
        let all = list(&user, Some(&cwd));
        assert_eq!(names(&all), ["same", "own"]);
        assert_eq!(all[0].description, "user");
    }

    #[test]
    fn the_list_has_a_limit() {
        let user = temp_root("limit");
        for i in 0..MAX_ENTRIES + 5 {
            put(user.join(format!("commands/c{i:04}.md")), b"x");
        }
        assert_eq!(list(&user, None).len(), MAX_ENTRIES);
    }

    #[test]
    fn a_skills_folder_and_a_skill_can_be_links() {
        let (user, real) = (temp_root("link-user"), temp_root("link-real"));
        skill(&real, "linked", "description: x");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(real.join("skills"), user.join("skills"));
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(real.join("skills"), user.join("skills"));
        if let Err(e) = made {
            eprintln!("skipping symlink test: {e}");
            return;
        }
        assert_eq!(names(&list(&user, None)), ["linked"]);
    }

    #[test]
    fn a_comment_is_not_a_part_of_a_value() {
        let user = temp_root("comment");
        skill(&user, "off", "user-invocable: false # not for people");
        skill(&user, "plain", "description: Draw it # soon");
        skill(&user, "quoted", "description: \"Issue #1\" # soon");
        let all = list(&user, None);
        assert_eq!(names(&all), ["plain", "quoted"]);
        assert_eq!(all[0].description, "Draw it");
        assert_eq!(all[1].description, "Issue #1");
    }

    #[test]
    fn links_in_a_project_have_a_limit_and_hide_nothing() {
        let (user, cwd, plugin) = (
            temp_root("loop-user"),
            temp_root("loop"),
            temp_root("loop-plugin"),
        );
        put(plugin.join("commands/go.md"), b"x");
        let installed =
            json!({ "version": 2, "plugins": { "art@m": [{ "installPath": plugin }] } });
        put(
            user.join("plugins/installed_plugins.json"),
            installed.to_string().as_bytes(),
        );
        put(
            user.join("settings.json"),
            br#"{"enabledPlugins":{"art@m":true}}"#,
        );
        let commands = cwd.join(".claude/commands");
        put(commands.join("x.md"), b"x");
        for i in 0..8 {
            #[cfg(unix)]
            let made = std::os::unix::fs::symlink(".", commands.join(format!("l{i}")));
            #[cfg(windows)]
            let made = std::os::windows::fs::symlink_dir(&commands, commands.join(format!("l{i}")));
            if let Err(e) = made {
                eprintln!("skipping symlink test: {e}");
                return;
            }
        }
        let all = list(&user, Some(&cwd));
        assert!(names(&all).contains(&"art:go"));
        // 9 entries in each folder: without one limit for the scan, the list is full.
        assert!(all.len() < MAX_VISITS / 8, "{}", all.len());
    }

    #[cfg(unix)]
    #[test]
    fn a_pipe_is_not_opened() {
        let user = temp_root("pipe");
        let dir = user.join("commands");
        std::fs::create_dir_all(&dir).unwrap();
        let made = std::process::Command::new("mkfifo")
            .arg(dir.join("wait.md"))
            .status();
        assert!(made.unwrap().success());
        std::os::unix::fs::symlink(dir.join("wait.md"), dir.join("link.md")).unwrap();
        // An open of a pipe without a writer does not return.
        assert!(list(&user, None).is_empty());
    }

    #[test]
    fn only_a_plugin_that_is_on_shows() {
        let user = temp_root("plugins");
        let (on, off) = (temp_root("on"), temp_root("off"));
        skill(&on, "draw", "description: Draw");
        put(on.join("commands/go.md"), b"x");
        skill(&off, "hidden", "description: x");
        let installed = json!({ "version": 2, "plugins": {
            "art@market": [{ "installPath": on }],
            "no@market": [{ "installPath": off }],
            "gone@market": [{ "installPath": user.join("gone") }],
        }});
        put(
            user.join("plugins/installed_plugins.json"),
            installed.to_string().as_bytes(),
        );
        let enabled = json!({ "enabledPlugins": { "art@market": true, "no@market": false, "gone@market": true, "lost@market": true } });
        put(user.join("settings.json"), enabled.to_string().as_bytes());
        assert_eq!(names(&list(&user, None)), ["art:draw", "art:go"]);
        put(user.join("settings.json"), b"{ broken");
        assert!(list(&user, None).is_empty());
    }
}
