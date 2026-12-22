# SPEC - Native Android Play (Gradle install + am start launch) and the logcat tab

Planned by Opus (pipeline-planner), amended 2026-11-10 after the Android Studio comparison.
Root: `C:\Users\Reinaldo\Backend\herdr\gui`. No commit unless the user asks.

## Goal

In a native Android workspace, Play (and Ctrl+Shift+F5) builds the debug APK, installs it only on the selected device, starts the app and opens or reuses an unfocused "logcat" tab with a colour-coded log of the app.

## Off-limits (user's uncommitted work, do not touch)

`src/usage.ts`, `tests/unit/usagePopover.test.ts`, `scripts/test-statusline.ps1`, `src-tauri/resources/statusline/herdr-usage.ps1`, `src/notifications/cowbellSound.ts` and its test, `public/done-sound.ogg`, `docs/device-explorer-phase4-spec.md`, `docs/install-status-spec.md`, `src-tauri/src/commands.rs`. Do not change `has_module_manifest`/`match_android_dir`. Do not run `cargo fmt` on the crate (use `rustfmt --edition 2021 <file>` on one file only; never on `lib.rs`).

## Contracts

- `android_run_info(dir: String) -> Result<AndroidRunInfo, ApiError>`; JSON `{ module, applicationId }`. Error codes: `gradlew_not_found`, `application_id_not_found`, `bad_application_id`, `android_run_info_failed`.
- `android_device_scripts(device_id: String) -> Result<AndroidScripts, ApiError>`; JSON `{ launch, logcat }`, both absolute device paths. Error codes: `bad_device_id`, `adb_not_found`, `adb_failed`, `adb_timeout`.
- TS wrappers: `androidRunInfo(dir)` -> `invoke("android_run_info", { dir })`; `androidDeviceScripts(deviceId)` -> `invoke("android_device_scripts", { deviceId })`.
- Typed build line, Windows: `cmd /d /c "set ANDROID_SERIAL=<id>&& .\gradlew.bat :<module>:installDebug && adb -s <id> shell sh <launchScript> <pkg>"`
- Typed build line, macOS: `sh -c 'ANDROID_SERIAL=<id> bash ./gradlew :<module>:installDebug && adb -s <id> shell sh <launchScript> <pkg>'`
- Typed log line: `adb -s <id> shell sh <logcatScript> <pkg>`
- herdr `tab.create` is allowed for this client. Params: `workspace_id`, `cwd`, `focus`, `label`. Reply after `api()` unwrap: `{ type: "tab_created", tab, root_pane: { pane_id } }`. `focus:false` does not switch tabs. `pane.send_text`, `pane.send_keys`, `pane.read` are NOT allowed; use `sendToPane`.
- Ctrl+C key event: `keyEvent({ Char: "c" }, MODIFIER_CONTROL)` (`MODIFIER_CONTROL = 2`, `src/input/keymap.ts`).
- Android run entry: `onPlay` then `onStop` right after typing, so it shows "stopped".

## Why (Android Studio parity, checked on the phone)

- Launch with `am start -W -a MAIN -c LAUNCHER -n <component>` where the component comes from `cmd package resolve-activity --brief ...` (read-only check returned `app.notes.dev/app.notes.RadioAlias`, the enabled alias). Not `monkey` (test tool). secret-gallery's `MainActivity` is not exported; only its alias is.
- Log with `logcat --uid=<uid>` (Studio's `package:mine`): follows restarts. uid from `pm list packages -U <pkg>`. The script waits until the package exists, so a first install works.
- Never pass `ANDROID_SERIAL` through the `env` param of `pane.split`/`tab.create` (a reused pane keeps the old device). It goes in the typed line each Play.
- `set ANDROID_SERIAL=<id>&&` has NO space before `&&` (cmd keeps a trailing space in the value). `.\gradlew.bat`, not `gradlew.bat`. `bash ./gradlew` on macOS.
- Reuse the log tab with Ctrl+C, not Esc (zsh reads Esc+a as Meta-a).
- The device scripts exist because `$` and quotes cannot be typed through PowerShell/cmd. The typed lines contain no `$ ; ' " & | < > ` % ^` except the intended `&&` inside the outer wrapper.
- Test typed lines through PowerShell or cmd, never Git Bash (MSYS rewrites `/c` and `/data/...` arguments; use `MSYS_NO_PATHCONV=1` when calling adb from Git Bash).

## Steps

### step 1 - Rust `android_run_info` (flutter.rs) - exec: mechanical
File: `src-tauri/src/flutter.rs`.

1a. Replace
```
/// What the run toolbar shows: Flutter gets Play and flavors; a native
/// Android project gets the device picker, Mirror and the SQLite inspector.
```
with
```
/// What the run toolbar shows: Flutter gets Play and flavors; a native
/// Android project gets Play (Gradle), the device picker, Mirror and the
/// SQLite inspector.
```

1b. Insert a new section between the end of `flutter_run_alive` and `#[cfg(test)]\nmod tests {`. Anchor (keep it):
```
        Ok(cmd.status().await.map_or(true, |s| s.success()))
    }
}

#[cfg(test)]
mod tests {
```
Block to insert between the `}` and `#[cfg(test)]`:
```rust
// ---------------------------------------------------------------------
// Native Android Play
// ---------------------------------------------------------------------

const MANIFEST_MAX_BYTES: u64 = 256 * 1024;

/// What Android Play types: `:<module>:installDebug`, then a launch of
/// `application_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidRunInfo {
    pub module: String,
    pub application_id: String,
}

/// At most `max` bytes of `path`; `None` on a missing file or an I/O error.
fn read_capped(path: &Path, max: u64) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The module folders of `dir` that hold `src/main/AndroidManifest.xml`:
/// `app` first, then the others by name (`read_dir` order is not sorted).
/// The folder rule of `has_module_manifest`.
fn manifest_modules(dir: &Path) -> Vec<String> {
    let is_manifest = |module: &str| {
        dir.join(module)
            .join("src")
            .join("main")
            .join("AndroidManifest.xml")
            .is_file()
    };
    let mut others: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|name| {
                    name != "app"
                        && !name.starts_with('.')
                        && !SKIPPED_SUBFOLDERS.contains(&name.as_str())
                        && is_manifest(name)
                })
                .collect()
        })
        .unwrap_or_default();
    others.sort();
    let mut modules = Vec::new();
    if is_manifest("app") {
        modules.push("app".to_string());
    }
    modules.extend(others);
    modules
}

/// The first quoted value of a `key = "v"` (Kotlin DSL) or `key "v"` /
/// `key 'v'` (Groovy) line, with comments removed. `applicationIdSuffix`
/// is not `applicationId`.
fn gradle_value(gradle: &str, key: &str) -> Option<String> {
    strip_line_comments(gradle).lines().find_map(|line| {
        let rest = line.trim_start().strip_prefix(key)?;
        if !rest.starts_with(|c: char| c.is_whitespace() || c == '=' || c == '(') {
            return None;
        }
        quoted_strings(rest).into_iter().next()
    })
}

/// The `package="..."` attribute of a manifest, for projects older than `namespace`.
fn manifest_package(manifest: &str) -> Option<String> {
    manifest.match_indices("package=\"").find_map(|(i, m)| {
        if !manifest[..i].ends_with(char::is_whitespace) {
            return None;
        }
        let rest = &manifest[i + m.len()..];
        rest.find('"').map(|end| rest[..end].to_string())
    })
}

/// A dotted package name: two or more parts, each a letter, then letters,
/// digits or `_`. Play types it into a shell, so this is the injection
/// guard; `runState.ts::isValidPackage` checks it again.
fn is_valid_package(id: &str) -> bool {
    let parts: Vec<&str> = id.split('.').collect();
    parts.len() >= 2
        && parts.iter().all(|p| {
            p.starts_with(|c: char| c.is_ascii_alphabetic())
                && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
}

/// A module folder that Gradle addresses as `:<name>` and a shell reads as
/// one word. `runState.ts::isValidModule` checks it again.
fn is_safe_module(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

/// The module and package for Android Play: the first manifest module
/// (`app` first) whose build file sets `applicationId`; else the first
/// module's `namespace` (AGP's default `applicationId`), else its manifest
/// `package`. A library module has a manifest but no `applicationId`.
pub fn read_android_run_info(dir: &Path) -> Result<AndroidRunInfo, ApiError> {
    let wrapper = if cfg!(windows) { "gradlew.bat" } else { "gradlew" };
    if !dir.join(wrapper).is_file() {
        return Err(api_error(
            "gradlew_not_found",
            format!("{wrapper} was not found in {}", dir.display()),
        ));
    }
    let modules: Vec<String> = manifest_modules(dir)
        .into_iter()
        .filter(|m| is_safe_module(m))
        .collect();
    let gradle = |module: &str| {
        ["build.gradle.kts", "build.gradle"]
            .iter()
            .find_map(|f| read_capped(&dir.join(module).join(f), GRADLE_MAX_BYTES))
    };
    let found = modules
        .iter()
        .find_map(|m| {
            let id = gradle_value(&gradle(m)?, "applicationId")?;
            Some((m.clone(), id))
        })
        .or_else(|| {
            let first = modules.first()?;
            let manifest = dir
                .join(first)
                .join("src")
                .join("main")
                .join("AndroidManifest.xml");
            let id = gradle(first)
                .and_then(|g| gradle_value(&g, "namespace"))
                .or_else(|| {
                    read_capped(&manifest, MANIFEST_MAX_BYTES).and_then(|m| manifest_package(&m))
                })?;
            Some((first.clone(), id))
        });
    match found {
        Some((module, application_id)) if is_valid_package(&application_id) => {
            Ok(AndroidRunInfo {
                module,
                application_id,
            })
        }
        Some((module, id)) => Err(api_error(
            "bad_application_id",
            format!("Unsafe applicationId in {module}: {id}"),
        )),
        None => Err(api_error(
            "application_id_not_found",
            "No applicationId, namespace or manifest package was found in the app module",
        )),
    }
}

#[tauri::command]
pub async fn android_run_info(dir: String) -> Result<AndroidRunInfo, ApiError> {
    tokio::task::spawn_blocking(move || read_android_run_info(Path::new(&dir)))
        .await
        .map_err(|err| api_error("android_run_info_failed", err.to_string()))?
}
```

1c. Tests. Anchor (keep it):
```
        } else {
            assert!(dirs.is_empty());
        }
    }
}

#[cfg(test)]
mod flavor_tests {
```
Insert before the `}` that closes `mod tests` (i.e. after the closing `}` of the last test fn, before the lone `}` line):
```rust

    const SECRET_GALLERY_GRADLE: &str = r#"
android {
    namespace = "app.notes"
    defaultConfig {
        // Placeholder. The owner sets the final applicationId before the first Play upload.
        applicationId = "app.notes.dev"
        minSdk = 29
    }
}
"#;

    #[test]
    fn application_id_wins_over_namespace_and_skips_comments() {
        assert_eq!(
            gradle_value(SECRET_GALLERY_GRADLE, "applicationId").as_deref(),
            Some("app.notes.dev")
        );
        assert_eq!(
            gradle_value(SECRET_GALLERY_GRADLE, "namespace").as_deref(),
            Some("app.notes")
        );
    }

    #[test]
    fn groovy_application_id_ignores_the_suffix_line() {
        let g = "buildTypes {\n debug {\n  applicationIdSuffix \".debug\"\n }\n}\n// applicationId \"com.old\"\ndefaultConfig {\n applicationId 'com.example.app'\n}\n";
        assert_eq!(gradle_value(g, "applicationId").as_deref(), Some("com.example.app"));
    }

    #[test]
    fn manifest_package_needs_the_attribute() {
        assert_eq!(
            manifest_package("<manifest xmlns:android=\"x\"\n\tpackage=\"com.old.app\">").as_deref(),
            Some("com.old.app")
        );
        assert_eq!(manifest_package("<queries><package android:name=\"com.x\"/></queries>"), None);
    }

    #[test]
    fn package_filter() {
        assert!(is_valid_package("app.notes.dev"));
        assert!(is_valid_package("com.voicetranscriber"));
        for bad in ["notes", "com..x", "1com.x", "com.x;rm", "com.x.$suffix", ""] {
            assert!(!is_valid_package(bad), "{bad}");
        }
    }

    fn write_module(root: &Path, module: &str, gradle: &str) {
        let main = root.join(module).join("src").join("main");
        std::fs::create_dir_all(&main).unwrap();
        std::fs::write(main.join("AndroidManifest.xml"), b"<manifest/>").unwrap();
        std::fs::write(root.join(module).join("build.gradle.kts"), gradle).unwrap();
    }

    fn android_root(name: &str) -> PathBuf {
        let root = scratch(name);
        std::fs::write(root.join("settings.gradle.kts"), b"").unwrap();
        std::fs::write(root.join("gradlew"), b"").unwrap();
        std::fs::write(root.join("gradlew.bat"), b"").unwrap();
        root
    }

    #[test]
    fn run_info_takes_the_module_that_sets_an_application_id() {
        let root = android_root("run-info");
        // `alib` sorts first, but a library module has no applicationId.
        write_module(&root, "alib", "android { namespace = \"com.lib\" }");
        write_module(
            &root,
            "androidApp",
            "android {\n namespace = \"com.voicetranscriber\"\n defaultConfig { applicationId = \"com.voicetranscriber\" }\n}",
        );
        std::fs::create_dir_all(root.join("composeApp")).unwrap();
        std::fs::write(
            root.join("composeApp").join("build.gradle.kts"),
            "kotlin { androidLibrary { namespace = \"com.shared\" } }",
        )
        .unwrap();
        assert_eq!(
            read_android_run_info(&root).unwrap(),
            AndroidRunInfo {
                module: "androidApp".into(),
                application_id: "com.voicetranscriber".into(),
            }
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn run_info_falls_back_to_namespace_then_manifest_package() {
        let root = android_root("run-info-fallback");
        write_module(&root, "app", "android { namespace = \"com.example.ns\" }");
        assert_eq!(read_android_run_info(&root).unwrap().application_id, "com.example.ns");
        std::fs::write(root.join("app").join("build.gradle.kts"), "android { }").unwrap();
        std::fs::write(
            root.join("app").join("src").join("main").join("AndroidManifest.xml"),
            "<manifest package=\"com.example.old\"/>",
        )
        .unwrap();
        assert_eq!(read_android_run_info(&root).unwrap().application_id, "com.example.old");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn run_info_error_codes() {
        let root = android_root("run-info-errors");
        write_module(&root, "app", "android { defaultConfig { applicationId = \"com.x.$suffix\" } }");
        assert_eq!(read_android_run_info(&root).unwrap_err().code, "bad_application_id");
        std::fs::write(root.join("app").join("build.gradle.kts"), "android { }").unwrap();
        assert_eq!(read_android_run_info(&root).unwrap_err().code, "application_id_not_found");
        std::fs::remove_file(root.join(if cfg!(windows) { "gradlew.bat" } else { "gradlew" })).unwrap();
        assert_eq!(read_android_run_info(&root).unwrap_err().code, "gradlew_not_found");
        let _ = std::fs::remove_dir_all(&root);
    }
```
Then `cd src-tauri && rustfmt --edition 2021 src/flutter.rs`.

verify: `cd /c/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo check --lib 2>&1 | tail -2` -> `Finished`, no `error`.

### step 2 - Rust `android_device_scripts` (android.rs) - exec: mechanical
File: `src-tauri/src/android.rs`.

2a. Anchor (keep it):
```
    std::fs::write(&path, png).map_err(|err| api_error("save_failed", err.to_string()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
```
Insert between the `}` and `#[cfg(test)]`:
```rust
/// Where `android_device_scripts` writes the two scripts. The shell user owns `/data/local/tmp`.
const LAUNCH_SCRIPT_PATH: &str = "/data/local/tmp/cowbell-launch.sh";
const LOGCAT_SCRIPT_PATH: &str = "/data/local/tmp/cowbell-logcat.sh";
const SCRIPT_TIMEOUT: Duration = Duration::from_secs(10);
/// Device side, for package `$1`: resolves the launcher component that is
/// enabled now (an `activity-alias` may be toggled at runtime), then starts
/// it and waits for the first frame. Android Studio starts the app the same
/// way; `monkey` is a test tool. No `'` and no `\`: `echo '...'` writes it.
const LAUNCH_SCRIPT: &str = "c=$(cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER $1 | tail -n 1); am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n $c";
/// Device side, for package `$1`: waits until the package exists, then
/// follows every process of its uid (Android Studio's `package:mine`), so a
/// restart or a crash stays in the log. Coloured by priority, with time, pid,
/// tid and tag. `-T 1` starts at the newest line. No `'` and no `\`.
// shortcut: the uid is read once; a reinstall under a new uid (uninstall first) needs another Play.
const LOGCAT_SCRIPT: &str = "p=$1; echo Waiting for $p...; until u=$(pm list packages -U $p | grep \"package:$p \" | sed \"s/.*uid://\"); [ -n \"$u\" ]; do sleep 1; done; echo $p uid $u; exec logcat -v color,threadtime --uid=$u -T 1";

/// The device paths of the scripts that Android Play types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AndroidScripts {
    pub launch: String,
    pub logcat: String,
}

/// Writes both scripts to the device and returns their paths. The typed
/// lines are `adb -s <id> shell sh <path> <package>`: no `$`, `;` or quote,
/// so PowerShell, cmd and a POSIX shell read them the same.
#[tauri::command]
pub async fn android_device_scripts(device_id: String) -> Result<AndroidScripts, ApiError> {
    check_device_id(&device_id)?;
    let adb = resolve_adb_from_env().ok_or_else(|| {
        api_error(
            "adb_not_found",
            "adb was not found; install Android SDK platform-tools",
        )
    })?;
    for (script, path) in [
        (LAUNCH_SCRIPT, LAUNCH_SCRIPT_PATH),
        (LOGCAT_SCRIPT, LOGCAT_SCRIPT_PATH),
    ] {
        let mut cmd = AsyncCommand::new(&adb);
        // No host shell: this is one argument, and the device shell parses it.
        cmd.args([
            "-s",
            &device_id,
            "shell",
            &format!("echo '{script}' > {path}"),
        ]);
        run_capture(cmd, SCRIPT_TIMEOUT, "adb_timeout", "adb_failed").await?;
    }
    Ok(AndroidScripts {
        launch: LAUNCH_SCRIPT_PATH.to_string(),
        logcat: LOGCAT_SCRIPT_PATH.to_string(),
    })
}
```
Check that `Serialize` is imported in android.rs; if not, add `use serde::Serialize;` next to the existing serde import (or add it if there is none).

2b. Insert right after `    use super::*;` in `mod tests`:
```rust

    #[test]
    fn device_scripts_fit_in_single_quotes() {
        for script in [LAUNCH_SCRIPT, LOGCAT_SCRIPT] {
            assert!(!script.contains(['\'', '\\']));
        }
        for path in [LAUNCH_SCRIPT_PATH, LOGCAT_SCRIPT_PATH] {
            assert!(path
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | '_')));
        }
    }
```
Note: the Rust string `\"` in LOGCAT_SCRIPT is a Rust escape for `"`; the resulting string has `"` and no backslash, so the test above holds.

Then `cd src-tauri && rustfmt --edition 2021 src/android.rs`.

verify: `cargo check --lib 2>&1 | tail -2` -> `Finished`.

### step 3 - Register both commands (lib.rs) - exec: mechanical
File: `src-tauri/src/lib.rs`. `            flutter::flutter_run_alive,` -> add a new line after it `            flutter::android_run_info,`. `            android::android_screenshot,` -> add after it `            android::android_device_scripts,`. Do NOT rustfmt lib.rs.

verify: `cargo check --lib 2>&1 | tail -2` -> `Finished`. (The main session runs the batched `cargo test` afterwards; do not run it.)

### step 4 - TS wrappers (flutterApi.ts) - exec: mechanical
File: `src/flutter/flutterApi.ts`.

4a. `  /** "android": a native Android project. The run toolbar then hides Play and flavors. */` -> `  /** "android": a native Android project. The run toolbar then hides flavors, and Play builds and installs with Gradle. */`

4b. After the `flutterRunAlive` function (its closing `}`), insert:
```ts

export interface AndroidRunInfo {
  /** The Gradle module folder that builds the APK: Play runs `:<module>:installDebug`. */
  module: string;
  /** The package that Play starts and the log tab follows. */
  applicationId: string;
}

/** The module and package for native Android Play. Rejects `gradlew_not_found`, `application_id_not_found` and `bad_application_id`. */
export function androidRunInfo(dir: string): Promise<AndroidRunInfo> {
  return invoke<AndroidRunInfo>("android_run_info", { dir });
}

export interface AndroidScripts {
  /** Device path of the script that starts the app: `sh <launch> <package>`. */
  launch: string;
  /** Device path of the script that follows the app's log: `sh <logcat> <package>`. */
  logcat: string;
}

/** Writes the launch and log scripts to the device and resolves their paths there. Rejects `adb_not_found`, `adb_failed` and `adb_timeout`. */
export function androidDeviceScripts(deviceId: string): Promise<AndroidScripts> {
  return invoke<AndroidScripts>("android_device_scripts", { deviceId });
}
```
verify: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit` -> no output.

### step 5 - Command builders and validators + tests (runState.ts) - exec: mechanical
Files: `src/flutter/runState.ts`, `tests/unit/flutterRunState.test.ts`.

5a. runState.ts: insert after the `isValidDeviceId` function (before the `/** adb entries in adb order` comment):
```ts
const PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

/** Mirrors `flutter.rs::is_valid_package`. Typed into a shell on Android Play. */
export function isValidPackage(id: string): boolean {
  return PACKAGE_PATTERN.test(id);
}

const MODULE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

/** Mirrors `flutter.rs::is_safe_module`. Typed into a shell on Android Play. */
export function isValidModule(name: string): boolean {
  return MODULE_PATTERN.test(name);
}

const DEVICE_PATH_PATTERN = /^\/[A-Za-z0-9._/-]+$/;

/** A device path from `androidDeviceScripts`. Typed into a shell, so check it first. */
export function isValidDevicePath(path: string): boolean {
  return DEVICE_PATH_PATTERN.test(path);
}

/** Android Play: install the debug APK on `deviceId` only (`ANDROID_SERIAL`;
 * Gradle otherwise installs on every device), then start the app with the
 * device launch script. `cmd /d /c` or `sh -c` gives `&&` one meaning in
 * PowerShell 5.1, pwsh, cmd and a POSIX shell. Check each value with
 * `isValidDeviceId`, `isValidModule`, `isValidPackage` and `isValidDevicePath` first. */
// shortcut: Git Bash or nu as the Windows pane shell breaks `cmd /d /c` (MSYS rewrites `/c`); add a per-shell form when a user runs one.
export function androidPlayCommand(
  windows: boolean,
  deviceId: string,
  module: string,
  applicationId: string,
  launchScript: string,
): string {
  const launch = `adb -s ${deviceId} shell sh ${launchScript} ${applicationId}`;
  // No space before the first `&&`: cmd keeps it in the `set` value.
  if (windows) return `cmd /d /c "set ANDROID_SERIAL=${deviceId}&& .\\gradlew.bat :${module}:installDebug && ${launch}"`;
  // `bash ./gradlew`: a checkout can lose the exec bit, and older wrappers use bash syntax.
  return `sh -c 'ANDROID_SERIAL=${deviceId} bash ./gradlew :${module}:installDebug && ${launch}'`;
}

/** The log tab's line: runs the device script from `androidDeviceScripts`. No `$`, `;` or quote. */
export function logcatCommand(deviceId: string, logcatScript: string, applicationId: string): string {
  return `adb -s ${deviceId} shell sh ${logcatScript} ${applicationId}`;
}

```

5b. Test file: in the import list from `../../src/flutter/runState` (check the real relative path in the file), add `androidPlayCommand,` before `filterFlavors,`; add `isValidDevicePath,` `isValidModule,` `isValidPackage,` `logcatCommand,` after `isValidFlavor,`. Append at the end of the file:
```ts

describe("android play", () => {
  it("Windows wraps the chain in cmd /c, with the serial before gradlew.bat", () => {
    expect(androidPlayCommand(true, "RF8W3085JEW", "app", "app.notes.dev", "/data/local/tmp/cowbell-launch.sh")).toBe(
      'cmd /d /c "set ANDROID_SERIAL=RF8W3085JEW&& .\\gradlew.bat :app:installDebug && adb -s RF8W3085JEW shell sh /data/local/tmp/cowbell-launch.sh app.notes.dev"',
    );
  });

  it("macOS wraps the chain in sh -c and runs gradlew with bash", () => {
    expect(androidPlayCommand(false, "emulator-5554", "androidApp", "com.voicetranscriber", "/data/local/tmp/cowbell-launch.sh")).toBe(
      "sh -c 'ANDROID_SERIAL=emulator-5554 bash ./gradlew :androidApp:installDebug && adb -s emulator-5554 shell sh /data/local/tmp/cowbell-launch.sh com.voicetranscriber'",
    );
  });

  it("the log line has no shell metacharacters", () => {
    const line = logcatCommand("RF8W3085JEW", "/data/local/tmp/cowbell-logcat.sh", "app.notes.dev");
    expect(line).toBe("adb -s RF8W3085JEW shell sh /data/local/tmp/cowbell-logcat.sh app.notes.dev");
    expect(line).not.toMatch(/[$;&|<>'"`%^]/);
  });

  it("accepts only shell-safe packages, modules and device paths", () => {
    for (const id of ["app.notes.dev", "com.voicetranscriber", "com.a_b.c1"]) expect(isValidPackage(id)).toBe(true);
    for (const id of ["notes", "com..x", "1com.x", "com.x;rm", "com.x.$suffix", "com.x y", ""]) expect(isValidPackage(id)).toBe(false);
    for (const m of ["app", "androidApp", "my-app_2"]) expect(isValidModule(m)).toBe(true);
    for (const m of ["", "-x", "a b", "a;b", ":app"]) expect(isValidModule(m)).toBe(false);
    expect(isValidDevicePath("/data/local/tmp/cowbell-launch.sh")).toBe(true);
    for (const p of ["", "tmp/x", "/tmp/a b", "/tmp/a;b", "/tmp/$x"]) expect(isValidDevicePath(p)).toBe(false);
  });
});
```
verify: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/flutterRunState.test.ts` -> all pass (20 expected; the baseline was 16).

### step 6 - Wire Play, titles and the logcat tab (appFlutterRun.ts, runToolbar.ts, runToolbar.test.ts) - exec: mechanical (stop and report if an anchor does not match)
Files: `src/appFlutterRun.ts`, `src/ui/runToolbar.ts`, `tests/unit/ui/runToolbar.test.ts`.

6a. Imports: in the `./flutter/flutterApi` import add (keep alphabetical-ish) `androidDeviceScripts,` and `androidRunInfo,` and the types `type AndroidRunInfo,` `type AndroidScripts,`. In the `./flutter/runState` import add `androidPlayCommand,` `isValidDevicePath,` `isValidModule,` `isValidPackage,` `logcatCommand,`. Add `import { MODIFIER_CONTROL } from "./input/keymap";`. Reuse existing imports (`errorMessage`, `showErrorNotice`, `api`, `sleep`, `keyEvent`, `SHELL_STARTUP_GRACE_MS`) if present; add any that are missing from their existing source modules.

6b. After `const ALIVE_POLL_MS = 3000;` add:
```ts
/** The shell needs a moment after Ctrl+C before it reads a new line. */
const LOGCAT_RESTART_MS = 300;
/** Android Play types a different line on Windows (`androidPlayCommand`). */
const IS_WINDOWS = typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
```

6c. After `const playedAt = new Map<string, number>();` add:
```ts
/** workspace id -> the pane of its logcat tab (Android Play). */
const logPanes = new Map<string, string>();
```

6d. In `render()`: replace the line `  let playTitle = \`Run on ${device?.name ?? "the selected device"}\`;` with
```ts
  const android = project.kind === "android";
  let playTitle = `${android ? "Build and install on" : "Run on"} ${device?.name ?? "the selected device"}`;
```
Replace `    playTitle = "Starting flutter run…";` with `    playTitle = android ? "Starting the Gradle build…" : "Starting flutter run…";`. Replace `    playVisible: project.kind === "flutter",` with `    playVisible: true,`.

6e. In `play()`: replace the guard `  if (playing || !project || project.kind !== "flutter" || !activeWorkspaceId || !appState.snapshot) return;` with `  if (playing || !project || !activeWorkspaceId || !appState.snapshot) return;`.

6f. In `play()`, replace
```ts
  try {
    let paneId: string;
```
with
```ts
  try {
    let command = `flutter run -d ${device.id}${flavor ? ` --flavor ${flavor}` : ""}`;
    let runInfo: AndroidRunInfo | null = null;
    let scripts: AndroidScripts | null = null;
    if (projectInfo.kind === "android") {
      try {
        runInfo = await androidRunInfo(projectInfo.dir);
        scripts = await androidDeviceScripts(device.id);
      } catch (err) {
        showErrorNotice(errorMessage(err));
        return;
      }
      // Rust checks these, and a shell reads them next, so check again.
      if (!isValidModule(runInfo.module) || !isValidPackage(runInfo.applicationId)) {
        showErrorNotice(`Unsafe module or package: ${runInfo.module} ${runInfo.applicationId}`);
        return;
      }
      if (!isValidDevicePath(scripts.launch) || !isValidDevicePath(scripts.logcat)) {
        showErrorNotice(`Unsafe script path: ${scripts.launch} ${scripts.logcat}`);
        return;
      }
      command = androidPlayCommand(IS_WINDOWS, device.id, runInfo.module, runInfo.applicationId, scripts.launch);
    }
    let paneId: string;
```

6g. Replace `    if ((await api("pane.rename", { pane_id: paneId, label: "flutter" })) === undefined) return;` with `    if ((await api("pane.rename", { pane_id: paneId, label: runInfo ? "android" : "flutter" })) === undefined) return;` (keep the file's real indentation).

6h. Replace
```ts
    if (!(await sendToPane(paneId, [{ TextCommit: `flutter run -d ${device.id}${flavor ? ` --flavor ${flavor}` : ""}` }]))) return;
    if (!(await sendToPane(paneId, [keyEvent("Enter", 0)]))) return;
    onPlay(runs, workspaceId, paneId, projectInfo.dir, device.id);
    playedAt.set(workspaceId, Date.now());
  } finally {
```
with
```ts
    if (!(await sendToPane(paneId, [{ TextCommit: command }]))) return;
    if (!(await sendToPane(paneId, [keyEvent("Enter", 0)]))) return;
    onPlay(runs, workspaceId, paneId, projectInfo.dir, device.id);
    playedAt.set(workspaceId, Date.now());
    if (runInfo && scripts) {
      // Gradle exits after the install: no process to follow, stop or reload. "stopped" keeps the pane for the next Play.
      onStop(runs, workspaceId);
      await startLogcat(workspaceId, projectInfo.dir, device.id, runInfo.applicationId, scripts.logcat);
    }
  } finally {
```

6i. Insert this function right before `/** Opens a scrcpy window for the selected device.`:
```ts
/** Android Play's log tab: one per workspace, opened without focus and reused by the next Play. */
async function startLogcat(
  workspaceId: string,
  dir: string,
  deviceId: string,
  applicationId: string,
  logcatScript: string,
): Promise<void> {
  let paneId = logPanes.get(workspaceId);
  if (paneId) {
    // Ctrl+C ends the last logcat; at an idle prompt it clears the line. Esc is not safe: zsh reads Esc+a as Meta-a.
    if (!(await sendToPane(paneId, [keyEvent({ Char: "c" }, MODIFIER_CONTROL)]))) return;
    await sleep(LOGCAT_RESTART_MS);
  } else {
    // The reply carries the new tab's pane: `{ type: "tab_created", tab, root_pane }`.
    const created = await api<{ root_pane?: { pane_id?: string } }>("tab.create", {
      workspace_id: workspaceId,
      cwd: dir,
      focus: false,
      label: "logcat",
    });
    paneId = created?.root_pane?.pane_id;
    if (!paneId) {
      showErrorNotice("tab.create returned no pane id");
      return;
    }
    logPanes.set(workspaceId, paneId);
    await sleep(SHELL_STARTUP_GRACE_MS);
  }
  if (!(await sendToPane(paneId, [{ TextCommit: logcatCommand(deviceId, logcatScript, applicationId) }]))) return;
  await sendToPane(paneId, [keyEvent("Enter", 0)]);
}

```

6j. In `onSnapshot`, replace `  reconcile(runs, new Set(snapshot.panes.map((p) => p.pane_id)));` with
```ts
  const livePanes = new Set(snapshot.panes.map((p) => p.pane_id));
  reconcile(runs, livePanes);
  // A closed log tab: the next Android Play opens a new one.
  for (const [ws, paneId] of logPanes) if (!livePanes.has(paneId)) logPanes.delete(ws);
```

6k. runToolbar.ts: replace `  /** Play: Flutter projects only; a native Android project hides it. */` with `  /** Play. Every run project shows it; native Android Play builds and installs with Gradle. */`.

6l. runToolbar.test.ts: replace `    toolbar.render(view({ playVisible: false })); // a native Android project` with `    toolbar.render(view({ playVisible: false })); // Play hidden`.

verify: `cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/flutterRunState.test.ts tests/unit/ui/runToolbar.test.ts` -> no tsc output, all tests pass.

### step 7 - Wiki sync - exec: judgment (after steps 1-6 are green)
Files: `llm_wiki/areas/flutter-android.md`, `llm_wiki/CHANGELOG.md`, `llm_wiki/build-test.md`. STE style (one idea per sentence, active voice, code names verbatim). Use real line numbers from the final code.
- flutter-android.md: Key files add `android_run_info`, `read_android_run_info`, `manifest_modules` (flutter.rs); `android_device_scripts`, `LAUNCH_SCRIPT`, `LOGCAT_SCRIPT` (android.rs); `androidPlayCommand`, `logcatCommand`, `isValidPackage`, `isValidModule`, `isValidDevicePath` (runState.ts); `startLogcat`, `logPanes` (appFlutterRun.ts). Replace the line that says Cowbell does not install an APK: Android Play installs the debug APK with Gradle `installDebug`; scrcpy still installs an APK dropped on its window. State: an Android run entry is `stopped` right after Play; one logcat pane per workspace; the device holds `/data/local/tmp/cowbell-launch.sh` and `cowbell-logcat.sh`. Edges: the pane shell must find `adb` on `PATH`; Windows uses the `cmd /d /c` form; limits (flavors, `applicationIdSuffix`, uid read once). Add the new `shortcut:` markers.
- CHANGELOG.md: new top entry `## 2026-11-10 - native Android Play and logcat tab`.
- build-test.md: note that `cargo fmt --check` shows one diff, in `commands.rs` (observed 2026-11-10; `flutter.rs` and `android.rs` are clean).
- `code_map.md` needs no change.
verify: `grep -c "android_run_info\|android_device_scripts" llm_wiki/areas/flutter-android.md` -> 2 or more, and `head -6 llm_wiki/CHANGELOG.md` shows the new entry.

## Overall verify

`cd /c/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit && npx vitest run tests/unit/flutterRunState.test.ts tests/unit/ui/runToolbar.test.ts && cd src-tauri && cargo test --lib -- flutter:: android:: 2>&1 | grep "test result"`

## Live check (Windows, phone RF8W3085JEW)

`npm run tauri dev` (or the packaged exe). Open a workspace at `C:\Users\Reinaldo\AndroidStudioProjects\secret-gallery`, pick SM A145F, press Ctrl+Shift+F5. Expect: an "android" split pane ending in `BUILD SUCCESSFUL` and `Status: ok` from `am start -W`; the app opens on the phone; an unfocused "logcat" tab shows `Waiting for app.notes.dev...`, then `app.notes.dev uid N`, then coloured lines. Second Play: same pane reused, logcat restarts, no second tab, focus does not move. Repeat in `voice-transcriber-to-text` (module `androidApp`, package `com.voicetranscriber`).

## Known limits

Second Play during a running build queues another line. Flavors and a debug `applicationIdSuffix` are not supported (`installDebug` fails or `resolve-activity` finds nothing; the pane shows it). On macOS a second Play may lose a character in zsh because the existing reuse branch sends Esc first (`appFlutterRun.ts` reuse branch; affects Flutter too; not fixed here).
