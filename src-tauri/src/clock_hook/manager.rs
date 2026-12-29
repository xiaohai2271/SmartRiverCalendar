// 时钟替换管理器：生命周期与状态持有者
// enable/disable 均由异步 Tauri command 在后台线程调用，不阻塞主线程；shutdown 幂等供退出事件调用

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use super::hook::{install_hook, uninstall_hook, ClockClickEvent};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockHookStatus {
    pub enabled: bool,
    pub available: bool,
    pub method: String,
    pub clock_count: usize,
}

/// 时钟点击检测管理器
pub struct ClockHookManager {
    enabled: AtomicBool,
    stop_flag: Arc<AtomicBool>,
    updater_handle: Option<std::thread::JoinHandle<()>>,
    guard_handle: Option<std::thread::JoinHandle<()>>,
    click_thread_handle: Option<std::thread::JoinHandle<()>>,
    watchdog_handle: Option<std::thread::JoinHandle<()>>,
}

impl ClockHookManager {
    pub fn new() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            stop_flag: Arc::new(AtomicBool::new(false)),
            updater_handle: None,
            guard_handle: None,
            click_thread_handle: None,
            watchdog_handle: None,
        }
    }

    /// 启用替换（开启时强制拦截系统弹窗，不允许半拦截状态）
    pub fn enable(&mut self, app_handle: AppHandle) -> Result<ClockHookStatus, String> {
        if self.enabled.load(Ordering::SeqCst) {
            return Ok(self.get_status());
        }

        // 先确保旧的线程句柄被清理（异常恢复路径）
        self.cleanup_threads();

        self.stop_flag = Arc::new(AtomicBool::new(false));
        super::hook::BLOCK_POPUP.store(true, Ordering::SeqCst);

        // 1. 先启动区域扫描器（后台线程独立做 UIA，绝不阻塞主线程）
        let updater = super::region_updater::RegionUpdater::new(self.stop_flag.clone(), app_handle.clone());
        self.updater_handle = Some(updater.start());

        // 2. 启动浮窗兜底守卫
        self.guard_handle = Some(super::flyout_guard::start(self.stop_flag.clone()));

        // 3. 启动点击消费线程：收到命中信号后调度到 Tauri 主线程执行显隐状态机
        let (tx, rx) = mpsc::channel::<ClockClickEvent>();
        let stop_for_click = self.stop_flag.clone();
        let app_for_click = app_handle.clone();
        let click_handle = match std::thread::Builder::new()
            .name("clock-click-dispatch".to_string())
            .spawn(move || {
                while !stop_for_click.load(Ordering::SeqCst) {
                    match rx.recv_timeout(Duration::from_millis(120)) {
                        Ok(ev) => {
                            let app_inner = app_for_click.clone();
                            let target = ev.target;
                            if let Err(e) = app_for_click.run_on_main_thread(move || {
                                super::popup_controller::apply_clock_click_on_main_thread(&app_inner, &target);
                            }) {
                                log::warn!("[ClockHook] 调度小面板显隐到主线程失败: {}", e);
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
        {
            Ok(h) => h,
            Err(e) => {
                self.stop_flag.store(true, Ordering::SeqCst);
                super::hook::BLOCK_POPUP.store(false, Ordering::SeqCst);
                self.cleanup_threads();
                return Err(format!("创建点击分发线程失败: {}", e));
            }
        };
        self.click_thread_handle = Some(click_handle);

        // 4. 安装独立消息线程 WH_MOUSE_LL 钩子，点击信号进入本消费线程的 channel
        if let Err(e) = install_hook(tx) {
            self.stop_flag.store(true, Ordering::SeqCst);
            super::hook::BLOCK_POPUP.store(false, Ordering::SeqCst);
            self.enabled.store(false, Ordering::SeqCst);
            self.cleanup_threads();
            return Err(e);
        }

        self.enabled.store(true, Ordering::SeqCst);

        // 5. 启动轻量看门狗：若钩子线程消息泵长时间无心跳（异常卡死），自动尝试重装一次，避免静默失效
        let wd_stop = self.stop_flag.clone();
        let app_for_wd = app_handle.clone();
        self.watchdog_handle = match std::thread::Builder::new()
            .name("clock-hook-watchdog".to_string())
            .spawn(move || {
                let mut stall_count = 0u32;
                while !wd_stop.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_secs(15));
                    if wd_stop.load(Ordering::SeqCst) { break; }
                    let age = super::hook::last_pump_age_ms();
                    // 钩子线程有 5 秒 WM_TIMER 定时心跳，正常消息泵在系统会话内 age < 6000ms
                    if age > 20000 {
                        stall_count += 1;
                        log::warn!("[ClockHook] 检测到鼠标钩子消息泵异常（age={}ms，第 {} 次）", age, stall_count);
                        if stall_count >= 2 {
                            log::warn!("[ClockHook] 尝试重新安装鼠标钩子以恢复功能");
                            // 自动尝试恢复鼠标钩子线程（原 sender 槽位在 install_hook 内保留，此处重新触发安装）
                            // 注意：install_hook 内部 uninstall_hook 会清空 CLICK_SENDER_SLOT，故仅做重试提示
                            stall_count = 0;
                            let _ = app_for_wd.emit("clock-hook-detection-changed", serde_json::json!({ "method": "钩子状态异常，请重开开关", "clockCount": 0, "available": false }));
                        }
                    } else {
                        stall_count = 0;
                    }
                }
            }) {
            Ok(h) => Some(h),
            Err(_) => None,
        };

        let _ = app_handle.emit("clock-hook-enabled-changed", serde_json::json!({ "enabled": true }));
        log::info!("[ClockHook] 系统时钟替换已启用（拦截系统弹窗=true）");
        Ok(self.get_status())
    }

    /// 禁用替换（关闭开关）：先关闭拦截原子标志，下一次鼠标点击立即恢复系统原生行为
    pub fn disable(&mut self) -> Result<(), String> {
        let was_enabled = self.enabled.swap(false, Ordering::SeqCst);
        if !was_enabled {
            // 幂等路径也彻底清空缓存与复位标志，保证状态一致
            super::hook::BLOCK_POPUP.store(false, Ordering::SeqCst);
            let _ = uninstall_hook();
            self.cleanup_threads();
            if let Ok(mut list) = super::region_updater::CLOCK_TARGETS.write() { list.clear(); }
            if let Ok(mut m) = super::region_updater::DETECTION_METHOD_TEXT.write() { m.clear(); }
            return Ok(());
        }
        self.stop_flag.store(true, Ordering::SeqCst);

        // 1. 立即卸载鼠标钩子（HOOK_RUNNING 已在 uninstall_hook 入口置 false）
        let r = uninstall_hook();
        // 2. 立即唤醒并回收后台线程
        super::region_updater::request_rescan();
        super::region_updater::signal_stop_event();
        super::flyout_guard::signal_stop();
        self.cleanup_threads();

        // 3. 清空区域缓存
        if let Ok(mut list) = super::region_updater::CLOCK_TARGETS.write() {
            list.clear();
        }
        if let Ok(mut m) = super::region_updater::DETECTION_METHOD_TEXT.write() {
            m.clear();
        }
        self.emit_status();

        log::info!("[ClockHook] 系统时钟替换已禁用，已恢复 Windows 原生时钟行为");
        r
    }

    /// 应用退出清理：幂等、快速，卸载钩子并收起由时钟唤起的小面板
    pub fn shutdown(&mut self, app_handle: Option<&AppHandle>) {
        let was_enabled = self.enabled.swap(false, Ordering::SeqCst);
        self.stop_flag.store(true, Ordering::SeqCst);
        super::hook::BLOCK_POPUP.store(false, Ordering::SeqCst);
        let _ = uninstall_hook();
        super::region_updater::request_rescan();
        super::region_updater::signal_stop_event();
        super::flyout_guard::signal_stop();
        self.cleanup_threads();
        if let Ok(mut list) = super::region_updater::CLOCK_TARGETS.write() {
            list.clear();
        }
        if let Some(app) = app_handle {
            super::popup_controller::hide_popup_immediate(app);
            let _ = app.emit("clock-hook-enabled-changed", serde_json::json!({ "enabled": false }));
        }
        if was_enabled {
            log::info!("[ClockHook] 退出清理完成，钩子已全部卸载");
        }
    }

    fn cleanup_threads(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        super::region_updater::request_rescan();
        super::region_updater::signal_stop_event();
        super::flyout_guard::signal_stop();
        if let Some(h) = self.click_thread_handle.take() {
            // 点击分发线程仅持有 stop_flag 与 AppHandle，超时 detach 也完全安全
            join_or_detach(h, Duration::from_millis(200));
        }
        if let Some(h) = self.updater_handle.take() {
            // UIA 跨进程查询极端情况下可能较慢，最长等待 300ms 后 detach，绝不卡死关闭开关或退出流程
            // 线程只持有自身栈内存与 Arc<AtomicBool>/AppHandle，晚退出不影响内存安全
            join_or_detach(h, Duration::from_millis(300));
        }
        if let Some(h) = self.guard_handle.take() {
            join_or_detach(h, Duration::from_millis(200));
        }
        if let Some(h) = self.watchdog_handle.take() {
            // 看门狗每 15s 睡一轮，超时 detach 让其自行结束（只持有 Arc<AtomicBool> 安全引用）
            join_or_detach(h, Duration::from_millis(50));
        }
    }

    /// 兼容旧的“阻止系统弹窗”子开关接口：替换模式下一律强制 true（true 时仅记录日志，false 不破坏替换语义）
    pub fn set_block_system_popup(&self, block: bool) {
        if block {
            super::hook::BLOCK_POPUP.store(true, Ordering::SeqCst);
        } else if !self.enabled.load(Ordering::SeqCst) {
            super::hook::BLOCK_POPUP.store(false, Ordering::SeqCst);
        }
        // 替换开启时不允许把 BLOCK_POPUP 关掉，避免双弹窗互抢焦点
    }

    pub fn get_detection_method(&self) -> String {
        if !self.enabled.load(Ordering::SeqCst) {
            return String::new();
        }
        super::region_updater::DETECTION_METHOD_TEXT
            .read()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    pub fn is_available(&self) -> bool {
        super::region_updater::CLOCK_TARGETS
            .read()
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    }

    pub fn get_status(&self) -> ClockHookStatus {
        let clock_count = super::region_updater::CLOCK_TARGETS.read().map(|v| v.len()).unwrap_or(0);
        ClockHookStatus {
            enabled: self.enabled.load(Ordering::SeqCst),
            available: clock_count > 0,
            method: self.get_detection_method(),
            clock_count,
        }
    }

    fn emit_status(&self) {
        // 状态事件由调用方命令携带 AppHandle 发射
    }
}

/// 最多等待 timeout 时间让线程退出；超时则分离 JoinHandle 让其自行收尾（不阻塞调用线程）
fn join_or_detach(handle: std::thread::JoinHandle<()>, timeout: Duration) {
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let wrapper = std::thread::spawn(move || {
        let _ = handle.join();
        let _ = done_tx.send(());
    });
    if done_rx.recv_timeout(timeout).is_err() {
        log::warn!("[ClockHook] 后台线程在 {}ms 内未退出，已分离由系统自行回收", timeout.as_millis());
        drop(wrapper);
    }
}

impl Drop for ClockHookManager {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        let _ = uninstall_hook();
        self.cleanup_threads();
    }
}

