// 时钟区域缓存与更新器
// 更新器线程独占 COM/UIA 查询并维护 CLOCK_TARGETS 快照；钩子回调只做毫秒级只读命中测试

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Emitter};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, POINT, RECT, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{CreateEventW, ResetEvent, SetEvent};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::*;

use super::clock_finder::{point_in_rect_exclusive, scan_all_clock_targets, ClockTarget};

/// 全局时钟区域缓存（按任务栏一一对应，主屏/副屏互不覆盖）
pub static CLOCK_TARGETS: RwLock<Vec<ClockTarget>> = RwLock::new(Vec::new());

/// 当前定位到的检测方式名称（空字符串表示尚未定位到精确时钟）
pub static DETECTION_METHOD_TEXT: RwLock<String> = RwLock::new(String::new());

/// 时钟区域集合的共享快照句柄（供钩子回调读取）
#[derive(Debug, Clone, Default)]
pub struct ClockRegionCache {
    pub targets: Vec<ClockTarget>,
    pub detection_method: String,
}

impl ClockRegionCache {
    pub fn from_slice(targets: &[ClockTarget]) -> Self {
        let method = compute_detection_method_text(targets);
        Self {
            targets: targets.to_vec(),
            detection_method: method,
        }
    }

    /// 左闭右开命中测试，返回命中的时钟目标
    pub fn hit_test(&self, pt: POINT) -> Option<&ClockTarget> {
        self.targets
            .iter()
            .find(|t| point_in_rect_exclusive(pt, &t.rect))
    }

    /// 判断点是否落在任意任务栏上（用于点击任务栏但未命中时钟时触发惰性重扫）
    pub fn hits_taskbar(&self, pt: POINT) -> bool {
        self.targets.iter().any(|t| point_in_rect_exclusive(pt, &t.taskbar_rect))
    }
}

/// 计算当前检测方式展示文案：窗口句柄定位 / UI 自动化定位 / 混合定位
pub fn compute_detection_method_text(targets: &[ClockTarget]) -> String {
    if targets.is_empty() {
        return String::new();
    }
    let has_win32 = targets.iter().any(|t| t.method == super::clock_finder::DetectionMethod::Win32Handle);
    let has_uia = targets.iter().any(|t| t.method == super::clock_finder::DetectionMethod::UiAutomation);
    if has_win32 && has_uia {
        "窗口句柄 / UI 自动化定位".to_string()
    } else if has_win32 {
        "窗口句柄定位".to_string()
    } else {
        "UI 自动化定位".to_string()
    }
}

/// 前端可读取的定位状态 payload（camelCase 序列化）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockDetectionPayload {
    pub method: String,
    pub clock_count: usize,
    pub available: bool,
}

/// 触发一次立即重扫的原子计数（供点击惰性重扫或外部触发）
static RESCAN_REQUEST_COUNT: AtomicU64 = AtomicU64::new(0);

/// 请求后台尽快重扫一次（线程安全、非阻塞）
pub fn request_rescan() {
    RESCAN_REQUEST_COUNT.fetch_add(1, Ordering::SeqCst);
    unsafe {
        if let Some(h) = RESCAN_EVENT_HANDLE() {
            let _ = SetEvent(HANDLE(h as *mut core::ffi::c_void));
        }
    }
}

static RESCAN_EVENT_RAW: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
static STOP_EVENT_RAW: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// 请求更新器线程立即停止（跨线程 SetEvent 即时唤醒，无需等待超时）
pub fn signal_stop_event() {
    let v = STOP_EVENT_RAW.load(Ordering::SeqCst);
    if v != 0 {
        unsafe {
            let _ = SetEvent(HANDLE(v as *mut core::ffi::c_void));
        }
    }
}

#[allow(non_snake_case)]
fn RESCAN_EVENT_HANDLE() -> Option<isize> {
    let v = RESCAN_EVENT_RAW.load(Ordering::SeqCst);
    if v == 0 { None } else { Some(v) }
}

struct WinEventCtx {
    dirty: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
}

unsafe extern "system" fn win_event_proc(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    id_object: i32,
    _id_child: i32,
    _event_thread: u32,
    _event_time: u32,
) {
    if hwnd.0.is_null() || event == 0 {
        return;
    }
    // 只关心窗口/对象级事件，过滤子光标对象噪音
    if id_object != 0 {
        return;
    }
    // 通过全局静态上下文传递（WINEVENT_OUTOFCONTEXT 同步回调运行在本线程）
    if let Some(cell) = GLOBAL_WIN_EVENT_CTX.get() {
        if let Ok(ctx) = cell.try_lock() {
            if ctx.stop.load(Ordering::SeqCst) {
                return;
            }
            let mut cls = [0u16; 128];
            let n = GetClassNameW(hwnd, &mut cls) as usize;
            let cls_name = String::from_utf16_lossy(&cls[..n]);
            // 监听任务栏、桌面/Explorer 窗口、ShellExperienceHost 浮窗变化
            let relevant = cls_name.contains("Tray")
                || cls_name.contains("Shell_")
                || cls_name == "Progman"
                || cls_name == "WorkerW"
                || cls_name == "Windows.UI.Core.CoreWindow";
            if relevant {
                ctx.dirty.store(true, Ordering::SeqCst);
                request_rescan();
            }
        }
    }
}

// 使用 Mutex 包裹以便每次重新 enable 时替换新的 dirty/stop 标志，避免 OnceLock 持有已停止的旧状态
static GLOBAL_WIN_EVENT_CTX: std::sync::OnceLock<std::sync::Mutex<WinEventCtx>> = std::sync::OnceLock::new();

/// 坐标更新器：在独立线程运行消息泵 + WinEvent 监听 + 10s 心跳扫描
pub struct RegionUpdater {
    stop_flag: Arc<AtomicBool>,
    app_handle: AppHandle,
}

impl RegionUpdater {
    pub fn new(stop_flag: Arc<AtomicBool>, app_handle: AppHandle) -> Self {
        Self { stop_flag, app_handle }
    }

    /// 启动更新器线程并立即返回 JoinHandle；首次扫描在后台异步完成，不阻塞调用线程
    pub fn start(self) -> std::thread::JoinHandle<()> {
        std::thread::Builder::new()
            .name("clock-region-updater".to_string())
            .spawn(move || unsafe {
                let stop_event = CreateEventW(None, true, false, None).unwrap_or(HANDLE::default());
                let wake_event = CreateEventW(None, true, false, None).unwrap_or(HANDLE::default());
                STOP_EVENT_RAW.store(stop_event.0 as isize, Ordering::SeqCst);
                RESCAN_EVENT_RAW.store(wake_event.0 as isize, Ordering::SeqCst);

                let dirty = Arc::new(AtomicBool::new(true));
                let cell = GLOBAL_WIN_EVENT_CTX.get_or_init(|| std::sync::Mutex::new(WinEventCtx {
                    dirty: dirty.clone(),
                    stop: self.stop_flag.clone(),
                }));
                if let Ok(mut guard) = cell.lock() {
                    guard.dirty = dirty.clone();
                    guard.stop = self.stop_flag.clone();
                }

                // 注册任务栏对象变化钩子（WINEVENT_OUTOFCONTEXT 不做 DLL 注入）
                let hook = SetWinEventHook(
                    EVENT_OBJECT_CREATE,
                    EVENT_OBJECT_LOCATIONCHANGE,
                    None,
                    Some(win_event_proc),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                );

                let mut com_ptr = super::clock_finder::init_uia_com_for_thread();
                let mut last_scan = std::time::Instant::now() - std::time::Duration::from_secs(10);
                let mut last_method_text = String::new();
                let mut last_rescan_seen = RESCAN_REQUEST_COUNT.load(Ordering::SeqCst);
                let mut dirty_since: Option<std::time::Instant> = None;

                // 给 UIA 首次初始化 50ms 预算；循环用消息泵唤醒 WinEvent 回调
                let mut msg: MSG = std::mem::zeroed();
                while !self.stop_flag.load(Ordering::SeqCst) {
                    // 泵出当前线程消息（触发 WINEVENT_OUTOFCONTEXT 回调）
                    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }

                    if self.stop_flag.load(Ordering::SeqCst) {
                        break;
                    }
                    let _ = dirty.as_ref();

                    let now = std::time::Instant::now();
                    let is_dirty = dirty.swap(false, Ordering::SeqCst);
                    let rescan_now = RESCAN_REQUEST_COUNT.load(Ordering::SeqCst) != last_rescan_seen;

                    if is_dirty || rescan_now {
                        dirty_since.get_or_insert(now);
                    }
                    last_rescan_seen = RESCAN_REQUEST_COUNT.load(Ordering::SeqCst);

                    // 150ms 合并防抖执行脏刷新；10 秒心跳兜底
                    let due_to_debounce = dirty_since.map(|t| now.duration_since(t).as_millis() >= 150).unwrap_or(false);
                    let due_to_heartbeat = now.duration_since(last_scan).as_secs() >= 10;
                    // 首次循环立即扫描
                    let first_run = last_scan.elapsed() >= std::time::Duration::from_secs(5) && CLOCK_TARGETS.read().map(|v| v.is_empty()).unwrap_or(true);

                    if due_to_debounce || due_to_heartbeat || first_run {
                        dirty_since = None;
                        last_scan = now;
                        if com_ptr.is_none() {
                            com_ptr = super::clock_finder::init_uia_com_for_thread();
                        }
                        if let Some(uia) = &com_ptr {
                            let targets = scan_all_clock_targets(uia);
                            let method_text = compute_detection_method_text(&targets);
                            let is_empty = targets.is_empty();
                            let mut changed = false;
                            if let Ok(mut cur) = CLOCK_TARGETS.write() {
                                // ClockTarget 已 derive PartialEq（含 rect、taskbar_rect、monitor、edge、dpi、method 全部字段），直接比较
                                if *cur != targets {
                                    *cur = targets;
                                    changed = true;
                                }
                            }
                            if let Ok(mut m) = DETECTION_METHOD_TEXT.write() {
                                *m = method_text.clone();
                            }
                            if changed || method_text != last_method_text || first_run {
                                log::info!(
                                    "[RegionUpdater] 时钟区域已更新: count={}, method={}",
                                    CLOCK_TARGETS.read().map(|v| v.len()).unwrap_or(0),
                                    if method_text.is_empty() { "未定位" } else { &method_text }
                                );
                                let payload = ClockDetectionPayload {
                                    method: method_text.clone(),
                                    clock_count: CLOCK_TARGETS.read().map(|v| v.len()).unwrap_or(0),
                                    available: !is_empty,
                                };
                                let _ = self.app_handle.emit("clock-hook-detection-changed", &payload);
                                // 同时发字符串形式兼容旧监听者
                                let _ = self.app_handle.emit(
                                    "clock-hook-detection-changed-text",
                                    if method_text.is_empty() { "未找到系统时钟区域" } else { &method_text },
                                );
                            }
                            last_method_text = method_text;
                        }
                    }

                    // 最多等待 250ms 检查一次停止/唤醒事件
                    let wait_handles = [stop_event, wake_event];
                    let res = MsgWaitForMultipleObjectsEx(
                        Some(&wait_handles),
                        250,
                        QS_ALLINPUT,
                        MWMO_INPUTAVAILABLE,
                    );
                    if res.0 == WAIT_OBJECT_0.0 {
                        // stop_event 触发，立即退出
                        break;
                    }
                    // wake_event 触发时清零手动复位事件以便下次重新置位
                    let _ = ResetEvent(wake_event);
                }

                // 清理本线程资源：先注销 WinEvent 钩子，再释放 COM
                if hook.0 != std::ptr::null_mut() {
                    let _ = UnhookWinEvent(hook);
                }
                RESCAN_EVENT_RAW.store(0, Ordering::SeqCst);
                STOP_EVENT_RAW.store(0, Ordering::SeqCst);
                if !stop_event.0.is_null() {
                    let _ = CloseHandle(stop_event);
                }
                if !wake_event.0.is_null() {
                    let _ = CloseHandle(wake_event);
                }
                drop(com_ptr);
                let _ = CoUninitialize();
                log::info!("[RegionUpdater] 更新器线程已退出");
            })
            .expect("创建时钟区域更新器线程失败")
    }
}

// 显式引用 CoUninitialize 所在模块
use windows::Win32::System::Com::CoUninitialize;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock_hook::clock_finder::{DetectionMethod, TaskbarEdge};

    fn target(left: i32, right: i32, mon: isize) -> ClockTarget {
        ClockTarget {
            taskbar_hwnd: mon,
            monitor_handle: mon,
            monitor_rect: RECT { left: 0, top: 0, right: 1920, bottom: 1080 },
            work_rect: RECT { left: 0, top: 0, right: 1920, bottom: 1040 },
            taskbar_rect: RECT { left: 0, top: 1032, right: 1920, bottom: 1080 },
            rect: RECT { left, top: 1032, right, bottom: 1080 },
            edge: TaskbarEdge::Bottom,
            dpi: 96,
            method: DetectionMethod::UiAutomation,
        }
    }

    #[test]
    fn hit_test_left_closed_right_open_and_multi_monitor() {
        let cache = ClockRegionCache::from_slice(&[
            target(1800, 1900, 1),
            target(3700, 3800, 2),
        ]);
        assert_eq!(cache.hit_test(POINT { x: 1850, y: 1050 }).map(|t| t.monitor_handle), Some(1));
        assert_eq!(cache.hit_test(POINT { x: 1900, y: 1050 }), None);
        assert_eq!(cache.hit_test(POINT { x: 3750, y: 1050 }).map(|t| t.monitor_handle), Some(2));
        assert_eq!(cache.hit_test(POINT { x: 100, y: 1050 }), None);
    }

    #[test]
    fn compute_detection_method_text_variants() {
        assert_eq!(compute_detection_method_text(&[]), "");
        let mut t1 = target(10, 100, 1);
        t1.method = DetectionMethod::Win32Handle;
        assert_eq!(compute_detection_method_text(&[t1.clone()]), "窗口句柄定位");
        let t2 = target(200, 300, 2);
        assert_eq!(compute_detection_method_text(&[t2]), "UI 自动化定位");
        assert_eq!(compute_detection_method_text(&[t1, target(200, 300, 3)]), "窗口句柄 / UI 自动化定位");
    }
}
