# Windows 系统时钟替换为日历小面板 — 设计方案

> 日期：2026-12-29
> 状态：**已实施（分支 `feature/clock-calendar-replacement`，对应 GitHub issue #111）**
> 说明：代码已按本方案落地 Phase 1–3，并完成独立代码评审后修复（回调无锁无跨进程调用、孤儿 UP 配对修复、220ms 双击去抖、`flyout_guard` 300ms 窗口期与 Shell 后缀严格过滤、`request_blur_hide_popup` 单写入者串行化、启动自启持久化一致性修复）。
> 分支命名采用项目规则要求的 `feature/clock-calendar-replacement`（文档原写的 `feat/...` 前缀会被 `scripts/verify-branch.mjs` 拦截）。
> 适用平台：Windows 10（1809+ / 21H2 / 22H2）、Windows 11（22H2 / 23H2 / 24H2 / 25H2 / 26H2 原生 XAML 任务栏）
> 涉及模块：`src-tauri/src/clock_hook/`、`src-tauri/src/lib.rs`、`src-tauri/src/commands.rs`、`src/composables/useCalendarPopup.ts`、`src/composables/useWindowToggle.ts`、`src/views/CalendarPopupView.vue`、设置页组件

---

## 1. 目标与非目标

### 1.1 产品目标

1. **小面板替换系统日历面板**：点击 Windows 任务栏右下角系统时钟时，直接弹出小河日历精简面板（`calendar-popup`），不再弹出 Windows 自带的日历/通知中心面板。
2. **软件运行生效，退出还原，无副作用**：
   - 不修改注册表、组策略、系统文件，**不注入 `explorer.exe`**；
   - 不破坏 Windows 其他功能：通知铃铛图标、`Win+N` 快捷键仍可打开系统通知中心；右键系统时钟仍弹出原生菜单；悬停高亮正常；
   - 正常退出、托盘退出、崩溃或被任务管理器强杀后，系统时钟行为**立即回到 Windows 原生状态**，零残留、零还原动作。
3. **设置内可开启/关闭，即时生效，无需重启**：
   - 设置页提供清晰的开关；开启后立即可用，关闭后**下一次点击系统时钟立即恢复 Windows 原生行为**；
   - 开启/关闭过程不卡主界面、不需要重启软件，更不需要重启资源管理器。
4. **多显示器兼容**：支持双屏、多屏、异 DPI（如主屏 200% + 副屏 125%）、副屏在负坐标位置（主屏左侧/上方）、任务栏靠上/下/左/右，点哪块屏的时钟就在哪块屏弹出。

### 1.2 非目标（明确不做）

- **不做 DLL 注入 `explorer.exe`**：不 Hook XAML 内部 C++ 类（如 `SystemTray.DateTimeIconContent`），不从微软 PDB 解析私有符号，避免杀软/安全软件（如火绒“资源管理器保护”）拦截、系统更新偏移失效、崩溃拖死桌面。
- **不拦截键盘 `Win+N` 和通知中心铃铛图标**：用户明确查看通知的入口保留原样，避免“通知中心再也打不开”的副作用。
- **不支持点击“系统时钟覆盖层”永久伪装时间文字**：不长期画一个假时钟盖在真时钟上（作为未来可选实验特性，不在本期范围）。

---

## 2. 现状问题与实测证据（基于 `0.3.0` 源码实测）

测试环境：Windows 11 26H2（Build `26300`），PerMonitorV2（200% 缩放），物理分辨率 `1200×2536`，任务栏底部，托盘含 TrafficMonitor、火绒等常驻项。

### 2.1 实测到的任务栏结构

- 主任务栏窗口 `Shell_TrayWnd` 物理矩形：`0,2440 – 1200,2536`。
- 任务栏下仍有传统宿主窗口（如 `TrayNotifyWnd`、`MSTaskSwWClass`），但**时钟没有独立 Win32 HWND**（`TrayClockWClass` 和 `ClockButton` 都找不到，`FindWindowEx` 返回 0）。
- 时钟在 UI Automation 树中的真实属性：
  - `ClassName` = `SystemTray.OmniButton`
  - `AutomationId` = `SystemTrayIcon`（注意：网络、音量、隐藏图标等多个托盘按钮的 AutomationId 也都是 `SystemTrayIcon`）
  - `Name` = `时钟 下午 2:45\n‎29/‎12/‎2026`（含换行与时间）
  - 精确物理矩形：**`1031,2440` – `1168,2536`**（宽 137px，高 96px）
  - 右侧紧邻 `ShowDesktopButton`（显示桌面按钮）：矩形约 `1176,2440` – `1200,2536`

### 2.2 现有代码的实测结果

按 [clock_finder.rs] 的三级策略实测：

1. `find_clock_window_rect()` → **`None`**
2. `find_clock_via_automation()` → **`None`**（现有代码按 `ClassName == "ClockButton" | "TrayClockWClass" | "Windows.UI.Xaml.Controls.TextBlock"` 在桌面根全树找，全部失配）
3. 退化到 `estimate_clock_regions()` → 得到矩形 **`1120,2440` – `1200,2536`**（硬编码右端 80px）

用该错误矩形做命中测试的真实结果：

| 点击位置（物理像素） | 是否命中现有代码 | 后果 |
|---|---|---|
| 时钟左部 `(1050, 2488)` | **否** | 点时钟左半边没反应，弹出系统面板 |
| 时钟中心 `(1100, 2488)` | **否** | 正中间点不动，落入错位盲区 |
| 时钟右部 `(1160, 2488)` | 是 | 偶尔正常 |
| 显示桌面按钮 `(1185, 2488)` | **是（误判）** | 点“显示桌面”被当成时钟拦截/触发小面板 |

### 2.3 拦截能力实测（在真实时钟中心 `1100,2488` 点击）

| 模式 | 小面板/自家行为 | 系统通知中心（`ShellExperienceHost` 的 `Windows.UI.Core.CoreWindow`，标题“通知中心”） |
|---|---|---|
| 不拦截（`clockHookBlockPopup = false`，当前默认） | — | 点击后约 **80ms** 弹出并抢占前台焦点 |
| 只吞 `WM_LBUTTONUP`（当前 `hook.rs` 逻辑） | — | **未弹出**（800ms 内出现 0 次） |
| 吞 `WM_LBUTTONDOWN` + `WM_LBUTTONUP` | — | **未弹出**（800ms 内出现 0 次） |

**结论**：Win11 26300 上鼠标左键拦截在 `UP` 阶段即可阻断系统弹窗；但考虑 Win10 老任务栏和部分 XAML 按下即触发路径，采用**成对吞掉 `DOWN` + `UP`** 更稳（与 `WM_MOUSE_LL` 配合实测有效）。

### 2.4 其他代码级缺陷（必须一并修复）

1. **事件字段名不匹配导致副屏/定位参数丢失**：
   - Rust `WindowToggleRequest`（`toggle.rs`）字段为 `monitor_type`、`clock_rect`（serde 默认 snake_case）；
   - 前端 `useWindowToggle.ts` 解构 `{ monitorType, clockRect }`（camelCase）；
   - 结果前端拿到的 `clockRect` 恒为 `undefined`，永远走“主显示器右下角 + 估算任务栏高 48px”的兜底分支。
2. **200% DPI 下小面板飞出屏幕**：
   - `useCalendarPopup.ts` 将 `340×480`（逻辑像素宽度值）直接从物理坐标 `clockRect` 中减掉后传给 `new PhysicalPosition(x, y)`；
   - 实测算出 `setPosition(PhysicalPosition(860, 1960))`，而窗口真实物理尺寸为 `680×960`，底部落在 `y = 2920`（超出屏幕底 `2536` **384px**）。
   - 同理，`setPopupWindowSize` 中默认 `estimatedTaskbarHeight = 48` 也是逻辑像素值被当成物理像素使用。
3. **开关尺寸写死**：`calculatePopupPosition` 硬编码 `POPUP_WIDTH = 340`、`POPUP_HEIGHT = 480`，用户选 small（280×400）或 large（400×560）时定位错位。
4. **“点了关不掉 / 闪关”竞态**：
   - 前端 `toggleCalendarPopup` 用 `setTimeout(300ms)` 延迟后再查 `isPopupWindowVisible()`；
   - 用户点击时钟使已打开的小面板失焦，小面板在 150ms 失焦延迟后被 `CalendarPopupView.vue` 自动 `hide`；300ms 后防抖回调查到窗口已隐藏，于是又把它**重新打开**。
   - 默认不拦截系统弹窗时，系统通知中心在 ~80ms 弹出抢焦点，又触发小面板 150ms 失焦隐藏。
5. **主线程阻塞最长 5 秒**：`enable_clock_hook` 是同步 Tauri command（跑在主线程），`manager.enable` 里 `loop + sleep(100ms)` 等首次扫描最多 5 秒，开启设置时主界面直接卡住。
6. **钩子安装在主线程**：`WH_MOUSE_LL` 回调通过安装线程的消息循环派发，Tauri 主线程 WebView2/IPC 繁忙时容易超时（`LowLevelHooksTimeout`）导致钩子被系统静默摘除。
7. **`POPUP_WINDOW_RECT` 原子指针 UAF 风险**：`AtomicPtr<RECT>` 读取后解引用期间，写线程 `swap` 并 `Box::from_raw` 释放旧指针，存在并发释放后使用（use-after-free）风险。
8. **副屏查找与提前返回缺陷**：`find_secondary_clock_rects()` 只查 `Shell_SecondaryTrayWnd` 的直接子窗口（漏掉 `TrayNotifyWnd` 子层级）；`scan_all_regions()` 只要主屏找到就直接 `return`，副屏缺失时不再走 UIA 兜底。
9. **关主窗口误杀 Hook**：`lib.rs` 在 `main` 窗口 `CloseRequested` 时调用 `manager.disable()`，把“关到托盘”与“退出应用”混为一谈。
10. **`available` 永远是 `true`**：`ClockHookManager.available` 初始化后从未更新，`is_clock_hook_available` 命令名存实亡。

---

## 3. 方案选型与对比

| 路线 | 原理 | Win10 / Win11 兼容性 | 对“无副作用/退出还原”的满足度 | 结论 |
|---|---|---|---|---|
| **A. 非注入精准拦截（选定主方案）** | 精确时钟物理矩形 + 专用线程 `WH_MOUSE_LL` 吞掉 `DOWN/UP` + Rust 直接控制小面板 + 短时弹窗兜底守卫 | 高：Win10 走 HWND，Win11 走局部 UIA | **完美**：纯外部钩子，不改系统任何配置；进程结束（哪怕强杀）即自动还原 | **✅ 选定** |
| B. 时钟覆盖层（Overlay） | 用置顶小窗盖住系统时钟，外观模拟系统时间文字 | 中高，但需追踪任务栏配色、透明效果、时间格式 | 高，不改系统；但视觉还原度与自动隐藏交互成本高 | 不采用（作为远期可选实验特性） |
| C. DLL 注入 `explorer.exe` | Win10 子类化 `TrayClockWClass`；Win11 符号 Hook `DateTimeIconContent` 并挂 `PointerPressed` | Win11 依赖私有符号，更新易失效 | **差**：火绒/360 资源管理器保护拦截注入；explorer 崩溃风险；卸载还原复杂 | **明确放弃** |
| D. 依附 Windhawk 自定义 mod | 借第三方引擎编译托管 mod | 高 | 需用户额外安装 Windhawk，非开箱即用 | 放弃 |

---

## 4. 总体架构

```
┌──────────────────────────────────────────────────────────────────┐
│ 设置页（ReminderTab.vue / SystemTab.vue）                         │
│  └─ 开关：「点击系统时钟打开日历面板（替代系统日历）」             │
│       invoke('set_clock_hook_enabled', { enabled })（异步命令）   │
└───────────────────────────────┬──────────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────────┐
│ Rust: ClockHookManager（生命周期与状态持有者，Mutex 保护）         │
│  ├─ region_scanner 线程：任务栏枚举 + Win32/UIA 区域扫描           │
│  │    └─ 事件触发刷新（SetWinEventHook）+ 10s 兜底心跳             │
│  ├─ mouse_hook 线程：专用消息循环 + WH_MOUSE_LL                    │
│  │    └─ 回调仅做内存矩形命中 + WindowFromPoint 排除自家小面板     │
│  │         └─ 命中并吞掉 DOWN/UP 后，channel 投递 ClickSignal      │
│  ├─ popup_controller（在 Tauri 主线程执行）                       │
│  │    └─ 按 seq 状态机定位 + SetWindowPos + show/hide/set_focus    │
│  └─ flyout_guard（WinEvent 监听，仅在点击后 600ms 窗口期激活）     │
│       └─ 漏网的系统通知中心浮窗 → PostMessage(WM_CLOSE) 并弹小面板 │
└──────────────────────────────────────────────────────────────────┘
```

### 4.1 线程职责隔离

- **Region Scanner 线程**（后台普通线程）：唯一执行跨进程 UIA 查询的线程（复用同一个 `IUIAutomation` COM 实例，不每 2 秒 `CoCreateInstance` 一次），通过 `RwLock<Vec<ClockTarget>>` 替换共享快照。
- **Mouse Hook 线程**（专用 `STA` 线程）：负责 `SetWindowsHookExW(WH_MOUSE_LL)`、`GetMessage` 消息泵、`UnhookWindowsHookEx` 与退出 `join`。回调中：
  - 绝不调用 UIA / 日志 / Tauri `emit`；
  - 读取 `ArcSwap`/快照或 `RwLock::try_read` 矩形列表，做纯算术比较；
  - 判断点击是否落在自家小面板内时，调用 `WindowFromPoint(pt)` 并与 `calendar-popup` 的 `HWND` 比对（或用 `GetAncestor(..., GA_ROOT)` 比对，因为无边框 Tauri 窗口 `WindowFromPoint` 返回的可能就是顶层 HWND 或子 HWND，用 `GA_ROOT` 最稳妥）。若点在自家小面板内 → 直接 `CallNextHookEx` 放行。
- **Popup Controller**（Tauri 主线程）：接收点击 channel 消息，执行窗口 `SetWindowPos` / `show` / `hide` / `set_focus`（通过 `app_handle.run_on_main_thread` 调度）。

---

## 5. 详细设计

### 5.1 时钟区域模型与查找（`clock_finder.rs` / `region_updater.rs`）

数据结构替换现有的 `Primary / Secondary` 分类：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskbarEdge { Bottom, Top, Left, Right }

#[derive(Debug, Clone)]
pub struct ClockTarget {
    pub taskbar_hwnd: isize,      // Shell_TrayWnd 或某一个 Shell_SecondaryTrayWnd
    pub monitor_handle: isize,    // HMONITOR，绑定具体物理显示器
    pub rect: RECT,               // 时钟物理像素矩形
    pub taskbar_rect: RECT,       // 任务栏物理像素矩形（用于计算贴边位置）
    pub edge: TaskbarEdge,        // 任务栏在屏幕的哪条边
    pub dpi: u32,                 // GetDpiForWindow(taskbar_hwnd)
    pub method: DetectionMethod,  // Win32Handle | UiAutomation
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectionMethod {
    Win32Handle,
    UiAutomation,
}
```

#### 扫描流程（每个任务栏独立执行，主屏成功不影响副屏）

1. **枚举任务栏 HWND**：
   - `FindWindowW("Shell_TrayWnd", ...)` 得首个；
   - 循环 `FindWindowExW(None, prev, "Shell_SecondaryTrayWnd", ...)` 直到 0，收集全部副任务栏。
2. **过滤无效任务栏**：
   - `IsWindowVisible(hwnd)` 必须为真；记录其所属进程 PID（应为 explorer 或兼容任务栏进程）。
3. **计算任务栏矩形、显示器句柄与边缘方向**：
   - `GetWindowRect(taskbar, &mut taskbar_rect)`（确保进程为 PerMonitorV2，返回物理像素）；
   - `MonitorFromWindow(taskbar, MONITOR_DEFAULTTOPRIMARY)` 得 `monitor_handle`；
   - `GetMonitorInfoW(monitor_handle, &mut MONITORINFO)` 得 `rcMonitor`（显示器完整物理范围）与 `rcWork`；
   - 边缘判断：比较 `taskbar_rect` 与 `rcMonitor` 的四边贴合关系（容差 4px 物理像素，防止自动隐藏/圆角偏差）。副任务栏**不要用** `SHAppBarMessage(ABM_GETTASKBARPOS)`（该 API 只返回主任务栏且始终返回物理像素，容易与逻辑像素混算）。
4. **查找时钟矩形（优先 Win32，再局部 UIA）**：
   - **路径 1：Win32 HWND（Win10 经典任务栏）**
     - 在 `taskbar` 和 `taskbar → TrayNotifyWnd` 下递归 `EnumChildWindows`，查找类名为 `TrayClockWClass` 的窗口；
     - 若找不到再查 `ClockButton`；
     - 找到且 `IsWindowVisible` 为真 → `GetWindowRect` 得精确矩形，`method = Win32Handle`。
   - **路径 2：局部 UIA 查询（Win11 XAML 任务栏）**
     - 复用单个 `IUIAutomation` 实例（`CUIAutomation`），从 `RootElement.FindAll(Children, ClassName == 当前任务栏类名)` 拿到匹配当前 `taskbar_hwnd`（用 `CurrentNativeWindowHandle` 核对 HWND 指针值）的 UIA 元素；
     - 对该任务栏元素执行 `FindAll(Descendants, TrueCondition)`（**只在当前任务栏子树内查**，绝不从桌面 Root 全局 `Descendants` 搜 `TextBlock`），按规则筛选：
       1. `AutomationId` ∈ `{ "ClockButton", "NotificationCenterButton" }`；
       2. 或 `ClassName` 以 `"SystemTray.OmniButton"` 开头，且 `Name` 满足：以 `"时钟"` 开头、以 `"Clock"` 开头（不区分大小写）、或以 ASCII 数字开头（部分语言下时钟 Name 直接以时间开头）；
       3. **排除**：`AutomationId` 为 `"ControlCenterButton"`（网络/音量快捷设置）、`"SystemTrayIcon"` 但 Name 明显是其他托盘项（规则 2 已要求 Name 匹配时钟，天然排除）；矩形宽度过大异常（宽度 > 任务栏宽度的 50%）的也排除。
     - 对匹配节点读取 `CurrentBoundingRectangle`（返回物理像素），并校验 `IsOffscreen == false`、宽高在合理范围（宽 20~320 物理像素，高 ≥ 任务栏高度的 50%）；
     - 多节点命中同一位置时按坐标去重（中心距离 < 20px 视为同一时钟）。
5. **自动隐藏任务栏保护**：
   - 若任务栏当前处于收起状态（`taskbar_rect` 高度只剩边缘 1~6px，或 `rcWork` 与 `rcMonitor` 之差 < 4px 且任务栏紧贴边缘但 `GetWindowRect` 返回屏幕外偏移），则该任务栏的时钟区域标记为**不可交互**，不写入可拦截列表。避免鼠标移到屏幕边缘想呼出任务栏时被小面板拦截。
6. **兜底策略**：
   - **精确查找失败时，不写入 `CLOCK_TARGETS`**（即不拦截鼠标），避免用“右端 80px”去误吞显示桌面和系统托盘图标；
   - 管理器 `available` 和 `method` 如实更新并广播给设置页。

#### 刷新时机（替代 2 秒全量盲扫）

- **启动首次同步扫描**：后台线程启动后立刻做一次扫描，存入 `CLOCK_TARGETS`；前端开关立即返回「已启用（定位中）」，定位完成后 emit 事件刷新为「已生效 · 窗口句柄 / UIA 定位」，不阻塞 UI。
- **WinEvent 事件驱动**：在 Region Scanner 线程内用 `SetWinEventHook` 监听：
  - `EVENT_OBJECT_CREATE`、`EVENT_OBJECT_DESTROY`、`EVENT_OBJECT_SHOW`、`EVENT_OBJECT_HIDE`、`EVENT_OBJECT_LOCATIONCHANGE`；
  - 过滤器回调只记录事件来源 HWND 并设置原子脏标记 + `MsgWaitForMultipleObjects` 唤醒扫描循环；
  - 扫描循环对脏标记做 **150ms 合并防抖**后再执行局部扫描（避免鼠标拖动窗口或动画期间频繁扫 UIA）。
- **低频兜底心跳**：每 **10 秒** 做一次轻量扫描（同时检查任务栏 HWND 是否失效）。
- **点击时惰性修正**：钩子回调发现点击点落在某任务栏矩形内但未命中 `CLOCK_TARGETS` 时，可在投递信号时附带 `maybe_miss=true`，让主线程/扫描线程触发一次定向重扫（限频 1 秒一次），保证刚切换任务栏配置后 1 秒内恢复精准。

### 5.2 鼠标钩子设计（`hook.rs`）

#### 安装与卸载

- 独立线程 `clock-mouse-hook`：
  1. 创建线程级消息循环（先用 `PeekMessage` 强制创建队列）；
  2. 调用 `SetWindowsHookExW(WH_MOUSE_LL, Some(callback), GetModuleHandleW(None), 0)`；对于 `WH_MOUSE_LL` 回调在自身进程执行，无需 DLL 注入。
  3. `GetMessageW` 循环泵消息；
  4. 卸载时通过 `PostThreadMessageW(thread_id, WM_QUIT, 0, 0)` 唤醒消息循环，退出前执行 `UnhookWindowsHookEx`，主线程 `join` 并设置超时上限（如 2s 未退出记 error 日志并兜底 `UnhookWindowsHookEx`）。
- 钩子线程内部自检测：记录最近一次回调时间；主界面卡顿恢复后可由低频心跳校验 `HOOK_HANDLE` 是否仍有效，异常时自动重装并写 warn 日志。

#### 回调逻辑（严格控制在 < 1ms）

```
if code < 0 or !ENABLED:
    return CallNextHookEx(...)

msg = wParam as u32
match msg:
  WM_LBUTTONDOWN | WM_LBUTTONDBLCLK:
      pt = mouse_data.pt
      if is_inside_popup_window(pt):          // 用 WindowFromPoint + GetAncestor(GA_ROOT) 实时比对
          clear pending_down
          return CallNextHookEx(...)
      if let Some(target) = hit_test_clock_regions(pt):
          保存 pending_down = (pt, target.rect, tick)
          在 hook 线程维护一个“拖拽位移阈值”判断
          if BLOCK_POPUP.load():               // 替换模式下恒为 true
              return LRESULT(1)                // 吞掉按下，XAML 不进入按压态
  WM_LBUTTONUP:
      pt = mouse_data.pt
      if let Some(down) = pending_down.take():
          if hit_test_clock_regions(pt) 且位移 <= 8 物理像素:
              if BLOCK_POPUP.load():
                  // 投递点击信号（带 ClockTarget 快照与 seq 递增由接收端处理）
                  send_to_channel(ClockClick { target, clicked_at: Instant::now() })
                  return LRESULT(1)            // 吞掉弹起，系统不弹通知中心
  // WM_RBUTTON* / WM_MOUSEMOVE / 滚轮等一律放行（悬停高亮、右键菜单全部保留）
return CallNextHookEx(...)
```

> 兼容性说明：实测 Win11 26300 上仅吞 `UP` 也能阻止通知中心弹出；本设计吞成对的 `DOWN` 与 `UP`（带 8px 位移容差与 500ms 超时清理 `pending_down`，防止按下后鼠标移出时钟区域松开导致 UP 被误吞）。**若鼠标按下后移出时钟区域再松开，则放行 `UP`**，尊重系统取消按压的交互语义。

#### 移除前端异步 `POPUP_WINDOW_RECT` 同步

- 删除 `AtomicPtr<RECT>` 与 `set_popup_window_rect` 的手动区域传递链路（消除 UAF 风险与 IPC 延迟）；
- 改为在钩子内直接判断：`WindowFromPoint(pt)` 得到窗口句柄 `h`，取 `GetAncestor(h, GA_ROOT)`，与当前已知的 `calendar-popup` 的顶层 `HWND`（由 Rust 通过 `window.hwnd()` 缓存并随窗口创建更新）比较。判断耗时纳秒~微秒级，完全可靠。

### 5.3 系统弹窗兜底守卫（`flyout_guard.rs`）

用于兜住 `WH_MOUSE_LL` 覆盖不到的输入路径：触摸屏触摸、触控笔（部分 `WM_POINTER*` 路径）、键盘方向键导航到时钟后按空格/Enter（若未来扩展）。

- **监听手段**：在 Region Scanner（或专用 WinEvent）线程用 `SetWinEventHook` 监听 `EVENT_OBJECT_SHOW` 和 `EVENT_SYSTEM_FOREGROUND`，回调中仅把事件 HWND 投入队列，工作线程消费（不在系统回调里做跨进程 UIA）。
- **识别系统浮窗**：
  - Win11：`GetWindowThreadProcessId` 对应进程名为 `ShellExperienceHost.exe` 或 `ShellHost.exe`，窗口类名为 `Windows.UI.Core.CoreWindow`，且标题匹配「通知中心」/「Notification Center」（或矩形满足：高度 > 500 物理像素、宽度 300~1400 物理像素、位于任务栏一侧）；
  - Win10：窗口类名为 `ClockFlyoutWindow`（或标题为「日历」的 Shell 浮窗）。
- **触发条件（严格收敛，保证 `Win+N` 与铃铛可用）**：
  - 维护原子时间戳 `last_clock_intercept_ms`（鼠标钩子每次命中并吞掉时钟点击时更新，或键盘触发时钟浮窗若来自我们已知点击路径时更新）；
  - **只有当 `now - last_clock_intercept_ms < 600ms` 时**才认为浮窗是“时钟点击漏出来的”并执行关闭；其他时间弹出的系统浮窗一律不动（因此 `Win+N`、通知铃铛、其他软件调起通知中心完全不受影响）。
- **关闭动作**：
  - 对目标浮窗发送 `PostMessageW(hwnd, WM_CLOSE, 0, 0)`（实测可干净关闭通知中心）；
  - 若 100ms 后仍在且小面板尚未显示，补充向系统发送一次 `Esc`（`SendInput` 需小心用户输入串扰，优先 `PostMessage(WM_CLOSE)` / `WM_SYSCOMMAND SC_CLOSE`）或把自家小面板 `show` + `set_focus`（自家窗口抢到前台后，系统通知中心会因失焦自动关闭）。

### 5.4 小面板定位与显隐状态机（`popup_controller.rs`）

**由 Rust 直接接管时钟触发的显隐**，不再走前端 `toggleCalendarPopup` 的 300ms `setTimeout`。

#### 尺寸配置获取

- 前端切换 `popupWindowSize`（`small` / `medium` / `large`）时，通过既有设置持久化 + Tauri command（或启动时由 Rust 从 `app_settings` 读取，配合前端修改时同步调用一次 `sync_popup_size_hint(width, height)`）告知 Rust 当前的逻辑宽高：
  - small: `280 × 400`
  - medium: `340 × 480`
  - large: `400 × 560`
  - Rust 端默认值为 medium（`340 × 480`），避免依赖前端字段序列化或异步读取。

#### 位置计算（纯物理像素，Rust Win32 直接算）

```text
scale = target.dpi / 96.0
phys_w = round(logical_w * scale)
phys_h = round(logical_h * scale)
gap = round(4 * scale)          // 面板与任务栏之间留 4 逻辑像素呼吸间距（贴合系统浮窗观感）
margin = round(8 * scale)       // 屏幕边缘最小间距

// 先通过 GetWindowRect(popup_hwnd) 或内尺寸计算真实外框尺寸：
// 因为 SetWindowPos 指定的是外框宽高，若用 innerSize 有边框差需以 SetWindowPos 外框尺寸为准。
// 我们的 calendar-popup 是无边框窗口（decorations: false），外框尺寸 == 设定尺寸。

根据 target.edge 与 target.taskbar_rect / target.rect 计算：
  Bottom:  // 任务栏在底部
      x = center_x(target.rect) - phys_w / 2       // 与时钟中心水平对齐（也可配置右对齐 target.rect.right）
      y = target.taskbar_rect.top - phys_h - gap
      // 若上方空间不够（窗口特别高，y < mon_top + margin），回退到 mon_top + margin
  Top:     // 任务栏在顶部
      x = center_x(target.rect) - phys_w / 2
      y = target.taskbar_rect.bottom + gap
  Left:    // 任务栏在左侧
      x = target.taskbar_rect.right + gap
      y = center_y(target.rect) - phys_h / 2
  Right:   // 任务栏在右侧
      x = target.taskbar_rect.left - phys_w - gap
      y = center_y(target.rect) - phys_h / 2

// 约束在当前命中显示器 rcMonitor 内（支持负坐标副屏，不使用 max(0, x)）
x = clamp(x, mon.left + margin, (mon.right - phys_w - margin).max(mon.left + margin))
y = clamp(y, mon.top + margin, (mon.bottom - phys_h - margin).max(mon.top + margin))
```

#### 显隐状态机

维护控制器状态：

```rust
struct PopupControllerState {
    seq: u64,                       // 单调递增请求序号
    visible_monitor: Option<isize>, // 当前显示在那一块 HMONITOR 上
    last_toggle_ms: u64,            // 最近一次手动切换的时间（供失焦保护判断）
}
```

收到点击 `target` 后的行为（在 Tauri 主线程一次性同步执行）：

1. 令 `seq += 1`，`last_toggle_ms = now`；
2. 读取 `popup.is_visible()` 与当前窗口物理位置（`outer_position` / Win32 `GetWindowRect`），判断面板中心是否落在本次点击的目标显示器 `HMONITOR` 内（或者用 `MonitorFromWindow(popup_hwnd)` 精确判断）：

| 当前状态 | 点击位置 | 动作 |
|---|---|---|
| 小面板不可见 | 任意屏幕时钟 | `SetWindowPos`（位置+尺寸+置顶）→ `show()` → `set_focus()` |
| 小面板可见，且就在**被点击的同一块显示器**上 | 本屏时钟 | 立即 `hide()`（无 300ms 延迟） |
| 小面板可见，但在**另一块显示器**上 | 另一块屏时钟 | `SetWindowPos`（移动到新时钟旁+尺寸+置顶）并保持显示与聚焦（**不先隐藏再显示**，不闪烁） |

3. 每次状态变更完成后：
   - emit `popup-visibility-changed`（`{ visible: bool }`）同步托盘右键菜单勾选状态和提醒弹窗避让逻辑；
   - 发送给 `calendar-popup` 窗口自身一个 `popup-shown` 事件（payload 含 `seq` 与 `shownAt`），供前端重置内部状态并跳过初始 blur 误判。

#### 失焦自动隐藏规则修正（前后端协同）

- 小面板窗口自身的失焦自动隐藏保留在 `CalendarPopupView.vue`，但做两处保护：
  1. **保护窗口期延长到 450ms**：手动切换显隐后（或收到 `popup-shown` 事件后）450ms 内的 blur 一律忽略；
  2. **隐藏前二次确认前台窗口**：150ms 延迟到期后，不仅查 `win.isFocused()`，还要确认当前前台窗口不是「系统正在滑出动画中的通知中心且刚点过时钟」（Rust 可在 `popup-visibility-changed` 或专用标志位中维护 `suppressBlurHideUntil`，前端在 `win.isFocused()` 基础上多 invoke 一次极轻量的布尔查询，或直接由 Rust 提供 `should_hide_popup_on_blur()` 命令）。
- 点击自家小面板内部（如下拉框弹出、日历按钮）导致的短暂焦点跳动沿用现有的 150ms 延迟复核机制。

### 5.5 前端职责收敛

`useWindowToggle.ts` / `useCalendarPopup.ts` 调整：

- 时钟点击（`ClockArea`）不再经过前端 `window-toggle-request` + `toggleCalendarPopup` 的 300ms 防抖链路，全部由 Rust `popup_controller` 处理。
  - 若保留 `window-toggle-request` 事件仅作为日志/通知用途，也**禁止**在事件监听里再调 `toggleCalendarPopup` 造成双重切换。
- 托盘左键点击（`TrayIcon`）与托盘右键菜单「日历面板」（`popup-toggle-request`）的行为保持兼容，但同样改用不带延迟直接查询 `isVisible` 的状态判断（去掉 300ms `setTimeout` 防抖，改为 150ms 内同向重复调用合并）。
- `useCalendarPopup.ts` 中：
  - `updatePopupWindowRect` / `syncPopupWindowRectFromWindow` 标记废弃并保留为 no-op（平滑过渡，不破坏旧测试引用），由 Rust `WindowFromPoint` 替代；
  - 托盘菜单触发的弹窗定位如仍需保留 `positionPopupWindow`，统一改成基于 `PhysicalSize` 和显示器 DPI 换算（或者托盘菜单也直接调 Rust 同一个 `toggle_popup_near_clock` 命令，定位到鼠标所在显示器的主任务栏时钟旁，实现托盘点击和时钟点击行为一致）。
- 序列化一致性：所有 Tauri command 参数与事件 payload 若保留给前端使用，Rust 结构体统一加 `#[serde(rename_all = "camelCase")]`，避免再次出现 `clock_rect` vs `clockRect` 静默丢失参数的问题。

### 5.6 设置项与即时生效

#### 设置开关定义

- 保留 `AppSettings.clockHookEnabled` 作为「点击系统时钟打开日历面板（替代系统日历）」开关字段。
- `clockHookBlockPopup` 进入**兼容保留**状态：
  - 开启替换功能时，Rust 强制拦截系统弹窗（`BLOCK_POPUP = true`），不再暴露一个“开启了唤醒但不阻止系统弹窗”的半坏状态；
  - UI 上将原来的两个复选框合并为一个主开关，移除「阻止系统日历弹窗」子开关（或改为只读说明文案），设置页下方展示：
    - 开关状态与定位方式徽章（`窗口句柄定位` / `UIA 定位` / `定位中...` / `未找到系统时钟`）；
    - 一行简短说明：「开启后，左键点击任务栏时间将打开小河日历小面板；通知铃铛和 Win+N 不受影响。关闭或退出软件即刻恢复系统默认。」
- 默认开关状态保持 `clockHookEnabled = false`（尊重用户主动开启，不强行改变升级用户的默认行为）。

#### 即时生效时序

- `set_clock_hook_enabled(enabled: bool)` 改为 **async Tauri command**（或 `#[tauri::command(async)]` 交由后台线程执行耗时部分，**严禁主线程 sleep**）：
  - **开启**：
    1. 标记 `BLOCK_POPUP = true`；
    2. 启动 Region Scanner 线程并触发首次快速扫描（Win10 走 HWND 毫秒级完成；Win11 走 UIA 首次约几十至几百毫秒，在后台线程做）；
    3. 启动专用 Mouse Hook 线程并安装 `WH_MOUSE_LL`；
    4. 注册 `flyout_guard` 的 WinEvent 钩子（`SetWinEventHook` 的 `WINEVENT_OUTOFCONTEXT` 模式，零 DLL 注入）；
    5. 返回当前 `status` 对象给前端。
    - 注：即使首次扫描还没完成，`WH_MOUSE_LL` 已就位；扫描完成前点击不会误触发（没有矩形缓存就不命中），完成后无需重装钩子自动生效。
  - **关闭**：
    1. 将 `ENABLED` / `HOOK_RUNNING` 置 `false`（原子内存立即生效，后续点击事件立即放行给系统）；
    2. `UnhookWindowsHookEx` 卸载鼠标钩子并 `PostThreadMessage(WM_QUIT)` 结束钩子线程；
    3. 卸载 WinEvent 钩子（鼠标钩子与 WinEvent 钩子均从各自所属线程卸载），停止 Region Scanner 线程；
    4. 清空 `CLOCK_TARGETS`；
    5. 隐藏由时钟唤起的 `calendar-popup` 小面板（若当前处于显示状态）并 emit `popup-visibility-changed { visible: false }`；
    6. 返回成功。整个过程控制在 **100ms 内完成**（线程 join 带超时保护），前端开关状态即时翻转。

---

## 6. 生命周期与“退出还原”验证矩阵

| 触发方式 | 系统状态变化 | 代码落点 | 用户可感知结果 |
|---|---|---|---|
| 开启开关 | 安装本进程 `WH_MOUSE_LL` + 监听任务栏区域 | `set_clock_hook_enabled(true)` | 点时钟立即弹出小河面板，系统弹窗不弹 |
| 设置内关闭开关 | `UnhookWindowsHookEx` + 线程退出 | `set_clock_hook_enabled(false)` | **下一次点击时钟立即弹回系统原生日历**，无需重启 |
| 应用托盘菜单点「退出」 | 在 Tauri `RunEvent::ExitRequested` / `Exit` 回调中调用 `ClockHookManager::shutdown()` 清理并隐藏小面板 | `lib.rs` 的 `.build()` / `run` 返回值处理（Tauri 2 使用 `app.run(callback)`） | 进程退出前钩子已卸；退出后行为与原生一致 |
| 系统注销 / 关机 / 强制结束进程 | 操作系统自动销毁死亡进程注册的全局钩子及其线程窗口站句柄 | 无需任何还原代码 | 100% 原生恢复，无残留钩子卡系统鼠标 |
| 主窗口点击关闭按钮（最小化到托盘） | **不卸载钩子**（钩子属于常驻托盘功能） | 修改 `lib.rs`：`CloseRequested` 中移除 `manager.disable()`（或仅当非最小化到托盘配置时按产品定义处理） | 主界面关了也能继续点时钟唤起小面板 |

> **实现注意（Tauri 2）**：当前 `lib.rs` 末尾使用 `app_builder.run(tauri::generate_context!())`。要捕获应用级退出事件做清理，建议改为：
> ```rust
> let app = app_builder.build(tauri::generate_context!()).expect("build tauri app");
> app.run(|app_handle, event| {
>     if let tauri::RunEvent::Exit = event {
>         // 通过 try_state::<Mutex<ClockHookManager>>() 执行非阻塞清理（幂等）
>     }
> });
> ```
> `manager.shutdown()` 本身设计为幂等：重复调用（开关关闭 + Exit 各调一次）完全安全。

---

## 7. 边界情况与异常处理

1. **前台是高权限（管理员/任务管理器）窗口时点击时钟**：
   - Windows UIPI（用户界面权限隔离）会拦截 Medium IL（普通权限）进程对输入链的接收，此时全局鼠标钩子可能收不到事件，系统弹出原生面板。这是 Windows 系统安全机制，文档说明即可，**不为了此场景给软件加管理员权限或 `uiAccess` 提权**。
2. **杀毒软件拦截全局钩子**：
   - `WH_MOUSE_LL`（回调在自身 EXE 内执行）相比 `WH_MOUSE`（DLL 注入所有 GUI 进程）极安全，Windows Defender 默认放行；极少数 HIPS 限制全局键盘/鼠标钩子时，`SetWindowsHookExW` 会返回失败或钩子收不到事件。开关开启失败时返回明确错误文案并在设置页展示，同时将开关回滚为关闭。
3. **多语言系统时钟 Name 变化**：
   - 优先规则 `ClassName` 以 `SystemTray.OmniButton` 开头（宽匹配），辅以排除法：
     - 排除 `Name` 含常见非时钟托盘项？不采用硬编码排除多语言词，改用**几何与内部文本特征**双保险：
       - 在 `SystemTray.OmniButton` 下寻找子 `Text`/`TextBlock` 元素，检查其 Name 是否匹配时间正则（如 `\d{1,2}:\d{2}`，兼容 12/24 小时制与小数点分隔的地区格式 `\d{1,2}[.:]\d{2}`）；
       - 若父按钮 `Name` 含正则匹配的时间片段，也判定为时钟（比只看“时钟”中文前缀更国际化）。
   - 所有候选匹配完成后，如果同一任务栏匹配到多个按钮，取**最右侧（Bottom 任务栏）/ 最下侧（Left/Right 垂直任务栏）且包含时间格式的那个按钮**。`ControlCenterButton`（网络音量）与 `ShowDesktopButton`（显示桌面）的 `ClassName` 分别为 `SystemTray.AccentButton` 和 `SystemTray.ShowDesktopButton`，**不以 `SystemTray.OmniButton` 开头**，天然不会混入。
4. **任务栏居左对齐（Win11 TaskbarAl = 0）**：
   - 开始按钮在左，但系统托盘（含时钟）依然在屏幕最右侧，因此上述 Win32 句柄和 UIA 查找不受影响；兜底位置逻辑也一律基于时钟实际矩形，不依赖对齐方式。
5. **Explorer 崩溃重启**：
   - `Shell_TrayWnd` 句柄失效（`IsWindow` 返回 false），Region Scanner 下次刷新自动重新 `FindWindow` 并重扫所有任务栏；UIA 元素旧引用失效时释放重新获取，不持有跨周期的陈旧 `IUIAutomationElement`。

---

## 8. 测试计划

### 8.1 单元测试（Rust `cargo test --lib`）

- `point_in_clock_rect`：左闭右开区间边界测试（`x == right` 不命中，防止相邻区域重叠误判）。
- `compute_popup_position`：
  - Bottom / Top / Left / Right 四种任务栏方向的位置计算；
  - 100% / 150% / 200% DPI 下 small / medium / large 三档尺寸换算；
  - 负坐标副屏（如显示器矩形 `(-1920, 0) - (0, 1080)` 或 `(0, -1440) - (2560, 0)`）位置不截断到 0；
  - 极端小时钟靠近屏幕右边缘时面板不越出显示器边界。
- `ClockTarget` 筛选逻辑：对模拟的 UIA 属性（`ClassName`, `AutomationId`, `Name`, `BoundingRectangle`）输入做纯函数判断，覆盖 `OmniButton`（含“时钟…”与纯时间开头）命中、`AccentButton` / `ShowDesktopButton` 排除、异常超宽节点排除。
- `PopupControllerState` 状态机：同屏点击 toggle 关闭、异屏点击切换显示器、连续点击 `seq` 递增与旧请求丢弃。
- 保留 `region_updater.rs` 中原有的 `hit_test` 单元测试（按新结构改造）。

### 8.2 前端单元测试（Vitest，`pnpm test:run`）

- `ReminderTab.vue` / `SystemTab.vue`：
  - 开关开启调用 `set_clock_hook_enabled({ enabled: true })`（替换原 `enableClockHook` 接口或兼容封装），展示后端返回的 `method` 名称；
  - 接口 reject 时回滚开关并显示错误；
  - 关闭开关立即调用关闭命令，无需重启参数。
- `useCalendarPopup.ts`：移除 `set_popup_window_rect` 依赖后的行为测试；托盘切换不带 300ms 竞态测试更新。
- `popup-visibility-changed` 事件监听同步托盘菜单勾选状态测试。

### 8.3 真实桌面集成验收清单（在 Win10 与 Win11 真机执行）

| 编号 | 场景 | 操作 | 预期结果 |
|---|---|---|---|
| T1 | Win11 开启替换 | 设置开启开关 → 鼠标左键点系统时钟中心、左部、右部 | 每次都在 ~50ms 内弹出小面板，系统通知中心 0 次出现 |
| T2 | 相邻图标不误伤 | 点击「显示桌面」竖条、网络、音量、隐藏图标箭头、时钟右键 | 全部按 Windows 原生行为执行，不弹小面板、不被吞 |
| T3 | 再次点击关闭 | 小面板已显示时，再次点击**同一块屏幕**的系统时钟 | 小面板立即收起，不会“关了又弹出来” |
| T4 | 双屏切换 | 小面板在屏幕 1 显示时，点击屏幕 2 的时钟；再点击屏幕 1 的时钟 | 小面板平滑移动到对应屏幕时钟上方显示，且不跨屏、不飞出屏幕 |
| T5 | 负坐标异 DPI 双屏 | 主屏 200% 在右，副屏 125% 放在主屏左侧（坐标为负） | 点副屏时钟，小面板在副屏正确定位并完整可见 |
| T6 | 任务栏自动隐藏 | 开启 Windows「自动隐藏任务栏」，鼠标移到底部呼出任务栏再点击时钟 | 移到底部时正常呼出任务栏（不被钩子拦截卡住），点时钟正常弹小面板 |
| T7 | 通知保留验证 | 小面板替换开启时，按 `Win+N` 和点击「通知」铃铛图标 | 系统通知中心正常打开，不被关闭 |
| T8 | 设置关闭即时还原 | 开启状态下点击设置关闭开关，随后 1 秒内点击系统时钟 | **下一次点击立即弹出 Windows 原生日历/通知中心** |
| T9 | 软件退出还原 | 托盘右键退出小河日历 → 点击系统时钟 | 弹出系统原生面板；无小河面板残留、无鼠标卡顿 |
| T10 | 强杀进程还原 | 开启状态用任务管理器结束进程 → 点击系统时钟 | 立即恢复系统原生面板（证明零注入、零系统修改） |
| T11 | 主窗口关闭到托盘 | 开启替换后关闭主窗口（`X`）→ 点击系统时钟 | 小面板依然正常唤起，钩子未被意外卸载 |
| T12 | Win10 真机 | 在 Win10 21H2/22H2 重复 T1–T11 | `TrayClockWClass` 精确定位，行为与 Win11 一致 |

---

## 9. 实施任务拆分

按分支规范执行（开发前切分支）：

- **文档/设计分支**：`docs/clock-hook-replacement-design`（若单独提交本文档）
- **代码实施分支**：`feature/clock-calendar-replacement`（对应 GitHub issue #111）

### Phase 1 — Rust 核心替换（`clock_hook` 重构）

- [ ] `src-tauri/src/clock_hook/clock_finder.rs`
  - 实现按任务栏枚举（`Shell_TrayWnd` + 全部 `Shell_SecondaryTrayWnd`）与四边方向识别；
  - 实现 Win32 `EnumChildWindows` 递归找 `TrayClockWClass` / `ClockButton`；
  - 实现基于 `IUIAutomation` 的局部任务栏子树时钟匹配（`ClassName`/`AutomationId`/`Name` 时间正则与几何过滤）；
  - 移除参与拦截的“右端 80px 估算”，仅保留诊断信息。
- [ ] `src-tauri/src/clock_hook/region_updater.rs`
  - 用 `ClockTarget` 列表替换 `primary/secondary` 结构；
  - 复用单个 COM `IUIAutomation` 实例，加 `SetWinEventHook` 位置/显示变化监听 + 10s 兜底心跳；
  - 同步更新 `available` 状态与 `clock-hook-status-changed` 事件（payload 用 camelCase）。
- [ ] `src-tauri/src/clock_hook/hook.rs`
  - 改为独立线程 `clock-mouse-hook` 管理 `WH_MOUSE_LL` 安装、消息泵、`WM_QUIT` 退出和 `join`；
  - 用 `WindowFromPoint` + `GetAncestor(GA_ROOT)` 实时判断小面板区域，删除 `POPUP_WINDOW_RECT` 原子指针；
  - 实现成对吞 `DOWN/UP`（8px 位移容差与超时清理），通过 `std::sync::mpsc` 发送 `ClockClick`。
- [ ] 新增 `src-tauri/src/clock_hook/popup_controller.rs`
  - 在 Tauri 主线程执行显隐状态机；
  - 用 Win32 `SetWindowPos` 按物理像素与目标 `HMONITOR`/`DPI` 定位小面板，再 `show` / `hide` / `set_focus`；
  - 维护 `suppress_blur_hide_until` 供前端查询。
- [ ] 新增 `src-tauri/src/clock_hook/flyout_guard.rs`
  - `SetWinEventHook(EVENT_OBJECT_SHOW | EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT)` 监听；
  - 仅在时钟点击后 600ms 窗口期内关闭漏网的系统日历/通知中心浮窗（`WM_CLOSE`）。
- [ ] `src-tauri/src/clock_hook/manager.rs`
  - 重写 `enable` / `disable` / `shutdown`（幂等）为异步安全、无 `sleep` 阻塞的实现，正确维护状态。

### Phase 2 — Tauri 命令、事件与生命周期接入

- [ ] `src-tauri/src/commands.rs`
  - 新增或改造 `set_clock_hook_enabled`（async）、`get_clock_hook_status`（返回结构化状态 `{ enabled, available, method, clockCount }`）；
  - 新增 `sync_popup_logical_size`（前端告知当前尺寸档位宽高）与 `should_hide_popup_on_blur` 辅助命令；
  - `set_popup_window_rect` 改为兼容空实现（不再写原子指针）。
- [ ] `src-tauri/src/lib.rs`
  - 移除 `main` 窗口 `CloseRequested` 中的 `manager.disable()`；
  - 将 `.run(...)` 改为 `.build(...)` + `app.run(|app_handle, event| ...)`，在 `RunEvent::Exit` 中执行幂等 `manager.shutdown()`；
  - 托盘左键点击 `emit_tray_click` 与小面板弹出对齐：托盘左键可保持打开主窗口或改为小面板（按当前产品定义：托盘左键 `emit_tray_click` 维持原逻辑不变，避免连带改动）。
- [ ] `src-tauri/Cargo.toml` 检查 Windows feature 是否齐全（`Win32_System_Com`、`Win32_UI_Accessibility`、`Win32_UI_HiDpi`、`Win32_System_Threading` 等，若使用 `windows` crate 原生 UIA 而非 `uiautomation` 则统一选型；若继续使用 `uiautomation` 则复用其 COM 实例但注意其 `UIAutomation::new()` 默认 MTA 行为）。
  - **选型建议**：直接用项目已引入的 `windows` crate 原生 `IUIAutomation`（`CoCreateInstance(&CUIAutomation, ...)`），接口签名透明、易控超时与缓存请求，不必再依赖 `uiautomation` crate 的封装行为（减少一层黑盒）。

### Phase 3 — 前端适配与设置页合并

- [ ] `src/utils/tauri.ts`：新增/调整时钟开关与状态查询封装。
- [ ] `src/composables/useWindowToggle.ts`：时钟点击不再走前端 `toggleCalendarPopup`，避免双重切换；托盘切换去掉 300ms 竞态延迟。
- [ ] `src/composables/useCalendarPopup.ts`：移除弹出窗口矩形同步 IPC 逻辑；托盘弹出的定位统一改为物理像素或复用 Rust 命令。
- [ ] `src/views/CalendarPopupView.vue`：调整失焦隐藏保护窗口期为 450ms，并在隐藏前查询后端 `suppress_blur_hide` 状态；尺寸切换时支持把最新逻辑宽高同步给 Rust。
- [ ] `src/components/settings/ReminderTab.vue`、`src/components/settings/SystemTab.vue`、`src/stores/settings.ts`、`src/platform/shared/defaults.ts`：合并为一个「点击系统时钟打开日历面板（替代系统日历）」开关，展示实时定位状态，更新默认值注释。
- [ ] 更新 `.agents/skills/calendar-business-flows/references/clock-hook-integration.md` 与 `docs/user-guides/calendar-popup-guide.md` 至新机制描述。

### Phase 4 — 测试与验证

- [ ] 补齐 Rust 单元测试与前端 Vitest 测试，通过 `cargo test --lib` 与 `pnpm test:run`。
- [ ] 按第 8.3 节清单在 Win11 真机逐项实测（重点 T1、T3、T4、T8、T9、T10、T11），在 Win10 机器验证 Win32 `TrayClockWClass` 路径。
- [ ] 确认未引入新的 `danger-full-access` 权限要求，确认火绒等安全软件全程静默无拦截告警。

---

## 10. 参考链接与调研依据

- 微软官方 `WH_MOUSE_LL` 机制与超时说明：
  - https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelmouseproc
  - https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowshookexw
- Win11 任务栏时钟结构随版本演变（`SystemTray.DateTimeIconContent`、`SystemTray.dll` 迁移）：
  - https://github.com/ramensoftware/windhawk-mods/blob/main/mods/taskbar-clock-spacer.wh.cpp
  - https://github.com/ramensoftware/windhawk-mods/issues/1760
- Win11 XAML 时钟原生事件拦截参考（`PointerPressed` + `args.Handled(true)`，属于注入 `explorer` 路线，仅作技术边界参照）：
  - https://github.com/WilluxOne/Windhawk-Extensions/blob/main/mods/classic-clock-calendar.wh.cpp
  - https://github.com/shifting-whistler/WinKlok
- 非注入覆盖/定位路线参考：
  - ElevenClock：https://github.com/marticliment/ElevenClock
  - T-Clock-ng：https://github.com/Balls0fSteel/T-Clock-ng
- DLL 注入被安全软件拦截的实证：
  - https://bbs.huorong.cn/forum.php?mod=viewthread&action=printable&tid=157484
