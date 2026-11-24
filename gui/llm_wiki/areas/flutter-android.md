# Flutter run toolbar, Android mirror, screenshot, record

## Purpose
In a Flutter or native Android workspace, a toolbar lets the user pick a device and flavor, run, and use scrcpy tools.

## Key files
- `src-tauri/src/flutter.rs` - `flutter_project` (line 473), `android_devices` (275, adb), `flutter_devices` (351), `flutter_flavors` (641), `flutter_run_alive` (652). `parse_flavors` (line 520). `is_valid_device_id` (line 65).
- `src-tauri/src/flutter.rs:397-438` - `match_android_dir` detects a native Android project: `settings.gradle(.kts)` plus `src/main/AndroidManifest.xml` in `app` or in any other module folder (`has_module_manifest`).
- `src/flutter/flutterApi.ts` - all typed wrappers, including mirror, screenshot, record and database calls. `src/flutter/runState.ts` - `onPlay`, `onStop`, `reconcile` (lines 17-29), `isValidFlavor` (line 42).
- `src/appFlutterRun.ts` - `wireFlutterRun` (line 614). `src/ui/runToolbar.ts` - `createRunToolbar` (line 63). The Explorer button (`run-btn--explorer`, "Browse device files") opens [[device-explorer]]. `src/ui/flavorPicker.ts` - flavor menu.
- `src-tauri/src/android.rs` - `android_mirror` (line 125, starts scrcpy), `start_scrcpy` (81, takes an `on_spawn` callback), `install_scrcpy` (144), `android_screenshot` (315), `screenshot_copy` (339), `screenshot_save` (352).
- `src-tauri/src/mirror_tools.rs` - docked tools window; `mirror_tools_resize` (line 488), `InstallEvent` (272), `send_install_status` (282), `follow_scrcpy_log` (431), `install_log_event` (343), `drain_scrcpy_log` (388), `should_show` (370). Win32 calls: `mirror_tools_win32.rs`. The Windows tracker (`run`, `resize`) is in `mirror_tools_win32.rs`. Page: `mirror-tools.html`, `src/mirrorTools.ts` (`mirror-install` listener, line 410).
- `src-tauri/src/mirror_tools_macos.rs` - the macOS strip: `find_scrcpy` (match by owner pid, layer 0), `front_pid`, `classify_foreground`, `work_area_points`, `on_screen_windows` (`CGWindowListCopyWindowInfo`), `run`, `resize`. It works in points, scale 1.0. No Screen Recording or Accessibility permission: the window title is not read.
- `src-tauri/src/record.rs` - scrcpy screen recording (`mirror_record_start`, `mirror_record_stop`). Win32 calls: `record_win32.rs`. `reveal_in_folder` also lives here.
- `src-tauri/capabilities/mirror-tools.json` - window ACL for `mirror-tools-*`.
- APK install: Cowbell does not install an APK. scrcpy installs an APK that the user drops on the scrcpy window.
- A file dropped on the Cowbell window is pasted like any file. `wireDragDropFiles()` (`src/dragDropFiles.ts:47`) takes no argument.
- APK install status: `start_scrcpy` pipes the stdout and stderr of scrcpy. `android_mirror` passes `follow_scrcpy_log` as the `on_spawn` callback (`android.rs:131`).
- `follow_scrcpy_log` starts one `drain_scrcpy_log` task for each stream. `LineSplitter` cuts the bytes into lines (max `MAX_LOG_LINE`, 8192).
- `install_log_event` parses the scrcpy 4.1 lines. `INFO: Installing <path>...` is the start. `INFO: <path> successfully installed` is ok. `ERROR: Failed to install <path>` on stderr is failed.
- `should_show` drops a late end of an earlier file when a later file already started.
- `send_install_status` sends the `mirror-install` event (`InstallEvent`, with a `device` filter). The start pin is `SCRCPY_INSTALL_PIN` (300 s). The end pin is `INSTALL_RESULT_PIN` (4 s). The event is always file 1 of 1.
- The strip page shows "Installing <file>" with a bar, then a green "Installed" or a red "Failed" for 4 s. The parser is `installView` (`src/android/mirrorToolsParams.ts:39`). A busy status also hides after `INSTALL_BUSY_MS` (305 s, `src/mirrorTools.ts:28`). The Cowbell main window shows nothing.

## State
- Chosen device and flavor persist per project in settings: `flutterDevices`, `flutterFlavors` ([[settings]]).
- `ToolsEntry.pin_until` is a deadline. `pin_until` keeps the strip on screen and 76 px taller (`STATUS_HEIGHT`) during an install + 4 s.
- The id and flavor are typed into a shell on Play. Both are validated first (`src-tauri/src/settings.rs:58-63`).

## Edges
- The user installs adb, flutter and scrcpy. The app does not bundle them (`PRODUCT.md:30`).
- The mirror tools and record modules have Windows-only parts under `#[cfg(windows)]` (`src-tauri/src/lib.rs`). The strip has a macOS twin; Record has none.
- On macOS `resolve_scrcpy` also checks `/opt/homebrew/bin` and `/usr/local/bin` (`MAC_TOOL_DIRS`, `android.rs`), because a Dock-launched app has a bare `PATH`.
- `resolve_adb` (`flutter.rs`) also tries `MAC_TOOL_DIRS` last on macOS (`resolve_adb_in` is the test seam). `resolve_flutter` checks `PATH`, then `flutter_extra_dirs`: the Homebrew folders, `~/flutter/bin`, `~/development/flutter/bin`, `~/fvm/default/bin` (`resolve_flutter_in` is the test seam). Both extras are macOS only.
- Markers: [[shortcut-markers]] (`flutter.rs:359`, `mirror_tools.rs:294`, `mirror_tools.rs:430`).
- Known limit: the log text of scrcpy is not a contract. A scrcpy update can change the lines that `install_log_event` parses.
- Keys: Ctrl+Shift+F5, Ctrl+Shift+R and Alt+Shift+R press Run, Hot Reload and Hot Restart. `triggerRunAction` calls `RunToolbar.trigger`, which clicks the button only when it shows and is enabled.
- Tests: `tests/unit/flutterRunState.test.ts`, `mirrorToolsParams.test.ts`, `screenshotFormat.test.ts`, `recordFormat.test.ts`.
- Specs: `docs/flutter-run-spec.md`, `docs/mirror-toolbar-spec.md`, `docs/screenshot-spec.md`, `docs/record-spec.md`.
