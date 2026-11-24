# Spec: move platform code to the edge (Cowbell GUI)

Source: `pipeline-planner` (Opus), amended 2026-11-24 with user decisions (drop recorder move, drop markers, `isLinkModifier` into `shortcuts.ts`, wiki per slice, full-signature check). Line numbers are pre-refactor hints; anchor on item names.

## Header

**goal**: Windows/macOS differences move out of shared core into `crate::platform` (`platform_win32.rs` / `platform_macos.rs`), `mirror_tools_win32.rs` and `src/shortcuts.ts`. Behavior on Windows and macOS does not change.

**deliverables**
- Create: `gui/src-tauri/src/platform_win32.rs`, `gui/src-tauri/src/platform_macos.rs`.
- Touch Rust (`gui/src-tauri/src/`): `lib.rs`, `engine.rs`, `statusline.rs`, `flutter.rs`, `conn.rs`, `socket.rs`, `settings.rs`, `commands.rs`, `record.rs` (`has_disk_prefix` only), `mirror_tools.rs`, `mirror_tools_win32.rs`, `android_db.rs`, `device_explorer.rs`.
- Touch TS: `gui/src/shortcuts.ts`, `gui/src/links.ts`, `gui/src/appTerminalMouse.ts`, `gui/tests/unit/links.test.ts`.
- Docs (each with its slice): `gui/CLAUDE.md` (one bullet, step 3); `gui/llm_wiki/` `CHANGELOG.md` (every slice), `conventions.md`, `code_map.md`, `settings.md`, `protocol.md`, `architecture.md`, `shortcut-markers.md`, `doc-mismatches.md`, `areas/macos-port.md`, `areas/usage-statusline.md`, `areas/flutter-android.md`.
- Untouched: `record_win32.rs`, `android.rs`, `window_chrome.rs`, `theme_import.rs`, `git.rs`, `keyboard/routing.ts`, `main.ts`, `appSourceControl.ts`, `macShell.ts`; bodies of `macos.rs`, `memory.rs`, `mirror_tools_macos.rs`; `Cargo.toml`, `tauri*.conf.json`, tap scripts; every untracked WIP path (`agent_suspend.rs` is not declared in `lib.rs`).

**base**: `chore/sync-upstream-windows` at `53c9147b` (merged Mac branch + clippy fix). macOS CI (`.github/workflows/gui.yml`) runs only on a PR inside the fork; pushing needs user OK.

**baseline (measured 2026-11-24)**: cargo fmt/clippy/test green; `tsc` has 10 errors, all in untracked WIP `src/appAgentSuspend.ts`; vitest 83 files / 1138 tests pass excluding WIP tests (`tests/unit/*[Ss]uspend*`, `claudeModels.test.ts`, `notifications/cowbellSound.test.ts`). Every step must match this baseline. Because the WIP breaks `npm run check`, verify TS with: `npx tsc --noEmit 2>&1 | grep -v appAgentSuspend.ts` (must print nothing) and the vitest exclude command; run Rust verify as `cargo fmt --check && cargo clippy --workspace -- -D warnings && cargo test --workspace` from `gui/src-tauri`'s workspace root (`gui/`).

## Classification

`cd gui/src-tauri/src && grep -nE 'cfg!?\((target_os|windows|unix|not\(|any\()|cfg_attr\(not\(windows' *.rs` = 124 lines, 17 files. Classes: a = already edge, b = leak that moves, c = stays inline, t = test gate, u = uncompiled WIP.

| file | a | b | c | t | u |
|---|---|---|---|---|---|
| engine.rs (28) | - | 19 | - | 9 | - |
| record.rs (20) | 1 | 2 (:914,923) | 14 | 3 | - |
| statusline.rs (12) | - | 6 | - | 6 | - |
| mirror_tools.rs (13) | 5 | 8 | - | - | - |
| macos.rs (10) | 10 | - | - | - | - |
| flutter.rs (9) | - | 1 | 7 | 1 | - |
| lib.rs (9) | 3 | 4 | 2 | - | - |
| commands.rs (5) | - | 2 | - | 3 | - |
| settings/socket/conn | - | 3/2/2 | - | - | - |
| android.rs (2) | - | - | 2 | - | - |
| android_db.rs:945, device_explorer.rs:925 | - | 1+1 (delete) | - | - | - |
| memory.rs (2) | 2 | - | - | - | - |
| files.rs (2) | - | - | - | 2 | - |
| agent_suspend.rs (3) | - | - | - | - | 3 |
| **124** | 21 | 51 | 25 | 24 | 3 |

c sites (stay inline, documentation only): `cfg!()` policy constants (flutter.rs:132,147,149,207,220; android.rs:61,169); `flutter_run_alive` needs stateful `run_capture`/`ADB_TIMEOUT` (flutter.rs:674,693); lib.rs:65 macOS-only window-state plugin order; lib.rs:207 native menu wiring; the whole recorder pipeline in record.rs (moving it needs `RecorderHandle`, `try_insert`, `remove`, `EXITING`, `recordings_dir` widened, breaking "state stays in core"); `try_insert`/`remove` gates (record.rs:433,447); TS `IS_MAC` single-use branches (routing.ts:113,179; main.ts:58,104; appSourceControl.ts:224) which import `IS_MAC` from the documented edge `shortcuts.ts`.

Non-edge count (all `*.rs` except `*_win32.rs`, `*_macos.rs`, `agent_suspend.rs`): 121 today, 73 at the end.

## Contracts

```rust
// lib.rs, after `pub mod notify;`. Two plain declarations (not one cfg_attr(path)).
#[cfg(not(windows))]
#[path = "platform_macos.rs"]
pub mod platform;
#[cfg(windows)]
#[path = "platform_win32.rs"]
pub mod platform;

// step 3, tap (statusline.rs:12-20,101-106,171-178)
pub const TAP_SCRIPT: &[u8];
pub const TAP_SCRIPT_NAME: &str;               // "herdr-usage.ps1" / "herdr-usage.sh"
pub fn tap_command(forward_slash_path: &str) -> String;
// step 4, paths: platform fn returns only the OS lookup; core keeps the shared fallback
pub fn config_base() -> Option<String>;        // socket.rs:45-56 arms verbatim
pub fn app_data_base() -> Option<PathBuf>;     // settings.rs:118-127 `let base =` arms verbatim
pub fn log_dir() -> Option<PathBuf>;           // lib.rs:344-355 `let dir =` arms verbatim
// step 4, trust-boundary gates (commands.rs:693-711, record.rs:910-928). Never merge the two.
pub fn local_path_shape_ok(p: &Path) -> bool;
pub fn has_disk_prefix(path: &Path) -> bool;
// step 4, IPC (conn.rs:91-106) and plugin (lib.rs:267-282)
pub fn local_socket_name(path: &Path) -> std::io::Result<interprocess::local_socket::Name<'static>>;
pub fn prevent_default_plugin(flags: tauri_plugin_prevent_default::Flags) -> tauri::plugin::TauriPlugin<tauri::Wry>;
// step 5, processes (engine.rs, flutter.rs:73-89)
pub const HERDR_EXE_NAME: &str;
pub const BIN_BASE_ENV: &str;
pub const HERDR_EXTRA_DIRS: &[&str];           // Windows &[]; macOS the Homebrew pair
pub fn herdr_bin_dir(base: &Path) -> PathBuf;
pub fn apply_no_window(cmd: &mut tokio::process::Command);
pub const SERVER_SPAWN_FLAGS: u32;
pub const SERVER_SPAWN_FALLBACK_FLAGS: u32;
pub fn detach_server(cmd: &mut std::process::Command, flags: u32);
pub fn herdr_install_command() -> tokio::process::Command;
pub fn gemini_version_command() -> tokio::process::Command;
pub async fn kill_process_tree(pid: Option<u32>);
// Windows only, outside SIG: `pub mod creation_flags` (engine.rs:26-34; test engine.rs:1153).
```

Core wrappers (keep callers at `window_chrome.rs:62`, `theme_import.rs:124` untouched):
- socket.rs: `pub use crate::platform::config_base;`.
- settings.rs: `pub fn app_data_base() -> PathBuf { crate::platform::app_data_base().unwrap_or_else(std::env::temp_dir) }`.
- lib.rs: `fn log_dir() -> std::path::PathBuf { crate::platform::log_dir().unwrap_or_else(|| std::env::temp_dir().join("herdr-gui").join("logs")) }`.

Platform-file rules: no state; no calls into stateful/I/O core helpers (only `crate::engine::powershell_exe_path()` and `crate::engine::herdr_install_args()`); both files declare each `pub fn/const/static` once with byte-identical signature text (same parameter names, same type spelling); a macOS body silences an unused parameter with `let _ = param;`, never `_param` (that changes the signature text and fails SIG).

Feature edges: mirror_tools.rs gets `#[cfg(windows)] pub use crate::mirror_tools_win32::run;`; mirror_tools_win32.rs gets `pub fn resize(window: &tauri::WebviewWindow, state: &MirrorToolsState, entry: ToolsEntry, expanded: bool) -> Result<DockSide, ApiError>`. `RecordingState`, `RecorderHandle`, `EXITING`, `MirrorToolsState` stay in core.

TS: `isLinkModifier(event: { ctrlKey: boolean; metaKey: boolean }): boolean` moves to `shortcuts.ts`; `IS_MAC` stays defined there.

## Edge cases

- commands.rs:699-701: `b[2..]` runs only after `b.len() > 3` (`||` short-circuit). Keep `if !(..) || .. { return false; } true` verbatim; no De Morgan rewrite.
- record.rs:917-921 accepts `VerbatimDisk`; commands.rs:700 rejects `\\?\`. Different predicates; never merge.
- settings.rs:126 and lib.rs:351 have Linux arms; keep them in platform_macos.rs under an inner `#[cfg(not(target_os = "macos"))]` (the lib.rs:351 Linux arm reads `LOCALAPPDATA`; keep as is).
- android.rs:17, android_db.rs:21, flutter.rs:18, git.rs:5 import `crate::engine::apply_no_window`: keep `pub(crate) use crate::platform::apply_no_window;` in engine.rs.
- engine.rs:101 `#[allow(unused_mut)]`: delete once the `HERDR_EXTRA_DIRS` loop is unconditional.
- engine.rs:84-88 skips empty `HERDR_BIN` (test engine.rs:1054-1061).
- statusline.rs:716-766 Windows tests assert the exact powershell string (cover `tap_command`).
- mirror_tools.rs:663-671: keep order `w.destroy()` -> `record::stop_for_device(..).await` -> `state.release(..)`.
- `creation_flags` assigns, not ORs (record.rs:623-628): never add `apply_no_window` to the recorder.
- `include_bytes!` is relative to the source file; platform files sit in `src/`, so `../resources/statusline/...` stays valid.
- In platform_macos.rs mirror the `#[cfg] return a; #[cfg] return b;` pattern of engine.rs:54-57 (avoids clippy `let_and_return`). Keep gate in `if .. { return false; } true` form (avoids `nonminimal_bool`).

## Rejected alternatives

`trait Platform` injected into core: compile-time selection; a trait adds generics/`dyn` through every caller and still needs a cfg to pick the impl. One `platform.rs` with paired `#[cfg]` items: type coverage on Windows is identical (rustc strips cfg-false items before type checking, either design); single file wins on review locality, two files win on repo convention (gui/CLAUDE.md names `*_win32.rs`/`*_macos.rs`). Two-file kept. It is wrong if the step 3 fmt test prints `0` (rustfmt would not follow the `#[path]` mount); then add `rustfmt --check --edition 2021 src-tauri/src/platform_macos.rs` to CHECK or switch to one file.

## Red lines (flag, do not change)

Server spawn flags `DETACHED|NEW_PROCESS_GROUP|BREAKAWAY` with retry without BREAKAWAY on `PermissionDenied` (engine.rs:371-396), Unix `process_group(0)`. `CREATE_NO_WINDOW` via `apply_no_window`; `taskkill /T` awaited on `run_capture` timeout (flutter.rs:111-112). Socket name: namespaced pipe on Windows, file path on Unix (conn.rs:95-105). Mirror tracker loop and teardown order. lib.rs:65 plugin order. Recorder is not touched.

## macOS verification

Steps 3, 4, 5 move real `not(windows)` text into platform_macos.rs: unverified on macOS, CI must run. Step 2 and 6 low risk. Local guards: SIG (signature parity) and `cargo fmt --check` (parses the macOS file). `cargo check --target aarch64-apple-darwin` needs `rustup target add` (user approval) and likely fails in C build scripts without an Apple SDK.

## Steps

Shorthands (run from `gui/`; with `$HERDR_ENV=1`, run slow checks in a Herdr pane):
- `RES <files>` = `(cd src-tauri/src && grep -cE 'cfg!?\((target_os|windows|unix|not\(|any\()|cfg_attr\(not\(windows' <files>)`.
- `NONEDGE` = `(cd src-tauri/src && cat $(ls *.rs | grep -vE '_(win32|macos)\.rs$|^agent_suspend\.rs$') | grep -cE 'cfg!?\((target_os|windows|unix|not\(|any\()|cfg_attr\(not\(windows')`.
- `RUST` = `cargo fmt && cargo clippy --workspace -- -D warnings && cargo test --workspace`.
- `TS` = `npx tsc --noEmit 2>&1 | grep -v appAgentSuspend.ts; npx vitest run --exclude 'tests/unit/*[Ss]uspend*' --exclude tests/unit/claudeModels.test.ts --exclude tests/unit/notifications/cowbellSound.test.ts` (tsc grep prints nothing; vitest >= 1138 passing).
- `SIG` = `(cd src-tauri/src && sig() { awk '/^pub (async )?(fn|const|static) /{s="";on=1} on{s=s" "$0; if($0~/[{=;]/){sub(/[{=;].*/,"",s); gsub(/[ \t\r]+/," ",s); print s; on=0}}' "$1" | sort; }; diff <(sig platform_win32.rs) <(sig platform_macos.rs) && echo CONTRACT-OK)`.
- CHANGELOG entry per slice: insert the slice's entry (2 lines + blank) after line 4 of `llm_wiki/CHANGELOG.md`, newest on top.
- Stage only the listed paths with `git add <paths>` (never `-A`); do NOT commit; the main session lists files and proposes the message.

**step 0** (mechanical): baseline already measured (see Header). Skip re-run unless HEAD changed.

**step 1** (mechanical): move `isLinkModifier` from links.ts to the TS edge.
- files: `src/links.ts`, `src/shortcuts.ts`, `src/appTerminalMouse.ts`, `tests/unit/links.test.ts`, `llm_wiki/areas/macos-port.md`, `llm_wiki/shortcut-markers.md`, `llm_wiki/CHANGELOG.md`
- edit:
  1. links.ts: delete `import { IS_MAC } from "./shortcuts";`.
  2. links.ts: delete the doc comment `/** The link click modifier: Cmd on macOS (Ctrl+click is a right click there), Ctrl elsewhere. */`, the 3-line `export function isLinkModifier(...) { return IS_MAC ? event.metaKey : event.ctrlKey; }` and the blank line after.
  3. shortcuts.ts: append at end of file one blank line then the same doc comment and function (end-of-file append shifts no cited line).
  4. appTerminalMouse.ts: delete line `  isLinkModifier,` from the `./links` import block; after `import type { TerminalRenderer } from "./render/renderer";` insert `import { isLinkModifier } from "./shortcuts";`. (grep for any other importer of `isLinkModifier` from `./links` and fix it.)
  5. links.test.ts: add `import { isLinkModifier } from "../../src/shortcuts";` after the existing imports; append `describe("isLinkModifier", () => { // jsdom UA has no "Macintosh": Ctrl branch. it("is Ctrl, not Cmd, off macOS", () => { expect(isLinkModifier({ ctrlKey: true, metaKey: false })).toBe(true); expect(isLinkModifier({ ctrlKey: false, metaKey: true })).toBe(false); }); });` (formatted over multiple lines).
  6. macos-port.md: "`isLinkModifier` in `src/links.ts`" -> "`isLinkModifier` in `src/shortcuts.ts`".
  7. shortcut-markers.md:17: re-derive the `src/links.ts:NN` ref for the `// shortcut:` marker with `grep -n 'shortcut:' src/links.ts` and update it.
  8. CHANGELOG: `## 2026-11-24 - platform edge 1/5: link modifier` / `- \`isLinkModifier\` moved from \`src/links.ts\` to \`src/shortcuts.ts\`, the TS platform edge. \`links.ts\` no longer imports \`IS_MAC\`. Pages: \`areas/macos-port.md\`, \`shortcut-markers.md\`.`
- verify: `TS`; `grep -cE 'IS_MAC|isLinkModifier' src/links.ts` => 0; `grep -c 'export function isLinkModifier' src/shortcuts.ts` => 1.

**step 2** (mechanical): remove the Windows gate on `main_browser_args` and its two callers.
- files: `src-tauri/src/mirror_tools.rs`, `android_db.rs`, `device_explorer.rs`, `llm_wiki/CHANGELOG.md`
- edit: delete the `#[cfg(windows)]` line directly above `pub(crate) fn main_browser_args(` (mirror_tools.rs); delete the `#[cfg(windows)]` line directly above `let builder = match mirror_tools::main_browser_args(&app) {` in android_db.rs and device_explorer.rs; CHANGELOG: `## 2026-11-24 - platform edge 2/5: browser args` / `- \`main_browser_args\` and its callers in \`android_db.rs\` and \`device_explorer.rs\` have no \`#[cfg(windows)]\` now. Tauri 2.11.6 accepts \`additional_browser_args\` on every OS and applies it only on Windows.`
- verify: `RUST`; `RES mirror_tools.rs android_db.rs device_explorer.rs` => 12 / 0 / 0; `NONEDGE` => 118 (after step 1 is irrelevant to Rust counts).

**step 3** (judgment): create the platform pair, mount it, move the statusline tap, add the contract bullet.
- files: new `platform_win32.rs`, `platform_macos.rs`; `lib.rs`, `statusline.rs`; `gui/CLAUDE.md`; `llm_wiki/conventions.md`, `code_map.md`, `architecture.md`, `areas/usage-statusline.md`, `areas/macos-port.md`, `CHANGELOG.md`
- edit:
  1. Each new file: a module doc line naming the OS and "same `pub` signatures as the other file", plus the TAP_SCRIPT doc comment (statusline.rs:12-16). Win32: `.ps1` `TAP_SCRIPT`, `TAP_SCRIPT_NAME = "herdr-usage.ps1"`, `tap_command` = the powershell `format!` of statusline.rs:173-175. macOS: `.sh` variants and `format!("sh \"{forward_slash_path}\"")`.
  2. lib.rs: the mount block from Contracts after `pub mod notify;`.
  3. statusline.rs: delete the cfg'd `TAP_SCRIPT` consts; use `crate::platform::TAP_SCRIPT` where used; `tap_script_path` -> `statusline_dir().join(crate::platform::TAP_SCRIPT_NAME)`; in `statusline_command_value` the two cfg'd `let command` -> `let command = crate::platform::tap_command(&forward_slash_path);`. `SH_SCRIPT` stays.
  4. gui/CLAUDE.md: after the line ending "...and the `.sh` and `.ps1` tap scripts." insert `- Rust platform facts live in \`crate::platform\`. \`platform_win32.rs\` and \`platform_macos.rs\` declare the same \`pub\` items with the same signatures.`
  5. Wiki: conventions.md platform line -> `- Platform code: add the item to \`platform_win32.rs\` and \`platform_macos.rs\` with one signature (\`crate::platform\`, mounted in \`src-tauri/src/lib.rs\`).`; code_map.md add row `| \`src-tauri/src/platform_win32.rs\`, \`platform_macos.rs\` | per-OS facts, one signature set | [[macos-port]] |` after the engine.rs row; usage-statusline.md "(`statusline.rs`)" ref for TAP_SCRIPT -> "(`TAP_SCRIPT` in `platform_win32.rs` and `platform_macos.rs`)"; macos-port.md add `- Rust platform facts live in \`platform_macos.rs\` (\`crate::platform\`). \`record.rs\` and \`mirror_tools.rs\` still have Windows-only parts.`; re-derive architecture.md `lib.rs:` line refs with `grep -n`.
  6. CHANGELOG: `## 2026-11-24 - platform edge 3/5: platform module` / `- New \`crate::platform\` (\`platform_win32.rs\`, \`platform_macos.rs\`, mounted in \`lib.rs\`). Both files declare the same \`pub\` signatures. The tap script, its file name and \`tap_command\` live there. Pages: \`conventions.md\`, \`code_map.md\`, \`areas/usage-statusline.md\`, \`areas/macos-port.md\`.`
- verify: `RUST`; `SIG` => CONTRACT-OK; `cargo fmt --check -- -v 2>&1 | grep -c platform_macos` => 1 (if 0, apply the rejected-alternatives fallback and report); `RES statusline.rs lib.rs` => 6 / 11; `NONEDGE` => 114.

**step 4** (judgment): move paths, plugin, socket name, both path gates verbatim.
- files: `platform_win32.rs`, `platform_macos.rs`, `socket.rs`, `settings.rs`, `conn.rs`, `commands.rs`, `lib.rs`, `record.rs`; `llm_wiki/settings.md`, `protocol.md`, `conventions.md`, `areas/macos-port.md`, `CHANGELOG.md`
- edit:
  1. Into the pair verbatim with doc/inline comments: `config_base`, `app_data_base`, `log_dir`, `prevent_default_plugin`, `local_socket_name`, `local_path_shape_ok`, `has_disk_prefix` (Contracts shapes).
  2. Core: socket.rs `config_base` -> `pub use crate::platform::config_base;`; settings.rs and lib.rs -> the wrappers from Contracts; lib.rs `build_prevent_default_plugin` -> keep `flags` lines and the Finding #15 comment, call `crate::platform::prevent_default_plugin(flags)`; conn.rs delete `local_socket_name`, caller -> `crate::platform::local_socket_name(socket_path)?`; commands.rs gate body -> `if !crate::platform::local_path_shape_ok(p) { return false; }` (rest of fn unchanged); record.rs delete `has_disk_prefix`, callers and its test use `crate::platform::has_disk_prefix`.
  3. Wiki: settings.md app data base now in `crate::platform::app_data_base` with temp-dir fallback in `settings.rs::app_data_base`; re-derive `settings.rs:`/`conn.rs:` refs in settings.md, conventions.md, protocol.md with `grep -n`; macos-port.md: the Rust gate `is_safe_local_file` calls `local_path_shape_ok`; on unix it requires an absolute path (`platform_macos.rs`).
  4. CHANGELOG: `## 2026-11-24 - platform edge 4/5: paths and gates` / `- \`config_base\`, \`app_data_base\`, \`log_dir\`, the prevent-default plugin, the local socket name and both path gates live in \`crate::platform\`. \`settings.rs\` and \`lib.rs\` keep the temp-dir fallback. Pages: \`settings.md\`, \`protocol.md\`, \`areas/macos-port.md\`.`
- verify: `RUST`; `SIG`; `cargo test -p herdr-gui --lib -- local_file_gate recording_path_needs_a_disk_prefix`; `RES socket.rs settings.rs conn.rs commands.rs lib.rs record.rs` => 0 0 0 3 7 18; `NONEDGE` => 99; `(cd src-tauri/src && grep -c apply_no_window record.rs record_win32.rs)` => `record.rs:1`, `record_win32.rs:0`.

**step 5** (judgment): move the process facts.
- files: `platform_win32.rs`, `platform_macos.rs`, `engine.rs`, `flutter.rs`; `llm_wiki/protocol.md`, `areas/flutter-android.md`, `doc-mismatches.md`, `shortcut-markers.md`, `CHANGELOG.md`
- edit:
  1. Into the pair verbatim with doc comments: `creation_flags` (win32 only, `pub mod`), `HERDR_EXE_NAME`, `BIN_BASE_ENV`, `HERDR_EXTRA_DIRS` (macOS keeps the Finder comment), `herdr_bin_dir`, `apply_no_window`, spawn flag consts, `detach_server`, `herdr_install_command`, `gemini_version_command`, `kill_process_tree`.
  2. engine.rs: delete the cfg'd `creation_flags` mod; `visible_bin_dir_from` -> `crate::platform::herdr_bin_dir(&base)`; `use crate::platform::{BIN_BASE_ENV, HERDR_EXE_NAME};`; delete `#[allow(unused_mut)]` and make the extra-dirs loop `for dir in crate::platform::HERDR_EXTRA_DIRS`; `apply_no_window` -> `pub(crate) use crate::platform::apply_no_window;`; `run_install` -> `crate::platform::herdr_install_command()`; spawn flags -> the consts; `spawn_server` cfg blocks -> `crate::platform::detach_server(&mut cmd, flags);`; delete the cfg'd `gemini_version_command` and `kill_process_tree`; callers/tests use `crate::platform::`.
  3. flutter.rs: delete the cfg'd `kill_process_tree`; caller -> `crate::platform::kill_process_tree(pid).await`.
  4. Wiki: re-derive `engine.rs:` refs (protocol.md) and `flutter.rs:` refs (flutter-android.md, doc-mismatches.md, shortcut-markers.md) with `grep -n`.
  5. CHANGELOG: `## 2026-11-24 - platform edge 5/5: process facts` / `- Spawn flags, \`apply_no_window\`, \`detach_server\`, the herdr exe name and folders, the install and Gemini commands and \`kill_process_tree\` live in \`crate::platform\`. \`engine.rs\` re-exports \`apply_no_window\`. Pages: \`protocol.md\`, \`areas/flutter-android.md\`.`
- verify: `RUST`; `SIG`; `cargo test -p herdr-gui --lib -- breakaway candidate empty_herdr_bin gemini`; `RES engine.rs flutter.rs` => 9 / 8; `NONEDGE` => 79.

**step 6** (judgment): move the Windows mirror tracker into mirror_tools_win32.rs. (Slice 6 of 6; CHANGELOG label `6/6`; renumber labels 1/6..6/6 in CHANGELOG entries accordingly.)
- files: `mirror_tools.rs`, `mirror_tools_win32.rs`, `llm_wiki/areas/flutter-android.md`, `llm_wiki/CHANGELOG.md`
- edit: move `build_window`, `Tick`, `apply`, `find_scrcpy_window`, `run` (without their `#[cfg(windows)]`) and the Windows arm body of `mirror_tools_resize` as `pub fn resize` (Contracts) into mirror_tools_win32.rs; `mirror_tools_win32::x(` -> `x(`; add imports from `crate::mirror_tools`, `crate::record::StopCause`, `crate::commands::ApiError`, `crate::flutter::api_error`. mirror_tools.rs: delete both `#[cfg(windows)] use` pairs; add `#[cfg(windows)] pub use crate::mirror_tools_win32::run;` beside the macOS `pub use`; Windows arm -> `#[cfg(windows)] { crate::mirror_tools_win32::resize(&window, &state, entry, expanded) }` with the full path and no import. Wiki: flutter-android.md re-derive the `mirror_tools_resize` ref and add "The Windows tracker (`run`, `resize`) is in `mirror_tools_win32.rs`."; CHANGELOG: `## 2026-11-24 - platform edge 6/6: mirror tracker` / `- The Windows mirror tracker (\`run\`, \`resize\`, \`apply\`, \`build_window\`, \`find_scrcpy_window\`) moved to \`mirror_tools_win32.rs\`. \`mirror_tools.rs\` re-exports \`run\`. Page: \`areas/flutter-android.md\`.` Keep teardown order. If anything outside the listed items needs widening to `pub(crate)`, stop and report.
- verify: `RUST`; `RES mirror_tools.rs` => 6; `NONEDGE` => 73. Live strip check needs a device.

## Overall verify

`RUST`; `TS`; `SIG` => CONTRACT-OK; fmt check `cargo fmt --check -- -v 2>&1 | grep -c platform_macos` => 1; per-file counts: android 2, commands 3, conn 0, socket 0, settings 0, android_db 0, device_explorer 0, engine 9, files 2, flutter 8, lib 7, mirror_tools 6, record 18, statusline 6, window_chrome 0, theme_import 0, git 0; `NONEDGE` => 73; `record.rs:1` / `record_win32.rs:0` for `apply_no_window`. Then a fork PR must pass `gui.yml` on `macos-latest` and `windows-latest` (push needs user OK).

Live, Windows (`npx tauri dev`): herdr starts on its own; Stop/Restart server works; quitting leaves the server alive; no console flash on git/adb probes; usage wizard writes the same `statusLine` command; with a device: Ctrl+click file link, mirror strip docks/follows/expands/closes, record start/stop and Reveal. No device => mirror/record unverified.

Revert note: 4 and 5 depend on 3 (append to the pair, use the mount): revert 5, then 4, then 3. 4 and 5 do not depend on each other. 1, 2, 6 revert alone. Steps 1 and 4 both edit `areas/macos-port.md`; a revert of one may need a hand merge of that file.
