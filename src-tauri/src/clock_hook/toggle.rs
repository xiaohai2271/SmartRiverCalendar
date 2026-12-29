// 统一事件发射模块
// 托盘图标点击与托盘菜单精简日历切换事件（时钟区域点击由 popup_controller 直接处理，不再走此前端事件链路）

use super::clock_finder::ClockTarget;
use serde::Serialize;
use tauri::Emitter;
use windows::Win32::Foundation::RECT;

/// 窗口切换请求来源
#[derive(Debug, Clone, Serialize)]
pub enum ToggleSource {
    /// 系统时钟区域点击（保留枚举兼容历史事件消费方）
    ClockArea,
    /// 托盘图标点击
    TrayIcon,
}

/// 窗口切换请求事件（camelCase 序列化，与前端字段命名保持一致）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowToggleRequest {
    pub source: ToggleSource,
    pub monitor_type: Option<String>,
    pub clock_rect: Option<RectInfo>,
}

/// 矩形区域信息（物理像素）
#[derive(Debug, Clone, Serialize)]
pub struct RectInfo {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl From<RECT> for RectInfo {
    fn from(rect: RECT) -> Self {
        RectInfo {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        }
    }
}

/// 发射时钟点击事件（仅作外部诊断/兼容用途；正常显隐由 Rust popup_controller 直接执行，前端禁止据此再切换）
pub fn emit_clock_click(app: &tauri::AppHandle, target: &ClockTarget) {
    let request = WindowToggleRequest {
        source: ToggleSource::ClockArea,
        monitor_type: None,
        clock_rect: Some(RectInfo::from(target.rect)),
    };
    if let Err(e) = app.emit("window-toggle-request", &request) {
        log::error!("[ClockHook] 发射事件失败: {}", e);
    }
}

/// 发射托盘图标点击事件
pub fn emit_tray_click(app: &tauri::AppHandle) {
    let request = WindowToggleRequest {
        source: ToggleSource::TrayIcon,
        monitor_type: None,
        clock_rect: None,
    };
    if let Err(e) = app.emit("window-toggle-request", &request) {
        log::error!("[TrayIcon] 发射事件失败: {}", e);
    }
}

/// 精简日历弹出窗口切换请求事件
#[derive(Debug, Clone, Serialize)]
pub struct PopupToggleRequest {
    pub source: PopupToggleSource,
}

/// 精简日历切换来源
#[derive(Debug, Clone, Serialize)]
pub enum PopupToggleSource {
    TrayMenu,
}

/// 发射精简日历弹出窗口切换事件（托盘右键菜单「日历面板」触发）
pub fn emit_popup_toggle(app: &tauri::AppHandle) {
    let request = PopupToggleRequest {
        source: PopupToggleSource::TrayMenu,
    };
    if let Err(e) = app.emit("popup-toggle-request", &request) {
        log::error!("[TrayMenu] 发射精简日历切换事件失败: {}", e);
    }
}
