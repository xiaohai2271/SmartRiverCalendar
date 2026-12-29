// 小面板显隐控制器（全部在 Tauri 主线程串行执行，作为唯一写入者）
// 时钟点击、失焦自动隐藏、托盘菜单切换统一经由本模块的同步主线程命令处理，杜绝跨进程/异步双写竞态

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::clock_finder::{TaskbarEdge, ClockTarget};

pub const CALENDAR_POPUP_LABEL: &str = "calendar-popup";

/// 默认逻辑尺寸档位
pub fn logical_size_for_preset(preset: &str) -> (i32, i32) {
    match preset {
        "small" => (280, 400),
        "large" => (400, 560),
        _ => (340, 480),
    }
}

/// 手动切换后的失焦隐藏保护窗口（毫秒）
pub const BLUR_HIDE_PROTECT_MS: u64 = 450;

fn mono_start() -> Instant {
    static START: OnceLock<Instant> = OnceLock::new();
    *START.get_or_init(Instant::now)
}

fn mono_now_ms() -> u64 {
    mono_start().elapsed().as_millis() as u64
}

static SUPPRESS_BLUR_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

/// 当前是否允许因失焦隐藏（非主线程只读查询也安全）
pub fn should_hide_on_blur() -> bool {
    mono_now_ms() >= SUPPRESS_BLUR_UNTIL_MS.load(Ordering::SeqCst)
}

fn protect_blur(ms: u64) {
    SUPPRESS_BLUR_UNTIL_MS.store(mono_now_ms() + ms, Ordering::SeqCst);
}

/// 纯函数：按任务栏边缘、DPI 与显示器物理矩形计算小面板外框目标位置（支持负坐标副屏）
pub fn compute_popup_position(
    clock_rect: &RECT,
    taskbar_rect: &RECT,
    monitor_rect: &RECT,
    edge: TaskbarEdge,
    dpi: u32,
    logical_w: i32,
    logical_h: i32,
) -> (i32, i32, i32, i32) {
    let dpi_val = if dpi == 0 { 96 } else { dpi } as f64;
    let scale = dpi_val / 96.0;
    let phys_w = ((logical_w as f64) * scale).round() as i32;
    let phys_h = ((logical_h as f64) * scale).round() as i32;
    let gap = (4.0 * scale).round() as i32;
    let margin = (8.0 * scale).round() as i32;

    let clock_cx = (clock_rect.left + clock_rect.right) / 2;
    let clock_cy = (clock_rect.top + clock_rect.bottom) / 2;

    let mut x = match edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => clock_cx - phys_w / 2,
        TaskbarEdge::Left => taskbar_rect.right + gap,
        TaskbarEdge::Right => taskbar_rect.left - phys_w - gap,
    };
    let mut y = match edge {
        TaskbarEdge::Bottom => taskbar_rect.top - phys_h - gap,
        TaskbarEdge::Top => taskbar_rect.bottom + gap,
        TaskbarEdge::Left | TaskbarEdge::Right => clock_cy - phys_h / 2,
    };

    let min_x = monitor_rect.left + margin;
    let max_x = (monitor_rect.right - phys_w - margin).max(min_x);
    let min_y = monitor_rect.top + margin;
    let max_y = (monitor_rect.bottom - phys_h - margin).max(min_y);

    x = x.clamp(min_x, max_x);
    y = y.clamp(min_y, max_y);
    (x, y, phys_w, phys_h)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToggleDecision {
    ShowAtClock,
    Hide,
    MoveToClock,
}

pub fn decide_toggle(visible: bool, visible_monitor: Option<isize>, target_monitor: isize) -> ToggleDecision {
    if !visible {
        ToggleDecision::ShowAtClock
    } else if visible_monitor == Some(target_monitor) {
        ToggleDecision::Hide
    } else {
        ToggleDecision::MoveToClock
    }
}

static LOGICAL_SIZE: Mutex<(i32, i32)> = Mutex::new((340, 480));

pub fn set_logical_size(w: i32, h: i32) {
    if w >= 200 && w <= 800 && h >= 200 && h <= 1000 {
        if let Ok(mut guard) = LOGICAL_SIZE.lock() {
            *guard = (w, h);
        }
    }
}

fn get_logical_size() -> (i32, i32) {
    LOGICAL_SIZE.lock().map(|g| *g).unwrap_or((340, 480))
}

struct ControllerCounters { seq: u64 }
static COUNTERS: OnceLock<Mutex<ControllerCounters>> = OnceLock::new();

fn next_seq() -> u64 {
    let m = COUNTERS.get_or_init(|| Mutex::new(ControllerCounters { seq: 0 }));
    let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
    g.seq += 1;
    g.seq
}

/// 缓存自家小面板顶层 HWND（由窗口创建/事件回调或控制器调用）
pub fn cache_popup_hwnd(hwnd: isize) {
    super::hook::set_popup_toplevel_hwnd(Some(hwnd));
}

fn get_popup_hwnd(window: &tauri::WebviewWindow) -> Option<isize> {
    window.hwnd().ok().map(|h| {
        let raw = h.0 as isize;
        cache_popup_hwnd(raw);
        raw
    })
}

/// 在窗口目标显示器位置展示并聚焦（只执行一次 SetWindowPos 设置位置尺寸，避免重复 set_size/set_position 闪烁）
fn show_popup_at(window: &tauri::WebviewWindow, hwnd_raw: isize, x: i32, y: i32, pw: i32, ph: i32) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), x, y, pw, ph, SWP_NOACTIVATE);
    }
    let _ = window.set_always_on_top(true);
    let _ = window.show();
    let _ = window.set_focus();
}

/// 时钟点击处理（在 Tauri 主线程执行）
pub fn apply_clock_click_on_main_thread(app: &AppHandle, target: &ClockTarget) {
    let seq = next_seq();
    protect_blur(BLUR_HIDE_PROTECT_MS);

    let Some(window) = app.get_webview_window(CALENDAR_POPUP_LABEL) else {
        return;
    };
    let Some(hwnd_raw) = get_popup_hwnd(&window) else { return; };

    let visible = window.is_visible().unwrap_or(false);
    let visible_monitor: Option<isize> = if visible {
        unsafe {
            let mon = MonitorFromWindow(HWND(hwnd_raw as *mut core::ffi::c_void), MONITOR_DEFAULTTONULL);
            if mon.0.is_null() { None } else { Some(mon.0 as isize) }
        }
    } else {
        None
    };

    let decision = decide_toggle(visible, visible_monitor, target.monitor_handle);
    let (lw, lh) = get_logical_size();
    let (x, y, pw, ph) = compute_popup_position(
        &target.rect,
        &target.taskbar_rect,
        &target.monitor_rect,
        target.edge,
        target.dpi,
        lw,
        lh,
    );

    match decision {
        ToggleDecision::Hide => {
            let _ = window.hide();
            emit_visibility(app, false, seq);
            log::info!("[PopupController] seq={} 同屏点击 → 立即隐藏小面板", seq);
        }
        ToggleDecision::ShowAtClock | ToggleDecision::MoveToClock => {
            show_popup_at(&window, hwnd_raw, x, y, pw, ph);
            emit_visibility(app, true, seq);
            let _ = window.emit("popup-shown", serde_json::json!({ "seq": seq }));
            // 自家小面板已抢到前台，系统漏网弹窗会因失焦自动收起；同时提前结束 flyout_guard 窗口，避免误关 Win+N
            super::hook::clear_clock_intercept_window();
            log::info!("[PopupController] seq={} {:?} → 显示小面板 pos=({}, {}) size={}x{} mon={}", seq, decision, x, y, pw, ph, target.monitor_handle);
        }
    }
}

fn emit_visibility(app: &AppHandle, visible: bool, seq: u64) {
    let _ = app.emit("popup-visibility-changed", serde_json::json!({ "visible": visible, "seq": seq }));
    let _ = app.emit("calendar-popup-visibility-changed", serde_json::json!({ "visible": visible }));
}

/// 立即隐藏小面板（用于关闭开关、退出清理或统一隐藏）
pub fn hide_popup_immediate(app: &AppHandle) {
    protect_blur(BLUR_HIDE_PROTECT_MS);
    if let Some(window) = app.get_webview_window(CALENDAR_POPUP_LABEL) {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        }
    }
    emit_visibility(app, false, next_seq());
}

/// 同步主线程失焦隐藏请求（在主线程串行执行）：
/// 与时钟点击显隐在同一队列线性化；若处于手动切换保护期或窗口已重新聚焦则拒绝隐藏
pub fn request_blur_hide_on_main_thread(app: &AppHandle) -> bool {
    if !should_hide_on_blur() {
        return false;
    }
    if let Some(window) = app.get_webview_window(CALENDAR_POPUP_LABEL) {
        if !window.is_visible().unwrap_or(false) {
            return false;
        }
        if window.is_focused().unwrap_or(false) {
            return false;
        }
        // 检查当前前台窗口：若鼠标刚点下自家小面板导致短暂切换中则保守不隐藏
        unsafe {
            let fg = GetForegroundWindow();
            if let Ok(hwnd) = window.hwnd() {
                if fg.0 == hwnd.0 {
                    return false;
                }
            }
        }
        let _ = window.hide();
        emit_visibility(app, false, next_seq());
        return true;
    }
    false
}

/// 托盘菜单「日历面板」二态切换（在主线程串行执行）：当前可见则直接隐藏，否则定位到光标所在显示器时钟旁显示
pub fn toggle_near_cursor_monitor(app: &AppHandle) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        let seq = next_seq();
        protect_blur(BLUR_HIDE_PROTECT_MS);
        let Some(window) = app_clone.get_webview_window(CALENDAR_POPUP_LABEL) else { return; };
        let Some(hwnd_raw) = get_popup_hwnd(&window) else { return; };

        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
            emit_visibility(&app_clone, false, seq);
            return;
        }

        // 优先定位到光标所在显示器的时钟旁；尚未扫描到时钟则用工作区下沿
        if let Some(target) = find_target_for_cursor_monitor() {
            let (lw, lh) = get_logical_size();
            let (x, y, pw, ph) = compute_popup_position(&target.rect, &target.taskbar_rect, &target.monitor_rect, target.edge, target.dpi, lw, lh);
            show_popup_at(&window, hwnd_raw, x, y, pw, ph);
        } else {
            show_popup_fallback_near_workarea(&window, hwnd_raw);
        }
        emit_visibility(&app_clone, true, seq);
        let _ = window.emit("popup-shown", serde_json::json!({ "seq": seq }));
        super::hook::clear_clock_intercept_window();
    });
}

fn show_popup_fallback_near_workarea(window: &tauri::WebviewWindow, hwnd_raw: isize) {
    unsafe {
        let mut pt = POINT::default();
        let _ = GetCursorPos(&mut pt);
        let mon = MonitorFromPoint(pt, MONITOR_DEFAULTTOPRIMARY);
        let mut mi = windows::Win32::Graphics::Gdi::MONITORINFO {
            cbSize: std::mem::size_of::<windows::Win32::Graphics::Gdi::MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        let _ = GetMonitorInfoW(mon, &mut mi);
        let wr = mi.rcWork;
        let mr = mi.rcMonitor;
        let scale = windows::Win32::UI::HiDpi::GetDpiForWindow(HWND(hwnd_raw as *mut core::ffi::c_void)).max(96) as f64 / 96.0;
        let th = (48.0 * scale) as i32;
        let tb = RECT { left: mr.left, top: mr.bottom - th, right: mr.right, bottom: mr.bottom };
        let clock = RECT { left: mr.right - (120.0 * scale) as i32, top: tb.top, right: mr.right, bottom: mr.bottom };
        let (lw, lh) = get_logical_size();
        let (x, y, pw, ph) = compute_popup_position(&clock, &tb, &mr, TaskbarEdge::Bottom, (scale * 96.0) as u32, lw, lh);
        let _ = wr;
        show_popup_at(window, hwnd_raw, x, y, pw, ph);
    }
}

fn find_target_for_cursor_monitor() -> Option<ClockTarget> {
    unsafe {
        let mut pt = POINT::default();
        let _ = GetCursorPos(&mut pt);
        let mon = MonitorFromPoint(pt, MONITOR_DEFAULTTOPRIMARY);
        let list = super::region_updater::CLOCK_TARGETS.read().ok()?;
        list.iter().find(|t| t.monitor_handle == mon.0 as isize).cloned()
    }
}

use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITOR_DEFAULTTOPRIMARY, MONITOR_DEFAULTTONULL};

#[cfg(test)]
mod tests {
    use super::*;

    fn r(l: i32, t: i32, ri: i32, b: i32) -> RECT { RECT { left: l, top: t, right: ri, bottom: b } }

    #[test]
    fn bottom_taskbar_200dpi_positions_above_clock_without_overflow() {
        let clock = r(1031, 2440, 1168, 2536);
        let tb = r(0, 2440, 1200, 2536);
        let mon = r(0, 0, 1200, 2536);
        let (x, y, w, h) = compute_popup_position(&clock, &tb, &mon, TaskbarEdge::Bottom, 192, 340, 480);
        assert_eq!((w, h), (680, 960));
        assert!(x >= 0 && x + w <= 1200);
        assert_eq!(y + h, 2440 - 8);
        assert!(y > 0);
    }

    #[test]
    fn negative_coordinate_secondary_monitor_is_not_clamped_to_zero() {
        let mon = r(-1920, 0, 0, 1080);
        let tb = r(-1920, 1024, 0, 1080);
        let clock = r(-220, 1024, -80, 1080);
        let (x, y, w, h) = compute_popup_position(&clock, &tb, &mon, TaskbarEdge::Bottom, 96, 340, 480);
        assert!(x < 0, "负坐标副屏不能被截断到 0，实际 x={}", x);
        assert!(x >= -1920 && x + w <= 0);
        assert!(y + h <= 1024 && y >= 0);
    }

    #[test]
    fn top_left_right_taskbar_edges_place_popup_on_inner_side() {
        let mon = r(0, 0, 2560, 1440);
        let (_, y, _, _) = compute_popup_position(&r(2400, 0, 2530, 40), &r(0, 0, 2560, 40), &mon, TaskbarEdge::Top, 96, 340, 480);
        assert!(y >= 40);
        let (_, y2, w2, _) = compute_popup_position(&r(0, 1200, 60, 1280), &r(0, 0, 60, 1440), &mon, TaskbarEdge::Left, 96, 340, 480);
        assert!(y2 >= 0 && w2 == 340);
        let (x3, _, _, _) = compute_popup_position(&r(2500, 1200, 2560, 1280), &r(2500, 0, 2560, 1440), &mon, TaskbarEdge::Right, 96, 340, 480);
        assert!(x3 + 340 <= 2500);
    }

    #[test]
    fn toggle_decision_state_machine() {
        assert_eq!(decide_toggle(false, None, 1), ToggleDecision::ShowAtClock);
        assert_eq!(decide_toggle(true, Some(1), 1), ToggleDecision::Hide);
        assert_eq!(decide_toggle(true, Some(1), 2), ToggleDecision::MoveToClock);
        assert_eq!(decide_toggle(true, None, 2), ToggleDecision::MoveToClock);
    }

    #[test]
    fn logical_presets_match_frontend_sizes() {
        assert_eq!(logical_size_for_preset("small"), (280, 400));
        assert_eq!(logical_size_for_preset("medium"), (340, 480));
        assert_eq!(logical_size_for_preset("large"), (400, 560));
    }
}
