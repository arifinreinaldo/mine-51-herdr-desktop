# Settings persistence

## Facts
- File: `<app data>/herdr-gui/settings.json` (`src-tauri/src/settings.rs:133,136`). The folder name `herdr-gui` is fixed on purpose.
- App data base: `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `~/.local/share` elsewhere (`crate::platform::app_data_base` in `platform_win32.rs` and `platform_macos.rs`). `settings.rs::app_data_base` adds the temp-dir fallback (`src-tauri/src/settings.rs:128-130`).
- Rust struct `Settings` (line 26). Each field has a `serde` default, so an old file still loads.
- `load_settings_from` (line 143) and `save_settings_to` (line 200). Commands `settings_get` (213) and `settings_set` (222).
- A corrupt file gives defaults and `corrupted: true` (`src-tauri/src/settings.rs:119-123`). The frontend then shows a notice.
- Frontend mirror: `Settings` and `DEFAULT_SETTINGS` in `src/settings.ts` (lines 10, 41). `loadSettings` (59), `saveSettings` (63).
- Call `persistSettings()` to save from the UI (`src/appState.ts:85`).
- Secondary windows read the theme with `applySavedTheme` (`src/themes/savedTheme.ts:8`).

## Fields
`theme`, `workspaceFolders`, `workspaceColors`, `sidebarWidth`, `sidebarVisible`, `fontSize`, `agentSort`, `desktopNotifications`, `firstRunComplete`, `agentListPinned`, `flutterDevices`, `flutterFlavors`, `sourceControlOpen`, `suspendedAgents`, `syncTabNameToClaude` (`src/settings.ts:10-34`).

## Edges
- A new field needs a change in both `settings.rs` and `src/settings.ts`. Keep the names in camelCase on the wire.
- `suspendedAgents` is `HashMap<String, serde_json::Value>` in Rust: one malformed record must not reset the file; the frontend checks each record.
- `syncTabNameToClaude` (Rust `sync_tab_name_to_claude`) is `false` by default. The checked item `View ▸ Sync Tab Name to the Claude App` toggles it (`src/appMenuBar.ts`). See [[agent-suspend]].
- Imported themes live in `<app data>/herdr-gui/themes/` (`src-tauri/src/theme_import.rs:123`).
