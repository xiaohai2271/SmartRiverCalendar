// WH_MOUSE_LL 全局鼠标钩子（独立消息循环线程）
// 严格约束：回调只做纯内存矩形算术比较 + thread_local 状态 + 无锁 mpsc::Sender::send，绝不调 WindowFromPoint/跨进程 API/阻塞锁

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::*;

use super::clock_finder::ClockTarget;

/// 钩子是否正在运行（关闭时先置 false，后续事件立即全部放行）
pub static HOOK_RUNNING: AtomicBool = AtomicBool::new(false);

/// 是否拦截系统弹窗（替换模式下由管理器强制置 true）
pub static BLOCK_POPUP: AtomicBool = AtomicBool::new(true);

/// 自家小面板顶层窗口 HWND 缓存（仅在写入端更新，回调内用 thread_local 缓存的矩形算术判断，避免 WindowFromPoint 卡跨进程）
static POPUP_TOPLEVEL_HWND: AtomicIsize = AtomicIsize::new(0);

/// 钩子所属线程 ID（用于 PostThreadMessage WM_QUIT）
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);

/// 钩子句柄原始值（由钩子属主线程在退出段统一卸载）
static HOOK_HANDLE_RAW: AtomicIsize = AtomicIsize::new(0);

/// 最近一次命中并吞掉时钟点击的时间戳（毫秒，单调时钟），供 flyout_guard 判断窗口期
static LAST_CLOCK_INTERCEPT_TICK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 全局时钟点击发送器槽位：仅由 install_hook 在 spawn 前写入，回调内通过 thread_local 克隆持有，零跨线程锁竞争
static CLICK_SENDER_SLOT: OnceLock<Mutex<Option<Sender<ClockClickEvent>>>> = OnceLock::new();

thread_local! {
    /// 仅钩子线程使用的点击发送器克隆（mpsc::Sender::send 本身无锁）
    static LOCAL_CLICK_TX: RefCell<Option<Sender<ClockClickEvent>>> = const { RefCell::new(None) };
    /// 仅钩子线程使用的当前按压状态（无锁，绝不出现 try_lock 失败导致吞了 DOWN 却没记录的情况）
    static PENDING_DOWN: RefCell<Option<PendingDown>> = const { RefCell::new(None) };
    /// 回调内缓存的自家小面板可见外框矩形（由钩子线程定时刷新或由主线程写入请求刷新）
    static POPUP_RECT_CACHE: RefCell<Option<(RECT, Instant)>> = const { RefCell::new(None) };
    /// 上一次投递小面板点击的时间，用于双击去抖（双击只切换一次，不会“弹了又关”）
    static LAST_CLICK_EMIT_AT: RefCell<Option<Instant>> = const { RefCell::new(None) };
}

/// 钩子消息泵最近活跃时间（用于看门狗检测钩子线程是否被系统静默摘除或卡死）
static LAST_PUMP_TICK_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 获取钩子消息泵最后活跃毫秒数（距现在）
pub fn last_pump_age_ms() -> u64 {
    let ts = LAST_PUMP_TICK_MS.load(Ordering::SeqCst);
    if ts == 0 { return 0; }
    now_millis().saturating_sub(ts)
}

/// 取钩子线程本地 Sender（若本地尚未绑定则从全局槽位兜底绑定一次；生产环境在启动时已绑定到钩子线程，回调零锁）
fn send_click_signal(ev: ClockClickEvent) {
    let has_local = LOCAL_CLICK_TX.with(|tx| tx.borrow().is_some());
    if has_local {
        LOCAL_CLICK_TX.with(|tx| {
            if let Some(s) = tx.borrow().as_ref() { let _ = s.send(ev); }
        });
    } else if let Ok(slot) = CLICK_SENDER_SLOT.get_or_init(|| Mutex::new(None)).lock() {
        if let Some(s) = slot.as_ref() { let _ = s.send(ev); }
    }
}

/// 点击信号：携带命中的时钟目标快照
#[derive(Debug, Clone)]
pub struct ClockClickEvent {
    pub target: ClockTarget,
    pub clicked_at: Instant,
}

struct PendingDown {
    pt: POINT,
    target: ClockTarget,
    at: Instant,
}

fn now_millis() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// 最近命中时钟点击距今毫秒数（供浮窗守卫判断窗口期）
pub fn last_clock_intercept_age_ms() -> u64 {
    let ts = LAST_CLOCK_INTERCEPT_TICK.load(Ordering::SeqCst);
    if ts == 0 {
        return u64::MAX;
    }
    now_millis().saturating_sub(ts)
}

/// 清零时钟点击守卫窗口（当自家小面板成功显示后调用，避免守卫误关紧随其后的 Win+N）
pub fn clear_clock_intercept_window() {
    LAST_CLOCK_INTERCEPT_TICK.store(0, Ordering::SeqCst);
}

/// 更新自家小面板顶层窗口句柄并刷新矩形缓存（写端调用，不在鼠标回调里做跨进程窗口查询）
pub fn set_popup_toplevel_hwnd(hwnd: Option<isize>) {
    POPUP_TOPLEVEL_HWND.store(hwnd.unwrap_or(0), Ordering::SeqCst);
    invalidate_popup_rect_cache();
}

fn invalidate_popup_rect_cache() {
    POPUP_RECT_CACHE.with(|c| {
        *c.borrow_mut() = None;
    });
}

/// 判断点是否在自家小面板矩形内（纯内存算术判断，不调用任何跨进程 Win32 API，绝不被无响应窗口卡死）
fn is_point_in_popup_window(pt: POINT) -> bool {
    let cached = POPUP_TOPLEVEL_HWND.load(Ordering::SeqCst);
    if cached == 0 {
        return false;
    }
    let now = Instant::now();
    POPUP_RECT_CACHE.with(|cell| {
        let mut borrow = cell.borrow_mut();
        // 缓存 250ms 过期或首次查询时，在后台（钩子线程）快速读取一次外框矩形；若窗口句柄失效立即返回 false
        let need_refresh = match borrow.as_ref() {
            Some((_, ts)) => now.duration_since(*ts).as_millis() >= 250,
            None => true,
        };
        if need_refresh {
            let mut r = RECT::default();
            unsafe {
                let hwnd = HWND(cached as *mut core::ffi::c_void);
                // IsWindowVisible / GetWindowRect 仅查询窗口管理器属性，不会向目标窗口发送 WM 消息（不存在无响应阻塞）
                let ok = IsWindow(Some(hwnd)).as_bool()
                    && IsWindowVisible(hwnd).as_bool()
                    && GetWindowRect(hwnd, &mut r).is_ok();
                if ok {
                    *borrow = Some((r, now));
                } else {
                    *borrow = None;
                    return false;
                }
            }
        }
        borrow.as_ref().map(|(r, _)| super::clock_finder::point_in_rect_exclusive(pt, r)).unwrap_or(false)
    })
}

/// 纯函数：判断一次按压的弹起是否应触发小面板点击信号（8px 位移容差、未超 2s、仍在原时钟矩形内）
pub fn should_emit_click_on_release(down_pt: POINT, down_at: Instant, target: &ClockTarget, up_pt: POINT) -> bool {
    if down_at.elapsed().as_millis() > 2000 {
        return false;
    }
    let dx = (up_pt.x - down_pt.x).unsigned_abs();
    let dy = (up_pt.y - down_pt.y).unsigned_abs();
    if dx > 8 || dy > 8 {
        return false;
    }
    super::clock_finder::point_in_rect_exclusive(up_pt, &target.rect)
}

struct HookWorkerHandle {
    thread_id: u32,
    join: std::thread::JoinHandle<()>,
}

static WORKER: OnceLock<Mutex<Option<HookWorkerHandle>>> = OnceLock::new();

fn worker_slot() -> &'static Mutex<Option<HookWorkerHandle>> {
    WORKER.get_or_init(|| Mutex::new(None))
}

/// 启动专用鼠标钩子线程（仅钩子属主线程执行 SetWindowsHookExW 与 UnhookWindowsHookEx）
pub fn install_hook(sender: Sender<ClockClickEvent>) -> Result<(), String> {
    uninstall_hook()?;

    let (init_tx, init_rx) = channel::<Result<u32, String>>();
    {
        let mut slot = CLICK_SENDER_SLOT.get_or_init(|| Mutex::new(None)).lock().map_err(|e| e.to_string())?;
        *slot = Some(sender);
    }

    let join = std::thread::Builder::new()
        .name("clock-mouse-hook".to_string())
        .spawn(move || unsafe {
            let mut msg: MSG = std::mem::zeroed();
            let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
            let real_tid = GetCurrentThreadId();
            HOOK_THREAD_ID.store(real_tid, Ordering::SeqCst);

            // 绑定本线程专属的点击发送器与干净状态（全程无跨线程 Mutex）
            if let Ok(slot) = CLICK_SENDER_SLOT.get_or_init(|| Mutex::new(None)).lock() {
                LOCAL_CLICK_TX.with(|tx| {
                    *tx.borrow_mut() = slot.clone();
                });
            }
            PENDING_DOWN.with(|pd| *pd.borrow_mut() = None);
            invalidate_popup_rect_cache();

            let hmod = match GetModuleHandleW(None) {
                Ok(h) => HINSTANCE(h.0),
                Err(e) => {
                    let _ = init_tx.send(Err(format!("GetModuleHandleW 失败: {:?}", e)));
                    LOCAL_CLICK_TX.with(|tx| *tx.borrow_mut() = None);
                    return;
                }
            };

            let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_ll_callback), Some(hmod), 0);
            match hook {
                Ok(h) => {
                    HOOK_HANDLE_RAW.store(h.0 as isize, Ordering::SeqCst);
                    HOOK_RUNNING.store(true, Ordering::SeqCst);
                    log::info!("[Hook] 专用消息线程 WH_MOUSE_LL 安装成功 tid={}", real_tid);
                    let _ = init_tx.send(Ok(real_tid));
                }
                Err(e) => {
                    let err = format!("SetWindowsHookExW(WH_MOUSE_LL) 失败: {:?}（可能被安全软件拦截）", e);
                    log::error!("[Hook] {}", err);
                    HOOK_RUNNING.store(false, Ordering::SeqCst);
                    let _ = init_tx.send(Err(err));
                    LOCAL_CLICK_TX.with(|tx| *tx.borrow_mut() = None);
                    return;
                }
            }

            // 标准消息循环：WM_QUIT 时退出；每次消息循环更新泵心跳供看门狗检测
            LAST_PUMP_TICK_MS.store(now_millis(), Ordering::SeqCst);
            SetTimer(None, 1, 5000, None);
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                LAST_PUMP_TICK_MS.store(now_millis(), Ordering::SeqCst);
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = KillTimer(None, 1);

            // 由钩子属主线程在本线程内卸载钩子句柄（Windows 文档推荐方式）
            let raw = HOOK_HANDLE_RAW.swap(0, Ordering::SeqCst);
            if raw != 0 {
                let _ = UnhookWindowsHookEx(HHOOK(raw as *mut core::ffi::c_void));
            }
            HOOK_RUNNING.store(false, Ordering::SeqCst);
            HOOK_THREAD_ID.store(0, Ordering::SeqCst);
            PENDING_DOWN.with(|pd| *pd.borrow_mut() = None);
            LOCAL_CLICK_TX.with(|tx| *tx.borrow_mut() = None);
            log::info!("[Hook] 专用鼠标钩子线程已退出并卸载钩子");
        })
        .map_err(|e| format!("创建鼠标钩子线程失败: {}", e))?;

    let init_res = init_rx.recv_timeout(Duration::from_millis(800));
    match init_res {
        Ok(Ok(real_tid)) => {
            let mut slot = worker_slot().lock().map_err(|e| e.to_string())?;
            *slot = Some(HookWorkerHandle { thread_id: real_tid, join });
            Ok(())
        }
        Ok(Err(e)) => {
            let _ = join.join();
            Err(e)
        }
        Err(_) => {
            let tid_later = HOOK_THREAD_ID.load(Ordering::SeqCst);
            if tid_later != 0 {
                unsafe { let _ = PostThreadMessageW(tid_later, WM_QUIT, WPARAM(0), LPARAM(0)); }
            }
            // 超时兜底：有界等待 1 秒后分离（绝不永久阻塞主线程）
            join_with_bounded_wait(join, Duration::from_millis(1000));
            Err("鼠标钩子初始化超时".to_string())
        }
    }
}

/// 有界 join：在独立等待线程中执行 join，超时则放弃等待（进程退出时 OS 必自动回收全局钩子）
pub fn join_with_bounded_wait(join: std::thread::JoinHandle<()>, timeout: Duration) -> bool {
    let (tx, rx) = channel::<()>();
    std::thread::spawn(move || {
        let _ = join.join();
        let _ = tx.send(());
    });
    match rx.recv_timeout(timeout) {
        Ok(()) => true,
        Err(_) => {
            log::warn!("[Hook] 线程未在 {}ms 内退出，已放弃等待", timeout.as_millis());
            false
        }
    }
}

/// 卸载钩子（先置 HOOK_RUNNING=false 立即放行，再通知属主线程卸载退出，有界等待 join）
pub fn uninstall_hook() -> Result<(), String> {
    HOOK_RUNNING.store(false, Ordering::SeqCst);

    let worker = {
        let mut slot = worker_slot().lock().map_err(|e| e.to_string())?;
        slot.take()
    };

    if let Some(w) = worker {
        unsafe {
            if w.thread_id != 0 {
                let _ = PostThreadMessageW(w.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        let exited = join_with_bounded_wait(w.join, Duration::from_millis(500));
        if !exited {
            log::error!("[Hook] 鼠标钩子线程退出超时（钩子已在系统层失效或随属主线程退出）");
        }
    }

    if let Ok(mut slot) = CLICK_SENDER_SLOT.get_or_init(|| Mutex::new(None)).lock() {
        *slot = None;
    }
    LAST_CLOCK_INTERCEPT_TICK.store(0, Ordering::SeqCst);
    log::info!("[Hook] WH_MOUSE_LL 钩子已卸载，系统时钟恢复原行为");
    Ok(())
}

/// 鼠标钩子核心状态机（纯函数式输入事件 + 返回动作，便于精确测试配对/双击/拖拽语义）
#[derive(Debug, PartialEq)]
pub enum HookAction {
    PassThrough,
    SwallowOnly,
    SwallowAndEmit(ClockTarget),
}

pub fn process_mouse_event(
    msg: u32,
    pt: POINT,
    in_own_popup: bool,
    pending: &mut Option<PendingDown>,
    block_popup: bool,
    targets: &[ClockTarget],
) -> HookAction {
    let hit = targets.iter().find(|t| super::clock_finder::point_in_rect_exclusive(pt, &t.rect)).cloned();

    match msg {
        WM_LBUTTONDOWN => {
            if in_own_popup {
                *pending = None;
                return HookAction::PassThrough;
            }
            if let Some(target) = hit {
                // 原子写入按压状态后才吞 DOWN（无锁 thread_local，不存在写入失败）
                *pending = Some(PendingDown { pt, target, at: Instant::now() });
                if block_popup {
                    return HookAction::SwallowOnly;
                }
            } else {
                *pending = None;
            }
            HookAction::PassThrough
        }
        WM_LBUTTONUP => {
            if in_own_popup {
                // 若本次按下是在时钟区吞掉的，UP 也绝不放行（防止孤立 UP）
                if pending.is_some() && block_popup {
                    *pending = None;
                    return HookAction::SwallowOnly;
                }
                *pending = None;
                return HookAction::PassThrough;
            }
            let taken = pending.take();
            if let Some(down) = taken {
                // 同一次按压既然吞了 DOWN，无论是否满足点击位移/超时条件都一律吞掉 UP（杜绝孤儿 UP）
                if block_popup {
                    if should_emit_click_on_release(down.pt, down.at, &down.target, pt) {
                        return HookAction::SwallowAndEmit(down.target);
                    }
                    return HookAction::SwallowOnly;
                }
            }
            HookAction::PassThrough
        }
        _ => HookAction::PassThrough,
    }
}

unsafe extern "system" fn mouse_ll_callback(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && HOOK_RUNNING.load(Ordering::SeqCst) {
        let msg = wparam.0 as u32;
        if msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP {
            let mouse_data = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            let pt = mouse_data.pt;
            let in_own = is_point_in_popup_window(pt);

            let action = PENDING_DOWN.with(|pd| {
                let mut p = pd.borrow_mut();
                // 在钩子线程直接读缓存列表（RwLock 写端每 10s 才短暂写一次，try_read 失败时绝不误吞）
                super::region_updater::CLOCK_TARGETS
                    .try_read()
                    .ok()
                    .map(|list| process_mouse_event(msg, pt, in_own, &mut p, BLOCK_POPUP.load(Ordering::SeqCst), &list))
                    .unwrap_or_else(|| process_mouse_event(msg, pt, true, &mut p, false, &[]))
            });

            match action {
                HookAction::SwallowOnly => {
                    return LRESULT(1);
                }
                HookAction::SwallowAndEmit(target) => {
                    LAST_CLOCK_INTERCEPT_TICK.store(now_millis(), Ordering::SeqCst);
                    // 220ms 内同一时钟的重复点击（双击）吞掉事件但不重复投递切换信号，避免“弹了又关”
                    let is_double_click = LAST_CLICK_EMIT_AT.with(|last| {
                        let mut b = last.borrow_mut();
                        let dup = b.map(|t| t.elapsed().as_millis() < 220).unwrap_or(false);
                        *b = Some(Instant::now());
                        dup
                    });
                    if !is_double_click {
                        send_click_signal(ClockClickEvent { target, clicked_at: Instant::now() });
                    }
                    if BLOCK_POPUP.load(Ordering::SeqCst) {
                        return LRESULT(1);
                    }
                }
                HookAction::PassThrough => {}
            }
        }
    }

    CallNextHookEx(None, code, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock_hook::clock_finder::{DetectionMethod, TaskbarEdge};
    use windows::Win32::Foundation::RECT;

    fn sample_target() -> ClockTarget {
        ClockTarget {
            taskbar_hwnd: 1,
            monitor_handle: 1,
            monitor_rect: RECT { left: 0, top: 0, right: 1200, bottom: 2536 },
            work_rect: RECT { left: 0, top: 0, right: 1200, bottom: 2440 },
            taskbar_rect: RECT { left: 0, top: 2440, right: 1200, bottom: 2536 },
            rect: RECT { left: 1031, top: 2440, right: 1168, bottom: 2536 },
            edge: TaskbarEdge::Bottom,
            dpi: 192,
            method: DetectionMethod::UiAutomation,
        }
    }

    fn pt(x: i32, y: i32) -> POINT { POINT { x, y } }

    #[test]
    fn release_displacement_and_timeout_rules() {
        let t = sample_target();
        let now = Instant::now();
        assert!(should_emit_click_on_release(pt(1099, 2488), now, &t, pt(1099, 2488)));
        assert!(should_emit_click_on_release(pt(1099, 2488), now, &t, pt(1107, 2496)));
        assert!(!should_emit_click_on_release(pt(1099, 2488), now, &t, pt(1108, 2488)));
        assert!(!should_emit_click_on_release(pt(1035, 2488), now, &t, pt(1025, 2488)));
        assert!(!should_emit_click_on_release(pt(1099, 2488), now - Duration::from_millis(2100), &t, pt(1099, 2488)));
    }

    #[test]
    fn down_up_pairing_never_leaks_orphan_up_even_on_drag_or_timeout() {
        let targets = vec![sample_target()];
        let mut pending = None;

        // 1. 正常点击：DOWN 与 UP 都被吞并投递一次点击
        assert_eq!(process_mouse_event(WM_LBUTTONDOWN, pt(1099, 2488), false, &mut pending, true, &targets), HookAction::SwallowOnly);
        assert_eq!(process_mouse_event(WM_LBUTTONUP, pt(1100, 2488), false, &mut pending, true, &targets), HookAction::SwallowAndEmit(sample_target()));
        assert!(pending.is_none());

        // 2. 按下后拖拽移出：UP 也被吞掉（不给系统发孤儿 UP），但不投递点击
        assert_eq!(process_mouse_event(WM_LBUTTONDOWN, pt(1050, 2488), false, &mut pending, true, &targets), HookAction::SwallowOnly);
        assert_eq!(process_mouse_event(WM_LBUTTONUP, pt(900, 2488), false, &mut pending, true, &targets), HookAction::SwallowOnly);
        assert!(pending.is_none());

        // 3. 双击序列 DOWN UP DOWN UP：两次完整点击各一次，不产生半按压（业务层可去抖）
        for _ in 0..2 {
            assert_eq!(process_mouse_event(WM_LBUTTONDOWN, pt(1099, 2488), false, &mut pending, true, &targets), HookAction::SwallowOnly);
            assert_eq!(process_mouse_event(WM_LBUTTONUP, pt(1099, 2488), false, &mut pending, true, &targets), HookAction::SwallowAndEmit(sample_target()));
        }

        // 4. 未按下时的孤立 UP（如其他进程注入）：直接放行不吞
        assert_eq!(process_mouse_event(WM_LBUTTONUP, pt(1099, 2488), false, &mut pending, true, &targets), HookAction::PassThrough);
    }

    #[test]
    fn own_popup_clicks_are_passed_through_or_safely_paired() {
        let targets = vec![sample_target()];
        let mut pending = None;
        // 点在自家小面板内的 DOWN/UP 直接放行
        assert_eq!(process_mouse_event(WM_LBUTTONDOWN, pt(1060, 2488), true, &mut pending, true, &targets), HookAction::PassThrough);
        assert_eq!(process_mouse_event(WM_LBUTTONUP, pt(1060, 2488), true, &mut pending, true, &targets), HookAction::PassThrough);
        assert!(pending.is_none());
    }

    static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn drive_ll_msg(msg: u32, p: POINT) -> LRESULT {
        let data = MSLLHOOKSTRUCT { pt: p, mouseData: 0, flags: 0, time: 0, dwExtraInfo: 0 };
        unsafe {
            mouse_ll_callback(0, WPARAM(msg as usize), LPARAM(&data as *const MSLLHOOKSTRUCT as isize))
        }
    }

    #[test]
    fn real_hook_thread_install_uninstall_reinstall_and_intercept() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut targets = super::super::region_updater::CLOCK_TARGETS.write().unwrap();
            targets.clear();
            targets.push(sample_target());
        }
        BLOCK_POPUP.store(true, Ordering::SeqCst);

        for round in 0..3 {
            let (tx, rx) = std::sync::mpsc::channel();
            install_hook(tx).expect("钩子线程安装应成功");
            assert!(HOOK_RUNNING.load(Ordering::SeqCst));
            std::thread::sleep(Duration::from_millis(250)); // 超过双击去抖窗口，模拟用户下一轮独立操作

            // 间隔 250ms 模拟三次独立点击：每次都应投递
            for x in [1039, 1099, 1160] {
                assert_eq!(drive_ll_msg(WM_LBUTTONDOWN, pt(x, 2488)).0, 1);
                assert_eq!(drive_ll_msg(WM_LBUTTONUP, pt(x, 2488)).0, 1);
                assert!(rx.recv_timeout(Duration::from_millis(200)).is_ok());
                std::thread::sleep(Duration::from_millis(250));
            }

            // 220ms 内连续双击：DOWN/UP 均吞掉（返回非零），但信号只投递一次
            assert_eq!(drive_ll_msg(WM_LBUTTONDOWN, pt(1099, 2488)).0, 1);
            assert_eq!(drive_ll_msg(WM_LBUTTONUP, pt(1099, 2488)).0, 1);
            assert_eq!(drive_ll_msg(WM_LBUTTONDOWN, pt(1099, 2488)).0, 1);
            assert_eq!(drive_ll_msg(WM_LBUTTONUP, pt(1099, 2488)).0, 1);
            assert_eq!(rx.try_iter().count(), 1, "220ms 内双击只能投递一次切换信号");
            std::thread::sleep(Duration::from_millis(250));

            // 显示桌面区域放行
            drive_ll_msg(WM_LBUTTONDOWN, pt(1190, 2488));
            drive_ll_msg(WM_LBUTTONUP, pt(1190, 2488));
            assert!(rx.try_recv().is_err(), "显示桌面区域绝不投递点击（round {}）", round);

            // 去抖验证已在上面完成

            let t0 = Instant::now();
            uninstall_hook().expect("卸载钩子应成功");
            assert!(t0.elapsed().as_millis() < 500, "卸载钩子必须快速完成");
            assert!(!HOOK_RUNNING.load(Ordering::SeqCst));

            // 双击测试已验证了去抖行为；此处清空测试队列后再测卸载后的放行
            while rx.try_recv().is_ok() {}

            // 卸载后再点完全不拦截
            drive_ll_msg(WM_LBUTTONDOWN, pt(1099, 2488));
            drive_ll_msg(WM_LBUTTONUP, pt(1099, 2488));
            assert!(rx.try_recv().is_err());
        }

        super::super::region_updater::CLOCK_TARGETS.write().unwrap().clear();
    }
}
