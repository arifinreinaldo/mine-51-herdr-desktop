# Settings persistence

## Facts
- File: `<app data>/herdr-gui/settings.json` (`src-tauri/src/settings.rs:128,131`). The folder name `herdr-gui` is fixed on purpose.
- App data base: `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `~/.local/share` elsewhere (`crate::platform::app_data_base` in `platform_win32.rs` and `platform_macos.rs`). `settings.rs::app_data_base` adds the temp-dir fallback (`src-tauri/src/settings.rs:123-125`).
- Rust struct `Settings` (line 26). Each field has a `serde` default, so an old file still loads.
- `load_settings_from` (line 138) and `save_settings_to` (line 195). Commands `settings_get` (208) and `settings_set` (217).
- A corrupt file gives defaults and `corrupted: true` (`src-tauri/src/settings.rs:114-118`). The frontend then shows a notice.
- Frontend mirror: `Settings` and `DEFAULT_SETTINGS` in `src/settings.ts` (lines 10, 39). `loadSettings` (56), `saveSettings` (60).
- Call `persistSettings()` to save from the UI (`src/appState.ts:85`).
- Secondary windows read the theme with `applySavedTheme` (`src/themes/savedTheme.ts:8`).

## Fields
`theme`, `workspaceFolders`, `workspaceColors`, `sidebarWidth`, `sidebarVisible`, `fontSize`, `agentSort`, `desktopNotifications`, `firstRunComplete`, `agentListPinned`, `flutterDevices`, `flutterFlavors`, `sourceControlOpen`, `suspendedAgents` (`src/settings.ts:10-32`).

## Edges
- A new field needs a change in both `settings.rs` and `src/settings.ts`. Keep the names in camelCase on the wire.
- `suspendedAgents` is `HashMap<String, serde_json::Value>` in Rust: one malformed record must not reset the file; the frontend checks each record.
- Imported themes live in `<app data>/herdr-gui/themes/` (`src-tauri/src/theme_import.rs:123`).
