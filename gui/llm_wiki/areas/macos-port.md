# macOS port

## Known state (2026-11-01)
- Windows is the primary platform. The macOS port runs on branch `feat/gui-phase1`.
- Wired on macOS: native menu, Dock badge and usage wizard (`src-tauri/src/macos.rs`, `src/macShell.ts`, `src/nativeMenu.ts`, `src/wizard/usageSetup.ts`; `pub mod macos` in `lib.rs`), the shortcut map, `tauri.macos.conf.json`, `app_data_base`.
- File paths in the terminal open on Cmd+click (`isLinkModifier` in `src/shortcuts.ts`). The Rust gate `is_safe_local_file` (`commands.rs`) calls `local_path_shape_ok`; on unix it requires an absolute path (`platform_macos.rs`).
- The mirror tools strip works on macOS: `src-tauri/src/mirror_tools_macos.rs` finds the scrcpy window by pid with `CGWindowListCopyWindowInfo` and needs no permission. Live check pending (needs a device). Record is still Windows only.
- Build and install: `npm run install:mac` (`scripts/install-mac.sh`). The script does not stop a running Cowbell reliably; quit it first (single instance).
- `git stash@{0}` and `stash@{1}` hold old copies of this work. They can be dropped after you check them.

## Config
- `src-tauri/tauri.macos.conf.json:12,15-16` - native decorations, Overlay title bar, hidden title.
- Build command: `npx tauri build --bundles app`. Output: `gui/target/release/bundle/macos/Cowbell.app`. See [[build-test]].

## Window close
- The red button and `window_close` call `hide_main` (`src-tauri/src/macos.rs`). It hides the app. While another webview window is visible, it hides only `main`.
- In full screen, the window leaves full screen first and hides 1 s later. A `show_main` call in that second cancels the hide (`PENDING_HIDE`).
- A Dock click (`RunEvent::Reopen`) or a second start calls `show_main` (`src-tauri/src/window_chrome.rs`). On macOS it shows the app first.
- A native menu action while `main` is hidden or minimized only shows the window (`src-tauri/src/lib.rs`).
- Cmd+Q quits. It sends no `CloseRequested`. Record does not exist on macOS, so there is no file to finalize.
- `backgroundThrottling: disabled` keeps the page and the agent alerts running. It needs macOS 14.
- A hidden page counts as unfocused (`visibilitychange`, `src/appFocusReporting.ts`). When it shows again with the focus, the page sends its own `focus` event.
- Tool windows stay open when `main` hides.

## Edges
- Unit tests always run the Windows shortcut table (`src/shortcuts.ts:493-494`).
- Several Rust modules have Windows-only parts (`src-tauri/src/lib.rs:19-24`). Check `#[cfg]` gates before you add a macOS path.
- Rust platform facts live in `platform_macos.rs` (`crate::platform`). `record.rs` and `mirror_tools.rs` still have Windows-only parts.
- `process_tree_private_bytes` returns `None` on macOS (`platform_macos.rs`). The suspend confirm says "Frees its memory.", and the Sessions centre skips the MB read (`IS_MAC`, `src/appSessions.ts`).
- Plan: `docs/phase1_7-plan.md` (old; see [[doc-mismatches]]).
