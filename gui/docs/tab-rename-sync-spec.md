# Spec: Cowbell tab rename sends `/rename` to Claude (`feat/tab-rename-sync`)

## Header

**goal**
- When the user commits a tab rename in the Cowbell GUI, Cowbell types `/rename <name>` into the one idle Claude pane of that tab.
- The Claude app thread (Remote Control) then gets the same name.
- Every other case does nothing, or shows a notice and types nothing.

**deliverables**
All paths are relative to `C:\Users\Reinaldo\Backend\herdr\gui`. No new files.

Files to touch:
- `src-tauri/src/agent_suspend.rs`: new op `RenameClaude`, name validation, the clear argv, tests.
- `src/agentSuspend.ts`: pure `renameSyncPlan`.
- `src/appAgentSuspend.ts`: `renameTab`, the one commit path.
- `src/appTabStrip.ts` and `src/appMenuBar.ts`: both `onRenameTab` closures call `renameTab`.
- `tests/unit/agentSuspend.test.ts` and `tests/unit/appAgentSuspend.test.ts`.
- `llm_wiki/areas/agent-suspend.md`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/areas/keyboard.md` (line ref only), `llm_wiki/map.md`, `llm_wiki/code_map.md`.
- `llm_wiki/CHANGELOG.md`: insert only.

Must stay untouched:
- Dirty tracked files with the user's unrelated work: `src-tauri/src/commands.rs`, `conn.rs`, `memory.rs`, `platform_macos.rs`, `platform_win32.rs`, `src/appDoneNotifications.ts`, `src/appSidebarResize.ts`, `src/appTerminalInput.ts`, `src/render/renderer.ts`.
- Untracked files: `src/claudeModels.ts`, `src/notifications/cowbellSound.ts`, `docs/*-spec.md`, `public/done-sound.ogg`, `tests/unit/claudeModels.test.ts`, `tests/unit/notifications/cowbellSound.test.ts`, `tests/unit/render/resizeDedupe.test.ts`.
- Also untouched: `src-tauri/src/lib.rs` (`herdr_cli` is already registered at `lib.rs:193`), `src/ui/tabs.ts`, `src/ui/sidebar.ts`, and herdr core `../src`.
- The only dirty file this spec edits is `llm_wiki/CHANGELOG.md`, because `gui/CLAUDE.md` requires it. Its existing 2026-11-29 hunk stays as it is.
- No step commits.

**contracts**
- **Tauri op.** The `herdr_cli` command takes the new op `{"op":"rename_claude","pane_id":"<pane id>","name":"<tab name>"}`.
  - Source: the serde tag pattern in `agent_suspend.rs:33-40`.
  - Result: the herdr `result` JSON, or `ApiError {code, message}`.
  - `invalid_argument` covers a bad pane id or name. herdr codes pass through as they are: `agent_not_ready`, `agent_blocked`, `agent_not_found`, `invalid_key`, `timeout`.
- **argv call 1:** `["agent","send-keys",<pane>,"ctrl+e"]` followed by 64 × `"ctrl+u"`.
  - Source: `herdr agent send-keys <TARGET> <KEY>...` (`--help`, herdr 0.9.5 on this machine).
  - `ctrl` parses at `../src/config/keybinds.rs:1231-1233`.
- **argv call 2:** `["agent","prompt",<pane>,"/rename <trimmed name>"]`, with no `--wait`.
  - Source: `herdr agent prompt <TARGET> <TEXT>` (`--help`).
  - Without `--wait`, the CLI answers once the Enter is written (`../src/app/api/agents.rs:105-117`, `:260-266`).
- **Name rule** (Rust `rename_arg`):
  - Trim the name. It must then be 1..=100 chars, counted with `chars().count()`.
  - Refuse any `char::is_control` (C0, DEL, C1).
  - Refuse U+061C, U+200B–U+200F, U+2028–U+202E, U+2060–U+2064, U+2066–U+2069 and U+FEFF.
- **TS signatures:**
  - `export async function renameTab(tabId: string, label: string): Promise<void>` in `src/appAgentSuspend.ts`.
  - `export function renameSyncPlan(agents, tabId): { paneId: string } | { notice: string } | null` in `src/agentSuspend.ts`.
- **`api("tab.rename", {tab_id, label})`** resolves to a `TabInfo` object (`../src/app/api/tabs.rs:169-171`). It resolves to `undefined` only on failure (`src/appApi.ts:35-40`).
- **Notice texts:**
  - "N Claude sessions in this tab: the name was not synced to the Claude app".
  - "<suspendSnapshotReason>: the tab name was not synced to the Claude app". For example "Claude is working: …", "Claude is waiting for you: …", "Claude is not idle: …".
  - "The tab name was not synced to the Claude app: <message>" (error).

**edge cases**
- A failed `tab.rename` types nothing (`appApi.ts:35-40`).
- An empty or unchanged name never reaches the callback (`ui/tabs.ts:106-111`).
- The workspace rename reuses `startInlineRename` with its own callback (`ui/sidebar.ts:290-296`). It is not hooked.
- **Hidden pane:** `send_input` drops keys for a pane the client does not view (`../src/server/headless.rs:2394-2424`). The CLI path writes to the runtime directly (`agents.rs:421`, `:260-266`).
- **Claude not in the foreground:** `agent send-keys` returns `agent_not_ready` (`agents.rs:411-413`), and so does `agent prompt` (`agents.rs:187-196`). No `^U` lands in a shell.
- **Blocked:** `agent prompt` refuses it (`agents.rs:168-177`). The TS gate refuses it first.
- **Working:** neither CLI call refuses it. The snapshot gate (`agentSuspend.ts:48-54`) is the only check.
- **Suspend or resume in flight** for the same pane (`busy`, `exitTimers`, `resuming`, `appAgentSuspend.ts:30-32`): `renameTab` types nothing, silently. Without this guard, the clear would wipe the typed `/exit` (`appAgentSuspend.ts:124-136`).
- **Two quick renames:** `busy` makes the second one a no-op.
- **A name that Rust refuses:** it is refused before the clear, so the draft survives (the `herdr_cli` order in step 1).
- **A name with a ZWJ emoji** (U+200D is in the range) is refused, with an error notice.
- **F2 path while disconnected:** it now shows "herdr is not connected" (`appConnectionGuard.ts`). Before, `appMenuBar.ts:82` had no guard.
- **"Switch model?" dialog:** herdr reports it as `done` (`agent-suspend.md:126`). The keys and the Enter can land there. This is a documented limit, checked in live check G12.
- **Ctrl+E reaches only the end of the cursor line** (`agentSuspend.ts:73`). A draft line after the cursor joins `/rename`, and Enter then submits it as a paid prompt. This is a documented limit with no watcher.

**counterintuitive**
- **`seenDoneTabs.effectiveStatus` does nothing here.** It only maps `done` to `idle` (`notifications/seenDoneTabs.ts:52-54`), and `suspendSnapshotReason` passes both (`agentSuspend.ts:50`). So the code does not import `seenDoneTabs`.
- **Use `herdr agent send-keys`, not `pane send-keys`.**
  - The agent variant checks that Claude is still the foreground process (`agents.rs:400-413`).
  - The pane variant does not check (`panes.rs:2035-2057`). It would type `^U` into pwsh, as the caller observed.
- **`pane send-text` is NOT a bracketed paste.** It sends raw bytes (`panes.rs:1912-1928`). `agent prompt` and `pane send-input` text are bracketed (`../src/app/api_helpers.rs:25-31`). So the fallback below really differs from the plan.
- **Never pass `--wait` to `agent prompt`.** A slash command never turns `working`, so `--wait` would fail with `agent_prompt_stalled` after 5 s (`--help` text).
- **`renameTab` lives in `appAgentSuspend.ts`, not in a new file.** It must read the module-private `busy`, `exitTimers` and `resuming` sets.
- **`match op { HerdrCliOp::RenameClaude { .. } => … }` binds nothing, so `op` is not moved.** The later `if let … = &op` compiles.
- **The CHANGELOG line endings.** `llm_wiki/CHANGELOG.md` is CRLF in the working tree (`cat -A` shows `^M$`), even though MSYS `grep -c $'\r$'` prints 0. `.gitattributes` has `* text=auto eol=lf`, so the commit normalizes it.

**rejected alternative**
- Two ops: `ClearPrompt {pane_id}` plus `PromptClaude {pane_id, text}`, with a TS re-check between them. This lost for two reasons:
  1. A free `text` field lets a webview bug submit any prompt, which is a paid turn.
  2. A name that Rust refuses arrives only after the clear has already deleted the draft.
- One op validates first, then clears, then prompts. The TS gate runs synchronously right before the single invoke, with no await in between. The price is that no re-check runs between the clear and the prompt, a gap of about 100 ms. That gap is documented as a limit.

**acceptance**
- **Offline** (from `C:\Users\Reinaldo\Backend\herdr\gui`):
  `npx tsc --noEmit && npx vitest run && (cd src-tauri && cargo test -p herdr-gui --lib) && rustfmt --check --edition 2021 src-tauri/src/agent_suspend.rs`
- **Live** (user-gated), with an idle Claude in pane `<P>` connected to the Claude app:
  - `herdr agent prompt <P> "/rename smoke-1"` → the app thread is named `smoke-1` and no turn starts.
  - Then GUI check G1 in step 7.

**smallest-change check**
- Step 0: the caller requires the branch.
- Step 1: `HerdrCliOp` and `cli_args` are the existing typed-op seam for the CLI. One variant replaces two. No other path types into a hidden pane.
- Step 2: `suspendSnapshotReason` is already the idle gate. The plan adds only the count of Claudes in the tab, in the existing pure module.
- Step 3: `appAgentSuspend.ts` already owns the CLI invoke and the in-flight sets. A new file would need those sets exported.
- Step 4: there are two callers, and each gets a one-line change. No smaller convergence exists.
- Step 5: `gui/CLAUDE.md` requires the wiki and the CHANGELOG in the same change.
- Steps 6-7: verification only.

## Steps

### step 0: Create the branch and record a fingerprint of the unrelated dirty files

- **files:** none
- **edit:** none. Run:
  ```
  cd /c/Users/Reinaldo/Backend/herdr/gui && git switch -c feat/tab-rename-sync && { git diff -- src-tauri/src/commands.rs src-tauri/src/conn.rs src-tauri/src/memory.rs src-tauri/src/platform_macos.rs src-tauri/src/platform_win32.rs src/appDoneNotifications.ts src/appSidebarResize.ts src/appTerminalInput.ts src/render/renderer.ts; cat src/claudeModels.ts src/notifications/cowbellSound.ts; } 2>/dev/null | sha256sum
  ```
  Write down the hash as BASELINE.
- **lines:** 0
- **exec:** mechanical. Exact commands.
- **verify:** `git -C /c/Users/Reinaldo/Backend/herdr branch --show-current` → `feat/tab-rename-sync`.
- Recommended: run live checks L1 and L2 from step 7 now. They need no code. If L1 fails, stop and re-plan before step 1.

### step 1: Add the Rust op `rename_claude` (validate, clear, prompt) and its tests

- **files:** `src-tauri/src/agent_suspend.rs`
- **edit:**

1a. Module doc, line 1.
Old:
```
//! Suspend and Resume of a Claude agent pane (`src/appAgentSuspend.ts`).
```
New:
```
//! Suspend and Resume of a Claude agent pane (`src/appAgentSuspend.ts`), and
//! the `/rename` that a Cowbell tab rename types into Claude (`renameTab`).
```

1b. Old:
```
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);
```
New:
```
const QUERY_TIMEOUT: Duration = Duration::from_secs(10);
/// The longest tab name, in chars, that `rename_claude` types as `/rename <name>`.
const MAX_RENAME_CHARS: usize = 100;
/// Ctrl+U presses that empty Claude's prompt: `PROMPT_CLEAR_KEYS` in `src/agentSuspend.ts`.
const PROMPT_CLEAR_KEYS: usize = 64;
```

1c. Old:
```
/// One CLI call: `{"op":"agent_list"}` or
/// `{"op":"resume_claude","pane_id":"w1:p2","session_id":"<uuid>"}`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HerdrCliOp {
    AgentList,
    ResumeClaude { pane_id: String, session_id: String },
}
```
New:
```
/// One CLI call: `{"op":"agent_list"}`,
/// `{"op":"resume_claude","pane_id":"w1:p2","session_id":"<uuid>"}` or
/// `{"op":"rename_claude","pane_id":"w1:p2","name":"<tab name>"}`.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HerdrCliOp {
    AgentList,
    ResumeClaude { pane_id: String, session_id: String },
    RenameClaude { pane_id: String, name: String },
}
```

1d. Old:
```
pub fn resume_agent_name(now_ms: u128) -> String {
    format!("cowbell-{now_ms:x}")
}
```
New:
```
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
        return Err(format!("the name is longer than {MAX_RENAME_CHARS} characters"));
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
```

1e. This text is the end of `cli_args`. It is unique in the file.
Old:
```
            .map(String::from)
            .collect())
        }
    }
}
```
New:
```
            .map(String::from)
            .collect())
        }
        HerdrCliOp::RenameClaude { pane_id, name } => {
            if !valid_pane_id(pane_id) {
                return Err(format!("invalid pane id: {pane_id}"));
            }
            // Fixed prefix: the name stays one `/rename` argument, never a flag or another command.
            let text = format!("/rename {}", rename_arg(name)?);
            Ok(vec!["agent".into(), "prompt".into(), pane_id.clone(), text])
        }
    }
}
```

1f. Old:
```
/// `herdr agent list`, or `herdr agent start ... -- --resume <id>`. Returns
/// the response `result` object.
```
New:
```
/// `herdr agent list`, `herdr agent start ... -- --resume <id>`, or
/// `herdr agent send-keys` then `herdr agent prompt <pane> "/rename <name>"`.
/// Returns the response `result` object.
```

1g. Old:
```
    let timeout = match op {
        HerdrCliOp::AgentList => QUERY_TIMEOUT,
        HerdrCliOp::ResumeClaude { .. } => START_TIMEOUT,
    };
    run_herdr(args, timeout).await
```
New:
```
    let timeout = match op {
        HerdrCliOp::AgentList | HerdrCliOp::RenameClaude { .. } => QUERY_TIMEOUT,
        HerdrCliOp::ResumeClaude { .. } => START_TIMEOUT,
    };
    // Only after `cli_args` accepted the pane id and the name: a refused name clears no draft.
    if let HerdrCliOp::RenameClaude { pane_id, .. } = &op {
        run_herdr(clear_prompt_args(pane_id), QUERY_TIMEOUT).await?;
    }
    run_herdr(args, timeout).await
```

1h. Insert the tests before the last test.
Old:
```
    #[test]
    fn tree_sum_walks_descendants_once() {
```
New:
```
    fn rename(pane_id: &str, name: &str) -> HerdrCliOp {
        HerdrCliOp::RenameClaude {
            pane_id: pane_id.into(),
            name: name.into(),
        }
    }

    #[test]
    fn rename_argv_is_exact() {
        assert_eq!(
            cli_args(&rename("w1W:p1", "  Fix the build  "), "n").unwrap(),
            ["agent", "prompt", "w1W:p1", "/rename Fix the build"]
        );
        // The whole name stays one argument after the fixed prefix.
        for (name, text) in [
            ("-x", "/rename -x"),
            ("/clear", "/rename /clear"),
            ("\"q\" C:\\dir", "/rename \"q\" C:\\dir"),
            ("Café 修正 🚀", "/rename Café 修正 🚀"),
        ] {
            assert_eq!(cli_args(&rename("w1:p1", name), "n").unwrap()[3], text);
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
            assert!(cli_args(&rename(pane, name), "n").is_err(), "{pane:?} {name:?}");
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
```

1i. Then run `rustfmt --edition 2021 src-tauri/src/agent_suspend.rs`. The file is clean in git, so rustfmt changes only the new code.

- **lines:** 1a 3, 1b 4, 1c 6, 1d 44, 1e 8, 1f 5, 1g 6, 1h about 72.
- **exec:** mechanical. Exact text and an exact formatter command.
- **verify:**
  ```
  cd /c/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo test -p herdr-gui --lib agent_suspend:: && rustfmt --check --edition 2021 src/agent_suspend.rs
  ```
  Expected: `test result: ok. 11 passed` (7 old tests and 4 new), and no rustfmt output.
  - The build also compiles the user's dirty `commands.rs`, `conn.rs`, `memory.rs` and `platform_*.rs`.
  - If one of those fails to compile, report it. Do not fix it: it is out of scope.

### step 2: Add the pure gate `renameSyncPlan` and its tests

- **files:** `src/agentSuspend.ts`, `tests/unit/agentSuspend.test.ts`
- **edit:**

2a. `src/agentSuspend.ts`, at the end of the file.
Old:
```
    return [{ ...base, title: record.title, status: "suspended", mb: typeof record.freedMB === "number" ? record.freedMB : null }];
  });
}
```
New:
```
    return [{ ...base, title: record.title, status: "suspended", mb: typeof record.freedMB === "number" ? record.freedMB : null }];
  });
}

/** What a tab rename committed in Cowbell does in Claude (`renameTab`, appAgentSuspend.ts):
 * type `/rename` into `paneId`, show `notice`, or nothing (`null`: no Claude in the tab). */
export function renameSyncPlan(
  agents: readonly Pick<RawAgent, "pane_id" | "tab_id" | "agent" | "agent_status">[],
  tabId: string,
): { paneId: string } | { notice: string } | null {
  const claudes = agents.filter((a) => a.tab_id === tabId && a.agent === "claude");
  if (claudes.length === 0) return null;
  if (claudes.length > 1) return { notice: `${claudes.length} Claude sessions in this tab: the name was not synced to the Claude app` };
  // Idle and done both pass, so the seen-done mapping (`seenDoneTabs.effectiveStatus`) would change nothing here.
  const reason = suspendSnapshotReason(claudes[0]);
  return reason ? { notice: `${reason}: the tab name was not synced to the Claude app` } : { paneId: claudes[0].pane_id };
}
```

2b. `tests/unit/agentSuspend.test.ts`, the import.
Old:
```
  reconcileSuspended,
  resumeBlockReason,
```
New:
```
  reconcileSuspended,
  renameSyncPlan,
  resumeBlockReason,
```

2c. Same file, at the end.
Old:
```
    expect(sessionRows([pane("a")], [rawAgent("a", "claude")], {}, new Map(), where)[0].mb).toBeNull();
  });
});
```
New:
```
    expect(sessionRows([pane("a")], [rawAgent("a", "claude")], {}, new Map(), where)[0].mb).toBeNull();
  });
});

describe("renameSyncPlan", () => {
  const live = (pane_id: string, tab_id: string, agent: string | null, agent_status: RawAgent["agent_status"] = "idle") => ({
    pane_id,
    tab_id,
    agent,
    agent_status,
  });
  const notSynced = "the tab name was not synced to the Claude app";

  it("types into the one idle or done Claude of the tab", () => {
    expect(renameSyncPlan([live("a", "t1", "claude")], "t1")).toEqual({ paneId: "a" });
    expect(renameSyncPlan([live("a", "t1", "claude", "done"), live("b", "t1", "codex")], "t1")).toEqual({ paneId: "a" });
  });

  it("returns null without a Claude in the tab", () => {
    expect(renameSyncPlan([], "t1")).toBeNull();
    expect(renameSyncPlan([live("a", "t2", "claude"), live("b", "t1", "codex"), live("c", "t1", null)], "t1")).toBeNull();
  });

  it("names a busy Claude", () => {
    expect(renameSyncPlan([live("a", "t1", "claude", "working")], "t1")).toEqual({ notice: `Claude is working: ${notSynced}` });
    expect(renameSyncPlan([live("a", "t1", "claude", "blocked")], "t1")).toEqual({ notice: `Claude is waiting for you: ${notSynced}` });
    expect(renameSyncPlan([live("a", "t1", "claude", "unknown")], "t1")).toEqual({ notice: `Claude is not idle: ${notSynced}` });
  });

  it("counts two Claudes in the tab", () => {
    expect(renameSyncPlan([live("a", "t1", "claude"), live("b", "t1", "claude")], "t1")).toEqual({
      notice: "2 Claude sessions in this tab: the name was not synced to the Claude app",
    });
  });
});
```

- **lines:** 2a 15, 2b 1, 2c 32.
- **exec:** mechanical. Exact text.
- **verify:** `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/agentSuspend.test.ts`. Expected: all pass, including 4 `renameSyncPlan` tests.

### step 3: Add the orchestration `renameTab` and its tests

- **files:** `src/appAgentSuspend.ts`, `tests/unit/appAgentSuspend.test.ts`
- **edit:**

3a. `src/appAgentSuspend.ts`, line 1.
Old:
```
// Suspend / Resume of one Claude pane: the flow around the pure layer in `agentSuspend.ts`.
```
New:
```
// Suspend / Resume of one Claude pane, and the `/rename` a tab rename types into Claude: the flow around the pure layer in `agentSuspend.ts`.
```

3b. Old:
```
  reconcileSuspended,
  resumeBlockReason,
```
New:
```
  reconcileSuspended,
  renameSyncPlan,
  resumeBlockReason,
```

3c. Old:
```
import { errorMessage, invokeOk, invokeSafe, showErrorNotice, showInfoNotice } from "./appApi";
```
New:
```
import { api, errorMessage, invokeOk, invokeSafe, showErrorNotice, showInfoNotice } from "./appApi";
```

3d. At the end of the file.
Old:
```
export function wireAgentSuspend(): void {
  subscribeSnapshot(onSnapshot);
}
```
New:
```
export function wireAgentSuspend(): void {
  subscribeSnapshot(onSnapshot);
}

/** The one commit path of an inline tab rename: the tab strip (double-click,
 * context menu) and F2 / `Tab ▸ Rename Tab…` (appMenuBar.ts). After
 * `tab.rename` it types `/rename <label>` into the tab's one idle Claude, so
 * the Claude app thread (Remote Control) gets the same name. Renames from the
 * herdr CLI, the TUI or another client never come here: the GUI gets no
 * `tab.renamed` event. */
export async function renameTab(tabId: string, label: string): Promise<void> {
  if (!requireConnected()) return;
  // `undefined`: `invokeSafe` already showed the error. A failed rename types nothing.
  if ((await api("tab.rename", { tab_id: tabId, label })) === undefined) return;
  // Read after the await, right before typing: Claude may have started work, or a second Claude may have joined the tab.
  const plan = renameSyncPlan(appState.snapshot?.agents ?? [], tabId);
  if (!plan) return;
  if ("notice" in plan) {
    showInfoNotice(plan.notice);
    return;
  }
  const { paneId } = plan;
  // A suspend, resume or earlier rename of this pane is in flight: its keys must not mix with these.
  if (busy.has(paneId) || exitTimers.has(paneId) || resuming.has(paneId)) return;
  busy.add(paneId);
  try {
    // The CLI, not `send_input`: herdr drops `send_input` keys for a pane the GUI does not view (herdr src/server/headless.rs:2394-2424).
    await invoke("herdr_cli", { op: { op: "rename_claude", pane_id: paneId, name: label } });
  } catch (err) {
    showErrorNotice(`The tab name was not synced to the Claude app: ${errorMessage(err)}`);
  } finally {
    busy.delete(paneId);
  }
}
```

3e. `tests/unit/appAgentSuspend.test.ts`, line 7.
Old:
```
import { requestResume, requestSuspend, wireAgentSuspend } from "../../src/appAgentSuspend";
```
New:
```
import { renameTab, requestResume, requestSuspend, wireAgentSuspend } from "../../src/appAgentSuspend";
```

3f. Same file, at the end.
Old:
```
    expect(noticeText()).toContain("Resume failed: agent process exited before becoming interactive");
  });
});
```
New:
```
    expect(noticeText()).toContain("Resume failed: agent process exited before becoming interactive");
  });
});

describe("renameTab", () => {
  const T = "w1:t1";

  function renameCalls(): unknown[][] {
    return callsOf("herdr_cli").filter((c) => (c[1] as { op: { op: string } }).op.op === "rename_claude");
  }

  it("renames the tab first, then types /rename into its one idle Claude", async () => {
    await renameTab(T, "Fix the build");

    expect(mocks.invoke.mock.calls).toEqual([
      ["api", { method: "tab.rename", params: { tab_id: T, label: "Fix the build" } }],
      ["herdr_cli", { op: { op: "rename_claude", pane_id: P, name: "Fix the build" } }],
    ]);
  });

  it("types nothing when tab.rename fails", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "api" ? Promise.reject({ code: "tab_not_found", message: "tab w1:t1 not found" }) : defaultInvoke(cmd, args),
    );
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("tab w1:t1 not found");
  });

  it("shows the busy notice and types nothing for a working Claude", async () => {
    mocks.appState.snapshot = snapshotWith([rawAgent("working")]);
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("Claude is working: the tab name was not synced to the Claude app");
  });

  it("shows the count and types nothing for two Claudes in the tab", async () => {
    mocks.appState.snapshot = snapshotWith([rawAgent("idle"), { ...rawAgent("idle"), pane_id: "w1:p2" }]);
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toContain("2 Claude sessions in this tab");
  });

  it("does nothing more for a tab without Claude", async () => {
    await renameTab("w1:t2", "x");

    expect(callsOf("api")).toHaveLength(1);
    expect(renameCalls()).toHaveLength(0);
    expect(noticeText()).toBe("");
  });

  it("reads the status after tab.rename resolves", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "api") mocks.appState.snapshot = snapshotWith([rawAgent("working")]);
      return defaultInvoke(cmd, args);
    });
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
  });

  it("types once for two quick renames of the same tab", async () => {
    await Promise.all([renameTab(T, "a"), renameTab(T, "b")]);

    expect(renameCalls()).toHaveLength(1);
  });

  it("types nothing while a suspend waits for Claude to exit", async () => {
    await suspendThroughEnter();
    await renameTab(T, "x");

    expect(renameCalls()).toHaveLength(0);
    publishSnapshot(snapshotWith([])); // Claude exits: clears the module's exit timer for the next test
  });

  it("names a failed sync", async () => {
    mocks.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "herdr_cli"
        ? Promise.reject({ code: "agent_not_ready", message: "agent w1:p1 is no longer the pane foreground process" })
        : defaultInvoke(cmd, args),
    );
    await renameTab(T, "x");

    expect(noticeText()).toContain("The tab name was not synced to the Claude app: agent w1:p1 is no longer the pane foreground process");
  });
});
```

- **lines:** 3a 2, 3b 1, 3c 2, 3d 30, 3e 2, 3f about 84.
- **exec:** mechanical. Exact text.
  - If "types once for two quick renames" fails, do not weaken the guard. Check that `busy.add` comes before the first await after the plan.
- **verify:** `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/appAgentSuspend.test.ts`. Expected: `22 passed` (13 old tests and 9 new).

### step 4: Route both rename callers through `renameTab`

- **files:** `src/appTabStrip.ts`, `src/appMenuBar.ts`
- **edit:**

4a. `src/appTabStrip.ts`.
Old:
```
import { appState, seenDoneTabs, statusAge } from "./appState";
```
New:
```
import { appState, seenDoneTabs, statusAge } from "./appState";
import { renameTab } from "./appAgentSuspend";
```

4b. `src/appTabStrip.ts`, lines 106-109.
Old:
```
    onRenameTab: (id, label) => {
      if (!requireConnected()) return;
      void api("tab.rename", { tab_id: id, label });
    },
```
New:
```
    onRenameTab: (id, label) => void renameTab(id, label),
```

4c. `src/appMenuBar.ts`.
Old:
```
import { appState, persistSettings, tabMru } from "./appState";
```
New:
```
import { appState, persistSettings, tabMru } from "./appState";
import { renameTab } from "./appAgentSuspend";
```

4d. `src/appMenuBar.ts`, line 82.
Old:
```
    onRenameTab: (id, label) => void api("tab.rename", { tab_id: id, label }),
```
New:
```
    onRenameTab: (id, label) => void renameTab(id, label),
```

`api` and `requireConnected` stay in use in both files.

- **lines:** 4a 1, 4b 5, 4c 1, 4d 2.
- **exec:** mechanical. Exact text.
- **verify:** `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && grep -rn 'api("tab.rename"' src`. Expected: no tsc output, and exactly one grep line, in `src/appAgentSuspend.ts`.

### step 5: Update the llm_wiki and the CHANGELOG

- **files:** `llm_wiki/areas/agent-suspend.md`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/areas/keyboard.md`, `llm_wiki/map.md`, `llm_wiki/code_map.md`, `llm_wiki/CHANGELOG.md`
- **edit:** Use ASD-STE100 prose: one idea per sentence, active voice, code names verbatim.

5a. `agent-suspend.md`:
- **Purpose:** add "A tab rename in Cowbell also types `/rename <name>` into the one idle Claude of the tab. See "Tab rename sync"."
- **Key files:**
  - Add `renameTab` (line N) to the `appAgentSuspend.ts` bullet.
  - Change "(13 tests)" to "(22 tests)".
- **"Why the Rust commands run the herdr CLI":**
  - Add the op shape `{op:"rename_claude", pane_id, name}`.
  - Add: "`rename_claude` makes two CLI calls with a 10 s timeout each."
- **New section `## Tab rename sync`, before `## Limits`.** Cover these points:
  - `renameTab` is the one commit path. The tab strip (double-click, context menu) and F2 / `Tab ▸ Rename Tab…` call it. The workspace rename does not.
  - CLI, TUI and other-client renames type nothing. Give the reason: no `tab.renamed` event, snapshot diffs misfire, two windows would type twice.
  - The order: `requireConnected` → `tab.rename` → `renameSyncPlan` on the current snapshot (state the three outcomes and both notice texts) → skip when the pane is in `busy`, `exitTimers` or `resuming` → `herdr_cli rename_claude`.
  - The `rename_arg` rule and why it exists (bracketed paste: CR/LF submit early, ESC ends the paste).
  - The two CLI calls (`clear_prompt_args`, then `agent prompt` with no `--wait`), and why the CLI is used instead of `send_input`.
  - What herdr refuses (not-foreground, blocked) and what it does not refuse (working).
  - The error notice text.
  - Why there is no `effectiveStatus` mapping.
- **Limits:** add these points:
  - The Ctrl+E draft hazard: a line after the cursor joins `/rename`, and Enter then sends a paid prompt. No watcher detects it.
  - The gate runs once before the CLI calls. There is a short window to working.
  - The "Switch model?" dialog shows as `done`.
  - A name with a ZWJ emoji is refused.
- **Not verified:** add these open points:
  - Claude runs `/rename` that arrives as a bracketed paste through `agent prompt`, with no turn.
  - `agent send-keys ctrl+u` empties a Claude draft on Windows. In plain pwsh it arrived as a literal `^U`. If it fails, a draft plus `/rename` is sent as a paid prompt.
  - The full name reaches the app thread, also for a hidden tab.
- **Refresh every `agent_suspend.rs:` and `appAgentSuspend.ts:` line number** with the grep in verify.

5b. `map.md`:
- Old: `| Suspend or resume a Claude pane, the Sessions centre, freed MB | [[agent-suspend]] |`
- New: `| Suspend or resume a Claude pane, the Sessions centre, freed MB, the `/rename` that a tab rename types into Claude | [[agent-suspend]] |`

5c. `code_map.md`:
- Old: `| suspend, resume, Sessions centre | [[agent-suspend]] |`
- New: `| suspend, resume, Sessions centre, tab rename sync | [[agent-suspend]] |`

5d. `workspace-ui.md`:
- Refresh the line numbers for `renderTabsNow`, `wireTabStripControls` and `menuBarContext`. The `menuBarContext` ref is already stale: it says 84, and the code is at 86.
- Under `## Edges`, add: "- A committed tab rename (tab strip, F2, `Tab ▸ Rename Tab…`) calls `renameTab` (`src/appAgentSuspend.ts`). It can type `/rename` into the Claude of the tab. See [[agent-suspend]]."

5e. `keyboard.md:12`: refresh the `onShortcut` line number. It is already stale: it says 436, and the code is at 442 before the edit.

5f. `CHANGELOG.md` (CRLF working copy):
- Insert this block directly above the line `## 2026-12-01 - suspend, resume and the Sessions centre`, with CRLF endings and a blank line after it:
  ```
  ## 2026-12-02 - tab rename sync to the Claude app
  - A tab rename committed in Cowbell calls `renameTab` (`src/appAgentSuspend.ts`). After `tab.rename`, it types `/rename <name>` into the one idle Claude of the tab. The Claude app thread then gets the same name. Two or more Claudes, or a busy Claude, show a notice and get no keys. Pages: `areas/agent-suspend.md`, `areas/workspace-ui.md`, `areas/keyboard.md`, `map.md`, `code_map.md`.
  - New `herdr_cli` op `rename_claude` (`src-tauri/src/agent_suspend.rs`): `rename_arg` checks the name, `herdr agent send-keys` empties a draft, and `herdr agent prompt` types the command. The live smoke test has not run.
  ```
- Do not touch the uncommitted `## 2026-11-29 - agent done sound` block.
- If `cat -A` shows the new lines without `^M`, run `sed -i '5,8s/\r*$/\r/' llm_wiki/CHANGELOG.md`.
- At commit time (outside this spec), stage only the new hunk. `git add -p` is unavailable, so:
  1. Run `git diff -U0 llm_wiki/CHANGELOG.md > p.diff`.
  2. Delete the 2026-11-29 hunk from `p.diff`.
  3. Run `git apply --cached --unidiff-zero p.diff`.

- **lines:** about 45 in total (5a about 32, 5b 2, 5c 2, 5d 4, 5e 2, 5f 4).
- **exec:** judgment. The executor writes prose and re-reads line numbers.
- **verify:**
  ```
  cd /c/Users/Reinaldo/Backend/herdr/gui && grep -n "pub fn cli_args\|pub fn parse_cli_output\|async fn run_herdr\|pub async fn herdr_cli\|pub async fn agent_private_bytes" src-tauri/src/agent_suspend.rs && grep -n "export async function renameTab\|export async function requestSuspend\|async function runSuspend\|function safeToType\|function onExitTimeout\|export async function requestResume\|function onSnapshot\|export function wireAgentSuspend" src/appAgentSuspend.ts && grep -n "export function renderTabsNow\|export function wireTabStripControls" src/appTabStrip.ts && grep -n "export const menuBarContext\|export function onShortcut" src/appMenuBar.ts && head -9 llm_wiki/CHANGELOG.md | cat -A | cut -c1-60 && grep -c "2026-11-29 - agent done sound" llm_wiki/CHANGELOG.md && git diff --numstat -- llm_wiki/CHANGELOG.md
  ```
  Expected:
  - Every printed line number matches its ref in the wiki pages.
  - The CHANGELOG lines end in `^M$`, with the new heading on line 5.
  - The grep count is `1`.
  - numstat shows `<adds> 0`: no deletions.

### step 6: Run the overall offline verification

- **files:** none
- **edit:** none
- **lines:** 0
- **exec:** mechanical. Exact commands.
- **verify:** see the final verify below. Rerun `tests/unit/ui/fileViewer.test.ts` alone if it is the only failure: it is a known flaky test.
- Recompute the step 0 hash. It must equal BASELINE, which proves the unrelated dirty files are untouched.

### step 7: Live smoke test (user-gated, needs a Remote Control-connected Claude app)

- **files:** none
- **edit:** none
- **lines:** 0
- **exec:** judgment. A human observes the app and the pane.
- **Setup:** find the pane ids with `herdr agent list`. Run the GUI with `npm run tauri dev` in `gui/`. In Herdr, run it in a pane.
- **L1 (key check, first, no code needed).**
  - Run `herdr agent prompt <P> "/rename smoke-1"` on an idle Claude.
  - Expect: the app thread is named `smoke-1`, the prompt is empty, and `herdr agent list` shows Claude `idle` (no turn).
  - If Claude sends it as a prompt and a turn starts: STOP.
  - Re-plan the `RenameClaude` argv to `herdr pane send-text <P> "/rename <name>"` (raw bytes, `panes.rs:1912-1928`). Then wait 300 ms and run `herdr agent send-keys <P> enter`.
- **L2 (clear).**
  - Type a one-line draft in Claude's prompt, without Enter.
  - Git Bash: `herdr agent send-keys <P> ctrl+e $(for i in $(seq 64); do printf 'ctrl+u '; done)`.
  - Expect: the prompt is empty. A literal `^U` or remaining text is a FAIL. Do not ship, because a draft plus `/rename` would submit a paid prompt.
- **G1.** Double-click rename to `Fix 修正 build` with one idle Claude. Expect:
  - The app thread shows the full name.
  - The prompt is empty.
  - No turn starts.
- **G2 and G3.** Repeat G1 with F2 (tab focused) and with the context menu `Rename Tab…`.
- **G4.** Rename a tab that the GUI does not show, with an idle Claude. Expect the app thread renamed (delivery to a hidden pane).
- **G5.** Claude working. Expect the notice "Claude is working: the tab name was not synced to the Claude app", and nothing typed or queued.
- **G6.** Claude blocked on a permission prompt. Expect "Claude is waiting for you: …" and nothing typed.
- **G7.** A tab with 2 Claudes. Expect "2 Claude sessions in this tab: …" and nothing typed in either.
- **G8.** A tab with no Claude. Expect no notice and nothing typed into the shell.
- **G9.** Draft text in the prompt, then rename. Expect: the draft is gone, the thread is renamed, and no turn starts.
- **G10.** A 101-char name. Expect:
  - The tab is renamed.
  - The error notice "…not synced to the Claude app: the name is longer than 100 characters" shows.
  - The draft in the prompt survives.
- **G11.** Run `herdr tab rename <tab_id> cli-name`, and rename a workspace in the sidebar. Expect nothing typed into Claude.
- **G12** (optional). Open the "Switch model?" dialog, then rename. Record what happens in the wiki Limits.
- **Record:**
  - Move the confirmed points out of "Not verified" in `llm_wiki/areas/agent-suspend.md`.
  - Add the Claude Code version and the herdr version (0.9.5).
- **verify:** the user confirms L1, L2 and G1-G11 as observed.

## Overall verify

```
cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run && (cd src-tauri && cargo test -p herdr-gui --lib) && rustfmt --check --edition 2021 src-tauri/src/agent_suspend.rs && { git diff -- src-tauri/src/commands.rs src-tauri/src/conn.rs src-tauri/src/memory.rs src-tauri/src/platform_macos.rs src-tauri/src/platform_win32.rs src/appDoneNotifications.ts src/appSidebarResize.ts src/appTerminalInput.ts src/render/renderer.ts; cat src/claudeModels.ts src/notifications/cowbellSound.ts; } 2>/dev/null | sha256sum
```

Expected: everything passes, and the final hash equals BASELINE from step 0.

---

I did not run any cargo, tsc or vitest build. Whether the user's dirty `commands.rs`, `conn.rs` and `memory.rs` compile is unknown, and `cargo test` depends on it.

Two risks stay open until the live checks run:
- **L1:** whether Claude runs a slash command that `agent prompt` sends as a bracketed paste.
- **L2:** whether CLI-sent Ctrl+U empties a Claude draft on Windows.

If either fails, the feature as specified can start a paid turn. Run both before step 1.
