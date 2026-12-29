//! macOS (and other non-Windows) platform facts. Same `pub` signatures as `platform_win32.rs`.

use std::path::{Path, PathBuf};

/// The tap script, embedded at compile time from the same file the NSIS
/// bundle also ships under `resources/statusline/*` (spec §2.1) -- so
/// installing the tap needs no `AppHandle`/resource-path resolution at
/// runtime, only the bytes that are already part of this binary.
pub const TAP_SCRIPT: &[u8] = include_bytes!("../resources/statusline/herdr-usage.sh");

pub const TAP_SCRIPT_NAME: &str = "herdr-usage.sh";

pub fn tap_command(forward_slash_path: &str) -> String {
    format!("sh \"{forward_slash_path}\"")
}

/// herdr's per-user config base when `XDG_CONFIG_HOME` is unset:
/// `%APPDATA%` on Windows, `~/.config` on macOS and Linux (herdr's own
/// `src/config/io.rs`).
pub fn config_base() -> Option<String> {
    std::env::var("HOME")
        .ok()
        .map(|home| format!("{home}/.config"))
}

/// The per-user app data base: `%APPDATA%` on Windows,
/// `~/Library/Application Support` on macOS, `~/.local/share` elsewhere.
pub fn app_data_base() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|home| {
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
    });
    #[cfg(not(target_os = "macos"))]
    return std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local").join("share"));
}

/// `%LOCALAPPDATA%\herdr-gui\logs` on Windows, `~/Library/Logs/herdr-gui`
/// on macOS (spec §4 "Logging").
pub fn log_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME").map(|home| {
        std::path::PathBuf::from(home)
            .join("Library")
            .join("Logs")
            .join("herdr-gui")
    });
    #[cfg(not(target_os = "macos"))]
    return std::env::var_os("LOCALAPPDATA").map(|base| {
        std::path::PathBuf::from(base)
            .join("herdr-gui")
            .join("logs")
    });
}

/// Stops WebView2 from swallowing F5/F3/Ctrl+F/Ctrl+P/Ctrl+R/Ctrl+Shift+I so
/// they reach the terminal instead of reloading/printing/finding/opening
/// devtools (spec phase1.5 §1 "WebView2 browser keys are disabled"). The
/// `platform-windows` feature's `PlatformOptions` only takes effect on
/// Windows; elsewhere the plugin is registered with no platform options
/// (the JS-injection `Flags` path is not needed here since the GUI wants
/// these keys to *reach* JS, just not trigger WebView2's own handling).
pub fn prevent_default_plugin(
    flags: tauri_plugin_prevent_default::Flags,
) -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_prevent_default::Builder::new()
        .with_flags(flags)
        .build()
}

/// Resolves `path` into the `interprocess` local-socket name used to
/// connect, matching herdr's own `src/ipc.rs::connect_local_stream`
/// cfg-gating (Windows named pipes vs. Unix filesystem sockets).
pub fn local_socket_name(
    path: &Path,
) -> std::io::Result<interprocess::local_socket::Name<'static>> {
    use interprocess::local_socket::{GenericFilePath, ToFsName};
    path.to_path_buf().to_fs_name::<GenericFilePath>()
}

/// Unix: absolute paths only; the symlink and extension checks below still apply.
pub fn local_path_shape_ok(p: &Path) -> bool {
    if !p.is_absolute() {
        return false;
    }
    true
}

/// True when the path starts with a drive letter (`C:\` or `\\?\C:\`). Other
/// prefixes (UNC, device paths) are refused. Always true off Windows, where a
/// path has no prefix.
pub fn has_disk_prefix(path: &Path) -> bool {
    let _ = path;
    true
}

/// Makes a folder that only the user can open. It is no error when the folder exists.
pub fn create_private_dir(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

/// Makes a new file that only the user can read. An existing file or link is an error.
pub fn create_private_file(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

pub const HERDR_EXE_NAME: &str = "herdr";

/// The herdr socket belongs to another user or has the wrong permissions.
pub const CONNECT_DENIED_HINT: &str =
    "the herdr socket may belong to another user; start the herdr server as yourself";

/// The environment variable `visible_bin_dir_from`'s `base` comes from.
pub const BIN_BASE_ENV: &str = "HOME";

/// A Finder-launched .app gets only `/usr/bin:/bin:/usr/sbin:/sbin`, so
/// the Homebrew prefixes (Apple Silicon, then Intel) are tried explicitly.
pub const HERDR_EXTRA_DIRS: &[&str] = &["/opt/homebrew/bin", "/usr/local/bin"];

/// Where herdr's own installer puts the binary: `~/.local/bin`
/// (`distribution/install.sh`); `base` is `$HOME`.
pub fn herdr_bin_dir(base: &Path) -> PathBuf {
    base.join(".local").join("bin")
}

pub fn apply_no_window(cmd: &mut tokio::process::Command) {
    let _ = cmd; // no-op on non-Windows
}

pub const SERVER_SPAWN_FLAGS: u32 = 0;

pub const SERVER_SPAWN_FALLBACK_FLAGS: u32 = 0;

pub fn detach_server(cmd: &mut std::process::Command, flags: u32) {
    // Its own process group, so closing the app (or its terminal)
    // does not signal the server.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let _ = flags;
}

pub fn herdr_install_command() -> tokio::process::Command {
    // The one-liner `README.herdr.md` documents for macOS and Linux.
    let mut cmd = tokio::process::Command::new("sh");
    cmd.args(["-c", "curl -fsSL https://herdr.dev/install.sh | sh"]);
    cmd
}

/// Runs `gemini` directly: no `.cmd` shim off Windows.
pub fn gemini_version_command() -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("gemini");
    cmd.arg("--version");
    cmd
}

/// Elsewhere `kill_on_drop` is enough.
pub async fn kill_process_tree(pid: Option<u32>) {
    let _ = pid; // no-op on non-Windows
}

/// Not measured off Windows: `agent_private_bytes` returns `None`, and the
/// suspend confirm says "Frees its memory."
pub fn process_tree_private_bytes(_root: u32) -> Option<u64> {
    None
}
