# 系统时钟替换日历面板功能

> 当前实现版本（2026-12-29，对应 issue #111）：
> 采用 **「非注入精准拦截（Win10 HWND + Win11 任务栏局部 UIA 时钟定位）+ 专用消息线程 `WH_MOUSE_LL` 成对拦截 + Rust 主线程直接驱动小面板显隐 + 短时系统弹窗兜底守卫」**。
> 软件运行期间生效，设置内关闭开关或退出软件立即还原 Windows 原生日历，无需重启软件或资源管理器，不注入 `explorer.exe`、不修改注册表。
> 方案设计文档：[`docs/superpowers/specs/2026-12-29-clock-hook-system-calendar-replacement-design.md`](../../../../docs/superpowers/specs/2026-12-29-clock-hook-system-calendar-replacement-design.md)。

## 概述

开启「点击系统时钟打开日历面板（替代系统日历）」后，用户左键点击任意显示器任务栏上的系统时钟时，Windows 自带的日历/通知中心不会弹出，改由小河日历的 `calendar-popup` 精简面板显示在对应屏幕的时钟旁。

## 功能特性

- **替代系统日历**：左键点击系统时钟弹出自家小面板，拦截系统弹窗。
- **运行生效、退出/关闭即还原**：
  - 设置内关闭开关：`HOOK_RUNNING` 原子标志先置 `false`（后续鼠标事件立即全部放行给系统），随后 `UnhookWindowsHookEx` + `WM_QUIT` 结束钩子消息线程并 `join`（毫秒级完成），清空区域缓存并隐藏小面板。
  - 软件退出：`app.run` 回调捕获 `RunEvent::Exit` 调用幂等 `manager.shutdown()` 清理。
  - 主窗口点 `X` 最小化到托盘：**不会卸载钩子**（仅在应用真正退出时清理）。
  - 软件崩溃或被任务管理器强杀：因未改任何系统配置、未注入 explorer，Windows 自动销毁死亡进程的全局鼠标钩子，100% 恢复原生。
- **保留系统其他功能**：
  - 通知铃铛与键盘 `Win+N` 照常打开通知中心（`flyout_guard` 仅在时钟点击后 **600ms** 内关闭漏网的浮窗）；
  - 右键时钟弹出原生任务栏菜单；鼠标悬停时钟高亮正常（只拦截左键 `DOWN`/`UP`，放行移动与右键）。
- **多屏与异 DPI**：
  - 枚举 `Shell_TrayWnd` + 所有 `Shell_SecondaryTrayWnd`，每个任务栏独立绑定 `HMONITOR`、DPI、任务栏边缘方向与时钟物理矩形；
  - 点哪块屏的时钟就在哪块屏弹出：未显示→定位后显示；当前面板就在同屏→立即隐藏；当前面板在另一块屏→直接移动到新屏时钟旁显示（不闪跳）；
  - 负坐标副屏与 100%/150%/200% DPI 均支持；窗口逻辑尺寸（small `280×400` / medium `340×480` / large `400×560`）按目标显示器 DPI 换算为物理像素，并限制在显示器 `rcMonitor` 内。
- **绝不误伤显示桌面**：找不到精确时钟矩形时不拦截、不使用“任务栏右端 80px”估算；显示桌面按钮（`ShowDesktopButton`）天然不在时钟矩形内。

## 技术实现

### 1. 精确时钟查找（`clock_finder.rs`）

每个任务栏独立执行：
1. `IsWindowVisible` + `GetWindowRect` 获取任务栏物理矩形，`MonitorFromWindow` 绑定 `HMONITOR`，`GetMonitorInfoW` 获取 `rcMonitor`/`rcWork` 并判断四边方向（`TaskbarEdge`）。
2. 强制扫描线程使用 `SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)`，确保 `GetWindowRect` 与 UIA `BoundingRectangle` 都返回物理像素，与 `WH_MOUSE_LL` 的 `MSLLHOOKSTRUCT.pt` 坐标空间完全一致。
3. 路径 1（Win10/经典任务栏）：递归 `EnumChildWindows`（含 `TrayNotifyWnd` 子层级）查找 `TrayClockWClass` / `ClockButton` 窗口句柄。
4. 路径 2（Win11 XAML 任务栏）：`IUIAutomation` 对当前任务栏子树（`ElementFromHandle(taskbar)`，兜底 `RootElement.Children` 匹配 `HWND`）执行局部 `FindAll(Descendants, TrueCondition)`，规则：
   - `AutomationId` 为 `ClockButton` / `NotificationCenterButton`；或
   - `ClassName` 为 `TrayClockWClass` / `ClockButton`；或
   - `ClassName` 以 `SystemTray.OmniButton` 开头且 `Name` 匹配时钟特征（以「时钟」「clock」开头，或包含时间正则 `HH:MM`）；
   - 显式排除 `ControlCenterButton`（快捷设置）与 `ShowDesktopButton`（显示桌面），排除超宽异常容器（宽 > 任务栏 40% 或 >480px）。
5. **COM 初始化与安全级别**：更新器线程调用 `CoInitializeEx(COINIT_MULTITHREADED)` 与 `CoInitializeSecurity(RPC_C_IMP_LEVEL_IMPERSONATE, ...)`，确保跨进程访问 explorer UIA Provider 不被拒绝（`IMPERSONATE` 是关键，缺失时子树查询可能返回 0）。
6. **自动隐藏保护**：任务栏收起只剩 <24px 厚度的边缘细线时不写入可拦截区域，避免鼠标移到屏幕边缘呼出任务栏被拦截。

### 2. 区域刷新（`region_updater.rs`）

- 全局缓存：`RwLock<Vec<ClockTarget>>`（`CLOCK_TARGETS`），钩子回调 `try_read` 纯内存命中测试，左闭右开 `pt.x >= left && pt.x < right`。
- 独立 `clock-region-updater` 线程复用单个 `IUIAutomation` 实例（不反复 COM 初始化）。
- 刷新机制：`SetWinEventHook`（`EVENT_OBJECT_CREATE`–`EVENT_OBJECT_LOCATIONCHANGE`，仅关注任务栏/Shell 相关窗口类名）→ 脏标记 + **150ms 合并防抖**；**10 秒心跳**兜底；点击任务栏内但未命中时钟时触发限频 1 秒一次的惰性重扫。
- 停止机制：`CreateEventW` + `signal_stop_event()` 跨线程 `SetEvent` 即时唤醒 `MsgWaitForMultipleObjectsEx` 退出，卸载 `UnhookWinEvent` 后回收 COM。

### 3. 鼠标钩子与拦截（`hook.rs`）

- 独立 `clock-mouse-hook` 消息循环线程安装 `WH_MOUSE_LL`，安装成功后通过 channel 把真实 `GetCurrentThreadId()` 传回主线程保存（避免 `HOOK_THREAD_ID` 竞态导致 `WM_QUIT` 发丢、`join` 死锁）。
- 回调逻辑（严格零跨进程消息调用、零跨线程阻塞锁，防止被系统 `LowLevelHooksTimeout` 静默摘除）：
  - 点在自家小面板内：通过钩子线程本地缓存的自家小面板可见外框 `RECT`（250ms 刷新，仅调用不发送消息的 `IsWindowVisible`/`GetWindowRect` 属性读取，绝不用会跨进程等待的 `WindowFromPoint`）做纯内存算术判断，直接放行（取代旧版有 UAF 风险的 `POPUP_WINDOW_RECT` 原子指针与前端 `set_popup_window_rect` IPC）。
  - 按压状态 `PENDING_DOWN` 与点击发送器 `Sender` 均存放在**钩子线程 `thread_local!`** 中：无锁写入，只有成功记录按压才吞 `DOWN`。
  - `WM_LBUTTONDOWN`：命中时钟矩形时记录 `PendingDown` 并吞掉 `DOWN`（防止 XAML 进入按压态）。
  - `WM_LBUTTONUP`：**同一次吞过 `DOWN` 的按压，UP 一律吞掉**（绝不向系统发孤儿 `UP`）；仅当位移 ≤ **8 物理像素**、弹起仍在原时钟矩形内且未超 2 秒时投递 `ClockClickEvent`。
  - **双击去抖（220ms）**：双击序列只投递一次点击信号，`DOWN`/`UP` 仍照常拦截，避免双击时钟出现“弹了又关”。
  - 命中并拦截时更新 `LAST_CLOCK_INTERCEPT_TICK` 供浮窗守卫判断窗口期。
- 卸载：`uninstall_hook` 先把 `HOOK_RUNNING` 置 `false`（即时放行），向属主线程 `PostThreadMessage(WM_QUIT)` 唤醒其自行 `UnhookWindowsHookEx` 退出，并以**有界等待（最多 500ms）**回收线程，超时分离绝不卡死关闭或退出流程。

### 4. 系统浮窗兜底守卫（`flyout_guard.rs`）

- 只监听 `EVENT_OBJECT_SHOW`（**不监听全局 `EVENT_SYSTEM_FOREGROUND`**，避免焦点切换误关）。
- 识别条件（全部必须满足）：
  1. 距离上次时钟点击拦截在 **300ms** 窗口期内（且自家小面板成功 `show + set_focus` 或执行兜底关闭后立即清零该窗口期）；
  2. 进程路径精确后缀属于 Shell 宿主（`\shellexperiencehost.exe` / `\shellhost.exe` / `\explorer.exe`）；
  3. 窗口类名为 `ClockFlyoutWindow`（Win10），或 `ShellExperienceHost`/`ShellHost` 下类名为 `Windows.UI.Core.CoreWindow` 且标题含「通知」/`Notification`。
- 满足以上条件才 `PostMessageW(hwnd, WM_CLOSE, 0, 0)`。用户主动按 `Win+N`、点通知铃铛或打开第三方日历窗口绝不干预。

### 5. 小面板显隐与定位（`popup_controller.rs`）

- 时钟点击完全由 Rust 主线程驱动（`run_on_main_thread`），**不再经过前端 `window-toggle-request` 事件或 `setTimeout` 防抖**（前端 `useWindowToggle.ts` 收到 `ClockArea` 直接忽略，防止二次切换）。
- 决策规则（`decide_toggle`）：基于 `window.is_visible()` 和 `MonitorFromWindow(popup_hwnd)` 比较目标显示器 `HMONITOR`，执行 `ShowAtClock` / `Hide` / `MoveToClock`。
- 定位计算（`compute_popup_position`）：按 `taskbar_edge`（Bottom/Top/Left/Right）贴在时钟旁，`gap = 4 * scale`、`margin = 8 * scale`，最终 clamp 在该显示器 `rcMonitor` 内（支持负坐标）。通过一次 `SetWindowPos` 设置位置、物理尺寸和 `HWND_TOPMOST` 后再 `show()` + `set_focus()`。
- 同步广播：每次切换 emit `popup-visibility-changed`（更新托盘菜单勾选）与 `calendar-popup-visibility-changed`；显示时向小面板窗口 emit `popup-shown`。

### 6. 小面板失焦保护（`CalendarPopupView.vue`）

- 所有小面板显隐（时钟点击、托盘切换、失焦自动隐藏）统一由 **Rust 主线程 `popup_controller` 作为唯一写入者**串行执行：
  - 前端失焦延迟 `150ms` 后调用同步命令 `request_blur_hide_popup`（在主线程队列里与时钟点击同序处理）；
  - Rust 端校验不在 450ms 手动切换保护期内、`window.is_focused() == false`、前台窗口确非自身后才执行 `hide()`，消除「点时钟想打开却被前端旧 blur IPC 关掉」的双写竞态。
- 前端保护期：`Date.now() - lastManualToggleAt < 450ms` 或挂载后 `300ms` 内忽略 blur；invoke 失败保守不隐藏。
- 监听 `popup-shown` 事件更新 `lastManualToggleAt` 并清理待执行的 blur 定时器。

### 7. 启动恢复与持久化一致性

- `App.vue` 启动时先 `await settingsStore.loadSettings()`（单飞 Promise）读取真实持久化开关，再在后台调用 `setClockHookEnabled(true)`，不用 `setTimeout(100)` 猜时序。
- 启动自启若遇到瞬时失败（如 Explorer 尚未就绪、安全软件拦截），**只记录日志不改写用户持久化设置**，下次启动仍会尝试。
- 设置页切换开关：先 `saveSettingsStrict()`（严格持久化、抛错）再执行后端开关；任一步失败自动回滚并调用 `getClockHookStatusInfo()` 以后端真实状态刷新徽章（关失败不会误显「未启用」）。
- 设置页 `clock-hook-detection-changed` 监听器在 `setup` 同步阶段注册 `onUnmounted` 清理，切换 Tab 不泄漏监听器。

## 用户设置

- **UI 主开关**：「点击系统时钟打开日历面板（替代系统日历）」（`clockHookEnabled`，默认 `false`），位于 `ReminderTab.vue`（及 `SystemTab.vue`）。
  - 开启调用 `setClockHookEnabled(true)` → Tauri 异步命令 `set_clock_hook_enabled`；开启时强制 `BLOCK_POPUP = true`（不再向用户暴露「开启唤醒但不拦系统弹窗」的半坏状态）。
  - 关闭立即卸载钩子恢复原生并隐藏小面板；失败自动回滚 `clockHookEnabled` 并显示错误文案（命令用原生 `invoke` 抛错，不被 `safeInvoke` 吞掉）。
  - 状态徽章实时展示后端 `get_clock_hook_status_info` 与 `clock-hook-detection-changed` 事件返回的定位方式（`窗口句柄定位` / `UI 自动化定位`）或「正在定位系统时钟…」。
- **兼容保留字段**：`clockHookBlockPopup`（类型与默认值保留，`set_clock_hook_block_popup` 命令与 `set_popup_window_rect` 空实现保留兼容，不再参与前端交互）。

## 核心模块与命令

| 模块 | 职责 |
|------|------|
| `clock_hook/clock_finder.rs` | 任务栏枚举、四边方向、DPI 上下文、Win32 递归与 UIA 局部时钟精确查找 |
| `clock_hook/region_updater.rs` | `CLOCK_TARGETS` 缓存、复用 UIA 实例的刷新线程（WinEvent 防抖 + 10s 心跳） |
| `clock_hook/hook.rs` | 专用消息线程 `WH_MOUSE_LL` 成对拦截、8px 容差、自家小面板实时排除、点击信号投递 |
| `clock_hook/flyout_guard.rs` | 600ms 窗口期系统浮窗兜底关闭（不干扰 Win+N） |
| `clock_hook/popup_controller.rs` | Rust 主线程显隐状态机、物理像素定位、失焦保护窗口期 |
| `clock_hook/manager.rs` | `ClockHookManager` 幂等 `enable` / `disable` / `shutdown` 生命周期 |
| `clock_hook/toggle.rs` | 托盘左键与托盘菜单事件发射（`camelCase` 序列化） |

主要 Tauri 命令：
- `set_clock_hook_enabled`（主开关，async）、`enable_clock_hook`（async）、`disable_clock_hook`（async）
- `get_clock_hook_status`（字符串）、`get_clock_hook_status_info`（结构化 `ClockHookStatus`）、`is_clock_hook_available`
- `sync_popup_logical_size`、`should_hide_popup_on_blur`、`toggle_calendar_popup_native`
- 兼容保留：`set_clock_hook_block_popup`、`set_popup_window_rect`

## 已知系统边界

1. 当前台是管理员（高完整性级别）程序时，普通权限进程的 `WH_MOUSE_LL` 受 Windows UIPI 限制收不到部分输入——属于系统安全边界，不为此给软件提权。
2. 鼠标拦截针对鼠标左键（`WH_MOUSE_LL`），触摸/触控笔偶发漏出的系统浮窗由 `flyout_guard` 在 600ms 窗口期内兜底关闭。
3. 若安全软件 HIPS 拦截 `WH_MOUSE_LL` 安装，`SetWindowsHookExW` 返回失败，设置页会收到错误并回滚开关。

## 测试与验证

- Rust 单测（`cargo test --lib clock_hook`）：覆盖矩形左闭右开命中、四边任务栏方向、自动隐藏判定、时间正则、OmniButton/排除项筛选、200% DPI 与负坐标定位计算、显隐状态机、浮窗守卫 600ms 窗口期，以及真实钩子线程安装→成对拦截→自家窗口排除→卸载恢复→重装的生命周期集成测试。
- 前端测试（Vitest）：`clockHook.test.ts`、`clock-replacement-settings.test.ts`、`useCalendarPopup.test.ts`、`popup-window-behavior.test.ts` 等覆盖开关回滚、命令参数、无延迟显隐与失焦保护。
