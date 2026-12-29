# Code map (address book)

> A changed file points to a page. Paths are relative to `gui/`.

| Code path | Purpose | Page |
|---|---|---|
| `src-tauri/src/lib.rs`, `main.rs` | app start, command registry | [[architecture]] |
| `src-tauri/src/commands.rs`, `dispatch.rs`, `conn.rs`, `socket.rs`, `mirror.rs`, `surface_encode.rs`, `crates/herdr-wire/` | herdr link, grid mirror | [[protocol]] |
| `src-tauri/src/engine.rs` | find, install, start herdr | [[protocol]] |
| `src-tauri/src/platform_win32.rs`, `platform_macos.rs` | per-OS facts, one signature set | [[macos-port]] |
| `src/keyboard/`, `src/shortcuts.ts`, `src/input/keymap.ts`, `src/appMenuBar.ts` | key routing, shortcuts | [[keyboard]] |
| `src/colors.ts`, `src/render/`, `src/themes/`, `src/appLookups.ts`, `src-tauri/src/theme_import.rs` | canvas, colors, themes | [[render-themes]] |
| `src/ui/sidebar.ts`, `tabs.ts`, `menus.ts`, `titlebar.ts`, `src/appSidebarPanel.ts`, `src/appTabStrip.ts`, `src/workspace/`, `src/notifications/`, `src-tauri/src/window_chrome.rs`, `notify.rs` | chrome, workspaces | [[workspace-ui]] |
| `src/files/`, `src/ui/file*.ts`, `quickOpen.ts`, `viewerFind.ts`, `src/appFiles.ts`, `src-tauri/src/files.rs` | file tree, viewer | [[files]] |
| `src/kanban/`, `src/ui/kanbanView.ts`, `src/appKanban.ts`, `src/kanbanPlan.ts`, `src-tauri/src/kanban.rs` | kanban board | [[kanban]] |
| `src/chat/`, `src/ui/chatView.ts`, `src/ui/zoomImage.ts`, `src/appChat.ts`, `src-tauri/src/transcript.rs`, `src/ui/slashMenu.ts`, `src-tauri/src/slash_menu.rs` | Chat view | [[chat]] |
| `src/git/`, `src/ui/sourceControl.ts`, `diffView.ts`, `src/appSourceControl.ts`, `src-tauri/src/git.rs` | Source Control | [[source-control]] |
| `src/flutter/`, `src/appFlutterRun.ts`, `src/ui/runToolbar.ts`, `flavorPicker.ts`, `src/mirrorTools.ts`, `src/android/`, `src-tauri/src/flutter.rs`, `android.rs`, `mirror_tools*.rs` (incl. `mirror_tools_macos.rs`), `record*.rs` | run toolbar, scrcpy | [[flutter-android]] |
| `src/dbInspector.ts`, `db-inspector.html`, `src-tauri/src/android_db.rs` | SQLite inspector | [[sqlite-inspector]] |
| `src/deviceExplorer.ts`, `device-explorer.html`, `src/android/deviceFiles.ts`, `src-tauri/src/device_explorer.rs`, `src-tauri/capabilities/device-explorer.json` | device explorer | [[device-explorer]] |
| `src/usage.ts`, `src/appUsageWarning.ts`, `src/ui/statusbar.ts`, `src/appStatusBar.ts`, `src-tauri/src/usage.rs`, `statusline.rs`, `src-tauri/resources/statusline/`, `src/usageHistory.ts`, `src/ui/usagePopover.ts`, `src-tauri/src/usage_history.rs` | usage bar | [[usage-statusline]] |
| `src/agentSuspend.ts`, `src/appAgentSuspend.ts`, `src/appSessions.ts`, `src/ui/sessionsPopover.ts`, `src-tauri/src/agent_suspend.rs` | suspend, resume, Sessions centre, tab rename sync | [[agent-suspend]] |
| `src/settings.ts`, `src/appState.ts`, `src/ui/settingsModal.ts`, `src-tauri/src/settings.rs` | settings | [[settings]] |
| `src/snapshotBus.ts` | snapshot fan-out | [[workspace-ui]] |
| `package.json`, `vite.config.ts`, `vitest.config.ts`, `src-tauri/tauri*.conf.json`, `scripts/` | build, test | [[build-test]] |
| `src-tauri/src/macos.rs`, `src/macShell.ts`, `src/nativeMenu.ts`, `src/wizard/usageSetup.ts` | macOS port (untracked) | [[macos-port]] |
| `src/wizard/` | first-run wizard | TBD |
| `src/mouse/`, `src/paneChrome/`, `src/copyMode.ts`, `src/scroll.ts` | mouse, selection, copy mode | TBD |
| `src/links.ts`, `src/appTerminalMouse.ts` (Ctrl+click and Ctrl+hover), `open_external_url` and `open_local_path` in `src-tauri/src/commands.rs` | terminal links: URL via herdr, `C:\...` (Windows) or `/...` (macOS) file path via client match; `.html`/`.htm` ask first (`ui/consentDialog.ts`) | TBD |
| `src-tauri/src/clipboard.rs`, `memory.rs`, `folder_picker.rs` | small helpers | TBD |
| `docs/`, `PRODUCT.md` | specs (can be old) | [[doc-mismatches]] |
