//! Win32 wrappers for the mirror tools window (docs/mirror-toolbar-spec.md
//! §4). Windows only. Handles cross the API as `isize`, because `HWND` holds
//! a raw pointer and is not `Send`. Every function is safe to call from a
//! tokio worker thread.
//!
//! Show, hide and move go through `SetWindowPos` only. Tauri's `show`,
//! `set_position`, `set_size` and `set_always_on_top` make tao call
//! `ShowWindow(SW_SHOW)`, which activates the window and steals the focus
//! from scrcpy.

use core::ffi::c_void;
use std::time::Instant;

use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
    SetWindowLongPtrW, SetWindowPos, GA_ROOTOWNER, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST,
    SWP_ASYNCWINDOWPOS, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    WS_EX_TOOLWINDOW,
};

use crate::commands::ApiError;
use crate::flutter::api_error;
use crate::mirror_tools::{
    dock_position, fit_height_to, main_browser_args, scrcpy_window_title, tools_label, tools_size,
    tools_url, tools_visible, DockSide, Foreground, MirrorToolsState, Rect, ToolsEntry,
    VisibilityInput, DOCK_GAP, FIND_TIMEOUT, STRIP_HEIGHT, STRIP_WIDTH, TRACK_INTERVAL,
};
use crate::record::StopCause;

fn hwnd(v: isize) -> HWND {
    HWND(v as *mut c_void)
}

fn rect_from(r: RECT) -> Rect {
    Rect {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
    }
}

struct FindCtx {
    title: String,
    pid: u32,
    found: isize,
}

unsafe extern "system" fn find_callback(window: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut FindCtx);
    if !IsWindowVisible(window).as_bool() {
        return BOOL(1);
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(window, Some(&mut pid));
    if pid != ctx.pid {
        return BOOL(1);
    }
    let mut buf = [0u16; 512];
    let len = GetWindowTextW(window, &mut buf);
    if len > 0 && String::from_utf16_lossy(&buf[..len as usize]) == ctx.title {
        ctx.found = window.0 as isize;
        return BOOL(0);
    }
    BOOL(1)
}

/// The first visible top-level window whose title is exactly `title` AND
/// whose process id is `pid`. The pid check skips an old scrcpy window with
/// the same title that survived a Cowbell restart.
pub fn find_window(title: &str, pid: u32) -> Option<isize> {
    let mut ctx = FindCtx {
        title: title.to_string(),
        pid,
        found: 0,
    };
    // `EnumWindows` reports an error when the callback stops the walk; the
    // `found` field is the result.
    let _ = unsafe {
        EnumWindows(
            Some(find_callback),
            LPARAM(&mut ctx as *mut FindCtx as isize),
        )
    };
    (ctx.found != 0).then_some(ctx.found)
}

pub struct Snapshot {
    pub frame: Rect,
    pub minimized: bool,
    pub work_area: Rect,
    pub scale: f64,
}

/// `None` when the scrcpy window no longer exists.
pub fn snapshot(scrcpy: isize) -> Option<Snapshot> {
    let h = hwnd(scrcpy);
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return None;
        }
        // `GetWindowRect` includes an invisible resize border of about 7 px
        // on Windows 10 and 11; the DWM frame bounds are the visible edge.
        let mut frame = RECT::default();
        let dwm = DwmGetWindowAttribute(
            h,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut frame as *mut RECT as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        );
        if dwm.is_err() && GetWindowRect(h, &mut frame).is_err() {
            return None;
        }
        let monitor = MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return None;
        }
        let (mut dpi_x, mut dpi_y) = (0u32, 0u32);
        let scale = match GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) {
            Ok(()) if dpi_x > 0 => dpi_x as f64 / 96.0,
            _ => 1.0,
        };
        Some(Snapshot {
            frame: rect_from(frame),
            minimized: IsIconic(h).as_bool(),
            work_area: rect_from(info.rcWork),
            scale,
        })
    }
}

pub fn foreground(scrcpy: isize, tools: isize) -> Foreground {
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return Foreground::None;
    }
    if fg == hwnd(scrcpy) {
        return Foreground::Scrcpy;
    }
    if fg == hwnd(tools) {
        return Foreground::Tools;
    }
    // The root owner, not only the first: the Save dialog's own "replace
    // this file?" box is owned by the dialog, which the tools window owns.
    if unsafe { GetAncestor(fg, GA_ROOTOWNER) } == hwnd(tools) {
        Foreground::ToolsOwned
    } else {
        Foreground::Other
    }
}

/// Gives the tools window `WS_EX_TOOLWINDOW`: no taskbar button and no
/// Alt+Tab entry. tao's `skip_taskbar(true)` runs once, while the window is
/// hidden, and Windows adds a taskbar button again when `SWP_SHOWWINDOW`
/// shows an unowned window later. Call it once, right after the window is
/// built and still hidden.
pub fn make_tool_window(tools: isize) {
    let h = hwnd(tools);
    unsafe {
        let style = GetWindowLongPtrW(h, GWL_EXSTYLE);
        SetWindowLongPtrW(h, GWL_EXSTYLE, style | WS_EX_TOOLWINDOW.0 as isize);
    }
}

/// The window's current size in physical px, or `None` when the call fails.
/// The tracker compares it with the size it asked for: on a monitor with a
/// different DPI, tao resizes the window itself after `SetWindowPos` moves it
/// there.
pub fn window_size(tools: isize) -> Option<(i32, i32)> {
    let mut r = RECT::default();
    unsafe { GetWindowRect(hwnd(tools), &mut r) }.ok()?;
    Some((r.right - r.left, r.bottom - r.top))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Placement {
    pub visible: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Shows, hides or moves the tools window. `HWND_TOPMOST` only while
/// visible, so it never floats over other apps. `SWP_ASYNCWINDOWPOS`: the
/// window belongs to the UI thread and the tracker runs on a worker; the
/// flag stops the tracker from blocking on the UI thread. wry resizes the
/// WebView2 controller on `WM_SIZE`, so the page follows a Win32 resize.
pub fn place(tools: isize, p: Placement) {
    let h = hwnd(tools);
    let result = unsafe {
        if p.visible {
            SetWindowPos(
                h,
                Some(HWND_TOPMOST),
                p.x,
                p.y,
                p.width,
                p.height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS,
            )
        } else {
            SetWindowPos(
                h,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS,
            )
        }
    };
    if let Err(err) = result {
        tracing::debug!("SetWindowPos failed: {err}");
    }
}

/// Builds the hidden tools window. Call it from a task, never from a
/// synchronous command on the main thread (that deadlocks on Windows).
fn build_window(
    app: &tauri::AppHandle,
    label: &str,
    device_id: &str,
    device_name: &str,
) -> tauri::Result<tauri::WebviewWindow> {
    let url = tools_url(device_id, device_name);
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into()))
            .title("Cowbell mirror tools")
            // Logical px; the tracker sets the real size at once.
            .inner_size(STRIP_WIDTH, STRIP_HEIGHT)
            .decorations(false)
            // `true` draws a 1 px white border on an undecorated window.
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            // Topmost is set by `SetWindowPos` only.
            .always_on_top(false)
            .focused(false)
            .visible(false)
            .zoom_hotkeys_enabled(false)
            .background_color(tauri::window::Color(0x1f, 0x1f, 0x1f, 0xff));
    if let Some(args) = main_browser_args(app) {
        builder = builder.additional_browser_args(&args);
    }
    builder.build()
}

enum Tick {
    Continue,
    Stop,
}

/// One placement step, shared by the tracker and `mirror_tools_resize`:
/// snapshot scrcpy, dock, decide visibility, place when it changed, and tell
/// the page when the dock side flipped. `last` `None` forces a placement.
fn apply(
    app: &tauri::AppHandle,
    label: &str,
    tools_hwnd: isize,
    last: &mut Option<Placement>,
) -> Tick {
    use tauri::{Emitter, Manager};

    let state = app.state::<MirrorToolsState>();
    let Some(entry) = state.get(label) else {
        return Tick::Stop;
    };
    let Some(snap) = snapshot(entry.scrcpy_hwnd) else {
        return Tick::Stop;
    };
    // An open Screenshot or Record panel is never forced on top of another app.
    let pinned = !entry.expanded && entry.pinned(Instant::now());
    let size = fit_height_to(
        tools_size(entry.expanded, pinned, snap.scale, snap.work_area),
        snap.frame,
        entry.expanded,
        snap.scale,
    );
    let gap = (DOCK_GAP * snap.scale).round() as i32;
    let dock = dock_position(snap.frame, size, snap.work_area, gap);
    let visible = tools_visible(
        VisibilityInput {
            scrcpy_exists: true,
            scrcpy_minimized: snap.minimized,
            ready: entry.ready,
            fits: dock.is_some(),
            foreground: foreground(entry.scrcpy_hwnd, tools_hwnd),
            pinned,
        },
        last.is_some_and(|p| p.visible),
    );
    let placement = match dock {
        // A hidden window keeps the default position, so a moving scrcpy
        // does not repeat the hide.
        Some(d) if visible => Placement {
            visible: true,
            x: d.x,
            y: d.y,
            width: size.width,
            height: size.height,
        },
        _ => Placement::default(),
    };
    // Place only on a change: the idle cost stays near zero. One more case:
    // moving the window to a monitor with another DPI makes tao resize it
    // (`WM_DPICHANGED`), so its real size no longer matches `last`. Place
    // again; the second `SetWindowPos` lands on the same monitor and sticks.
    // The 2 px slack keeps a rounding difference from re-placing every tick.
    let resized_by_dpi = placement.visible
        && last.is_some_and(|p| p.visible)
        && window_size(tools_hwnd).is_some_and(|(w, h)| {
            (w - placement.width).abs() > 2 || (h - placement.height).abs() > 2
        });
    if *last != Some(placement) || resized_by_dpi {
        place(tools_hwnd, placement);
        *last = Some(placement);
    }
    if let Some(d) = dock {
        if d.side != entry.side {
            state.update(label, |e| e.side = d.side);
            let _ = app.emit_to(label, "mirror-tools-side", d.side);
        }
    }
    Tick::Continue
}

/// Waits for the scrcpy window to appear, up to `FIND_TIMEOUT`. `None` when
/// it never shows or scrcpy exits first.
async fn find_scrcpy_window(child: &mut tokio::process::Child, device_id: &str) -> Option<isize> {
    let pid = child.id()?;
    let title = scrcpy_window_title(device_id);
    let deadline = tokio::time::Instant::now() + FIND_TIMEOUT;
    loop {
        if let Some(hwnd) = find_window(&title, pid) {
            return Some(hwnd);
        }
        if tokio::time::Instant::now() >= deadline || !matches!(child.try_wait(), Ok(None)) {
            return None;
        }
        tokio::time::sleep(TRACK_INTERVAL).await;
    }
}

/// Owns the tools window for one scrcpy: find the scrcpy window, build the
/// tools window, follow it until either side closes. Spawned by
/// `android_mirror`. A failure only logs: scrcpy itself works.
pub async fn run(
    app: tauri::AppHandle,
    mut child: tokio::process::Child,
    device_id: String,
    device_name: String,
) {
    use tauri::Manager;

    let state = app.state::<MirrorToolsState>();
    let label = tools_label(&device_id);
    if !state.claim(&label) {
        tracing::info!("mirror tools window already open for {device_id}");
        return;
    }
    let Some(scrcpy_hwnd) = find_scrcpy_window(&mut child, &device_id).await else {
        tracing::warn!("scrcpy window not found for {device_id}");
        state.release(&label);
        return;
    };
    state.update(&label, |e| e.scrcpy_hwnd = scrcpy_hwnd);
    let window = match build_window(&app, &label, &device_id, &device_name) {
        Ok(window) => window,
        Err(err) => {
            tracing::warn!("mirror tools window failed for {device_id}: {err}");
            state.release(&label);
            return;
        }
    };
    let tools_hwnd = match window.hwnd() {
        Ok(hwnd) => Some(hwnd.0 as isize),
        Err(err) => {
            tracing::warn!("mirror tools window has no hwnd: {err}");
            None
        }
    };
    // Why the tracker stopped, for the recorder that may be running.
    let mut cause = StopCause::MirrorClosed;
    if let Some(tools_hwnd) = tools_hwnd {
        // Once, while the window is still hidden (see the function's note).
        make_tool_window(tools_hwnd);
        let mut last = None;
        loop {
            tokio::select! {
                _ = child.wait() => break,
                _ = tokio::time::sleep(TRACK_INTERVAL) => {}
            }
            // The user closed the tools window.
            if app.get_webview_window(&label).is_none() {
                cause = StopCause::ToolsClosed;
                break;
            }
            if let Tick::Stop = apply(&app, &label, tools_hwnd, &mut last) {
                break;
            }
        }
    }
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.destroy();
    }
    // After the window is gone, so a finalize of up to 5 s never leaves a
    // frozen strip on screen; the recorder does not need the window. Before
    // `release`, so a mirror re-opened during the stop does not get
    // `already_recording`.
    crate::record::stop_for_device(&app, &device_id, cause).await;
    state.release(&label);
}

/// The Windows body of `mirror_tools_resize`: dock for the new size, record
/// `expanded` and `ready`, post the resize. Returns the side scrcpy is on.
pub fn resize(
    window: &tauri::WebviewWindow,
    state: &MirrorToolsState,
    entry: ToolsEntry,
    expanded: bool,
) -> Result<DockSide, ApiError> {
    use tauri::Manager;

    let label = window.label().to_string();
    let snap = snapshot(entry.scrcpy_hwnd)
        .ok_or_else(|| api_error("mirror_closed", "The mirror window is closed"))?;
    let pinned = !expanded && entry.pinned(Instant::now());
    let size = fit_height_to(
        tools_size(expanded, pinned, snap.scale, snap.work_area),
        snap.frame,
        expanded,
        snap.scale,
    );
    let gap = (DOCK_GAP * snap.scale).round() as i32;
    let dock = dock_position(snap.frame, size, snap.work_area, gap);
    // No room: leave `expanded` as it is.
    if expanded && dock.is_none() {
        return Err(api_error(
            "no_room",
            "No room next to the mirror for the preview",
        ));
    }
    let updated = state
        .update(&label, |e| {
            e.expanded = expanded;
            e.ready = true;
        })
        .ok_or_else(|| {
            api_error(
                "not_mirror_tools",
                "This window is not a mirror tools window",
            )
        })?;
    let tools_hwnd = window
        .hwnd()
        .map_err(|err| api_error("window_failed", err.to_string()))?
        .0 as isize;
    // Post the resize now. `SWP_ASYNCWINDOWPOS` applies it a moment later,
    // so the page may render once into the old size before it lands.
    apply(window.app_handle(), &label, tools_hwnd, &mut None);
    Ok(dock.map_or(updated.side, |d| d.side))
}
