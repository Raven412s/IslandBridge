use crate::models::{DisplayInfo, InteractiveRect};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

pub const ISLAND_WINDOW_WIDTH: i32 = 680;
pub const ISLAND_WINDOW_HEIGHT: i32 = 560;
const WINDOW_MIN_COMPACT_WIDTH: i32 = 200;
const WINDOW_MIN_COMPACT_HEIGHT: i32 = 64;
const WINDOW_FIT_PAD_PX: i32 = 24;
const FULLSCREEN_POLL_MS: u64 = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy)]
struct Anchor {
    center_x: f64,
    top_y: f64,
}

pub fn compute_fitted_window_bounds(
    work_area: WindowBounds,
    rects: &[InteractiveRect],
    anchor: Option<(f64, f64)>,
) -> WindowBounds {
    let mut max_w = 0.0f64;
    let mut max_h = 0.0f64;

    for r in rects {
        if r.width.is_finite() && r.height.is_finite() && r.width > 0.0 && r.height > 0.0 {
            if r.width > max_w {
                max_w = r.width;
            }
            if r.height > max_h {
                max_h = r.height;
            }
        }
    }

    let raw_w = if max_w > 0.0 {
        max_w.round() as i32 + WINDOW_FIT_PAD_PX
    } else {
        WINDOW_MIN_COMPACT_WIDTH
    };
    let raw_h = if max_h > 0.0 {
        max_h.round() as i32 + WINDOW_FIT_PAD_PX
    } else {
        WINDOW_MIN_COMPACT_HEIGHT
    };

    let width = raw_w.clamp(160, ISLAND_WINDOW_WIDTH);
    let height = raw_h.clamp(WINDOW_MIN_COMPACT_HEIGHT, ISLAND_WINDOW_HEIGHT);

    let (desired_x, desired_y) = match anchor {
        Some((cx, ty)) => ((cx - width as f64 / 2.0).round() as i32, ty.round() as i32),
        None => (
            work_area.x + ((work_area.width - width) as f64 / 2.0).round() as i32,
            work_area.y,
        ),
    };

    let max_x = work_area.x + (work_area.width - width).max(0);
    let max_y = work_area.y + (work_area.height - height).max(0);
    let x = desired_x.clamp(work_area.x, max_x);
    let y = desired_y.clamp(work_area.y, max_y);

    WindowBounds {
        x,
        y,
        width,
        height,
    }
}

struct Inner {
    interactive_rects: Vec<InteractiveRect>,
    custom_anchor: Option<Anchor>,
    manually_visible: bool,
    fullscreen_hide_enabled: bool,
    fullscreen_hide_paused: bool,
    hidden_for_fullscreen: bool,
    last_bounds: Option<WindowBounds>,
}

#[derive(Clone)]
pub struct WindowManager {
    app: AppHandle,
    inner: Arc<Mutex<Inner>>,
    on_visibility_change: Arc<Mutex<Option<Arc<dyn Fn(bool) + Send + Sync>>>>,
}

impl WindowManager {
    pub fn new(app: AppHandle, initial_fullscreen_hide: bool) -> Self {
        Self {
            app,
            inner: Arc::new(Mutex::new(Inner {
                interactive_rects: Vec::new(),
                custom_anchor: None,
                manually_visible: true,
                fullscreen_hide_enabled: initial_fullscreen_hide,
                fullscreen_hide_paused: false,
                hidden_for_fullscreen: false,
                last_bounds: None,
            })),
            on_visibility_change: Arc::new(Mutex::new(None)),
        }
    }

    pub fn set_visibility_listener(&self, cb: Arc<dyn Fn(bool) + Send + Sync>) {
        *self.on_visibility_change.lock().unwrap() = Some(cb);
    }

    fn emit_visibility(&self, visible: bool) {
        let cb = self.on_visibility_change.lock().unwrap().clone();
        if let Some(f) = cb {
            f(visible);
        }
    }

    pub fn get_window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window("island")
    }

    pub fn init_window(&self) {
        if let Some(win) = self.get_window() {
            let _ = win.set_always_on_top(true);
            let _ = win.set_skip_taskbar(true);
            let _ = win.set_shadow(false);
            self.apply_fitted_bounds();
            show_inactive(&win);
            self.emit_visibility(true);
        }
        self.start_fullscreen_watcher();
    }

    pub fn set_interactive_rects(&self, rects: Vec<InteractiveRect>) {
        let valid: Vec<InteractiveRect> = rects
            .into_iter()
            .filter(|r| {
                r.x.is_finite()
                    && r.y.is_finite()
                    && r.width.is_finite()
                    && r.height.is_finite()
                    && r.width > 0.0
                    && r.height > 0.0
            })
            .collect();
        self.inner.lock().unwrap().interactive_rects = valid;
        self.apply_fitted_bounds();
    }

    pub fn set_focusable(&self, focusable: bool) {
        if let Some(win) = self.get_window() {
            let _ = win.set_focusable(true);
            if focusable {
                let _ = win.set_focus();
            } else if win.is_focused().unwrap_or(false) {
                blur_window(&win);
            }
        }
    }

    pub fn set_fullscreen_hide(&self, enabled: bool) {
        let restore = {
            let mut inner = self.inner.lock().unwrap();
            inner.fullscreen_hide_enabled = enabled;
            !enabled && inner.hidden_for_fullscreen
        };
        if restore {
            self.restore_from_fullscreen_hide();
        }
    }

    pub fn set_fullscreen_hide_paused(&self, paused: bool) {
        let restore = {
            let mut inner = self.inner.lock().unwrap();
            inner.fullscreen_hide_paused = paused;
            paused && inner.hidden_for_fullscreen
        };
        if restore {
            self.restore_from_fullscreen_hide();
        }
    }

    pub fn is_fullscreen_hide_paused(&self) -> bool {
        self.inner.lock().unwrap().fullscreen_hide_paused
    }

    pub fn is_visible(&self) -> bool {
        self.get_window()
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false)
    }

    pub fn show(&self) {
        {
            let mut inner = self.inner.lock().unwrap();
            inner.manually_visible = true;
            inner.hidden_for_fullscreen = false;
        }
        if let Some(win) = self.get_window() {
            self.apply_fitted_bounds();
            let _ = win.set_always_on_top(true);
            show_inactive(&win);
        }
        self.emit_visibility(true);
    }

    pub fn hide(&self) {
        self.inner.lock().unwrap().manually_visible = false;
        if let Some(win) = self.get_window() {
            let _ = win.hide();
        }
        self.emit_visibility(false);
    }

    pub fn toggle_visible(&self) -> bool {
        let currently_shown = {
            let inner = self.inner.lock().unwrap();
            inner.manually_visible
        } && self.is_visible();
        if currently_shown {
            self.hide();
            false
        } else {
            self.show();
            true
        }
    }

    pub fn get_display_info(&self) -> DisplayInfo {
        let Some(win) = self.get_window() else {
            return DisplayInfo {
                width: ISLAND_WINDOW_WIDTH as u32,
                height: ISLAND_WINDOW_HEIGHT as u32,
                work_area_width: ISLAND_WINDOW_WIDTH as u32,
                work_area_height: ISLAND_WINDOW_HEIGHT as u32,
                scale_factor: 1.0,
            };
        };

        let monitor = win.current_monitor().ok().flatten().or_else(|| win.primary_monitor().ok().flatten());
        let Some(mon) = monitor else {
            return DisplayInfo {
                width: ISLAND_WINDOW_WIDTH as u32,
                height: ISLAND_WINDOW_HEIGHT as u32,
                work_area_width: ISLAND_WINDOW_WIDTH as u32,
                work_area_height: ISLAND_WINDOW_HEIGHT as u32,
                scale_factor: 1.0,
            };
        };

        let scale = mon.scale_factor();
        let size = mon.size();
        let wa = mon.work_area().size;
        DisplayInfo {
            width: (size.width as f64 / scale).round() as u32,
            height: (size.height as f64 / scale).round() as u32,
            work_area_width: (wa.width as f64 / scale).round() as u32,
            work_area_height: (wa.height as f64 / scale).round() as u32,
            scale_factor: scale,
        }
    }

    pub fn move_by(&self, delta_x: f64, delta_y: f64) {
        if !delta_x.is_finite() || !delta_y.is_finite() || (delta_x == 0.0 && delta_y == 0.0) {
            return;
        }
        let Some(win) = self.get_window() else {
            return;
        };
        let work_area = self.logical_work_area(&win);
        let next_bounds = {
            let mut inner = self.inner.lock().unwrap();
            let current = inner.last_bounds.unwrap_or_else(|| {
                compute_fitted_window_bounds(work_area, &inner.interactive_rects, None)
            });
            let base_cx = inner
                .custom_anchor
                .map(|a| a.center_x)
                .unwrap_or(current.x as f64 + current.width as f64 / 2.0);
            let base_ty = inner
                .custom_anchor
                .map(|a| a.top_y)
                .unwrap_or(current.y as f64);
            let target = compute_fitted_window_bounds(
                work_area,
                &inner.interactive_rects,
                Some((base_cx + delta_x, base_ty + delta_y)),
            );
            inner.custom_anchor = Some(Anchor {
                center_x: target.x as f64 + target.width as f64 / 2.0,
                top_y: target.y as f64,
            });
            inner.last_bounds = Some(target);
            target
        };
        apply_logical_bounds(&win, next_bounds);
    }

    pub fn reset_position(&self) {
        self.inner.lock().unwrap().custom_anchor = None;
        self.apply_fitted_bounds();
    }

    pub async fn with_dialog_overlay_suspended<T, F>(&self, fut: F) -> T
    where
        F: std::future::Future<Output = T>,
    {
        if let Some(win) = self.get_window() {
            let _ = win.set_always_on_top(false);
        }
        let result = fut.await;
        if let Some(win) = self.get_window() {
            let _ = win.set_always_on_top(true);
        }
        result
    }

    fn logical_work_area(&self, win: &WebviewWindow) -> WindowBounds {
        let mon = win
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| win.primary_monitor().ok().flatten());
        match mon {
            Some(m) => {
                let scale = m.scale_factor();
                let wa = m.work_area();
                WindowBounds {
                    x: (wa.position.x as f64 / scale).round() as i32,
                    y: (wa.position.y as f64 / scale).round() as i32,
                    width: (wa.size.width as f64 / scale).round() as i32,
                    height: (wa.size.height as f64 / scale).round() as i32,
                }
            }
            None => WindowBounds {
                x: 0,
                y: 0,
                width: ISLAND_WINDOW_WIDTH,
                height: ISLAND_WINDOW_HEIGHT,
            },
        }
    }

    fn apply_fitted_bounds(&self) {
        let Some(win) = self.get_window() else {
            return;
        };
        let work_area = self.logical_work_area(&win);
        let to_apply = {
            let mut inner = self.inner.lock().unwrap();
            let anchor = inner.custom_anchor.map(|a| (a.center_x, a.top_y));
            let target = compute_fitted_window_bounds(work_area, &inner.interactive_rects, anchor);
            if inner.last_bounds == Some(target) {
                None
            } else {
                inner.last_bounds = Some(target);
                Some(target)
            }
        };

        if let Some(bounds) = to_apply {
            apply_logical_bounds(&win, bounds);
        }
    }

    fn restore_from_fullscreen_hide(&self) {
        let should_show = {
            let mut inner = self.inner.lock().unwrap();
            if !inner.hidden_for_fullscreen {
                return;
            }
            inner.hidden_for_fullscreen = false;
            inner.manually_visible
        };
        if should_show {
            if let Some(win) = self.get_window() {
                let _ = win.set_always_on_top(true);
                show_inactive(&win);
                self.emit_visibility(true);
            }
        }
    }

    fn start_fullscreen_watcher(&self) {
        #[cfg(windows)]
        {
            let wm = self.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_millis(FULLSCREEN_POLL_MS));
                loop {
                    interval.tick().await;
                    let should_check = {
                        let inner = wm.inner.lock().unwrap();
                        inner.fullscreen_hide_enabled
                            && !inner.fullscreen_hide_paused
                            && inner.manually_visible
                    };
                    if !should_check {
                        continue;
                    }
                    let is_fs = is_foreground_window_fullscreen();
                    let action = {
                        let mut inner = wm.inner.lock().unwrap();
                        if !inner.fullscreen_hide_enabled
                            || inner.fullscreen_hide_paused
                            || !inner.manually_visible
                        {
                            None
                        } else if is_fs && !inner.hidden_for_fullscreen {
                            inner.hidden_for_fullscreen = true;
                            Some(false)
                        } else if !is_fs && inner.hidden_for_fullscreen {
                            inner.hidden_for_fullscreen = false;
                            Some(true)
                        } else {
                            None
                        }
                    };
                    if let Some(show) = action {
                        if let Some(win) = wm.get_window() {
                            if show {
                                let _ = win.set_always_on_top(true);
                                show_inactive(&win);
                                wm.emit_visibility(true);
                            } else {
                                let _ = win.hide();
                                wm.emit_visibility(false);
                            }
                        }
                    }
                }
            });
        }
    }
}

fn apply_logical_bounds(win: &WebviewWindow, bounds: WindowBounds) {
    let _ = win.set_size(LogicalSize::new(bounds.width as f64, bounds.height as f64));
    let _ = win.set_position(LogicalPosition::new(bounds.x as f64, bounds.y as f64));
}

#[cfg(windows)]
fn show_inactive(win: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let _ = ShowWindow(HWND(hwnd.0), SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = win.show();
    }
}

#[cfg(not(windows))]
fn show_inactive(win: &WebviewWindow) {
    let _ = win.show();
}

#[cfg(windows)]
fn blur_window(_win: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    use windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow;
    unsafe {
        let desktop: HWND = GetDesktopWindow();
        if !desktop.0.is_null() {
            let _ = SetForegroundWindow(desktop);
        }
    }
}

#[cfg(not(windows))]
fn blur_window(_win: &WebviewWindow) {}

#[cfg(windows)]
fn is_foreground_window_fullscreen() -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return false;
        }
        let mut fg_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut fg_pid));
        if fg_pid != 0 && fg_pid == std::process::id() {
            return false;
        }
        let mut class_buf = [0u16; 256];
        let len = GetClassNameW(hwnd, &mut class_buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&class_buf[..len as usize]);
            if cls.eq_ignore_ascii_case("Progman") || cls.eq_ignore_ascii_case("WorkerW") {
                return false;
            }
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if mon.0.is_null() {
            return false;
        }
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return false;
        }
        let mut r = RECT::default();
        if GetWindowRect(hwnd, &mut r).is_err() {
            return false;
        }
        let m = mi.rcMonitor;
        r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_compact_and_expanded_bounds_symmetrically() {
        let wa = WindowBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let idle = compute_fitted_window_bounds(wa, &[], None);
        assert_eq!(idle.width, 200);
        assert_eq!(idle.height, 64);
        assert_eq!(idle.x, 860);
        assert_eq!(idle.y, 0);

        let rects = vec![InteractiveRect {
            x: 0.0,
            y: 0.0,
            width: 248.0,
            height: 36.0,
        }];
        let active = compute_fitted_window_bounds(wa, &rects, None);
        assert_eq!(active.width, 272);
        assert_eq!(active.height, 64);
        assert_eq!(active.x, 824);

        let anchored = compute_fitted_window_bounds(wa, &rects, Some((50.0, -20.0)));
        assert_eq!(anchored.x, 0);
        assert_eq!(anchored.y, 0);
    }
}
