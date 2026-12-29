//! Windows platform facts. Same `pub` signatures as `platform_macos.rs`.

use std::path::{Path, PathBuf};

/// The tap script, embedded at compile time from the same file the NSIS
/// bundle also ships under `resources/statusline/*` (spec §2.1) -- so
/// installing the tap needs no `AppHandle`/resource-path resolution at
/// runtime, only the bytes that are already part of this binary.
pub const TAP_SCRIPT: &[u8] = include_bytes!("../resources/statusline/herdr-usage.ps1");

pub const TAP_SCRIPT_NAME: &str = "herdr-usage.ps1";

pub fn tap_command(forward_slash_path: &str) -> String {
    format!(
        "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{forward_slash_path}\""
    )
}

/// herdr's per-user config base when `XDG_CONFIG_HOME` is unset:
/// `%APPDATA%` on Windows, `~/.config` on macOS and Linux (herdr's own
/// `src/config/io.rs`).
pub fn config_base() -> Option<String> {
    std::env::var("APPDATA").ok()
}

/// The per-user app data base: `%APPDATA%` on Windows,
/// `~/Library/Application Support` on macOS, `~/.local/share` elsewhere.
pub fn app_data_base() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(PathBuf::from)
}

/// `%LOCALAPPDATA%\herdr-gui\logs` on Windows, `~/Library/Logs/herdr-gui`
/// on macOS (spec §4 "Logging").
pub fn log_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|base| {
        std::path::PathBuf::from(base)
            .join("herdr-gui")
            .join("logs")
    })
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
        .platform(
            tauri_plugin_prevent_default::PlatformOptions::new().browser_accelerator_keys(false),
        )
        .build()
}

/// Resolves `path` into the `interprocess` local-socket name used to
/// connect, matching herdr's own `src/ipc.rs::connect_local_stream`
/// cfg-gating (Windows named pipes vs. Unix filesystem sockets).
pub fn local_socket_name(
    path: &Path,
) -> std::io::Result<interprocess::local_socket::Name<'static>> {
    use interprocess::local_socket::{GenericNamespaced, ToNsName};
    path.to_string_lossy()
        .to_string()
        .to_ns_name::<GenericNamespaced>()
}

/// Drive-letter paths only: a UNC path (`\\host\share`) would make
/// `canonicalize` connect to a remote host. A `:` past the drive letter is
/// an NTFS alternate data stream (`evil.bat:s.txt`). A mapped drive or a
/// symlink to a UNC path can still reach the network; accepted.
pub fn local_path_shape_ok(p: &Path) -> bool {
    let b = p.to_str().unwrap_or("").as_bytes();
    if !(b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\')
        || b[2..].contains(&b':')
    {
        return false;
    }
    true
}

/// True when the path starts with a drive letter (`C:\` or `\\?\C:\`). Other
/// prefixes (UNC, device paths) are refused. Always true off Windows, where a
/// path has no prefix.
pub fn has_disk_prefix(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(
        path.components().next(),
        Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    )
}

/// Windows process creation flags (`std::os::windows::process::CommandExt`),
/// matching herdr's own daemon (`src/platform/windows.rs:1374`, spec §3.3).
pub mod creation_flags {
    pub const DETACHED_PROCESS: u32 = 0x0000_0008;
    pub const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    pub const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
}

/// Makes a folder that only the user can open: the profile folder of the user
/// gives these rights. It is no error when the folder exists.
pub fn create_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)
}

/// Makes a new file that only the user can read: the profile folder of the user
/// gives these rights. An existing file or link is an error.
pub fn create_private_file(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

pub const HERDR_EXE_NAME: &str = "herdr.exe";

/// herdr 0.9.5+ admits only elevated clients to an elevated server by default.
pub const CONNECT_DENIED_HINT: &str = "the herdr server may be running as administrator; \
     run Cowbell as administrator too, or set `allow_unelevated_clients = true` under [server] in the herdr config";

/// The environment variable `visible_bin_dir_from`'s `base` comes from.
pub const BIN_BASE_ENV: &str = "LOCALAPPDATA";

/// No extra folders on Windows: herdr's installer junction and `PATH` cover it.
pub const HERDR_EXTRA_DIRS: &[&str] = &[];

/// Where herdr's own installer puts the binary: the visible junction
/// `%LOCALAPPDATA%\Programs\Herdr\bin` install.ps1 creates (spec §3.1(2),
/// `install.ps1:726-731`); `base` is `%LOCALAPPDATA%`.
pub fn herdr_bin_dir(base: &Path) -> PathBuf {
    base.join("Programs").join("Herdr").join("bin")
}

pub fn apply_no_window(cmd: &mut tokio::process::Command) {
    // `tokio::process::Command::creation_flags` is a native inherent method
    // on Windows (it forwards to `std::process::Command`'s own), so no
    // `CommandExt` import is needed here.
    cmd.creation_flags(creation_flags::CREATE_NO_WINDOW);
}

pub const SERVER_SPAWN_FLAGS: u32 = creation_flags::DETACHED_PROCESS
    | creation_flags::CREATE_NEW_PROCESS_GROUP
    | creation_flags::CREATE_BREAKAWAY_FROM_JOB;

pub const SERVER_SPAWN_FALLBACK_FLAGS: u32 =
    creation_flags::DETACHED_PROCESS | creation_flags::CREATE_NEW_PROCESS_GROUP;

pub fn detach_server(cmd: &mut std::process::Command, flags: u32) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(flags);
}

pub fn herdr_install_command() -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(crate::engine::powershell_exe_path());
    cmd.args(crate::engine::herdr_install_args());
    cmd
}

/// Finding #7 "gemini detection": npm installs the Gemini CLI as a
/// `gemini.cmd` shell shim, not a real `gemini.exe`. `CreateProcess`
/// resolves an unqualified name by assuming a literal `.exe` extension (the
/// same rule `Command::new("gemini")` follows), so it never finds the
/// `.cmd` shim -- typing `gemini --version` at a prompt only works because
/// `cmd.exe` itself does its own `PATH`/`PATHEXT` search first. Routing
/// this one probe through `cmd.exe /d /c` (no autorun scripts, `/c` exits
/// after the command) reproduces exactly that search. `node_version` needs
/// none of this, because `node.exe` genuinely exists.
pub fn gemini_version_command() -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("cmd.exe");
    cmd.args(["/d", "/c", "gemini", "--version"]);
    cmd
}

/// `kill_on_drop` kills `flutter.bat`'s `cmd.exe` but not the `dart.exe`
/// grandchild, which keeps flutter's startup lock. `taskkill /T` ends the
/// whole tree; its result is ignored. (Off Windows `kill_on_drop` is enough.)
pub async fn kill_process_tree(pid: Option<u32>) {
    if let Some(pid) = pid {
        let mut kill = tokio::process::Command::new("taskkill");
        kill.args(["/T", "/F", "/PID", &pid.to_string()]);
        kill.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        apply_no_window(&mut kill);
        let _ = kill.status().await;
    }
}

/// Private bytes (commit charge) of `root` and all of its descendants, for
/// `agent_suspend::agent_private_bytes`. `None` when `root` cannot be read.
pub fn process_tree_private_bytes(root: u32) -> Option<u64> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut procs = Vec::new();
    // SAFETY: `entry` is a sized PROCESSENTRY32W that lives across every call;
    // the snapshot handle is closed below.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snapshot, &mut entry).is_ok();
        while more {
            procs.push((entry.th32ProcessID, entry.th32ParentProcessID));
            more = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
    }
    crate::agent_suspend::tree_sum(root, &procs, |pid| {
        // SAFETY: the handle comes from `OpenProcess` and is closed below;
        // `counters` is sized by its own `cb` field.
        unsafe {
            // The query right alone: the test `private_bytes_of_this_process` proves it is enough.
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut counters = PROCESS_MEMORY_COUNTERS_EX {
                cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                ..Default::default()
            };
            let read = GetProcessMemoryInfo(
                process,
                (&mut counters as *mut PROCESS_MEMORY_COUNTERS_EX)
                    .cast::<PROCESS_MEMORY_COUNTERS>(),
                counters.cb,
            );
            let _ = CloseHandle(process);
            read.ok().map(|()| counters.PrivateUsage as u64)
        }
    })
}

#[cfg(test)]
mod tests {
    /// `OpenProcess` gives a handle with only the rights it asks for, so this
    /// also proves `PROCESS_QUERY_LIMITED_INFORMATION` is enough for
    /// `GetProcessMemoryInfo`.
    #[test]
    fn private_bytes_of_this_process() {
        assert!(super::process_tree_private_bytes(std::process::id()).unwrap_or(0) > 0);
    }
}
