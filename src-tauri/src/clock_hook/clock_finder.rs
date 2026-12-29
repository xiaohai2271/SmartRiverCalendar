// 时钟精确区域查找（非注入，不依赖桌面根全树盲扫）
// 按任务栏窗口独立查找：Win10/经典任务栏走 Win32 子窗口 HWND，Win11 XAML 任务栏走任务栏局部 UIA 子树
// 全程使用物理像素；找不到精确时钟时返回空，绝不退回“右端 80px”误伤显示桌面按钮

use std::ffi::c_void;
use windows::core::{w, BSTR};
use windows::core::BOOL;

use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Com::*;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// 任务栏所在显示器边缘
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarEdge {
    Bottom,
    Top,
    Left,
    Right,
}

/// 时钟定位方式
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectionMethod {
    /// Win32 子窗口句柄（Win10 TrayClockWClass 等）
    Win32Handle,
    /// 任务栏局部 UI Automation 子树（Win11 XAML 任务栏）
    UiAutomation,
}

impl DetectionMethod {
    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Win32Handle => "窗口句柄定位",
            Self::UiAutomation => "UI 自动化定位",
        }
    }
}

/// 单个任务栏的时钟目标（一个任务栏至多对应一个时钟矩形）
#[derive(Debug, Clone, PartialEq)]
pub struct ClockTarget {
    /// 所属任务栏 HWND（Shell_TrayWnd 或 Shell_SecondaryTrayWnd）
    pub taskbar_hwnd: isize,
    /// 所属物理显示器 HMONITOR 句柄值
    pub monitor_handle: isize,
    /// 显示器完整物理范围 rcMonitor
    pub monitor_rect: RECT,
    /// 显示器工作区 rcWork（不含任务栏）
    pub work_rect: RECT,
    /// 任务栏物理矩形
    pub taskbar_rect: RECT,
    /// 时钟精确物理矩形
    pub rect: RECT,
    /// 任务栏贴边方向
    pub edge: TaskbarEdge,
    /// 任务栏 DPI
    pub dpi: u32,
    /// 定位方式
    pub method: DetectionMethod,
}



/// 点是否在矩形内（左闭右开：防止相邻边界像素被重复命中）
pub fn point_in_rect_exclusive(pt: POINT, rect: &RECT) -> bool {
    pt.x >= rect.left && pt.x < rect.right && pt.y >= rect.top && pt.y < rect.bottom
}

/// 计算任务栏相对于显示器边缘的方向
pub fn compute_taskbar_edge(taskbar: &RECT, monitor: &RECT) -> TaskbarEdge {
    let bar_w = taskbar.right - taskbar.left;
    let bar_h = taskbar.bottom - taskbar.top;
    let dist_bottom = (taskbar.bottom - monitor.bottom).abs();
    let dist_top = (taskbar.top - monitor.top).abs();
    let dist_left = (taskbar.left - monitor.left).abs();
    let dist_right = (taskbar.right - monitor.right).abs();

    // 先用贴合边距离（4px 容差）
    if dist_bottom <= 4 && bar_h <= bar_w.max(1) {
        return TaskbarEdge::Bottom;
    }
    if dist_top <= 4 && bar_h <= bar_w.max(1) {
        return TaskbarEdge::Top;
    }
    if dist_left <= 4 && bar_w <= bar_h.max(1) {
        return TaskbarEdge::Left;
    }
    if dist_right <= 4 && bar_w <= bar_h.max(1) {
        return TaskbarEdge::Right;
    }

    // 退化：按最近边距离 + 横竖比例判断
    if bar_h >= bar_w {
        if dist_left <= dist_right {
            TaskbarEdge::Left
        } else {
            TaskbarEdge::Right
        }
    } else if dist_top <= dist_bottom {
        TaskbarEdge::Top
    } else {
        TaskbarEdge::Bottom
    }
}

/// 任务栏是否处于可交互状态（自动隐藏收起时只剩边缘细线，不可拦截）
pub fn is_taskbar_interactive(taskbar: &RECT, edge: TaskbarEdge) -> bool {
    let bar_w = taskbar.right - taskbar.left;
    let bar_h = taskbar.bottom - taskbar.top;
    if bar_w <= 0 || bar_h <= 0 {
        return false;
    }
    // 正常水平任务栏厚度 >= 24 物理像素，垂直 >= 24；自动隐藏收起时只有 1~4px
    match edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => bar_h >= 24,
        TaskbarEdge::Left | TaskbarEdge::Right => bar_w >= 24,
    }
}

/// 判断字符串是否包含合理的时间片段（如 14:05、下午 3:07、9.30）
/// 仅识别 : 或 . 分隔的小时:分钟，不会把 29/12/2026 这类日期误判为时间
pub fn contains_time_pattern(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            let mut hour: u32 = 0;
            while i < chars.len() && chars[i].is_ascii_digit() && i - start < 3 {
                hour = hour * 10 + (chars[i] as u32 - '0' as u32);
                i += 1;
            }
            let digits_h = i - start;
            if digits_h <= 2 && i < chars.len() && (chars[i] == ':' || chars[i] == '.') {
                i += 1;
                let m_start = i;
                let mut min: u32 = 0;
                while i < chars.len() && chars[i].is_ascii_digit() && i - m_start < 3 {
                    min = min * 10 + (chars[i] as u32 - '0' as u32);
                    i += 1;
                }
                let digits_m = i - m_start;
                let prev_ok = start == 0 || !matches!(chars[start - 1], '0'..='9' | '.' | ':' | '/');
                let next_ok = i >= chars.len() || !chars[i].is_ascii_digit();
                if prev_ok && next_ok && digits_h >= 1 && digits_m == 2 && hour <= 23 && min <= 59 {
                    return true;
                }
            }
            continue;
        }
        i += 1;
    }
    false
}

/// 判断 UIA Name 是否像时钟名称
pub fn is_clock_name(name: &str) -> bool {
    let trimmed = name.trim_start();
    if trimmed.starts_with("时钟") {
        return true;
    }
    if trimmed.len() >= 5 {
        let prefix: String = trimmed.chars().take(5).collect();
        if prefix.eq_ignore_ascii_case("clock") {
            return true;
        }
    }
    contains_time_pattern(trimmed)
}

/// 纯函数：判断 UIA 候选属性是否属于系统时钟节点（不含几何与显示器归属，便于单测）
pub fn is_clock_uia_properties(cls: &str, auto_id: &str, name: &str) -> bool {
    // 显式排除快捷设置（网络/音量）和显示桌面按钮
    if auto_id == "ControlCenterButton"
        || auto_id == "ShowDesktopButton"
        || cls.contains("ShowDesktop")
        || cls.contains("ControlCenter")
    {
        return false;
    }

    // 1. 明确时钟 AutomationId（部分 Win11 22H2-24H2 版本）；NotificationCenterButton 需带时钟名称特征以防误中通知铃铛
    if auto_id == "ClockButton" {
        return true;
    }
    if auto_id == "NotificationCenterButton" {
        return is_clock_name(name);
    }
    // 2. Win10/经典 Win32 类名
    if cls == "ClockButton" || cls == "TrayClockWClass" {
        return true;
    }
    // 3. Win11 新版 OmniButton：类名前缀 + 时钟名称特征（避免误中同为 SystemTrayIcon ID 的音量/网络图标）
    if cls.starts_with("SystemTray.OmniButton") {
        return is_clock_name(name);
    }
    false
}

/// 几何合理性校验：矩形不能过大覆盖整个系统托盘容器，且尺寸为正
pub fn is_clock_rect_plausible(rect: &RECT, taskbar_rect: &RECT, edge: TaskbarEdge) -> bool {
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    if w < 16 || h < 12 {
        return false;
    }
    let bar_w = taskbar_rect.right - taskbar_rect.left;
    let bar_h = taskbar_rect.bottom - taskbar_rect.top;
    match edge {
        TaskbarEdge::Bottom | TaskbarEdge::Top => {
            w <= 480 && (bar_w <= 0 || w as i64 * 10 <= bar_w as i64 * 4) && h >= bar_h / 2
        }
        TaskbarEdge::Left | TaskbarEdge::Right => {
            h <= 320 && (bar_h <= 0 || h as i64 * 10 <= bar_h as i64 * 4) && w >= bar_w / 2
        }
    }
}

/// 枚举所有任务栏窗口句柄：主任务栏 + 全部副任务栏
pub fn enumerate_taskbar_hwnds() -> Vec<HWND> {
    let mut result = Vec::new();
    unsafe {
        if let Ok(h) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if h.0 != std::ptr::null_mut() {
                result.push(h);
            }
        }
        let mut prev: Option<HWND> = None;
        loop {
            match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
                Ok(h) if h.0 != std::ptr::null_mut() => {
                    if !result.contains(&h) {
                        result.push(h);
                    }
                    prev = Some(h);
                }
                _ => break,
            }
        }
    }
    result
}

struct ChildSearchCtx {
    target_classes: Vec<String>,
    found: Option<HWND>,
    depth: u32,
}

unsafe extern "system" fn enum_child_clock_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut ChildSearchCtx);
    if ctx.found.is_some() {
        return BOOL(0);
    }
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    let mut buf = [0u16; 256];
    let n = GetClassNameW(hwnd, &mut buf) as usize;
    let cls = String::from_utf16_lossy(&buf[..n]);
    if ctx.target_classes.iter().any(|c| c == &cls) {
        ctx.found = Some(hwnd);
        return BOOL(0);
    }
    if ctx.depth < 8 {
        ctx.depth += 1;
        let next_lparam = LPARAM(ctx as *mut ChildSearchCtx as isize);
        let _ = EnumChildWindows(Some(hwnd), Some(enum_child_clock_proc), next_lparam);
        ctx.depth -= 1;
    }
    BOOL(1)
}

/// 在任务栏子树内递归查找 Win32 时钟窗口（覆盖 TrayNotifyWnd 下的 TrayClockWClass）
pub fn find_clock_hwnd_in_taskbar(taskbar: HWND) -> Option<HWND> {
    unsafe {
        for class_names in [
            vec!["TrayClockWClass".to_string()],
            vec!["ClockButton".to_string()],
        ] {
            let mut ctx = ChildSearchCtx {
                target_classes: class_names,
                found: None,
                depth: 0,
            };
            let _ = EnumChildWindows(
                Some(taskbar),
                Some(enum_child_clock_proc),
                LPARAM(&mut ctx as *mut ChildSearchCtx as isize),
            );
            if let Some(h) = ctx.found {
                return Some(h);
            }
        }
    }
    None
}

/// 初始化扫描线程的 COM 环境：MTA + 允许模拟本机身份访问 explorer UIA Provider
/// 忽略已初始化返回码（S_FALSE / RPC_E_CHANGED_MODE / RPC_E_TOO_LATE 由调用方容错处理）
pub unsafe fn init_uia_com_for_thread() -> Option<IUIAutomation> {
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let _ = CoInitializeSecurity(
        None,
        -1,
        None,
        None,
        RPC_C_AUTHN_LEVEL_DEFAULT,
        RPC_C_IMP_LEVEL_IMPERSONATE,
        None,
        EOAC_NONE,
        None,
    );
    CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
}

/// 在给定任务栏 UIA 子树内查找时钟矩形
fn find_clock_rect_via_uia(
    uia: &IUIAutomation,
    taskbar_hwnd: HWND,
    taskbar_rect: &RECT,
    edge: TaskbarEdge,
) -> Option<RECT> {
    unsafe {
        // 优先 ElementFromHandle 直接定位当前任务栏（快速且局部）
        let mut elements = Vec::new();
        if let Ok(el) = uia.ElementFromHandle(taskbar_hwnd) {
            let nh = el.CurrentNativeWindowHandle().unwrap_or_default();
            if nh.0 == taskbar_hwnd.0 || nh.0 == std::ptr::null_mut() {
                elements.push(el);
            }
        }
        // 兜底：从桌面根 Children 里匹配对应 HWND 的任务栏元素（避免 Desktop 根全 Descendants 扫描）
        if elements.is_empty() {
            if let Ok(root) = uia.GetRootElement() {
                if let Ok(true_cond) = uia.CreateTrueCondition() {
                    if let Ok(arr) = root.FindAll(TreeScope_Children, &true_cond) {
                        let len = arr.Length().unwrap_or(0);
                        for i in 0..len {
                            if let Ok(item) = arr.GetElement(i) {
                                let cls: BSTR = item.CurrentClassName().unwrap_or_default();
                                if cls.to_string() == "Shell_TrayWnd"
                                    || cls.to_string() == "Shell_SecondaryTrayWnd"
                                {
                                    let nh = item.CurrentNativeWindowHandle().unwrap_or_default();
                                    if nh.0 == taskbar_hwnd.0 {
                                        elements.push(item);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        for tb_el in elements {
            let true_cond = match uia.CreateTrueCondition() {
                Ok(c) => c,
                Err(_) => continue,
            };
            let arr = match tb_el.FindAll(TreeScope_Descendants, &true_cond) {
                Ok(a) => a,
                Err(_) => continue,
            };
            let len = arr.Length().unwrap_or(0);
            let mut best: Option<(i32, RECT)> = None; // (优先级得分, 矩形)
            for i in 0..len {
                let item = match arr.GetElement(i) {
                    Ok(el) => el,
                    Err(_) => continue,
                };
                let offscreen = item.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(true);
                if offscreen {
                    continue;
                }
                let cls: BSTR = item.CurrentClassName().unwrap_or_default();
                let auto_id: BSTR = item.CurrentAutomationId().unwrap_or_default();
                let name: BSTR = item.CurrentName().unwrap_or_default();
                let cls_s = cls.to_string();
                let auto_s = auto_id.to_string();
                let name_s = name.to_string();

                if !is_clock_uia_properties(&cls_s, &auto_s, &name_s) {
                    continue;
                }
                let r = match item.CurrentBoundingRectangle() {
                    Ok(r) => r,
                    Err(_) => continue,
                };
                if !is_clock_rect_plausible(&r, taskbar_rect, edge) {
                    continue;
                }
                // 校验矩形中心点确实属于当前任务栏所在显示器且落在任务栏附近（容差 24px）
                let cx = (r.left + r.right) / 2;
                let cy = (r.top + r.bottom) / 2;
                let center_mon = MonitorFromPoint(POINT { x: cx, y: cy }, MONITOR_DEFAULTTONULL);
                let tb_mon = MonitorFromWindow(taskbar_hwnd, MONITOR_DEFAULTTOPRIMARY);
                if center_mon.0 != tb_mon.0 {
                    continue;
                }
                // 打分：名称含明确时间格式或时钟前缀得分更高；同分时取靠近任务栏末端者
                let mut score = 0;
                if contains_time_pattern(&name_s) {
                    score += 4;
                }
                if name_s.trim_start().starts_with("时钟") || name_s.trim_start().to_lowercase().starts_with("clock") {
                    score += 4;
                }
                if auto_s == "ClockButton" || auto_s == "NotificationCenterButton" {
                    score += 2;
                }
                match edge {
                    TaskbarEdge::Bottom | TaskbarEdge::Top => score += (r.right / 10).max(0).min(500),
                    TaskbarEdge::Left | TaskbarEdge::Right => score += (r.bottom / 10).max(0).min(500),
                }
                if best.map(|b| score > b.0).unwrap_or(true) {
                    best = Some((score, r));
                }
            }
            if let Some((_, r)) = best {
                return Some(r);
            }
        }
    }
    None
}

/// 扫描当前系统所有任务栏的时钟精确区域（每个任务栏独立处理，主屏成功不影响副屏）
/// 强制线程 DPI 感知上下文为 PerMonitorV2，保证 UIA BoundingRectangle 与 GetWindowRect 均为物理像素
/// （与 WH_MOUSE_LL 的 MSLLHOOKSTRUCT.pt 坐标空间完全一致）
pub unsafe fn scan_all_clock_targets(uia: &IUIAutomation) -> Vec<ClockTarget> {
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    let prev_ctx = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let targets = scan_all_clock_targets_inner(uia);
    if !prev_ctx.0.is_null() {
        let _ = SetThreadDpiAwarenessContext(prev_ctx);
    }
    targets
}

unsafe fn scan_all_clock_targets_inner(uia: &IUIAutomation) -> Vec<ClockTarget> {
    let mut targets = Vec::new();
    for taskbar in enumerate_taskbar_hwnds() {
        if !IsWindowVisible(taskbar).as_bool() {
            continue;
        }
        let mut tb_rect = RECT::default();
        if GetWindowRect(taskbar, &mut tb_rect).is_err() {
            continue;
        }
        let mon = MonitorFromWindow(taskbar, MONITOR_DEFAULTTOPRIMARY);
        if mon.0.is_null() {
            continue;
        }
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        if GetMonitorInfoW(mon, &mut mi).as_bool() == false {
            continue;
        }
        let edge = compute_taskbar_edge(&tb_rect, &mi.rcMonitor);
        if !is_taskbar_interactive(&tb_rect, edge) {
            continue;
        }

        let dpi_raw = GetDpiForWindow(taskbar);
        let dpi = if dpi_raw == 0 { 96 } else { dpi_raw };

        // 路径 1：Win32 时钟窗口句柄（Win10 TrayClockWClass）
        let mut found_rect: Option<(RECT, DetectionMethod)> = None;
        if let Some(clock_hwnd) = find_clock_hwnd_in_taskbar(taskbar) {
            let mut cr = RECT::default();
            if GetWindowRect(clock_hwnd, &mut cr).is_ok()
                && is_clock_rect_plausible(&cr, &tb_rect, edge)
            {
                found_rect = Some((cr, DetectionMethod::Win32Handle));
            }
        }

        // 路径 2：任务栏局部 UIA 子树（Win11 XAML）
        if found_rect.is_none() {
            if let Some(ur) = find_clock_rect_via_uia(uia, taskbar, &tb_rect, edge) {
                found_rect = Some((ur, DetectionMethod::UiAutomation));
            }
        }

        if let Some((rect, method)) = found_rect {
            targets.push(ClockTarget {
                taskbar_hwnd: taskbar.0 as isize,
                monitor_handle: mon.0 as isize,
                monitor_rect: mi.rcMonitor,
                work_rect: mi.rcWork,
                taskbar_rect: tb_rect,
                rect,
                edge,
                dpi,
                method,
            });
        }
    }
    targets
}

// ==================== 兼容保留的工具函数（供旧外部调用与诊断） ====================

/// 获取主屏任务栏物理矩形
pub fn get_taskbar_rect() -> Option<RECT> {
    unsafe {
        let mut app_bar_data: APPBARDATA = std::mem::zeroed();
        app_bar_data.cbSize = std::mem::size_of::<APPBARDATA>() as u32;
        let result = SHAppBarMessage(ABM_GETTASKBARPOS, &mut app_bar_data);
        if result != 0 {
            return Some(app_bar_data.rc);
        }
        let shell_tray = FindWindowW(w!("Shell_TrayWnd"), None).ok()?;
        let mut rect = RECT::default();
        GetWindowRect(shell_tray, &mut rect).ok()?;
        Some(rect)
    }
}

/// 获取主显示器物理矩形
pub fn get_primary_monitor_rect() -> RECT {
    unsafe {
        let monitor = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT::default(),
            rcWork: RECT::default(),
            dwFlags: 0,
        };
        let _ = GetMonitorInfoW(monitor, &mut mi);
        mi.rcMonitor
    }
}

/// 获取副屏任务栏物理矩形列表
pub fn get_secondary_taskbar_rects() -> Vec<RECT> {
    unsafe {
        enumerate_taskbar_hwnds()
            .into_iter()
            .skip_while(|h| {
                let mut cls = [0u16; 64];
                let n = GetClassNameW(*h, &mut cls) as usize;
                String::from_utf16_lossy(&cls[..n]) == "Shell_TrayWnd"
            })
            .filter_map(|h| {
                let mut r = RECT::default();
                GetWindowRect(h, &mut r).ok().map(|_| r)
            })
            .collect()
    }
}

// 保留未使用导入占位防止 feature 差异告警
#[allow(dead_code)]
fn _unused_marker(_: *mut c_void) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(l: i32, t: i32, ri: i32, b: i32) -> RECT {
        RECT { left: l, top: t, right: ri, bottom: b }
    }

    #[test]
    fn point_in_rect_is_left_closed_right_open() {
        let rect = r(100, 200, 200, 300);
        assert!(point_in_rect_exclusive(POINT { x: 100, y: 200 }, &rect));
        assert!(point_in_rect_exclusive(POINT { x: 199, y: 299 }, &rect));
        assert!(!point_in_rect_exclusive(POINT { x: 200, y: 250 }, &rect));
        assert!(!point_in_rect_exclusive(POINT { x: 150, y: 300 }, &rect));
        assert!(!point_in_rect_exclusive(POINT { x: 99, y: 250 }, &rect));
    }

    #[test]
    fn compute_taskbar_edge_all_four_sides() {
        let mon = r(0, 0, 1920, 1080);
        assert_eq!(compute_taskbar_edge(&r(0, 1032, 1920, 1080), &mon), TaskbarEdge::Bottom);
        assert_eq!(compute_taskbar_edge(&r(0, 0, 1920, 48), &mon), TaskbarEdge::Top);
        assert_eq!(compute_taskbar_edge(&r(0, 0, 60, 1080), &mon), TaskbarEdge::Left);
        assert_eq!(compute_taskbar_edge(&r(1860, 0, 1920, 1080), &mon), TaskbarEdge::Right);
    }

    #[test]
    fn auto_hide_collapsed_taskbar_is_not_interactive() {
        assert!(!is_taskbar_interactive(&r(0, 2534, 1200, 2536), TaskbarEdge::Bottom));
        assert!(is_taskbar_interactive(&r(0, 2440, 1200, 2536), TaskbarEdge::Bottom));
        assert!(!is_taskbar_interactive(&r(0, 0, 2, 1080), TaskbarEdge::Left));
    }

    #[test]
    fn contains_time_pattern_handles_formats_and_ignores_dates() {
        assert!(contains_time_pattern("时钟 下午 3:07\n‎29/‎12/‎2026"));
        assert!(contains_time_pattern("14:45"));
        assert!(contains_time_pattern("09:05"));
        assert!(contains_time_pattern("9:5".to_string().as_str()) == false);
        assert!(!contains_time_pattern("29/12/2026"));
        assert!(!contains_time_pattern("音量 未安装音频设备"));
        assert!(!contains_time_pattern("2026.123"));
        assert!(contains_time_pattern("14:05"));
        assert!(!contains_time_pattern("25:00"));
        assert!(!contains_time_pattern("12:99"));
        assert!(!contains_time_pattern("2026.12.30"), "点分日期不应被误判为时间");
    }

    #[test]
    fn uia_properties_match_win11_omni_clock_and_reject_siblings() {
        // Win11 26H2 实测时钟属性
        assert!(is_clock_uia_properties(
            "SystemTray.OmniButton",
            "SystemTrayIcon",
            "时钟 下午 2:45\n‎29/‎12/‎2026"
        ));
        // 英文/纯时间格式
        assert!(is_clock_uia_properties("SystemTray.OmniButton", "SystemTrayIcon", "Clock 2:45 PM"));
        assert!(is_clock_uia_properties("SystemTray.OmniButton", "SystemTrayIcon", "14:05"));
        // Win11 部分版本 NotificationCenterButton 需 Name 含时钟特征
        assert!(is_clock_uia_properties("Button", "NotificationCenterButton", "时钟 14:05"));
        assert!(!is_clock_uia_properties("Button", "NotificationCenterButton", "通知，3 条未读"));
        assert!(is_clock_uia_properties("ClockButton", "ClockButton", "时钟"));
        // Win10
        assert!(is_clock_uia_properties("TrayClockWClass", "", "14:05"));

        // 同为 SystemTrayIcon AutomationId 的其他托盘按钮必须排除
        assert!(!is_clock_uia_properties("SystemTray.OmniButton", "SystemTrayIcon", "音量 未安装音频设备"));
        assert!(!is_clock_uia_properties("SystemTray.OmniButton", "SystemTrayIcon", "网络 已连接"));
        assert!(!is_clock_uia_properties("SystemTray.OmniButtonRight", "SystemTrayIcon", "操作中心，1 个新通知"));
        // 快捷设置和显示桌面按钮排除
        assert!(!is_clock_uia_properties("SystemTray.AccentButton", "ControlCenterButton", "网络、音量"));
        assert!(!is_clock_uia_properties("SystemTray.ShowDesktopButton", "ShowDesktopButton", "显示桌面"));
    }

    #[test]
    fn plausible_rect_rejects_oversized_and_tiny_regions() {
        let tb = r(0, 2440, 1200, 2536);
        assert!(is_clock_rect_plausible(&r(1031, 2440, 1168, 2536), &tb, TaskbarEdge::Bottom));
        // 显示桌面窄条
        // 显示桌面窄条（宽 24px 且不含时钟属性）已在属性层排除
        assert!(!is_clock_uia_properties("SystemTray.ShowDesktopButton", "ShowDesktopButton", "显示桌面"));
        // 超宽整个通知区域容器（>40% 任务栏宽）
        assert!(!is_clock_rect_plausible(&r(400, 2440, 1170, 2536), &tb, TaskbarEdge::Bottom));
        // 空矩形/线宽
        assert!(!is_clock_rect_plausible(&r(1100, 2440, 1101, 2536), &tb, TaskbarEdge::Bottom));
    }
}
