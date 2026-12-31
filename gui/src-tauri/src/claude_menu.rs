//! The menu on the screen of a Claude that waits: the options of a question, a permission request or a plan.
//! Chat shows the options as buttons (`src/chat/answer.ts`). The numbers have another meaning in each menu
//! ("3" can be "No" or "switch to auto mode"), so only the screen tells what a key does.

use serde::Serialize;

/// The shortest line of `─` that counts as the top edge of a dialog.
const MIN_RULE: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ClaudeMenu {
    /// The text of the dialog, without the cursor. An answer goes only to a dialog with the same text.
    pub dialog: String,
    pub options: Vec<MenuOption>,
    /// The line that ends a question with checkboxes: `Next` or `Submit`.
    pub submit: Option<String>,
    #[serde(skip)]
    pub on_submit: bool,
    /// The number of the option under the cursor. An option that takes a text is then an input.
    #[serde(skip)]
    pub cursor: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MenuOption {
    pub number: u8,
    /// The label, then the description, on one line.
    pub text: String,
    pub checked: Option<bool>,
}

/// The column, the number and the text of an option line: `❯ 1. Yes`.
fn option_line(line: &str) -> Option<(usize, u8, &str)> {
    let body = line.trim_start_matches([' ', '❯']);
    let column = line.chars().count() - body.chars().count();
    let (number, text) = body.split_once(". ")?;
    let number = number.parse().ok().filter(|n| (1..=9).contains(n))?;
    Some((column, number, text.trim()))
}

fn checkbox(text: &str) -> (Option<bool>, &str) {
    for (mark, checked) in [("[ ]", false), ("[✔]", true)] {
        if let Some(rest) = text.strip_prefix(mark) {
            return (Some(checked), rest.trim_start());
        }
    }
    (None, text)
}

/// Below the keys, a named session has a line with its name, and then maybe its tasks. Other text is newer
/// than the menu. The same form as `live_blocked_form_named_session` in herdr's `claude.toml`.
fn is_session_tail(lines: &[&str]) -> bool {
    let mut lines = lines
        .iter()
        .map(|line| line.trim_start())
        .filter(|line| !line.is_empty());
    let Some(name) = lines.next() else {
        return true;
    };
    let has_name = name.starts_with("───") && name.ends_with('─') && name.contains(' ');
    let is_count = |line: &str| {
        line.starts_with(|c: char| c.is_ascii_digit())
            && line.contains(" task")
            && line.ends_with(" open)")
    };
    has_name
        && lines.next().is_none_or(is_count)
        && lines.all(|line| line.starts_with(['◻', '◼', '✔', '…']))
}

/// The menu at the end of the screen, or `None` when a part of it has another form than expected.
pub fn parse_menu(screen: &str) -> Option<ClaudeMenu> {
    let lines: Vec<&str> = screen.trim_end().lines().map(str::trim_end).collect();
    // The last `1.`: a command or a plan above the menu can hold a list of its own.
    let first = lines
        .iter()
        .rposition(|line| matches!(option_line(line), Some((_, 1, _))))?;
    let (column, ..) = option_line(lines[first])?;
    let top = lines[..first]
        .iter()
        .rposition(|line| line.chars().count() >= MIN_RULE && line.chars().all(|c| c == '─'))?;

    let mut options: Vec<MenuOption> = Vec::new();
    let mut submit = None;
    let mut on_submit = false;
    let mut cursor = None;
    let mut end = first;
    for line in &lines[first..] {
        if line.is_empty() {
            break;
        }
        end += 1;
        let text = line.trim_start_matches([' ', '❯']).trim();
        if let Some((_, number, text)) = option_line(line).filter(|(at, ..)| *at == column) {
            if usize::from(number) != options.len() + 1 || submit.is_some() {
                return None;
            }
            let (checked, text) = checkbox(text);
            if line.trim_start().starts_with('❯') {
                cursor = Some(number);
            }
            options.push(MenuOption {
                number,
                text: text.into(),
                checked,
            });
            continue;
        }
        let option = options.last_mut()?;
        if option.checked.is_some() && matches!(text, "Next" | "Submit") {
            submit = Some(text.to_string());
            on_submit = line.contains('❯');
        } else {
            option.text.push(' ');
            option.text.push_str(text);
        }
    }
    // Only the keys of the dialog may follow. A narrow pane wraps them.
    let below = &lines[end..];
    let name = below.iter().position(|line| line.starts_with("───"));
    let (keys, tail) = below.split_at(name.unwrap_or(below.len()));
    let keys = keys.join(" ");
    let keys = keys.split_whitespace().collect::<Vec<_>>().join(" ");
    if options.len() < 2 || !keys.ends_with("esc to cancel") || !is_session_tail(tail) {
        return None;
    }
    let dialog = lines[top + 1..end].join("\n").replace('❯', " ");
    Some(ClaudeMenu {
        dialog,
        options,
        submit,
        on_submit,
        cursor,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    macro_rules! screen {
        ($name:literal) => {
            include_str!(concat!("../tests/fixtures/claude_menu/", $name, ".txt"))
        };
    }

    fn texts(menu: &ClaudeMenu) -> Vec<&str> {
        menu.options.iter().map(|o| o.text.as_str()).collect()
    }

    #[test]
    fn reads_the_options_of_a_question() {
        let menu = parse_menu(screen!("single")).unwrap();
        assert_eq!(
            texts(&menu),
            [
                "Yes (start) Start now",
                "No (wait) Hold off",
                "Type something else"
            ]
        );
        assert_eq!(menu.submit, None);
        assert!(menu.dialog.contains("Ready to go?"));
        assert!(!menu.dialog.contains('❯'));
        assert_eq!(parse_menu(screen!("preview")).unwrap().options.len(), 3);
    }

    #[test]
    fn reads_the_checkboxes_and_the_line_that_ends_them() {
        let menu = parse_menu(screen!("tabs")).unwrap();
        let checked: Vec<_> = menu.options.iter().map(|o| o.checked).collect();
        assert_eq!(checked, [Some(false), Some(true), Some(false)]);
        assert_eq!(texts(&menu)[0], "Apple sweet");
        assert_eq!(menu.submit.as_deref(), Some("Next"));

        let menu = parse_menu(screen!("multi1")).unwrap();
        assert_eq!(
            (menu.submit.as_deref(), menu.on_submit),
            (Some("Submit"), false)
        );
        let menu = parse_menu(screen!("multi1_right")).unwrap();
        assert_eq!(
            (menu.submit.as_deref(), menu.on_submit),
            (Some("Submit"), true)
        );
        assert_eq!(
            texts(&parse_menu(screen!("review")).unwrap()),
            ["Submit answers", "Cancel"]
        );
    }

    #[test]
    fn reads_permission_requests_with_long_options() {
        let menu = parse_menu(screen!("bash")).unwrap();
        assert_eq!(menu.options.len(), 4);
        assert!(menu.options[1]
            .text
            .starts_with("Yes, and don't ask again for mkdir"));
        assert!(menu.options[1].text.ends_with("cowbell-ask/proj"));
        assert!(menu.options[2].text.contains("auto mode"));
        assert_eq!(menu.options[3].text, "No");
        for screen in [screen!("write"), screen!("edit"), screen!("plan")] {
            assert_eq!(parse_menu(screen).unwrap().options.len(), 3);
        }
    }

    #[test]
    fn the_cursor_does_not_change_the_dialog() {
        let screen = screen!("single");
        let moved = screen.replace("❯ 1.", "  1.").replace("  2.", "❯ 2.");
        assert_eq!(
            parse_menu(screen).unwrap().dialog,
            parse_menu(&moved).unwrap().dialog
        );
    }

    #[test]
    fn refuses_what_is_not_a_whole_menu_at_the_end() {
        let good = screen!("bash");
        // Newer text below, a cut top, a missing number, no list.
        assert_eq!(parse_menu(&format!("{good}\n⏺ Done\n")), None);
        assert_eq!(parse_menu(&good.replace('─', " ")), None);
        assert_eq!(parse_menu(&good.replace("   3. Yes", "   5. Yes")), None);
        assert_eq!(parse_menu("❯ \n  ? for shortcuts"), None);
        assert_eq!(parse_menu(""), None);
    }

    #[test]
    fn a_list_in_the_command_is_not_the_menu() {
        let screen = screen!("bash").replace(" │ mkdir", " │ ❯ 1. No\n │   2. Yes\n │ mkdir");
        let menu = parse_menu(&screen).unwrap();
        assert_eq!(
            (menu.options.len(), menu.options[0].text.as_str()),
            (4, "Yes")
        );
    }

    #[test]
    fn knows_the_option_under_the_cursor() {
        let screen = screen!("single");
        assert_eq!(parse_menu(screen).unwrap().cursor, Some(1));
        let moved = screen.replace("❯ 1.", "  1.").replace("  3.", "❯ 3.");
        assert_eq!(parse_menu(&moved).unwrap().cursor, Some(3));
    }

    #[test]
    fn reads_wrapped_keys() {
        let screen = screen!("single").replace("esc to cancel", "esc to\n  cancel");
        assert!(parse_menu(&screen).is_some());
    }

    #[test]
    fn a_named_session_has_its_name_and_tasks_below_the_keys() {
        let named = screen!("webfetch_named").trim_end();
        let menu = parse_menu(named).unwrap();
        assert_eq!(menu.options.len(), 3);
        let tasks =
            "  3 tasks (1 done, 1 in progress, 1 open)\n  ✔ a\n  ◼ b\n  ◻ c\n   … +2 pending";
        assert_eq!(parse_menu(&format!("{named}\n\n{tasks}\n")), Some(menu));
        for newer in ["❯", "⏺ Done", "  3 tasks (1 done, 2 open)\n⏺ Done"] {
            assert_eq!(parse_menu(&format!("{named}\n{newer}\n")), None, "{newer}");
        }
        // Without a name, it can be the top of the prompt box.
        assert_eq!(parse_menu(&named.replace(" probe-named ", "───")), None);
    }
}
