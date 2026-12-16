# Spec: an APK install shows its progress on the mirror tools strip

Status: draft, reviewed by Opus before execution. Scope decided by the user: indicator only on the scrcpy mirror tools strip. scrcpy is never blocked. The main Cowbell window shows only red failure notices.

## Header

**goal**: While `adb install` runs, the tools strip next to scrcpy shows "Installing N of M", the file name and a moving bar, even when another app is in front. Then it shows a green "Installed <file>" or a red "Failed <file>" for 4 s. The main window shows only red failure notices. A second drop during an install is refused.

**deliverables** (paths relative to `C:\Users\Reinaldo\Backend\herdr\gui`):
- Touch:
  - `src-tauri/src/mirror_tools.rs`
  - `src-tauri/src/android.rs`
  - `src-tauri/capabilities/mirror-tools.json` (description string only)
  - `src/flutter/flutterApi.ts`
  - `src/appFlutterRun.ts`
  - `src/android/mirrorToolsParams.ts`
  - `tests/unit/mirrorToolsParams.test.ts`
  - `src/mirrorTools.ts`
  - `src/style.css`
  - `llm_wiki/areas/flutter-android.md`, `llm_wiki/doc-mismatches.md`, `llm_wiki/map.md`, `llm_wiki/CHANGELOG.md`
- Untouched:
  - The 4 uncommitted files: `src-tauri/src/commands.rs`, `src/appTerminalMouse.ts`, `src/links.ts`, `tests/unit/links.test.ts`. Step 1 hashes their diff.
  - `src-tauri/src/lib.rs`, `src-tauri/src/mirror_tools_win32.rs`, `src-tauri/Cargo.toml`, `Cargo.lock`, `src-tauri/src/engine.rs`.
  - `docs/` (including `docs/device-explorer-spec.md`, a parked spec).
  - `llm_wiki/shortcut-markers.md`, `llm_wiki/code_map.md` (row 15 already covers every touched file).
- Rules:
  - Do not commit.
  - All files are CRLF in the working tree (`core.autocrlf=true`). Keep CRLF. When an edit anchor spans lines, use the CRLF form or anchor on one line.
  - Do not let rustfmt write any file. Format by hand. Check with `rustfmt --check`, scoped to `mirror_tools.rs` and `android.rs`.

**contracts**:

| Item | Exact shape | Source |
|---|---|---|
| Command | `android_install_apk(app: AppHandle, device_id: String, path: String, index: u32, total: u32) -> Result<String, ApiError>`. Error codes do not change: `bad_device_id`, `not_an_apk`, `adb_not_found`, `install_timeout`, `install_failed`. | `android.rs:142-165` |
| TS wrapper | `androidInstallApk(deviceId, path, index, total)` -> `invoke("android_install_apk", { deviceId, path, index, total })` | `flutterApi.ts:56-59` |
| Event | `mirror-install`, sent with `app.emit_to(tools_label(device), ...)`. Same pattern as `mirror-tools-side` (`mirror_tools.rs:356`) and the record events (`record.rs:849,853`). | new |
| Payload | `{ "device": "<id>", "phase": "start" \| "ok" \| "failed", "index": u32, "total": u32, "file": "<file name>" }` | new; pinned by a Rust serde test and TS `installView` tests |
| ACL | No change. `core:event:allow-listen` is generic. | `capabilities/mirror-tools.json:6` |
| Busy reject | Red notice in the main window: `"An install is already running"`. Frontend only. | `appFlutterRun.ts` |

**state ownership and ordering**:
- Frontend `appFlutterRun.ts` owns the queue (`index`, `total`), `installBusy` (global, one batch at a time) and the failure notices.
- Rust `ToolsEntry.pin_until: Option<Instant>` is a plain deadline: "the strip must show the status". Start sets it to `now + 120 s + 4 s`. End sets it to `now + 4 s`. It drives visibility (shown whatever app is in front) and strip height (+56 px). `apply` reads it every 100 ms, and so does `mirror_tools_resize`. Only `send_install_status` writes it.
- The page owns only the DOM: text, bar, and a 4 s hide timer.
- Order inside the command: `check_install` -> resolve adb -> `send_install_status(Start, 124 s)` -> `run_capture` collected into a `Result` with no `?` -> `send_install_status(Ok|Failed, 4 s)` -> return.
- Between two files the strip goes from "Installed a" straight to "Installing 2 of 3".
- If the mirror closes mid-install, the label is released: the `update` does nothing and the emit reaches nobody. If it reopens, the new strip gets the end event and shows the result.

**failure modes** (ways the strip could stay on "Installing"):
1. adb spawn error, non-zero exit, or the 120 s timeout: `run_capture` returns `Err` (it kills the tree on timeout, `flutter.rs:109-117`); no `?` before the end call, so `failed` is sent.
2. Main webview reloads or closes mid-install: Tauri runs command futures to completion (`tauri-2.11.6/src/ipc/mod.rs:371-376`), so the end call runs.
3. Release panic: `panic = "abort"` (`gui/Cargo.toml:13`) ends the process and the strip.
4. Unwinding panic in a debug build inside `run_capture`: the end event is lost. The pin deadline (124 s) still ends forced visibility and the taller size; the text stays until the next event. Accepted.
5. Strip page loads mid-install and misses `start`: cosmetic; the end event resyncs it.
6. Overlapping installs (a reload reset `installBusy`): each sends its own start and end; last write wins for the pin. Cosmetic.

**edge cases**:
- `mirror_tools.rs:111-120`: `tools_visible` hides the strip on `Foreground::Other`. During a drop, Explorer or Cowbell is in front, so without a pin the status never shows.
- `style.css:1684-1693`, `mirror_tools.rs:23-24`: the strip is 52x132 px, about 44x42 px free; the record timer also needs room. So the strip grows by `STATUS_HEIGHT` = 56 px while the status shows.
- `dragDropFiles.ts:31-42`: only `.apk` paths reach `installApks`.
- `android.rs:482-488`: this test calls the command directly. The new `AppHandle` parameter breaks it, so the test moves to `check_install`.
- `tauri-2.11.6/src/event/listener.rs:306-311`: a page-wide `listen` (target `Any`) also receives events `emit_to`'d to other tools windows. That is why the payload carries `device`.
- Latent, out of scope: `mirrorTools.ts:373-387` record listeners have the same cross-window leak when two mirrors are open.

**rejected alternative**: an `InstallBlock` Drop guard. The two-call form is about 25 lines shorter and equally safe in release (every adb outcome is a value, Tauri never cancels a command future, a release panic aborts the process).

---

## Steps

### step 1 - hash the untouched files
- files: none in the repo
- edit: none. Run from `gui/`: `git diff -- src-tauri/src/commands.rs src/appTerminalMouse.ts src/links.ts tests/unit/links.test.ts | git hash-object --stdin > "$TEMP/cowbell-untouched.sha"`
- exec: mechanical
- verify: `cat "$TEMP/cowbell-untouched.sha"` prints one 40-character hash.

### step 2 - pin, visibility and the taller strip (`mirror_tools.rs`, pure)
- files: `src-tauri/src/mirror_tools.rs`
- edit:
  - a. `use std::time::Duration;` -> `use std::time::{Duration, Instant};`
  - b. After `pub const LABEL_PREFIX: &str = "mirror-tools-";` add:
    ```rust
    /// Logical px the strip grows by while it shows the APK install status.
    pub const STATUS_HEIGHT: f64 = 56.0;
    ```
  - c. In `VisibilityInput`, after `    pub foreground: Foreground,` add:
    ```rust
        /// The APK install status is on screen (`ToolsEntry::pinned`).
        pub pinned: bool,
    ```
  - d. In `tools_visible`, replace
    ```rust
            return false;
        }
        match input.foreground {
    ```
    with
    ```rust
            return false;
        }
        // The APK drop happens in another app, so the install status does not
        // wait for scrcpy to come to the front.
        if input.pinned {
            return true;
        }
        match input.foreground {
    ```
  - e. Replace the doc comment, signature and `let (w, h)` block of `tools_size` with:
    ```rust
    /// Strip or expanded size in physical px, the height capped at the work area.
    /// `status`: the strip grows by `STATUS_HEIGHT` for the install status.
    pub fn tools_size(expanded: bool, status: bool, scale: f64, work_area: Rect) -> Size {
        let (w, h) = if expanded {
            (EXPANDED_WIDTH, EXPANDED_HEIGHT)
        } else if status {
            (STRIP_WIDTH, STRIP_HEIGHT + STATUS_HEIGHT)
        } else {
            (STRIP_WIDTH, STRIP_HEIGHT)
        };
    ```
  - f. In `ToolsEntry`, after `    pub side: DockSide,` add the field. Add the `impl` right after the struct's closing `}`:
    ```rust
        /// Until when the install status keeps the strip shown and taller.
        pub pin_until: Option<Instant>,
    ```
    ```rust

    impl ToolsEntry {
        pub fn pinned(&self, now: Instant) -> bool {
            self.pin_until.is_some_and(|until| now < until)
        }
    }
    ```
  - g. In `claim`, replace `                side: DockSide::Right,\n            },` with `                side: DockSide::Right,\n                pin_until: None,\n            },`
  - h. In `apply`:
    - Replace `    let size = fit_height_to(\n        tools_size(entry.expanded, snap.scale, snap.work_area),` with `    // An open Screenshot or Record panel is never forced on top of another app.\n    let pinned = !entry.expanded && entry.pinned(Instant::now());\n    let size = fit_height_to(\n        tools_size(entry.expanded, pinned, snap.scale, snap.work_area),` (review fix: the pin must not raise the expanded panel)
    - After `            foreground: mirror_tools_win32::foreground(entry.scrcpy_hwnd, tools_hwnd),` add `            pinned,`
  - i. In `mirror_tools_resize`, hoist the pin into a local (a long inline argument makes rustfmt split the call, review fix): add `let pinned = !expanded && entry.pinned(Instant::now());` on its own line before the statement that calls `tools_size`, and replace `            tools_size(expanded, snap.scale, snap.work_area),` with `            tools_size(expanded, pinned, snap.scale, snap.work_area),`. Read the surrounding code first: `entry` must be the `ToolsEntry` already in scope there; if it is not, take the pin from the same `state.get(..)` result the function already uses.
  - j. Tests:
    - In the `input()` helper, after `            foreground,` add `            pinned: false,`.
    - Regex in the file (matches only the 8 test call sites, lines 688-741, whose first argument is a literal): `tools_size\((true|false), ` -> `tools_size($1, false, `. Run it BEFORE adding the new `the_status_makes_only_the_strip_taller` test, or it rewrites that test's calls too.
    - Replace the whole `hidden_when_any_precondition_fails` function with:
    ```rust
    #[test]
    fn hidden_when_any_precondition_fails() {
        let breakers: [fn(&mut VisibilityInput); 4] = [
            |i| i.scrcpy_exists = false,
            |i| i.scrcpy_minimized = true,
            |i| i.ready = false,
            |i| i.fits = false,
        ];
        for breaker in breakers {
            for fg in ALL_FOREGROUNDS {
                for was in [false, true] {
                    for pinned in [false, true] {
                        let mut i = input(fg);
                        i.pinned = pinned;
                        breaker(&mut i);
                        assert!(!tools_visible(i, was), "{i:?} was={was}");
                    }
                }
            }
        }
    }
    ```
    - After `null_foreground_keeps_the_last_state` add:
    ```rust
    #[test]
    fn a_pinned_strip_shows_whatever_is_in_front() {
        for fg in ALL_FOREGROUNDS {
            for was in [false, true] {
                let mut i = input(fg);
                i.pinned = true;
                assert!(tools_visible(i, was), "{fg:?} was={was}");
            }
        }
    }

    #[test]
    fn the_pin_holds_until_its_deadline() {
        let now = Instant::now();
        let mut entry = ToolsEntry {
            scrcpy_hwnd: 0,
            expanded: false,
            ready: true,
            side: DockSide::Right,
            pin_until: None,
        };
        assert!(!entry.pinned(now));
        entry.pin_until = Some(now + Duration::from_secs(1));
        assert!(entry.pinned(now));
        assert!(!entry.pinned(now + Duration::from_secs(1)));
    }

    #[test]
    fn the_status_makes_only_the_strip_taller() {
        assert_eq!(
            tools_size(false, true, 1.0, WORK),
            Size {
                width: 52,
                height: 188
            }
        );
        assert_eq!(
            tools_size(false, true, 1.5, WORK),
            Size {
                width: 78,
                height: 282
            }
        );
        assert_eq!(
            tools_size(true, true, 1.0, WORK),
            tools_size(true, false, 1.0, WORK)
        );
    }
    ```
- exec: mechanical (every text and pattern is exact)
- verify: `cd gui && CARGO_TARGET_DIR=target-agent cargo test -p herdr-gui --lib mirror_tools` -> `test result: ok`, 0 failed

### step 3 - event type and `send_install_status` (`mirror_tools.rs`)
- files: `src-tauri/src/mirror_tools.rs`
- edit:
  - Insert right before the line `/// The main window's \`additional_browser_args\`. All webviews share one`:
    ```rust
    /// How long the strip shows the install result. The page uses the same
    /// 4 s (`INSTALL_RESULT_MS` in `src/mirrorTools.ts`).
    pub const INSTALL_RESULT_PIN: Duration = Duration::from_secs(4);
    pub const INSTALL_EVENT: &str = "mirror-install";

    #[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
    #[serde(rename_all = "lowercase")]
    pub enum InstallPhase {
        Start,
        Ok,
        Failed,
    }

    /// The `INSTALL_EVENT` payload. `device` lets the page drop events meant for
    /// another tools window: a page-wide `listen` receives those too.
    #[derive(Clone, Debug, serde::Serialize)]
    pub struct InstallEvent {
        pub device: String,
        pub phase: InstallPhase,
        pub index: u32,
        pub total: u32,
        pub file: String,
    }

    /// Pins the device's tools strip on screen for `pin` and sends `event` to it.
    /// Without a tools window (no mirror, or not Windows) it does nothing.
    pub fn send_install_status(app: &tauri::AppHandle, event: &InstallEvent, pin: Duration) {
        use tauri::{Emitter, Manager};

        let label = tools_label(&event.device);
        let until = Instant::now() + pin;
        app.state::<MirrorToolsState>()
            .update(&label, |e| e.pin_until = Some(until));
        let _ = app.emit_to(label.as_str(), INSTALL_EVENT, event);
    }
    ```
  - Add to `mod tests`:
    ```rust
    #[test]
    fn install_event_json_is_what_the_page_reads() {
        let event = InstallEvent {
            device: "RF8W3085JEW".into(),
            phase: InstallPhase::Start,
            index: 2,
            total: 3,
            file: "app.apk".into(),
        };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            serde_json::json!({
                "device": "RF8W3085JEW",
                "phase": "start",
                "index": 2,
                "total": 3,
                "file": "app.apk"
            })
        );
        assert_eq!(serde_json::to_value(InstallPhase::Ok).unwrap(), "ok");
        assert_eq!(
            serde_json::to_value(InstallPhase::Failed).unwrap(),
            "failed"
        );
    }
    ```
- exec: mechanical
- verify: `cd gui && CARGO_TARGET_DIR=target-agent cargo test -p herdr-gui --lib install_event_json` -> 1 passed

### step 4 - the command sends the status (`android.rs`)
- files: `src-tauri/src/android.rs`
- edit:
  - Line 20: `use crate::mirror_tools;` -> `use crate::mirror_tools::{self, InstallEvent, InstallPhase, INSTALL_RESULT_PIN};`
  - Replace lines 142-165, from `/// \`adb -s <id> install -r <apk>\`. Returns adb's output.` through the closing `}` of `android_install_apk`, with:
    ```rust
    /// The checks that run before the strip shows anything, so a bad request
    /// never flashes "Installing".
    fn check_install(device_id: &str, path: &str) -> Result<(), ApiError> {
        check_device_id(device_id)?;
        if !is_apk_path(Path::new(path)) {
            return Err(api_error("not_an_apk", format!("Not an .apk file: {path}")));
        }
        Ok(())
    }

    /// `adb -s <id> install -r <apk>`. Returns adb's output. While adb runs, the
    /// device's tools strip shows file `index` of `total`
    /// (`mirror_tools::send_install_status`).
    #[tauri::command]
    pub async fn android_install_apk(
        app: tauri::AppHandle,
        device_id: String,
        path: String,
        index: u32,
        total: u32,
    ) -> Result<String, ApiError> {
        check_install(&device_id, &path)?;
        let adb = resolve_adb_from_env().ok_or_else(|| {
            api_error(
                "adb_not_found",
                "adb was not found; install Android SDK platform-tools",
            )
        })?;
        let file = Path::new(&path)
            .file_name()
            .map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned());
        let mut event = InstallEvent {
            device: device_id.clone(),
            phase: InstallPhase::Start,
            index,
            total,
            file,
        };
        // The pin outlasts the timeout, so it ends even if the second call never comes.
        mirror_tools::send_install_status(&app, &event, INSTALL_APK_TIMEOUT + INSTALL_RESULT_PIN);
        let mut cmd = AsyncCommand::new(&adb);
        cmd.args(["-s", &device_id, "install", "-r", &path]);
        let result = run_capture(
            cmd,
            INSTALL_APK_TIMEOUT,
            "install_timeout",
            "install_failed",
        )
        .await
        .map(|stdout| stdout.trim().to_string());
        // No `?` between the two calls: every outcome must reach the strip.
        event.phase = if result.is_ok() {
            InstallPhase::Ok
        } else {
            InstallPhase::Failed
        };
        mirror_tools::send_install_status(&app, &event, INSTALL_RESULT_PIN);
        result
    }
    ```
  - Replace the test block at lines 482-488 (`#[tokio::test] async fn install_rejects_a_non_apk_path`) with:
    ```rust
    #[test]
    fn install_rejects_a_non_apk_path() {
        let err = check_install("RF8W3085JEW", "C:\\nope.txt").unwrap_err();
        assert_eq!(err.code, "not_an_apk");
    }

    #[test]
    fn install_rejects_an_unsafe_device_id() {
        let err = check_install("x; rm -rf", "C:\\nope.apk").unwrap_err();
        assert_eq!(err.code, "bad_device_id");
    }
    ```
- exec: mechanical
- verify: `cd gui && CARGO_TARGET_DIR=target-agent cargo test -p herdr-gui --lib android::tests` -> `test result: ok`, 0 failed

### step 5 - capability description
- files: `src-tauri/capabilities/mirror-tools.json`
- edit: `` `mirror-tools-side`, `mirror-record-ended` and `mirror-record-failed` events`` -> `` `mirror-tools-side`, `mirror-record-ended`, `mirror-record-failed` and `mirror-install` events``
- exec: mechanical
- verify: `cd gui && node -e "console.log(require('./src-tauri/capabilities/mirror-tools.json').permissions)"` -> `[ 'core:event:allow-listen' ]`

### step 6 - main window: busy guard, no info notices, index and total
- files: `src/flutter/flutterApi.ts`, `src/appFlutterRun.ts`
- edit:
  - In `flutterApi.ts`, replace lines 56-59 with:
    ```ts
    /** `adb install -r` of an absolute `.apk` path, file `index` of `total` in one drop. Resolves adb's output. While adb runs, the device's mirror tools strip shows the progress. */
    export function androidInstallApk(deviceId: string, path: string, index: number, total: number): Promise<string> {
      return invoke<string>("android_install_apk", { deviceId, path, index, total });
    }
    ```
  - In `appFlutterRun.ts`, line 62: `let mirrorBusy = false;` -> `let mirrorBusy = false;\n/** A dropped batch is installing; a second drop is refused. */\nlet installBusy = false;`
  - Replace `installApks` (lines 495-516, from its doc comment to its closing `}`) with:
    ```ts
    /** Installs dropped APKs on the selected device, one after the other. The
     * mirror's tools strip shows the progress; this window shows only failures.
     * A failed file does not stop the queue. */
    export async function installApks(paths: string[]): Promise<void> {
      if (installBusy) {
        showErrorNotice("An install is already running");
        return;
      }
      const device = selectedDevice();
      if (!device || device.state !== "device") {
        showErrorNotice("No ready device. Connect one in a Flutter or Android workspace");
        return;
      }
      if (!isValidDeviceId(device.id)) {
        showErrorNotice(`Unsafe device id: ${device.id}`);
        return;
      }
      // Set before the first await, so a second drop sees it.
      installBusy = true;
      try {
        for (const [i, path] of paths.entries()) {
          try {
            await androidInstallApk(device.id, path, i + 1, paths.length);
          } catch (err) {
            const name = path.split(/[\\/]/).pop() ?? path;
            showErrorNotice(`${name}: ${errorMessage(err)}`);
          }
        }
      } finally {
        installBusy = false;
      }
    }
    ```
  - Keep the `showInfoNotice` import; line 467 still uses it. The TS target is ES2020, so `.entries()` works.
- exec: mechanical
- verify: `cd gui && npx tsc --noEmit && grep -c 'showInfoNotice(`Install' src/appFlutterRun.ts` -> no tsc output, then `0`

### step 7 - pure page logic and its tests
- files: `src/android/mirrorToolsParams.ts`, `tests/unit/mirrorToolsParams.test.ts`
- edit:
  - Append to `mirrorToolsParams.ts`:
    ```ts

    export interface InstallView {
      /** adb is running: show the bar. */
      busy: boolean;
      tone: "busy" | "ok" | "failed";
      text: string;
      file: string;
    }

    /** The strip's install status for a `mirror-install` payload. `null` when the payload is malformed or names another
     * device: a page-wide `listen` also receives events Rust sends to other tools windows. */
    export function installView(payload: unknown, deviceId: string): InstallView | null {
      if (!payload || typeof payload !== "object") return null;
      const { device, phase, index, total, file } = payload as Record<string, unknown>;
      if (device !== deviceId || typeof file !== "string") return null;
      if (phase === "ok") return { busy: false, tone: "ok", text: "Installed", file };
      if (phase === "failed") return { busy: false, tone: "failed", text: "Failed", file };
      if (phase !== "start" || typeof index !== "number" || typeof total !== "number") return null;
      if (!Number.isInteger(index) || !Number.isInteger(total)) return null;
      return { busy: true, tone: "busy", text: total > 1 ? `Installing ${index} of ${total}` : "Installing", file };
    }
    ```
  - In the test file, change the import to `import { dockSideFrom, installView, parseMirrorToolsParams } from "../../src/android/mirrorToolsParams";` and append:
    ```ts

    describe("installView", () => {
      const ev = (p: Record<string, unknown> = {}) => ({ device: "RF8W3085JEW", phase: "start", index: 2, total: 3, file: "app.apk", ...p });

      it("shows the queue position while installing", () => {
        expect(installView(ev(), "RF8W3085JEW")).toEqual({ busy: true, tone: "busy", text: "Installing 2 of 3", file: "app.apk" });
      });

      it("drops the position for a single file", () => {
        expect(installView(ev({ index: 1, total: 1 }), "RF8W3085JEW")?.text).toBe("Installing");
      });

      it("shows the result", () => {
        expect(installView(ev({ phase: "ok" }), "RF8W3085JEW")).toEqual({ busy: false, tone: "ok", text: "Installed", file: "app.apk" });
        expect(installView(ev({ phase: "failed" }), "RF8W3085JEW")).toEqual({ busy: false, tone: "failed", text: "Failed", file: "app.apk" });
      });

      it("ignores another device's install", () => {
        expect(installView(ev(), "OTHER")).toBeNull();
      });

      it("ignores a malformed payload", () => {
        for (const bad of [null, "start", 7, ev({ phase: "x" }), ev({ file: 3 }), ev({ index: 1.5 }), ev({ total: "3" })]) {
          expect(installView(bad, "RF8W3085JEW")).toBeNull();
        }
      });
    });
    ```
- exec: mechanical
- verify: `cd gui && npx vitest run tests/unit/mirrorToolsParams.test.ts` -> all pass, including the 5 `installView` tests

### step 8 - strip page DOM and CSS
- files: `src/mirrorTools.ts`, `src/style.css`
- edit:
  - `mirrorTools.ts`:
    - Line 12: `import { dockSideFrom, parseMirrorToolsParams } from "./android/mirrorToolsParams";` -> `import { dockSideFrom, installView, parseMirrorToolsParams } from "./android/mirrorToolsParams";`
    - After `const FAILED_EVENT = "mirror-record-failed";` add:
      ```ts
      const INSTALL_EVENT = "mirror-install";
      /** Rust pins the strip on screen as long (`INSTALL_RESULT_PIN`). */
      const INSTALL_RESULT_MS = 4000;
      ```
    - Replace `  strip.append(shotBtn, recordBtn, timer, note, live);` with:
      ```ts
        // APK install status. Rust makes the strip taller while it shows.
        const install = document.createElement("div");
        install.className = "mt-install";
        install.hidden = true;
        const installText = document.createElement("p");
        const installFile = document.createElement("p");
        installFile.className = "mt-install-file";
        const installBar = document.createElement("div");
        installBar.className = "mt-install-bar";
        install.append(installText, installFile, installBar);
        strip.append(shotBtn, recordBtn, timer, install, note, live);
      ```
    - After `  let headerReady = false;` add `  let installTimer: number | undefined;`
    - Right before `  // The first call is the ready signal: Rust shows the window only after it.` insert:
      ```ts
        await listen<unknown>(INSTALL_EVENT, (event) => {
          const view = installView(event.payload, params.deviceId);
          if (!view) return;
          install.className = `mt-install mt-install--${view.tone}`;
          installText.textContent = view.text;
          installFile.textContent = view.file;
          installFile.title = view.file;
          installBar.hidden = !view.busy;
          install.hidden = false;
          window.clearTimeout(installTimer);
          if (!view.busy) {
            installTimer = window.setTimeout(() => {
              install.hidden = true;
            }, INSTALL_RESULT_MS);
          }
          announce(`${view.text} ${view.file}`);
        });
      ```
  - `style.css`: right after the `.mt-note[hidden] { display: none; }` rule (lines 1789-1791), insert:
    ```css

    /* APK install status (mirrorTools.ts). Rust makes the strip 56 px taller
       while it shows (STATUS_HEIGHT). */
    .mt-install {
      width: 100%;
      padding: 0 2px;
      font-size: 11px;
      line-height: 14px;
      text-align: center;
      color: var(--menu-foreground);
    }

    .mt-install-file {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--descriptionForeground);
    }

    .mt-install--ok > p:first-child {
      color: var(--terminal-ansiGreen);
    }

    .mt-install--failed > p:first-child {
      color: var(--herdr-danger);
    }

    /* Indeterminate: adb reports no progress. */
    .mt-install-bar {
      position: relative;
      height: 2px;
      margin-top: 4px;
      overflow: hidden;
      background: var(--list-hoverBackground);
    }

    .mt-install-bar::after {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      width: 40%;
      background: var(--focusBorder);
      animation: mt-indeterminate 1.2s ease-in-out infinite;
    }

    @keyframes mt-indeterminate {
      from {
        transform: translateX(-100%);
      }
      to {
        transform: translateX(250%);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .mt-install-bar::after {
        animation: none;
        width: 100%;
        opacity: 0.5;
      }
    }
    ```
- exec: judgment (fit inside 52x188 px is only proven live; the executor may adjust font size or padding after live checks 1 and 6)
- verify: `cd gui && npx tsc --noEmit && npx vitest run` -> no tsc output, all tests pass. Visual: live checks 1, 6, 7.

### step 9 - llm_wiki sync
- files: `llm_wiki/areas/flutter-android.md`, `llm_wiki/doc-mismatches.md`, `llm_wiki/map.md`, `llm_wiki/CHANGELOG.md`
- edit:
  - `flutter-android.md`:
    - Re-grep and fix the line refs on lines 10-12: `wireFlutterRun`, `android_install_apk`, `install_scrcpy`, `android_screenshot`, `screenshot_copy`, `screenshot_save`, `mirror_tools_resize`.
    - Add under Key files: "- APK install status: `android_install_apk` sends `mirror-install` (`InstallEvent`, with a `device` filter) through `mirror_tools::send_install_status` before and after adb, with no `?` between the two calls. The page parser is `installView` (`src/android/mirrorToolsParams.ts`)."
    - Add under State: "- `ToolsEntry.pin_until` is a deadline. It keeps the strip on screen and 56 px taller during an install + 4 s. `installBusy` in `appFlutterRun.ts` refuses a second drop."
  - `doc-mismatches.md`: re-grep `android.rs:341` on line 12 (it moves). Add the row: `` | `docs/mirror-toolbar-spec.md` | No APK install status on the strip | `mirror_tools.rs` `send_install_status`, `src/mirrorTools.ts` `mirror-install` listener | ``
  - `map.md` row 18 -> `| Flutter run toolbar, scrcpy mirror, APK drop and install status, screenshot, record | [[flutter-android]] |`
  - `CHANGELOG.md`, new top entry: `## 2026-10-28 - APK install status on the mirror strip` + `- Updated flutter-android (install status, line refs), doc-mismatches, map.`
- exec: judgment (line numbers come from a re-grep)
- verify: `cd gui && grep -n "pub async fn android_install_apk\|pub async fn install_scrcpy\|pub async fn android_screenshot\|pub async fn screenshot_copy\|pub async fn screenshot_save\|pub async fn mirror_tools_resize\|export function wireFlutterRun" src-tauri/src/*.rs src/appFlutterRun.ts; grep -n "(line\|([0-9]" llm_wiki/areas/flutter-android.md | head -8` -> every wiki number matches the code.

## Overall verify
Run each as its own command (review fix: one `&&` chain would hide later results when clippy trips on the uncommitted `commands.rs`):
```
cd /c/Users/Reinaldo/Backend/herdr/gui
CARGO_TARGET_DIR=target-agent cargo test -p herdr-gui --lib
CARGO_TARGET_DIR=target-agent cargo clippy -p herdr-gui --all-targets -- -D warnings   # report only; commands.rs findings are existing work
rustfmt --check --edition 2021 src-tauri/src/mirror_tools.rs src-tauri/src/android.rs
npx tsc --noEmit
npx vitest run
git diff -- src-tauri/src/commands.rs src/appTerminalMouse.ts src/links.ts tests/unit/links.test.ts | git hash-object --stdin | diff - "$TEMP/cowbell-untouched.sha" && echo UNTOUCHED-OK
git diff --quiet -- src-tauri/src/lib.rs src-tauri/src/mirror_tools_win32.rs src-tauri/Cargo.toml && echo NOT-TOUCHED-OK
```
Expected: tests ok, rustfmt and tsc silent, vitest all pass, `UNTOUCHED-OK`, `NOT-TOUCHED-OK`. Clippy: no finding in `mirror_tools.rs` or `android.rs`.

Do not run the app between steps 2-4 and step 6: until step 6 lands, an install fails at runtime with a missing `index` argument.

## Live check (`npm run tauri dev` in your own terminal, about 8 min)
1. Open the mirror. Click into Explorer. Drop 1 APK on Cowbell. The strip appears next to scrcpy even with Explorer in front, taller, showing "Installing", the file name and a moving bar. Screenshot and Record still work and the mirror takes input as normal. At the end a green "Installed <file>" shows about 4 s, then the strip returns to normal and hides while Explorer is in front. Cowbell shows no info notice.
2. Drop 3 APKs. The strip counts "Installing 1 of 3" to "3 of 3". Drop again while it runs: Cowbell shows a red "An install is already running" and no second install starts.
3. Put a broken `.apk` (a renamed text file) LAST in a batch. The strip shows a red "Failed <file>" for 4 s, Cowbell shows a red notice, and the queue continues. A broken file in the middle shows red only until the next file starts ("Installing N of M" replaces it at once); Cowbell's red notice still names it. Accepted after review.
4. With no mirror open, drop an APK. Success shows nothing; a failure shows only the notice.
5. Close scrcpy during a large install: nothing hangs. Reopen the mirror before the install ends: the new strip shows the result.
6. Start recording, then drop an APK. The timer and the status both fit without clipping.
7. On a 150% scale monitor, repeat check 1: no clipping.
8. Open the Screenshot or Record panel on the strip, then drop an APK on Cowbell. The open panel does not jump on top of Cowbell or Explorer.

Not checked: nothing was compiled or run. The fit inside 52x188 px is only proven by live checks 6 and 7. In a debug build, an unwinding panic inside `run_capture` would leave "Installing" on the strip; the 124 s pin deadline still hides and shrinks the strip.
