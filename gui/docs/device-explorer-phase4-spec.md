# Spec: Device explorer phase 4 (write into App data)

## Header

**goal**: For a debug app, under `/data/data/<pkg>/…`, add Upload files, Upload folder, Sync folder here, drop to upload and delete. They run as the app through `run-as`. Files with the same name are replaced after a confirm popover that names the package, the folder and the items. Device root stays read-only. Shared storage keeps today's behavior.

**verify commands** (Git Bash, crate `herdr-gui`):
- `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo test -p herdr-gui --lib`
- `cd C:/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit`
- `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run`
- `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo clippy -p herdr-gui -- -D warnings 2>&1 | grep -E "device_explorer.rs|android_db.rs"`. Clippy fails elsewhere already. Expected: empty.
- `rustfmt --check --edition 2021 src/device_explorer.rs src/android_db.rs`. Never run `cargo fmt`, never run rustfmt on `lib.rs`, never run `npm run check`.
- Baselines (run today):
  - Rust lib: 421 tests, `device_explorer` 23.
  - vitest: 79 files, 985 tests, `deviceFiles.test.ts` 10.
  - rustfmt check: exit 0.
- Line endings (python byte check): all touched code files and `device-explorer.md`, `CHANGELOG.md`, `map.md`, `doc-mismatches.md`, `sqlite-inspector.md`, `usage-statusline.md` are LF. `llm_wiki/shortcut-markers.md` and `code_map.md` are **CRLF**.

**deliverables**
- Edit:
  - `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\android_db.rs`: 1 line, visibility only.
  - `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\device_explorer.rs`
  - `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\lib.rs`: 1 line, by hand.
  - `C:\Users\Reinaldo\Backend\herdr\gui\src\flutter\flutterApi.ts`
  - `C:\Users\Reinaldo\Backend\herdr\gui\src\android\deviceFiles.ts`
  - `C:\Users\Reinaldo\Backend\herdr\gui\src\deviceExplorer.ts`
  - `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\deviceFiles.test.ts`
- Wiki, all under `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\`: `areas\device-explorer.md`, `CHANGELOG.md`, `shortcut-markers.md`, `doc-mismatches.md`, `areas\sqlite-inspector.md` and `areas\usage-statusline.md`. The last two need line refs moved after the `lib.rs` line.
- No change: `map.md` (the route text still fits), `code_map.md` (no new file), CSS, the capabilities (an app command needs no ACL), `device-explorer.html`, `vite.config.ts`.
- Must stay untouched:
  - `src/links.ts`, `src/appTerminalMouse.ts`, `tests/unit/links.test.ts`, `src-tauri/src/commands.rs`, `llm_wiki/areas/workspace-ui.md`, `llm_wiki/settings.md`.
  - Their sha1 today:
    - `c7502415…` (links.ts)
    - `f18e2386…` (appTerminalMouse.ts)
    - `b428d05c…` (links.test.ts)
    - `f8441d84…` (commands.rs)
    - `b45becd1…` (workspace-ui.md)
    - `1a917d60…` (settings.md)
  - `CHANGELOG.md` already holds your uncommitted entries. Insert the new entry above them and change nothing else. Do not commit.

**contracts** (`ApiError {code, message}` is at `commands.rs:182-186`. Tauri maps snake_case to camelCase. An omitted `Option<String>` arrives as `None`.)

| Rust command (`device_explorer.rs`) | TS wrapper (`flutterApi.ts`) | Ok | Error codes |
|---|---|---|---|
| `android_pick_local(app, window, dir: String, kind: PushKind)` **new**, no device I/O | `androidPickLocal(dir, kind): Promise<string[] \| null>` | `Option<Vec<String>>`: the picked PC paths | `bad_local_name` |
| `android_push_dropped(device_id, dir, paths, package_name: Option<String>)` **changed** | `androidPushDropped(deviceId, dir, paths, packageName?)` | `PushedPaths` | existing, plus `not_debuggable`, plus `dest_exists` (app data: type clash), plus `push_failed` (mkdir, push, chmod, cp) |
| `android_delete_path(device_id, path, is_dir, package_name: Option<String>)` **changed** | `androidDeletePath(deviceId, path, isDir, packageName?)` | `()` | `bad_device_id`, `bad_device_path`, `protected_path` (also `/data/data/<pkg>`), `delete_failed` (carries the run-as text) |
| `android_list_dir`, `android_pull_path` | unchanged | — | now also `not_debuggable` (from `list_error`) |
| `android_push_paths` | unchanged, Shared storage only | — | — |

- App-data upload argv, in this order:
  1. `adb -s <id> shell run-as <pkg> ls -lAL '<dir>/'` (the existing `list_entries`)
  2. `shell mkdir -m 755 /data/local/tmp/cowbell-up-<nanos>` (no `-p`)
  3. `push <abs local…> <stage>/`
  4. `shell chmod -R go-w <stage>`
  5. `shell run-as <pkg> cp -r '<stage>/<n1>' … '<dir>/'`
  6. `shell rm -rf <stage>`. This runs whenever step 2 succeeded.
- Delete: `shell run-as <pkg> rm -f|-rf '<path>'`, then a `run-as` listing of the parent.
- `<pkg>` stays unquoted (`is_valid_package` guards it). Every device path is `sh_quote`d as one argv element. The stage name is a fixed pattern.

**edge cases** (live = SM-A145F, Android 15, adb 36.0.2)
- Release build: `run-as com.waze true` → `run-as: package not debuggable: com.waze`, exit 1 (live). The listing in step 1 fails before `mkdir`, so nothing is staged. `list_error` maps it to `not_debuggable` and keeps the text. There is no fallback.
- Unknown package: `run-as: unknown package: com.nope.nope`, exit 1 (live). It stays `list_failed`.
- File onto a folder: `cp: /data/data/com.simplr.rad.dev/cache/cw test dir//sub: Is a directory`, exit 1 (live). `type_clash` refuses it before staging. Folder onto a file was not run live; `type_clash` refuses that too.
- An existing file is replaced **in place**. Live: `a b.txt` held `two two` after the second round, and kept owner `u0_a1265` and mode `0666`.
- A folder merges. Live: the old `it's.txt` stayed, and the new `new.txt` was added.
- Names with a space or `'` survive `sh_quote` through `adb shell` (live: `cw test dir`, `a b.txt`, `it's.txt`).
- `rm -f` on a folder → `rm: …: Is a directory`, exit 1 (live). The stale-row guard of `rm_args` holds in app data too.
- `adb shell umask` is `000` (live). So `mkdir` without `-m` gives 0777, and pushed files are 0666.
- Package root delete: `is_deletable_app_path` refuses `/data/data/<pkg>`. In the page, every row is a child, so every row gets a trash icon.
- App data is case-sensitive. `existing_name` (case ignored) is for shared storage only.
- One write at a time: the `writing` flag (`deviceExplorer.ts:105`).

**counterintuitive**
1. `adb push` cannot write app data, and `run-as` cannot read the PC, so the copy needs two hops. The `runas_app` uid can read `shell_data_file` in `/data/local/tmp` (live: cp succeeded).
2. The quoting is the opposite of the pull. `cp` and `rm` go through `adb shell`, which joins the args and lets the device `sh` parse them again, so each path gets `sh_quote`. The pull passes a raw `exec-out` argument (phase 3 counterintuitive #1).
3. Without the chmod, the app gets world-writable files. In round 1 the copies landed as `-rw-rw-rw-`. In round 2, after `chmod -R go-w`, new files landed as `-rw-r--r--`.
4. The in-place replace keeps the inode. A running app that holds a database open sees the new bytes at once, which is why the popover warns for `databases` and `shared_prefs`.
5. Sync in App data cannot compare times, because the stage is new each time. It equals Upload folder (D5).
6. The confirm cannot live inside `android_push_paths`. Its picker runs in Rust, so the webview learns the names only after the push (D1).
7. The cp error text shows `//` because the target ends in `/`. That `/` is kept on purpose: cp fails if `dir` is not a folder.
8. The Rust test edits sit in the backend steps, as in phase 3 #8. `check_path`, `android_delete_path` and `android_push_dropped` change signature, so the old tests stop compiling.
9. `/data/local/tmp` holds 30 `temp<uuid>` files from 2024–2026. They look like Android Studio's own upload stages, left behind. This is my inference, not verified. Cowbell names its stage `cowbell-up-*` so you can find it.

**decisions** (default first)
- D1. **Confirm with item names.** Default: a new picker-only command `android_pick_local`, then `openConfirmPopover` with the names, then `android_push_dropped(…, packageName)`. Drop uses the same popover, anchored on the Upload files button.
  - Alternative: a native `tauri_plugin_dialog` OkCancel message in Rust after the picker. That needs no new command, but it gives a second confirm style and breaks the instruction to use `openConfirmPopover`.
  - Cost of the default: 1 command and 1 `lib.rs` line. Picked paths now cross IPC, with the same guards as dropped paths.
- D2. **Mechanism.** Default: staging + `run-as cp -r` (proven for files and trees, merge, replace, app owner). Alternative: `exec-in` (see the rejected alternative).
- D3. **Command shape.** Extend `android_push_dropped` and `android_delete_path` with `package_name`. `android_push_paths` stays Shared storage only, so `androidPushPaths` gets **no** `packageName`, unlike your brief. One guard chain stays: `check_path(dir, package)` → `push_name` → `run-as` listing → `type_clash` → stage.
- D4. **Replace semantics.** Same-name files are replaced, folders merge, nothing is deleted. A file/folder type clash is refused before staging (`dest_exists`). Names are not refused otherwise.
- D5. **Sync in App data** copies every file, like Upload folder, and its tooltip says so. Alternatives: hide Sync in App data, or `cp -p` with `-u`, which is not proven.
- D6. **Mode hygiene.** `mkdir -m 755` plus `chmod -R go-w` on the stage. The alternative is to keep 0666 files in app data.
- D7. **Non-debuggable.** `list_error` maps "not debuggable" to `not_debuggable` with adb's text. The failure always comes from the first `run-as` call, with no fallback, no `su` and no root.
- D8. **Delete.** Only `/data/data/<pkg>` is refused. `databases`/`shared_prefs` and their files can be deleted, and the popover warns for them.
- D9. **No force-stop.** The popover says "The app may be running". Alternative: force-stop like `android_push_database`. You did not ask for it.
- D10. **Stage name.** Nanoseconds, and `mkdir` without `-p`. A collision fails, and the cleanup runs only after our own `mkdir` succeeded, so it never removes another stage.
- D11. **Busy text.** "Another upload, sync or delete is running. Try again when it ends", one text for drop and the buttons. It was "Drop again…".
- D12. **"Writable by section."** No new TS helper: `TreeRoot.writable` already does it (one word in `appRoot`), so there is no vitest for it. The confirm builder is tested.

**risks**
1. **A running app can corrupt data.** `cp` truncates and rewrites in place, so a live SQLite or prefs file can be corrupted, or the app can overwrite it. Mitigation: the `liveStateWarning` text in the upload and delete popovers.
2. **Staging leftovers.** A killed Cowbell, an unplug, or an adb timeout after `mkdir` can leave `/data/local/tmp/cowbell-up-*`. The `rm -rf` runs on every in-process path (push, chmod or cp failure, and timeouts after `mkdir`). An unplug makes that `rm` fail too. Manual fix: `adb shell rm -rf /data/local/tmp/cowbell-up-*`. A `// shortcut:` marker records this.
3. **Partial copy.** A timeout kill stops only adb, so the device `cp` can go on while the stage is removed. A cp error (for example, a full disk) leaves the items copied so far. The error text says so.
4. **Stdin/quoting injection.**
   - No stdin path is used (`exec-in` was rejected).
   - The package is validated. Each device path is one `sh_quote`d element.
   - The stage is a fixed pattern. Local paths go to `adb push` as argv, with no shell.
   - Picked and dropped paths must exist and pass `push_name`.
   - The staged files are readable by the shell user while they are staged.
5. **Symlinks.**
   - `ls -L` shows a link to a folder as a folder, so an upload into it writes through the link as the app uid. The app's own rights bound it; for example, `lib` → `/data/app/…` fails with Permission denied.
   - `rm -rf '<link>'` removes the link, not its target.
   - `com.simplr.rad.dev` has no links (phase 3).
6. **Space.** A stage needs a full second copy on `/data` while the upload runs.

**rejected alternative**: `printf … | adb exec-in run-as <pkg> sh -c "cat > '<dest>'"`. It works live for one file: the app owns it, mode 0666. It lost because:
- It handles files only. A tree needs one `mkdir` plus one stream per file.
- The device path must sit inside the `sh -c` string, which is a second quoting layer.
- `cat >` truncates the old file before the stream starts, so a broken stream destroys the old content.
- Staging uses 6 adb calls for any tree and touches app data only after the full push succeeds.

**acceptance**
- Offline (the overall verify at the end), expected:
  - Rust lib **427** (`device_explorer` 23 → **29**).
  - vitest **79 files, 990** (`deviceFiles` 10 → **15**).
  - tsc exit 0, the clippy grep empty, rustfmt exit 0.
  - `grep -c "\.innerHTML" src/deviceExplorer.ts` = 0.
  - The 6 off-limits sha1 values unchanged.
- adb-level, read-only:
  - `"$ADB" -s RF8W3085JEW shell run-as com.waze true` → `run-as: package not debuggable: com.waze`.
  - `"$ADB" -s RF8W3085JEW shell ls /data/local/tmp | grep cowbell-up` → empty after every upload.
- Live, run by you (about 15 min): `npm run tauri dev`, then Explorer on the SM-A145F, App data → `com.simplr.rad.dev`.
  1. The badge says "Read and write" (green). The 3 upload buttons are on, and every row has a trash icon.
  2. In `cache`, use Upload files with a test file. The popover reads "Upload <name> into com.simplr.rad.dev/cache?" plus the names and "Files with the same name are replaced. The app may be running." Press Upload: the row appears. `run-as com.simplr.rad.dev ls -l '/data/data/com.simplr.rad.dev/cache/'` shows owner `u0_a1265` and `-rw-r--r--`.
  3. Upload the same name with new content. It is replaced, and `run-as … sha1sum` equals the PC sha1.
  4. Drop a folder on the pane in `cache`. The overlay reads "Drop to upload to com.simplr.rad.dev/cache". The popover lists the names, and the folder merges.
  5. Open `databases` and press Upload files. The popover adds "A running app can overwrite or corrupt databases and shared_prefs. Stop the app first." Cancel.
  6. Upload a file whose name is an existing folder. You get the `dest_exists` "file on one side and a folder on the other" error, and no `cowbell-up-*` folder appears.
  7. Delete the test items. The popover reads "… deleted from com.simplr.rad.dev on SM-A145F", and the rows go.
  8. Regression: in Shared storage, drop an existing file → `dest_exists`. Device root stays orange and read-only. Drop during a long upload → "Another upload, sync or delete is running. Try again when it ends".

**ui direction** (from your brief)
- **Write state:** follows the tree section. Shared storage and App data are "Read and write" (`.fx-rw`). Device root is "Read-only" (`.db-dirty`).
- **Popover (upload):**
  - titlePrefix "Upload "
  - titleName: the one name, or "N items"
  - titleSuffix " into <pkg>/<path>?"
  - detail: up to 5 names, then "and N more", then ". Files with the same name are replaced. The app may be running.", plus the live-state warning when it applies
  - confirmLabel "Upload". Cancel keeps focus.
- **Popover (delete):** the existing text, with "from <pkg> on <device>", plus the warning.
- **Anchors:** the clicked toolbar button. For a drop, the Upload files button. The popover clamps itself to the window.
- **Drop overlay:** "Drop to upload to <pkg>/<path>" in App data.
- **Errors:** the existing error bar, unchanged otherwise.

**smallest-change check**
- Step 1: `adb_shell` already runs an `adb shell` that prints nothing on success. Visibility beats a copy.
- Step 2: the write rules are small pure functions, tested once. `check_path` gains a package, so one guard serves both sections. `push_name` drops to the readable rule, because `dir` is checked already.
- Step 3: the picker is moved, not copied (`pick_locals`). `push_locals` keeps one chain, and the app branch is one function plus its stage helper.
- Step 4: the command must be registered.
- Steps 5–6: the typed-wrapper and pure-helper conventions.
- Step 7: existing popover, flags and classes. `upload` absorbs the old `dropUpload` body.
- Step 8: tests for the new helpers.
- Step 9: the wiki rules require it.

**verified live** (Git Bash, `export MSYS_NO_PATHCONV=1; ADB=C:/Users/Reinaldo/AppData/Local/Android/sdk/platform-tools/adb.exe`, device `RF8W3085JEW`)
- **Read-only probes:**
  - `adb version` → 36.0.2-14143358.
  - `shell getprop ro.build.version.release` → 15.
  - `shell run-as com.simplr.rad.dev id` → `uid=11265(u0_a1265) … context=u:r:runas_app:s0:c241,c260,c512,c768`. `pwd` → `/data/user/0/com.simplr.rad.dev`.
  - `shell umask` → `000`.
  - `shell ls -ldZ /data/local/tmp` → `drwxrwx--x shell shell u:object_r:shell_data_file:s0`.
  - `run-as com.waze true` → not debuggable, exit 1. `run-as com.nope.nope true` → unknown package, exit 1.
  - `echo hi | adb exec-in sh -c 'cat >/dev/null'` → exit 0. `exec-in` exists, though `adb help` does not list it.
- **Round 1** (`STAGE=/data/local/tmp/cowbell-up-1761818000001`):
  - `shell mkdir "'$STAGE'"` → exit 0, mode `drwxrwxrwx`.
  - `push "<pc>/cw test dir" "<pc>/cw-file.txt" "$STAGE/"` → "4 files pushed", files `-rw-rw-rw-`, folders `drwxrwxr-x`.
  - `shell run-as com.simplr.rad.dev cp -r "'$STAGE/cw test dir'" "'$STAGE/cw-file.txt'" "'/data/data/com.simplr.rad.dev/cache/'"` → exit 0. Copies are `u0_a1265 u0_a1265_cache u:object_r:app_data_file:s0:c241,c260,c512,c768`, mode `-rw-rw-rw-`. `cat` of `it's.txt` → `quote`.
- **Round 2** (`STAGE=…-1761818000002`):
  - `shell mkdir -m 755 "'$STAGE'"` → exit 0.
  - Pushed the changed tree.
  - `shell chmod -R go-w "'$STAGE'"` → exit 0. Files `-rw-r--r--`, folders `drwxr-xr-x`.
  - The same `cp -r` → exit 0. `a b.txt` = `two two`, still `-rw-rw-rw-` (replaced in place). `it's.txt` kept. `new.txt` new, `-rw-r--r--`. `cw-file.txt` = `v2 longer`.
- **Clash:** pushed the PC file `sub` into the stage. `run-as … cp -r "'$STAGE/sub'" "'…/cache/cw test dir/'"` → `cp: /data/data/com.simplr.rad.dev/cache/cw test dir//sub: Is a directory`, exit 1.
- **exec-in write:** `printf 'execin\n' | adb exec-in run-as com.simplr.rad.dev sh -c "cat > '/data/data/com.simplr.rad.dev/cache/cw-execin.txt'"` → exit 0. The file is owned by `u0_a1265`, `-rw-rw-rw-`, content `execin`.
- **Blocked:** a combined command that also held `run-as com.waze cp -r … '/data/data/com.waze/'` was denied by the permission check before it ran. Nothing in it ran, and I did not retry it.
- **Delete and cleanup:**
  - `run-as … rm -f "'…/cache/cw test dir'"` → `rm: …: Is a directory`, exit 1.
  - `rm -f` of `cw-file.txt` and of `cw-execin.txt` → exit 0.
  - `rm -rf "'…/cache/cw test dir'"` → exit 0.
  - `shell rm -rf` of both stages → exit 0.
- **Cleanup listing:**
  - `cache/` again holds only `com.google.android.gms.maps.volley`, `cronet-cache--583374438`, `map_cache.canary`, `print.pdf`, `share_plus`, `temp-pdf`.
  - `/data/local/tmp` holds no `cowbell-up-*`. `device-explorer/` predates this session and was not touched.
  - The PC-side test files are in `C:\Users\Reinaldo\AppData\Local\Temp\claude\C--Users-Reinaldo-Backend-herdr\a665484b-73a3-46f8-a191-7868b0925429\scratchpad\cw-src` and `…\scratchpad\cw-clash`.

**not verified**
- The whole UI, and invoking the new command through Tauri.
- Non-ASCII names through `cp`.
- Pushing an empty PC folder (adb may skip it, and then `cp` fails "No such file").
- A folder onto a file.
- A debuggable app with a `lib` link.
- A running app during a databases upload.
- A stage-name collision.

---

## Steps

### step 1 — share `adb_shell`
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\android_db.rs`
- **edit**: line 367 `async fn adb_shell(` → `pub(crate) async fn adb_shell(`
- **lines**: 2
- **exec**: mechanical. Exact text, same line.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && grep -c "^pub(crate) async fn adb_shell(" src/android_db.rs && rustfmt --check --edition 2021 src/android_db.rs`. Expected: `1`, then exit 0.

### step 2 — write rules (pure) and their tests
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\device_explorer.rs`
- **edit**:
  - (a) Lines 1-3, the module doc, become (still 3 lines, so the markers keep `:23,:25,:27`):
    ```rust
    //! Device explorer: browse an adb device (shared storage, a debug app's data
    //! through `run-as`, the device root), copy items to the PC, and upload into
    //! or delete from shared storage and app data.
    ```
  - (b) After the end of `is_app_path` (anchor `            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))\n}`), insert:
    ```rust

    /// An app-data path that `android_delete_path` may remove: inside the app's
    /// data folder, never `/data/data/<package>` itself.
    pub fn is_deletable_app_path(package: &str, path: &str) -> bool {
        is_app_path(package, path) && path != format!("/data/data/{package}")
    }
    ```
  - (c) In the `rm_args` doc: `` (`is_valid_device_path`), so `rm` `` → `` (`check_path`), so `rm` ``. After the closing `}` of `rm_args` (anchor `        sh_quote(path),\n    ]\n}`), insert:
    ```rust

    /// `adb shell` arguments for a delete: `rm_args`, behind `run-as <package>`
    /// in app data. `is_valid_package` guards the unquoted package.
    pub fn delete_args(package: Option<&str>, path: &str, is_dir: bool) -> Vec<String> {
        let mut args = match package {
            Some(package) => vec!["run-as".to_string(), package.to_string()],
            None => Vec::new(),
        };
        args.extend(rm_args(path, is_dir));
        args
    }
    ```
  - (d) `push_name`: replace its doc and body with:
    ```rust
    /// The device name for a picked local path: its last part. `None` for a
    /// drive root such as `D:\` (adb would push the whole drive), a relative
    /// path (it could start with `-`), a name that is not valid Unicode, or a
    /// name that makes `<dir>/<name>` an invalid device path. `dir` passed
    /// `check_path` (shared storage or app data), so the readable rule checks
    /// only the name. The explorer must be able to list and delete what it pushes.
    pub fn push_name(dir: &str, local: &Path) -> Option<String> {
        let name = local.file_name()?.to_str()?;
        (local.is_absolute() && is_readable_device_path(&format!("{dir}/{name}")))
            .then(|| name.to_string())
    }
    ```
  - (e) After `existing_name` (anchor `                .any(|e| e.name.to_lowercase() == n.to_lowercase())\n        })\n        .map(String::as_str)\n}`), insert:
    ```rust

    /// The first local name that `entries` holds as the other type, with the
    /// exact case (app data is case-sensitive, unlike shared storage). `cp -r`
    /// cannot put a file on a folder (live: `Is a directory`) or a folder on a
    /// file. `is_dir` runs beside `names`.
    pub fn type_clash<'a>(names: &'a [String], is_dir: &[bool], entries: &[DeviceEntry]) -> Option<&'a str> {
        names
            .iter()
            .zip(is_dir)
            .find(|&(name, &dir)| entries.iter().any(|e| e.name == *name && e.is_dir != dir))
            .map(|(name, _)| name.as_str())
    }

    /// The staging folder of one app-data upload: a fixed pattern and a clock
    /// number, never a name from the PC. `android_db` stages at
    /// `cowbell-<package>.sqlite`, and a package name holds no `-`.
    pub fn staging_dir(stamp: u128) -> String {
        format!("/data/local/tmp/cowbell-up-{stamp}")
    }

    /// `adb shell` arguments that copy the staged items into `dir` as the app:
    /// `run-as <package> cp -r '<stage>/<name>'… '<dir>/'`. adb joins them for
    /// the device `sh`, so each path is `sh_quote`d, unlike the raw `exec-out`
    /// pull. The trailing `/` makes cp fail when `dir` is not a folder.
    pub fn cp_args(package: &str, stage: &str, names: &[String], dir: &str) -> Vec<String> {
        let mut args = vec![
            "run-as".to_string(),
            package.to_string(),
            "cp".to_string(),
            "-r".to_string(),
        ];
        args.extend(names.iter().map(|n| sh_quote(&format!("{stage}/{n}"))));
        args.push(sh_quote(&format!("{dir}/")));
        args
    }
    ```
  - (f) `check_path`: old `fn check_path(path: &str) -> Result<(), ApiError> {\n    if is_valid_device_path(path) {` → new:
    ```rust
    /// Push and delete: a shared storage path, or with `package` a path inside
    /// that app's data folder (`run-as`).
    fn check_path(path: &str, package: Option<&str>) -> Result<(), ApiError> {
        let ok = match package {
            Some(package) => is_app_path(package, path),
            None => is_valid_device_path(path),
        };
        if ok {
    ```
    Callers, for now: `check_path(&dir)?;` (2×) → `check_path(&dir, None)?;`, and `check_path(&path)?;` → `check_path(&path, None)?;`.
  - (g) `list_error`: old `        "permission_denied"\n    } else {\n        "list_failed"` → new:
    ```rust
            "permission_denied"
        } else if text.contains("not debuggable") {
            // live: `run-as: package not debuggable: com.waze`. The text stays; no fallback.
            "not_debuggable"
        } else {
            "list_failed"
    ```
  - (h) Before the final `}` of `mod tests`, insert:
    ```rust

        #[test]
        fn staging_dirs_follow_one_fixed_pattern() {
            let stage = staging_dir(1_761_818_000_001);
            assert_eq!(stage, "/data/local/tmp/cowbell-up-1761818000001");
            assert!(is_readable_device_path(&stage));
            assert!(!is_valid_device_path(&stage));
        }

        #[test]
        fn cp_args_quote_each_path_for_the_device_shell() {
            let names = ["cw test dir".to_string(), "it's $(id).txt".to_string()];
            assert_eq!(
                cp_args("com.simplr.rad.dev", "/data/local/tmp/cowbell-up-1", &names, "/data/data/com.simplr.rad.dev/cache"),
                [
                    "run-as",
                    "com.simplr.rad.dev",
                    "cp",
                    "-r",
                    "'/data/local/tmp/cowbell-up-1/cw test dir'",
                    r"'/data/local/tmp/cowbell-up-1/it'\''s $(id).txt'",
                    "'/data/data/com.simplr.rad.dev/cache/'",
                ]
            );
        }

        #[test]
        fn delete_args_run_as_the_app_in_app_data() {
            assert_eq!(
                delete_args(None, "/sdcard/Download/a b.txt", false),
                ["rm", "-f", "'/sdcard/Download/a b.txt'"]
            );
            assert_eq!(
                delete_args(Some("com.simplr.rad.dev"), "/data/data/com.simplr.rad.dev/cache/it's dir", true),
                ["run-as", "com.simplr.rad.dev", "rm", "-rf", r"'/data/data/com.simplr.rad.dev/cache/it'\''s dir'"]
            );
        }

        #[test]
        fn app_delete_keeps_the_package_folder() {
            let pkg = "com.simplr.rad.dev";
            for ok in [
                "/data/data/com.simplr.rad.dev/databases",
                "/data/data/com.simplr.rad.dev/shared_prefs",
                "/data/data/com.simplr.rad.dev/files/a b.txt",
            ] {
                assert!(is_deletable_app_path(pkg, ok), "{ok}");
            }
            for bad in [
                "/data/data/com.simplr.rad.dev",
                "/data/data/com.simplr.rad.dev/",
                "/data/data/com.simplr.rad.devx/x",
                "/data/data/com.waze/files",
                "/data/data/com.simplr.rad.dev/../com.waze",
            ] {
                assert!(!is_deletable_app_path(pkg, bad), "{bad:?}");
            }
            assert!(!is_deletable_app_path("x; id", "/data/data/x; id/files"));
        }

        #[test]
        fn type_clash_needs_the_same_name_and_the_other_type() {
            let entries = parse_ls("total 1\ndrwxrwx--x 2 u0_a1265 u0_a1265 3452 2026-10-30 18:01 sub\n-rw-rw---- 1 u0_a1265 u0_a1265 4 2026-10-30 18:01 a.txt\n").unwrap();
            let names = ["a.txt".to_string(), "sub".to_string()];
            assert_eq!(type_clash(&names, &[false, true], &entries), None);
            assert_eq!(type_clash(&names, &[false, false], &entries), Some("sub"));
            assert_eq!(type_clash(&names, &[true, true], &entries), Some("a.txt"));
            // app data is case-sensitive: `SUB` is another name
            assert_eq!(type_clash(&["SUB".to_string()], &[false], &entries), None);
        }

        #[test]
        fn run_as_errors_keep_their_text() {
            // live (SM-A145F): stderr of `run-as com.waze …`, exit 1
            let err = list_error("run-as: package not debuggable: com.waze".into());
            assert_eq!(
                (err.code.as_str(), err.message.as_str()),
                ("not_debuggable", "run-as: package not debuggable: com.waze")
            );
            assert_eq!(list_error("run-as: unknown package: com.nope.nope".into()).code, "list_failed");
            assert_eq!(
                shell_failure(false, b"", b"run-as: package not debuggable: com.waze\n").as_deref(),
                Some("run-as: package not debuggable: com.waze")
            );
        }
    ```
  - Then run `rustfmt --edition 2021 src/device_explorer.rs` on this file only.
- **lines**: about 190
- **exec**: judgment. There are many anchors in a 1461-line file, plus rustfmt. A non-test build warns that `is_deletable_app_path`, `delete_args`, `type_clash`, `staging_dir` and `cp_args` are unused until step 3. That is expected.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo test -p herdr-gui --lib device_explorer 2>&1 | grep "test result"`. Expected: `ok. 29 passed; 0 failed`.

### step 3 — commands: picker split, app-data push, app-data delete
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\device_explorer.rs`
- **edit**:
  - (a) Imports:
    - `use std::time::Duration;` → `use std::time::{Duration, SystemTime, UNIX_EPOCH};`
    - In the `crate::android_db::{…}` list, add `adb_shell` after `adb_path`.
  - (b) Replace everything from the doc line `/// Pushes PC files, or one PC folder, into the device folder \`dir\`. A native` through the closing `}` of `push_locals` (the one after `        summary: pull_summary(&out.stdout, &out.stderr),\n    })`) with:
    ```rust
    /// The native picker of the upload buttons: files, or one folder for Folder
    /// and Sync. `dir` only names the target in the title. `Ok(None)` when the
    /// user cancels.
    fn pick_locals(
        app: &tauri::AppHandle,
        window: &tauri::WebviewWindow,
        dir: &str,
        kind: PushKind,
    ) -> Result<Option<Vec<PathBuf>>, ApiError> {
        let dialog = app.dialog().file().set_parent(window);
        let picked = match kind {
            PushKind::Files => dialog
                .set_title(format!("Upload files to {dir}"))
                .blocking_pick_files(),
            PushKind::Folder => dialog
                .set_title(format!("Upload a folder to {dir}"))
                .blocking_pick_folder()
                .map(|p| vec![p]),
            // `Drop` never arrives here: serde cannot read it.
            PushKind::Sync | PushKind::Drop => dialog
                .set_title(format!(
                    "Sync a folder into {dir}. Nothing on the device is deleted"
                ))
                .blocking_pick_folder()
                .map(|p| vec![p]),
        };
        let Some(picked) = picked else {
            return Ok(None);
        };
        picked
            .into_iter()
            .map(|p| p.into_path())
            .collect::<Result<Vec<_>, _>>()
            .map(Some)
            .map_err(|e| api_error("bad_local_name", e.to_string()))
    }

    /// Pushes PC files, or one PC folder, into the shared storage folder `dir`.
    /// A native dialog picks them, so this command takes no local path from the
    /// webview. `Ok(None)` when the user cancels. Each item lands at
    /// `<dir>/<name>`. Files and Folder refuse a name that `dir` already holds:
    /// adb would overwrite a file or merge into a folder without a word. Sync
    /// merges by design and deletes nothing on the device. App data uses
    /// `android_pick_local`, then `android_push_dropped`.
    #[tauri::command]
    pub async fn android_push_paths(
        app: tauri::AppHandle,
        window: tauri::WebviewWindow,
        device_id: String,
        dir: String,
        kind: PushKind,
    ) -> Result<Option<PushedPaths>, ApiError> {
        check_device_id(&device_id)?;
        check_path(&dir, None)?;
        let adb = adb_path()?;
        let Some(locals) = pick_locals(&app, &window, &dir, kind)? else {
            return Ok(None);
        };
        push_locals(&adb, &device_id, &dir, None, kind, &locals)
            .await
            .map(Some)
    }

    /// The upload picker alone, for app data: the page names the picked items
    /// in a confirm, then sends them to `android_push_dropped`, which checks
    /// them like dropped paths. `Ok(None)` when the user cancels.
    #[tauri::command]
    pub async fn android_pick_local(
        app: tauri::AppHandle,
        window: tauri::WebviewWindow,
        dir: String,
        kind: PushKind,
    ) -> Result<Option<Vec<String>>, ApiError> {
        Ok(pick_locals(&app, &window, &dir, kind)?.map(|locals| {
            locals
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect()
        }))
    }

    /// Pushes PC paths into the device folder `dir`: paths dropped on the
    /// window, or in app data paths from `android_pick_local`. The webview
    /// sends them, so each one is untrusted: it must exist on this PC, and
    /// `push_name` wants an absolute path with a usable name. Shared storage
    /// (`push --sync`): a file that `dir` already holds is refused, a folder
    /// merges. With `package_name`, `dir` is in that app's data folder: the
    /// items replace files with the same name and merge into folders
    /// (`push_app_locals`). Nothing on the device is deleted.
    #[tauri::command]
    pub async fn android_push_dropped(
        device_id: String,
        dir: String,
        paths: Vec<String>,
        package_name: Option<String>,
    ) -> Result<PushedPaths, ApiError> {
        check_device_id(&device_id)?;
        let package = package_name.as_deref();
        check_path(&dir, package)?;
        let locals: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        if locals.is_empty() {
            return Err(api_error("bad_local_name", "Nothing to upload"));
        }
        if let Some(gone) = locals.iter().find(|local| !local.exists()) {
            return Err(api_error(
                "bad_local_name",
                format!("{} is not on this PC", gone.display()),
            ));
        }
        push_locals(&adb_path()?, &device_id, &dir, package, PushKind::Drop, &locals).await
    }

    /// The shared part of both push commands: a device name for each local
    /// path, a fresh listing of `dir`, the clash check, then `adb push`, or
    /// with `package` the staged copy (`push_app_locals`).
    async fn push_locals(
        adb: &Path,
        device_id: &str,
        dir: &str,
        package: Option<&str>,
        kind: PushKind,
        locals: &[PathBuf],
    ) -> Result<PushedPaths, ApiError> {
        let mut names = Vec::with_capacity(locals.len());
        for local in locals {
            let Some(name) = push_name(dir, local) else {
                return Err(api_error(
                    "bad_local_name",
                    format!(
                        "{} cannot go to the device. Choose a file or folder with a shorter name, not a drive",
                        local.display()
                    ),
                ));
            };
            names.push(name);
        }
        // This also proves that `dir` is still a folder: adb would copy a
        // folder's content into a missing `dir` itself, not into `<dir>/<name>`.
        // With `package` it proves that `run-as` works before anything is staged.
        let entries = list_entries(adb, device_id, package, dir).await?;
        let is_dir: Vec<bool> = locals.iter().map(|local| local.is_dir()).collect();
        if let Some(package) = package {
            if let Some(name) = type_clash(&names, &is_dir, &entries) {
                return Err(api_error(
                    "dest_exists",
                    format!("{dir}/{name} is a file on one side and a folder on the other. Rename or delete it first"),
                ));
            }
            return push_app_locals(adb, device_id, package, dir, locals, names).await;
        }
        let refused = refused_names(kind, &names, &is_dir);
        if let Some(name) = existing_name(&refused, &entries) {
            return Err(api_error(
                "dest_exists",
                format!("{dir}/{name} already exists on the device. Delete or rename it first"),
            ));
        }
        let mut cmd = adb_command(adb, device_id);
        cmd.args(push_args(kind, locals, dir));
        let out = adb_output(cmd, TRANSFER_TIMEOUT).await?;
        if !out.status.success() {
            let text = trimmed_stderr(&out);
            let text = if text.is_empty() {
                "adb push failed".to_string()
            } else {
                text
            };
            return Err(api_error(
                "push_failed",
                format!("{text}. Files that adb copied before the error stay on the device"),
            ));
        }
        Ok(PushedPaths {
            names,
            summary: pull_summary(&out.stdout, &out.stderr),
        })
    }

    // shortcut: an app-data upload stages every item in /data/local/tmp (twice the space, Sync compares no times), and a killed Cowbell or an unplug leaves the stage folder; sweep `cowbell-up-*` when the window opens if leftovers show up.
    /// App data: `adb push` cannot write there. The items go to a new staging
    /// folder, then `run-as <package> cp -r` copies them as the app. Live: the
    /// app owns the copies, an existing file is replaced in place (owner and
    /// mode kept), and a folder merges. Once `mkdir` made the staging folder,
    /// it is removed in every case.
    async fn push_app_locals(
        adb: &Path,
        device_id: &str,
        package: &str,
        dir: &str,
        locals: &[PathBuf],
        names: Vec<String>,
    ) -> Result<PushedPaths, ApiError> {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let stage = staging_dir(stamp);
        // No `-p`: a folder that exists already fails here, so the cleanup below never removes another upload's stage.
        adb_shell(adb, device_id, &["mkdir", "-m", "755", &stage], LIST_TIMEOUT).await?;
        let copied = stage_and_copy(adb, device_id, package, dir, locals, &names, &stage).await;
        // The staged items are app data in a folder that the shell user can read.
        let _ = adb_shell(adb, device_id, &["rm", "-rf", &stage], LIST_TIMEOUT).await;
        Ok(PushedPaths {
            names,
            summary: copied?,
        })
    }

    /// `adb push` into `stage`, then `cp -r` into `dir` as the app. Returns
    /// adb's summary line.
    async fn stage_and_copy(
        adb: &Path,
        device_id: &str,
        package: &str,
        dir: &str,
        locals: &[PathBuf],
        names: &[String],
        stage: &str,
    ) -> Result<String, ApiError> {
        let mut cmd = adb_command(adb, device_id);
        cmd.args(push_args(PushKind::Files, locals, stage));
        let out = adb_output(cmd, TRANSFER_TIMEOUT).await?;
        if !out.status.success() {
            let text = trimmed_stderr(&out);
            let text = if text.is_empty() {
                "adb push failed".to_string()
            } else {
                text
            };
            return Err(api_error("push_failed", text));
        }
        // adb push from Windows gives 666 files and 775 folders (live); cp would hand those modes to the app.
        adb_shell(adb, device_id, &["chmod", "-R", "go-w", stage], LIST_TIMEOUT).await?;
        let args = cp_args(package, stage, names, dir);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        adb_shell(adb, device_id, &args, TRANSFER_TIMEOUT)
            .await
            .map_err(|e| {
                api_error(
                    "push_failed",
                    format!("{}. Items that cp copied before the error stay in {dir}", e.message),
                )
            })?;
        Ok(format!(
            "{}, then copied as {package}",
            pull_summary(&out.stdout, &out.stderr)
        ))
    }
    ```
  - (c) Replace the whole `android_delete_path`, from `/// Deletes a device file (\`rm -f\`) or a folder with everything inside it` through its `    Ok(())\n}` before `/// Opens the device explorer window`, with:
    ```rust
    /// Deletes a device file (`rm -f`) or a folder with everything inside it
    /// (`rm -rf`), then lists the parent folder to check that the name is gone.
    /// `is_deletable_path` refuses the storage volumes and their top-level
    /// folders. With `package_name`, `rm` runs as that app (`run-as`), and only
    /// the app's data folder itself is refused (`is_deletable_app_path`).
    #[tauri::command]
    pub async fn android_delete_path(
        device_id: String,
        path: String,
        is_dir: bool,
        package_name: Option<String>,
    ) -> Result<(), ApiError> {
        check_device_id(&device_id)?;
        let package = package_name.as_deref();
        check_path(&path, package)?;
        let deletable = match package {
            Some(package) => is_deletable_app_path(package, &path),
            None => is_deletable_path(&path),
        };
        if !deletable {
            return Err(api_error(
                "protected_path",
                format!("Cowbell does not delete {path}: it is a storage root, a top-level folder or the app's data folder"),
            ));
        }
        let adb = adb_path()?;
        let mut cmd = adb_command(&adb, &device_id);
        cmd.arg("shell").args(delete_args(package, &path, is_dir));
        // A big folder can take minutes. A timeout kill stops only adb; rm may go on, on the device.
        let out = adb_output(cmd, TRANSFER_TIMEOUT).await?;
        // rm prints nothing on success. Old adb merges stderr into stdout and exits 0.
        if let Some(text) = shell_failure(out.status.success(), &out.stdout, &out.stderr) {
            let text = if is_dir {
                format!("{text}. Some items inside can be gone already")
            } else {
                text
            };
            return Err(api_error("delete_failed", text));
        }
        // `rm -f` is silent when nothing matches the name (for example a name that
        // `ls` printed lossily), so only a new listing proves the delete.
        let (parent, name) = path
            .rsplit_once('/')
            .expect("a deletable path has at least 3 segments");
        let entries = list_entries(&adb, &device_id, package, parent)
            .await
            .map_err(|e| {
                api_error(
                    "delete_failed",
                    format!("Could not check the delete: {}", e.message),
                )
            })?;
        if entries.iter().any(|e| e.name == name) {
            return Err(api_error(
                "delete_failed",
                format!("{path} is still on the device"),
            ));
        }
        Ok(())
    }
    ```
  - (d) Tests:
    - In `push_names_refuse_drive_roots_relative_paths_and_long_names`, after the `-rf` assertion, insert:
      ```rust
              assert_eq!(
                  push_name("/data/data/com.x.y/files", &base.join("a b.txt")).as_deref(),
                  Some("a b.txt")
              );
      ```
    - Replace the whole `delete_refuses_unsafe_and_protected_paths_before_adb` with:
      ```rust
          #[tokio::test]
          async fn delete_refuses_unsafe_and_protected_paths_before_adb() {
              let err = android_delete_path("x; rm".into(), "/sdcard/Download/a".into(), false, None)
                  .await
                  .unwrap_err();
              assert_eq!(err.code, "bad_device_id");
              for (path, package, code) in [
                  ("/sdcard/Download/x/..", None, "bad_device_path"),
                  ("/sdcard/Download/a\nb", None, "bad_device_path"),
                  ("/data/local/tmp/x", None, "bad_device_path"),
                  ("/data/data/com.x.y/files", None, "bad_device_path"),
                  ("/sdcard", None, "protected_path"),
                  ("/sdcard/Download", None, "protected_path"),
                  ("/storage/emulated/0", None, "protected_path"),
                  ("/sdcard/Android/data", None, "protected_path"),
                  ("/data/data/com.x.y", Some("com.x.y"), "protected_path"),
                  ("/data/data/com.x.y/files", Some("x; id"), "bad_device_path"),
                  ("/data/data/com.other.app/files", Some("com.x.y"), "bad_device_path"),
                  ("/data/data/com.x.y/../com.other.app", Some("com.x.y"), "bad_device_path"),
                  ("/sdcard/Download/a", Some("com.x.y"), "bad_device_path"),
              ] {
                  let err = android_delete_path("RF8W3085JEW".into(), path.into(), true, package.map(String::from))
                      .await
                      .unwrap_err();
                  assert_eq!(err.code, code, "{path:?}");
              }
          }
      ```
    - Replace the whole `push_dropped_refuses_unsafe_input_before_adb` with:
      ```rust
          #[tokio::test]
          async fn push_dropped_refuses_unsafe_input_before_adb() {
              let file = std::env::temp_dir().to_string_lossy().into_owned();
              let missing = r"C:\cowbell-missing\no such file.txt".to_string();
              for (id, dir, package, paths, code) in [
                  ("x; rm", "/sdcard/Download", None, vec![file.clone()], "bad_device_id"),
                  ("RF8W3085JEW", "/data/local/tmp", None, vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/", None, vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/sdcard/Download", None, vec![], "bad_local_name"),
                  ("RF8W3085JEW", "/sdcard/Download", None, vec![missing.clone()], "bad_local_name"),
                  ("RF8W3085JEW", "/data/data/com.x.y/files", None, vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/data/data/com.x.y/files", Some("x; id"), vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/data/data/com.other.app", Some("com.x.y"), vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/sdcard/Download", Some("com.x.y"), vec![file.clone()], "bad_device_path"),
                  ("RF8W3085JEW", "/data/data/com.x.y", Some("com.x.y"), vec![], "bad_local_name"),
                  ("RF8W3085JEW", "/data/data/com.x.y", Some("com.x.y"), vec![missing.clone()], "bad_local_name"),
              ] {
                  let err = android_push_dropped(id.into(), dir.into(), paths, package.map(String::from))
                      .await
                      .unwrap_err();
                  assert_eq!(err.code, code, "{id} {dir}");
              }
          }
      ```
  - Then run `rustfmt --edition 2021 src/device_explorer.rs`.
- **lines**: about 440 (region b ≈ 230 replacing ≈ 130, delete ≈ 60, tests ≈ 70)
- **exec**: judgment. These are whole-region replacements and borrow and async code in a large file. Every case in the async tests must fail before `adb_path()`, so none of them may reach the device. `android_pick_local` warns as unused until step 4.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo test -p herdr-gui --lib device_explorer 2>&1 | grep "test result"`. Expected: `ok. 29 passed; 0 failed`.

### step 4 — register the picker command
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src-tauri\src\lib.rs` (LF; hand edit; never run rustfmt on it)
- **edit**: after line 132 `            device_explorer::android_push_dropped,` insert the line `            device_explorer::android_pick_local,`.
- **lines**: 1
- **exec**: mechanical. One exact line.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && grep -n "android_pick_local" src/lib.rs && cargo test -p herdr-gui --lib 2>&1 | grep "test result" && cargo clippy -p herdr-gui -- -D warnings 2>&1 | grep -E "device_explorer.rs|android_db.rs"`. Expected: `133:`, then `ok. 427 passed`, then the grep prints nothing.

### step 5 — TS wrappers
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\flutter\flutterApi.ts`
- **edit**:
  - Line 149, the `androidListDir` doc: `` and `list_failed`. */ `` → `` , `not_debuggable` (a release build; the message is run-as's text) and `list_failed`. */ ``.
  - Line 161, the `androidPullPath` doc: `` `pull_timeout`, `adb_timeout`. */ `` → `` `pull_timeout`, `not_debuggable`, `adb_timeout`. */ ``.
  - Replace lines 176-184 (the `androidPushPaths` and `androidDeletePath` blocks) with:
    ```ts
    /** A native picker, then `adb push` into the shared-storage folder `dir`. Resolves `null` when cancelled. Rejects `bad_local_name`, `dest_exists` (files and folder only), `list_failed`, `push_failed`, `adb_timeout`. App data uses `androidPickLocal`, then `androidPushDropped`. */
    export function androidPushPaths(deviceId: string, dir: string, kind: PushKind): Promise<PushedPaths | null> {
      return invoke<PushedPaths | null>("android_push_paths", { deviceId, dir, kind });
    }

    /** The picker of `androidPushPaths` alone: the picked PC paths, or `null` when cancelled. An App data upload shows them in a confirm, then calls `androidPushDropped`. */
    export function androidPickLocal(dir: string, kind: PushKind): Promise<string[] | null> {
      return invoke<string[] | null>("android_pick_local", { dir, kind });
    }

    /** `rm -f` (file) or `rm -rf` (folder) on the device, then a check that the name is gone. With `packageName`, `rm` runs as that app (`run-as`), and only its data folder itself is protected. Rejects `protected_path` and `delete_failed`. */
    export function androidDeletePath(deviceId: string, path: string, isDir: boolean, packageName?: string): Promise<void> {
      return invoke<void>("android_delete_path", { deviceId, path, isDir, packageName });
    }
    ```
  - Replace lines 191-194 (the `androidPushDropped` block) with:
    ```ts
    /** PC paths into the device folder `dir`: dropped on the window, or picked with `androidPickLocal` for App data. Shared storage: `adb push --sync`; a file whose name exists there is refused (`dest_exists`), a folder merges. With `packageName`: staged in `/data/local/tmp`, then `run-as cp -r`; files with the same name are replaced, folders merge. Nothing on the device is deleted. Rejects `bad_local_name`, `bad_device_path`, `dest_exists`, `not_debuggable`, `list_failed`, `push_failed`, `adb_timeout`. */
    export function androidPushDropped(deviceId: string, dir: string, paths: string[], packageName?: string): Promise<PushedPaths> {
      return invoke<PushedPaths>("android_push_dropped", { deviceId, dir, paths, packageName });
    }
    ```
- **lines**: about 20
- **exec**: mechanical. Exact blocks.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit; echo $?`. Expected: `0`. The new parameters are optional, so the old callers still compile.

### step 6 — pure TS helpers
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\android\deviceFiles.ts`
- **edit**: append at the end of the file:
  ```ts

  const APP_DATA = "/data/data/";
  /** Folders that a running app holds open: a change there can be overwritten, or corrupt the app's data. */
  const LIVE_STATE = ["databases", "shared_prefs"];

  /** An app-data path as the page shows it: `/data/data/<pkg>/files` is `<pkg>/files`. */
  export function appPath(path: string): string {
    return path.startsWith(APP_DATA) ? path.slice(APP_DATA.length) : path;
  }

  /** A warning sentence (with a leading space) when one of `paths` is the `databases` or `shared_prefs` folder of `pkg`, or inside one. Empty otherwise. */
  export function liveStateWarning(pkg: string, paths: string[]): string {
    const live = paths.some((p) =>
      LIVE_STATE.some((d) => {
        const top = `${APP_DATA}${pkg}/${d}`;
        return p === top || p.startsWith(`${top}/`);
      }),
    );
    return live ? " A running app can overwrite or corrupt databases and shared_prefs. Stop the app first." : "";
  }

  /** The confirm popover text before an upload into the app-data folder `dir`. `paths` are PC paths; each lands at `<dir>/<last part>`. */
  export function appUploadConfirm(pkg: string, dir: string, paths: string[]): { titleName: string; titleSuffix: string; detail: string } {
    const names = paths.map((p) => p.split(/[\\/]/).filter(Boolean).pop() ?? p);
    const listed = names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");
    return {
      titleName: names.length === 1 ? names[0] : `${names.length} items`,
      titleSuffix: ` into ${appPath(dir)}?`,
      detail: `${listed}. Files with the same name are replaced. The app may be running.${liveStateWarning(pkg, names.map((n) => childPath(dir, n)))}`,
    };
  }
  ```
- **lines**: 33
- **exec**: mechanical. An exact append.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit; echo $?`. Expected: `0`.

### step 7 — the page: App data writable, confirm, package passed through
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\src\deviceExplorer.ts`
- **edit**:
  1. Replace lines 1-8 (the header comment) with:
     ```ts
     // The device explorer page. A folder tree on the left has three roots:
     // Shared storage (`/sdcard`), App data (debug builds, through `run-as`) and
     // Device root (`/`). The pane on the right lists the selected folder, and
     // every item there can be saved to this PC. Shared storage and App data take
     // writes: upload, sync, drop from the PC and delete. An App data upload asks
     // first, with the item names, because it replaces files with the same name.
     // Errors show inline (`#error-notices` does not exist on this page). Every
     // name comes from the device, so the page sets text with `textContent` and
     // never uses `innerHTML`.
     ```
  2. The `./android/deviceFiles` import becomes `import { SDCARD_PATH, appPath, appUploadConfirm, childPath, isDeletablePath, isStatDenied, liveStateWarning, parentWithin, pushStatus } from "./android/deviceFiles";`.
  3. In the `./flutter/flutterApi` import, after `  androidListDir,` insert `  androidPickLocal,`.
  4. `/** Upload, sync, drop and delete: Shared storage only. The backend checks every path again. */` → `/** Upload, sync, drop and delete: Shared storage and App data. The backend checks every path again. */`.
  5. After the `KNOWN_CHILDREN` line, insert `const BUSY_TEXT = "Another upload, sync or delete is running. Try again when it ends";`.
  6. In `appRoot`: `pkg, writable: false };` → `pkg, writable: true };`.
  7. In `readOnlyText`: `work only in Shared storage\`;` → `work only in Shared storage and App data\`;`.
  8. `appsHead.title = "Apps installed from a debug build. Their data is read-only here";` → `appsHead.title = "Apps installed from a debug build. Their data opens through run-as, for reading and writing";`.
  9. In `renderPane`:
     - `      if (r.writable && isDeletablePath(target)) {` → `      if (r.writable && (r.pkg !== undefined ? target !== r.base : isDeletablePath(target))) {`
     - `confirmDelete(del, target, entry.isDir)` → `confirmDelete(del, r, target, entry.isDir)`
  10. In `renderControls`, replace the lines from `    badge.className = …` through the `syncBtn.title = …;` statement with:
      ```ts
          const inApp = sel.root.pkg !== undefined;
          const where = inApp ? appPath(sel.path) : sel.path;
          const replaced = inApp ? ". Files with the same name are replaced" : "";
          badge.className = sel.root.writable ? "fx-rw" : "db-dirty";
          badge.textContent = sel.root.writable ? "Read and write" : "Read-only";
          badge.title = sel.root.writable ? "Upload, sync, drop and delete work in this folder" : readOnlyText(sel.path);
          uploadFilesBtn.disabled = uploadFolderBtn.disabled = syncBtn.disabled = !canWrite || writing;
          uploadFilesBtn.title = sel.root.writable ? `Copy files from this PC into ${where}${replaced}` : readOnlyText(sel.path);
          uploadFolderBtn.title = sel.root.writable ? `Copy a folder from this PC into ${where}${replaced}` : readOnlyText(sel.path);
          syncBtn.title = !sel.root.writable
            ? readOnlyText(sel.path)
            : inApp
              ? `Copy a PC folder into ${where}/<folder name>. In App data every file replaces the device copy, as with Upload folder. Nothing on the device is deleted`
              : `Copy a PC folder into ${sel.path}/<folder name>. Files whose time differs replace the device copy. Nothing on the device is deleted`;
      ```
  11. Replace everything from `  // An arrow, not a function declaration:` (line 419) through the closing `}` of `dropUpload` (line 519, just before `  upBtn.addEventListener(`) with:
      ```ts
        // Arrows, not function declarations: `root` and `params` keep their non-null narrowing only here.
        /** Always asks first. The popover names the item (and the app in App data) and shows the full device path. */
        const confirmDelete = (anchor: HTMLButtonElement, r: TreeRoot, target: string, isDir: boolean): void => {
          const from = r.pkg !== undefined ? `${r.pkg} on ${params.deviceName}` : params.deviceName;
          const what = isDir ? `${target} and every file and folder inside it are deleted from ${from}.` : `${target} is deleted from ${from}.`;
          openConfirmPopover(root, anchor, {
            titlePrefix: "Delete ",
            titleName: target.slice(target.lastIndexOf("/") + 1),
            titleSuffix: isDir ? " and everything inside it?" : "?",
            detail: `${what} There is no undo.${r.pkg !== undefined ? liveStateWarning(r.pkg, [target]) : ""}`,
            confirmLabel: "Delete",
            onConfirm: () => void deleteItem(r, target, isDir),
            onCancel: () => anchor.focus(),
          });
        };

        /** App data only: an upload replaces files with the same name, so the popover names the app, the folder and the PC items first. */
        const confirmUpload = (anchor: HTMLElement, r: TreeRoot, pkg: string, dir: string, paths: string[], kind: PushKind | "drop"): void => {
          openConfirmPopover(root, anchor, {
            titlePrefix: "Upload ",
            ...appUploadConfirm(pkg, dir, paths),
            confirmLabel: "Upload",
            onConfirm: () => void upload(r, dir, paths, kind),
            onCancel: () => anchor.focus(),
          });
        };

        /** `rm` on the device, as the app in App data; the backend checks that the name is gone. */
        async function deleteItem(r: TreeRoot, target: string, isDir: boolean): Promise<void> {
          if (writing) return;
          writing = true;
          const slash = target.lastIndexOf("/");
          const name = target.slice(slash + 1);
          errorBar.hidden = true;
          status.textContent = `Deleting ${name}…`;
          status.title = target;
          renderControls();
          try {
            await androidDeletePath(id, target, isDir, r.pkg);
            status.textContent = `Deleted ${name}`;
            reload(r, target.slice(0, slash));
          } catch (err) {
            status.textContent = "";
            showError(errorMessage(err));
          } finally {
            writing = false;
            renderControls();
          }
        }

        /** A native picker, then the upload into the folder on screen. Shared storage: `adb push` at once. App data: the picker alone, then the confirm with the picked names. One device write at a time. */
        async function push(kind: PushKind, anchor: HTMLButtonElement): Promise<void> {
          const r = sel.root;
          const dir = sel.path;
          if (writing || !r.writable) return;
          if (r.pkg !== undefined) {
            const pkg = r.pkg;
            errorBar.hidden = true;
            try {
              const paths = await androidPickLocal(dir, kind);
              if (paths) confirmUpload(anchor, r, pkg, dir, paths, kind);
            } catch (err) {
              showError(errorMessage(err));
            }
            return;
          }
          writing = true;
          errorBar.hidden = true;
          status.textContent = kind === "sync" ? `Syncing into ${dir}…` : `Uploading to ${dir}…`;
          status.title = "";
          renderControls();
          try {
            const pushed = await androidPushPaths(id, dir, kind);
            status.textContent = pushed ? pushStatus(kind, dir, pushed.names) : "";
            status.title = pushed ? `${status.textContent}\n${pushed.summary}` : "";
            if (pushed) reload(r, dir);
          } catch (err) {
            status.textContent = "";
            showError(errorMessage(err));
          } finally {
            writing = false;
            renderControls();
          }
        }

        /** Tauri gives the drag position in physical pixels, relative to the webview. */
        function overPane(position: { x: number; y: number }): boolean {
          const rect = pane.getBoundingClientRect();
          const x = position.x / devicePixelRatio;
          const y = position.y / devicePixelRatio;
          return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
        }

        /** Dropped PC paths go into the folder on screen. Shared storage: at once (a file that exists there is refused, a folder merges). App data: the confirm first. */
        function dropUpload(paths: string[]): void {
          const r = sel.root;
          const dir = sel.path;
          if (!r.writable) {
            showError(readOnlyText(dir));
            return;
          }
          if (writing) {
            showError(BUSY_TEXT);
            return;
          }
          if (r.pkg !== undefined) confirmUpload(uploadFilesBtn, r, r.pkg, dir, paths, "drop");
          else void upload(r, dir, paths, "drop");
        }

        /** `androidPushDropped` of PC paths into `dir`, as the app in App data. One device write at a time. */
        async function upload(r: TreeRoot, dir: string, paths: string[], kind: PushKind | "drop"): Promise<void> {
          if (writing) {
            showError(BUSY_TEXT);
            return;
          }
          writing = true;
          errorBar.hidden = true;
          status.textContent = kind === "sync" ? `Syncing into ${dir}…` : `Uploading to ${dir}…`;
          status.title = "";
          renderControls();
          try {
            const pushed = await androidPushDropped(id, dir, paths, r.pkg);
            status.textContent = pushStatus(kind, dir, pushed.names);
            status.title = `${status.textContent}\n${pushed.summary}`;
            reload(r, dir);
          } catch (err) {
            status.textContent = "";
            showError(errorMessage(err));
          } finally {
            writing = false;
            renderControls();
          }
        }
      ```
  12. Listeners:
      - `() => void push("files")` → `() => void push("files", uploadFilesBtn)`
      - `() => void push("folder")` → `() => void push("folder", uploadFolderBtn)`
      - `() => void push("sync")` → `() => void push("sync", syncBtn)`
  13. Drop handler:
      - `if (over && drag.paths.length > 0) void dropUpload(drag.paths);` → `if (over && drag.paths.length > 0) dropUpload(drag.paths);`
      - `` dropHint.textContent = sel.root.writable ? `Drop to upload to ${sel.path}` : readOnlyText(sel.path); `` → `` dropHint.textContent = sel.root.writable ? `Drop to upload to ${sel.root.pkg !== undefined ? appPath(sel.path) : sel.path}` : readOnlyText(sel.path); ``
- **lines**: about 150 changed
- **exec**: judgment. It is one large region replacement plus 12 small anchors in a page with closures. The executor must keep `overPane` and keep `SHARED`/`isDeletablePath` in use.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui && npx tsc --noEmit; echo $? && grep -c "\.innerHTML" src/deviceExplorer.ts && grep -c "reload(SHARED" src/deviceExplorer.ts`. Expected: `0`, `0`, `0`.

### step 8 — vitest for the helpers
- **files**: `C:\Users\Reinaldo\Backend\herdr\gui\tests\unit\deviceFiles.test.ts`
- **edit**:
  - The import line becomes `import { appPath, appUploadConfirm, childPath, isDeletablePath, isStatDenied, isValidDevicePath, liveStateWarning, parentWithin, pushStatus } from "../../src/android/deviceFiles";`
  - Append at the end:
    ```ts

    describe("appPath", () => {
      it("shows an app-data path from the package name on", () => {
        expect(appPath("/data/data/com.x.y")).toBe("com.x.y");
        expect(appPath("/data/data/com.x.y/files/a b")).toBe("com.x.y/files/a b");
      });
    });

    describe("liveStateWarning", () => {
      it("warns for databases and shared_prefs, the folders and anything inside", () => {
        for (const p of ["/data/data/com.x.y/databases", "/data/data/com.x.y/databases/app.db", "/data/data/com.x.y/shared_prefs/prefs.xml"])
          expect(liveStateWarning("com.x.y", [p]), p).toContain("A running app can overwrite or corrupt");
      });
      it("is empty elsewhere, for look-alike names and for other apps", () => {
        for (const p of ["/data/data/com.x.y", "/data/data/com.x.y/files/databases", "/data/data/com.x.y/databases2", "/data/data/com.other.app/databases"])
          expect(liveStateWarning("com.x.y", [p]), p).toBe("");
      });
    });

    describe("appUploadConfirm", () => {
      it("names the package, the folder and the items, and says that files are replaced", () => {
        const text = appUploadConfirm("com.x.y", "/data/data/com.x.y/files", ["C:\\Users\\me\\a b.txt", "C:\\Users\\me\\Photos"]);
        expect(text).toEqual({
          titleName: "2 items",
          titleSuffix: " into com.x.y/files?",
          detail: "a b.txt, Photos. Files with the same name are replaced. The app may be running.",
        });
      });
      it("names one item, caps a long list, and warns for databases", () => {
        expect(appUploadConfirm("com.x.y", "/data/data/com.x.y/databases", ["C:\\x\\app.db"]).titleName).toBe("app.db");
        expect(appUploadConfirm("com.x.y", "/data/data/com.x.y/databases", ["C:\\x\\app.db"]).detail).toContain("A running app can overwrite or corrupt");
        expect(appUploadConfirm("com.x.y", "/data/data/com.x.y", ["C:\\x\\databases"]).detail).toContain("A running app can overwrite or corrupt");
        const many = ["a", "b", "c", "d", "e", "f", "g"].map((n) => `C:\\x\\${n}`);
        expect(appUploadConfirm("com.x.y", "/data/data/com.x.y", many).detail.startsWith("a, b, c, d, e and 2 more. ")).toBe(true);
      });
    });
    ```
- **lines**: about 35
- **exec**: mechanical. Exact text.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui && npx vitest run tests/unit/deviceFiles.test.ts 2>&1 | grep -E "Tests "`. Expected: `15 passed`.

### step 9 — wiki sync
- **files**: all under `C:\Users\Reinaldo\Backend\herdr\gui\llm_wiki\`:
  - `areas\device-explorer.md`
  - `CHANGELOG.md`
  - `shortcut-markers.md` (CRLF: keep `\r\n`)
  - `doc-mismatches.md`
  - `areas\sqlite-inspector.md`
  - `areas\usage-statusline.md`
- **edit**:
  - `device-explorer.md`:
    - Purpose bullet 2 becomes "App data of debug builds, through `run-as`: read and write (upload, sync, drop, delete). An upload asks first, with the item names, and replaces files with the same name."
    - Key files: 8 commands, `android_pick_local` added. Add `is_deletable_app_path`, `delete_args`, `type_clash`, `staging_dir`, `cp_args`, `pick_locals`, `push_app_locals` and `stage_and_copy`. Note "`check_path` applies the write rule". Add the `android_db::adb_shell` reuse. List the `deviceFiles.ts` exports `appPath`, `liveStateWarning`, `appUploadConfirm`. Add the wrapper `androidPickLocal`, and note that `androidPushDropped` and `androidDeletePath` take `packageName`. Take every line number from `grep -n`.
    - Limits:
      - The strict rule covers Shared storage only. With a package, push and delete use `is_app_path`.
      - The App data flow: `android_pick_local`, then the popover, then `android_push_dropped`; a drop shows the same popover.
      - The argv chain from the contracts.
      - Replace in place, merge, nothing deleted. Sync equals Upload folder.
      - `liveStateWarning`. No force-stop.
      - `not_debuggable` for list, pull and push.
      - Delete in App data: `run-as rm`, and only `/data/data/<pkg>` is refused.
      - Prefix the existing upload, drop and case bullets with "In Shared storage".
    - Edges:
      - `cowbell-up-*` leftovers, with `adb shell rm -rf /data/local/tmp/cowbell-up-*`. A timeout can leave a partial copy.
      - Running-app corruption.
      - Markers: add the new line.
      - Specs: add the phase 4 spec path where you save it, for example `docs/device-explorer-phase4-spec.md`.
  - `CHANGELOG.md`: insert after `> One line per wiki update. Newest on top.` and its blank line, **above** `## 2026-10-30 - consent prompt for web pages`:
    ```
    ## 2026-10-30 - device explorer: write into app data
    - `areas/device-explorer.md`: App data is read and write. New command `android_pick_local`; `android_push_dropped` and `android_delete_path` take `package_name`; new Limits (staging in `/data/local/tmp/cowbell-up-*`, `run-as cp -r`, replace and merge, `type_clash`, `not_debuggable`, the confirm with names, Sync equals Upload folder in app data); fresh line refs.
    - `shortcut-markers.md`: added the app-data staging marker; 25 markers.
    - `areas/sqlite-inspector.md`: `adb_shell` is `pub(crate)` and shared with the explorer; `lib.rs:186` to `:187`.
    - `areas/usage-statusline.md`: `lib.rs` refs +1 (`:265`, `:280`, `:276`).
    - `doc-mismatches.md`: `docs/device-explorer-phase3-spec.md` says App data is read-only; phase 4 made it writable.

    ```
  - `shortcut-markers.md`:
    - After the `device_explorer.rs:27` row, add `` | `src-tauri/src/device_explorer.rs:<N>` | an app-data upload stages every item in `/data/local/tmp` (twice the space, Sync compares no times); a killed Cowbell or an unplug leaves the stage folder | sweep `cowbell-up-*` when the window opens | ``. Take `<N>` from `grep -n "shortcut: an app-data upload" src-tauri/src/device_explorer.rs`.
    - `24 markers.` → `25 markers.`
  - `doc-mismatches.md`: add the row `` | `docs/device-explorer-phase3-spec.md` | App data is read-only through `run-as` | Phase 4 made it writable: `android_pick_local`, and `android_push_dropped` / `android_delete_path` take `package_name` (`device_explorer.rs`). | ``.
  - `sqlite-inspector.md`:
    - `lib.rs:186` → `lib.rs:187`.
    - The `pull_file` bullet becomes "- `pull_file` (`android_db.rs:479`) and `adb_shell` (`android_db.rs:367`) are `pub(crate)`. The device explorer uses them for app-data pulls and uploads, so a change affects both."
  - `usage-statusline.md`: `lib.rs:264` → `:265`, "line 279" → "line 280", "line 275" → "line 276". Check each with `grep -n` in `lib.rs` first.
- **lines**: about 60
- **exec**: judgment. The line numbers come from grep after the code steps, and one file is CRLF.
- **verify**: `cd C:/Users/Reinaldo/Backend/herdr/gui && python -c "b=open('llm_wiki/shortcut-markers.md','rb').read(); print(b.count(b'\r\n')==b.count(b'\n'))" && grep -c "android_pick_local" llm_wiki/areas/device-explorer.md && grep -n "clear_local_copies" src-tauri/src/lib.rs`. Expected: `True`, at least `1`, then `187:`.

---

## overall verify
```
cd C:/Users/Reinaldo/Backend/herdr/gui/src-tauri && cargo test -p herdr-gui --lib 2>&1 | grep "test result" && rustfmt --check --edition 2021 src/device_explorer.rs src/android_db.rs && echo fmt-ok && (cargo clippy -p herdr-gui -- -D warnings 2>&1 | grep -E "device_explorer.rs|android_db.rs"; true) && cd .. && npx tsc --noEmit && echo tsc-ok && npx vitest run 2>&1 | grep -E "Test Files|Tests " && grep -c "\.innerHTML" src/deviceExplorer.ts; sha1sum src/links.ts src/appTerminalMouse.ts tests/unit/links.test.ts src-tauri/src/commands.rs llm_wiki/areas/workspace-ui.md llm_wiki/settings.md
```
Expected:
- `test result: ok. 427 passed`, then `fmt-ok`, with no clippy lines.
- `tsc-ok`, then `79 passed` files and `990 passed` tests.
- `0`.
- sha1 values starting `c7502415`, `f18e2386`, `b428d05c`, `f8441d84`, `b45becd1`, `1a917d60`.

Not checked: I did not run a full `vite build` or anything in the UI. Empty folders, non-ASCII names and a folder onto a file were not tested live.

Risk you must know: an upload into `databases` or `shared_prefs` of a running app can corrupt them. The popover warns about it, but nothing stops the app.