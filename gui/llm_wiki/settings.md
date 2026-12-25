# Settings persistence

## Facts
- File: `<app data>/herdr-gui/settings.json` (`src-tauri/src/settings.rs:137,141`). The folder name `herdr-gui` is fixed on purpose.
- App data base: `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `~/.local/share` elsewhere (`crate::platform::app_data_base` in `platform_win32.rs` and `platform_macos.rs`). `settings.rs::app_data_base` adds the temp-dir fallback (`src-tauri/src/settings.rs:132-134`).
- Rust struct `Settings` (line 26). Each field has a `serde` default, so an old file still loads.
- `load_settings_from` (line 147) and `save_settings_to` (line 204). Commands `settings_get` (217) and `settings_set` (226).
- A corrupt file gives defaults and `corrupted: true` (`src-tauri/src/settings.rs:153-159`). The frontend then shows a notice.
- Frontend mirror: `Settings` and `DEFAULT_SETTINGS` in `src/settings.ts` (lines 10, 43). `loadSettings` (62), `saveSettings` (66).
- Call `persistSettings()` to save from the UI (`src/appState.ts:84`).
- Secondary windows read the theme with `applySavedTheme` (`src/themes/savedTheme.ts:8`).

## Fields
`theme`, `workspaceFolders`, `workspaceColors`, `sidebarWidth`, `sidebarVisible`, `fontSize`, `agentSort`, `desktopNotifications`, `firstRunComplete`, `agentListPinned`, `flutterDevices`, `flutterFlavors`, `sourceControlOpen`, `suspendedAgents`, `syncTabNameToClaude`, `blockedAlerts` (`src/settings.ts:10-36`).

## Edges
- A new field needs a change in both `settings.rs` and `src/settings.ts`. Keep the names in camelCase on the wire.
- `suspendedAgents` is `HashMap<String, serde_json::Value>` in Rust: one malformed record must not reset the file; the frontend checks each record.
- `syncTabNameToClaude` (Rust `sync_tab_name_to_claude`) is `false` by default. The Settings dialog toggles it (`src/appMenuBar.ts`). See [[agent-suspend]].
- `blockedAlerts` (Rust `blocked_alerts`, `#[serde(default = "default_true")]`) is `true` by default. The Settings dialog toggles it (`src/appMenuBar.ts:236-240`, `src/ui/menus.ts:232`). When it is off, a transition into `blocked` gives no sound, card or toast (`shouldAlert`, `src/notifications/doneDetector.ts:146`). See [[workspace-ui]].
- Imported themes live in `<app data>/herdr-gui/themes/` (`src-tauri/src/theme_import.rs:123`).
- `Cowbell ▸ Settings…` opens `src/ui/settingsModal.ts`. It calls the `MenuBarContext` handlers, so `src/appMenuBar.ts` owns each option. `Open herdr config…` opens herdr's `config.toml`.
