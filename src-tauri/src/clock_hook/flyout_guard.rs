// 系统日历/通知中心浮窗兜底守卫
// 严格收敛触发条件：仅监听 EVENT_OBJECT_SHOW，仅在时钟点击后极短窗口期（300ms）内且目标属于 Shell 宿主进程时才关闭
// 自家小面板成功显示或用户点击其他区域（如通知铃铛）后立即清零窗口，绝不干扰 Win+N 或通知中心

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{CreateEventW, OpenProcess, QueryFullProcessImageNameW, ResetEvent, SetEvent, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::hook::last_clock_intercept_age_ms;

/// 浮窗守卫拦截窗口期（毫秒）：实测系统弹窗约 80ms 内出现，300ms 足以覆盖漏网弹窗又不会误伤随后手动打开的通知
pub const GUARD_WINDOW_MS: u64 = 300;

/// 判断路径是否为 Windows Shell 弹窗宿主进程（精确后缀匹配，防止 contains 误伤同名伪造路径）
fn is_shell_host_path(process_path_lower: &str) -> bool {
    process_path_lower.ends_with("\\shellexperiencehost.exe")
        || process_path_lower.ends_with("\\shellhost.exe")
        || process_path_lower.ends_with("\\explorer.exe")
}

/// 纯函数：判断是否应当关闭该窗口（严格限定：Shell 进程 + 300ms 窗口期 + 浮窗类名/标题特征）
pub fn should_close_system_flyout(
    window_class: &str,
    title: &str,
    process_name_lower: &str,
    since_clock_click_ms: u64,
) -> bool {
    if since_clock_click_ms >= GUARD_WINDOW_MS {
        return false;
    }
    // 所有分支都必须属于 Shell 宿主进程（杜绝第三方 UWP 标题含“日历”被误关）
    if !is_shell_host_path(process_name_lower) {
        return false;
    }

    // Win10 经典时钟浮窗
    if window_class == "ClockFlyoutWindow" {
        return true;
    }

    // Win11 通知中心（含日历页）：进程为 ShellExperienceHost / ShellHost（explorer 的 CoreWindow 也可能是桌面其他组件，需标题含通知）
    let is_seh = process_name_lower.ends_with("\\shellexperiencehost.exe")
        || process_name_lower.ends_with("\\shellhost.exe");
    if window_class == "Windows.UI.Core.CoreWindow" && is_seh {
        return title.contains("通知") || title.to_lowercase().contains("notification");
    }

    false
}

/// 获取窗口所属进程完整路径（小写）
unsafe fn process_path_for_window(hwnd: HWND) -> String {
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 {
        return String::new();
    }
    let h = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
        Ok(h) => h,
        Err(_) => return String::new(),
    };
    let mut buf = [0u16; 260];
    let mut size = buf.len() as u32;
    let name = if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut size).is_ok() {
        String::from_utf16_lossy(&buf[..size as usize]).to_lowercase()
    } else {
        String::new()
    };
    let _ = CloseHandle(h);
    name
}

/// 守卫激活标志：每次 enable 时重置为 true，disable/shutdown 时立即置 false
static GUARD_ACTIVE: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn flyout_winevent_proc(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    if hwnd.0.is_null() || id_object != 0 || !GUARD_ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    let age = last_clock_intercept_age_ms();
    if age >= GUARD_WINDOW_MS {
        return;
    }

    let mut cls = [0u16; 128];
    let n = GetClassNameW(hwnd, &mut cls) as usize;
    let class_name = String::from_utf16_lossy(&cls[..n]);

    if class_name != "ClockFlyoutWindow" && class_name != "Windows.UI.Core.CoreWindow" {
        return;
    }
    let mut title_buf = [0u16; 256];
    let tlen = GetWindowTextW(hwnd, &mut title_buf) as usize;
    let title = String::from_utf16_lossy(&title_buf[..tlen]);
    let proc_path = process_path_for_window(hwnd);

    if should_close_system_flyout(&class_name, &title, &proc_path, age) {
        log::info!("[FlyoutGuard] 关闭漏网的系统弹窗: class={}, title={}", class_name, title);
        let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
        // 关闭一次后立即清零窗口期，避免连续多次触发
        super::hook::clear_clock_intercept_window();
    }
}

static GUARD_STOP_EVENT_RAW: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

pub fn start(stop_flag: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
    std::thread::Builder::new()
        .name("clock-flyout-guard".to_string())
        .spawn(move || unsafe {
            GUARD_ACTIVE.store(true, Ordering::SeqCst);
            let stop_event = CreateEventW(None, true, false, None).unwrap_or(HANDLE::default());
            GUARD_STOP_EVENT_RAW.store(stop_event.0 as isize, Ordering::SeqCst);
            let wake_event = CreateEventW(None, true, false, None).unwrap_or(HANDLE::default());
            let mut msg: MSG = std::mem::zeroed();
            let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);

            // 只监听对象 SHOW 事件（不监听全局 FOREGROUND，避免焦点切换误关）
            let hook_show = SetWinEventHook(
                EVENT_OBJECT_SHOW,
                EVENT_OBJECT_SHOW,
                None,
                Some(flyout_winevent_proc),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );

            log::info!("[FlyoutGuard] 兜底守卫线程已启动");

            while !stop_flag.load(Ordering::SeqCst) {
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let handles = [stop_event, wake_event];
                let r = MsgWaitForMultipleObjectsEx(Some(&handles), 500, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
                if r.0 == WAIT_OBJECT_0.0 {
                    break;
                }
                let _ = ResetEvent(wake_event);
            }

            if hook_show.0 != std::ptr::null_mut() {
                let _ = UnhookWinEvent(hook_show);
            }
            GUARD_ACTIVE.store(false, Ordering::SeqCst);
            GUARD_STOP_EVENT_RAW.store(0, Ordering::SeqCst);
            if !stop_event.0.is_null() { let _ = CloseHandle(stop_event); }
            if !wake_event.0.is_null() { let _ = CloseHandle(wake_event); }
            log::info!("[FlyoutGuard] 兜底守卫线程已退出");
        })
        .expect("创建浮窗兜底守卫线程失败")
}

/// 通知守卫立即退出：立即撤销激活标志并 SetEvent 唤醒消息等待
pub fn signal_stop() {
    GUARD_ACTIVE.store(false, Ordering::SeqCst);
    let v = GUARD_STOP_EVENT_RAW.load(Ordering::SeqCst);
    if v != 0 {
        unsafe {
            let _ = SetEvent(windows::Win32::Foundation::HANDLE(v as *mut core::ffi::c_void));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_respects_short_window_and_shell_process_strictly() {
        let seh = "c:\\windows\\systemapps\\microsoft.windows.shellexperiencehost_cw5n1h2txyewy\\shellexperiencehost.exe";
        assert!(should_close_system_flyout("Windows.UI.Core.CoreWindow", "通知中心", seh, 50));
        assert!(!should_close_system_flyout("Windows.UI.Core.CoreWindow", "通知中心", seh, 300));
        assert!(!should_close_system_flyout("Windows.UI.Core.CoreWindow", "通知中心", seh, 1000));
        // 通知中心标题不匹配（如搜索、快捷设置窗口）不关
        assert!(!should_close_system_flyout("Windows.UI.Core.CoreWindow", "搜索", seh, 50));

        // Win10 时钟浮窗：explorer.exe 下允许
        assert!(should_close_system_flyout("ClockFlyoutWindow", "", "c:\\windows\\explorer.exe", 100));
        // 第三方 UWP 即使标题含“日历”也绝不关
        assert!(!should_close_system_flyout("Windows.UI.Core.CoreWindow", "我的日历", "c:\\program files\\windowscal.exe", 50));
        assert!(!should_close_system_flyout("ClockFlyoutWindow", "", "c:\\apps\\my_clockflyout_window.exe", 50));
        // 普通应用窗口绝不关闭
        assert!(!should_close_system_flyout("Chrome_WidgetWin_1", "通知中心", "c:\\chrome.exe", 50));
    }
}
