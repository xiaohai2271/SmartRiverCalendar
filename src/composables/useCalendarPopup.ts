// 日历弹出窗口控制 composable
// 管理日历弹出窗口的显示、隐藏和定位逻辑
// 包含防抖和竞态保护机制

import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { availableMonitors, type Monitor, PhysicalPosition, LogicalSize } from '@tauri-apps/api/window'
import { emit } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import type { PopupWindowSize } from '@/types'
import { POPUP_WINDOW_SIZES } from '@/types'

/// 窗口边界检查结果
export interface BoundsCheckResult {
  needsAdjustment: boolean // 是否需要调整位置
  x: number // 调整后的 X 坐标
  y: number // 调整后的 Y 坐标
}

/// 弹出窗口定位矩形
export interface PopupRect {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * @deprecated 新版钩子直接用 Win32 WindowFromPoint 判断点击是否落在自家小面板内，不再通过 IPC 同步矩形（消除 UAF 与延迟）。
 * 保留空实现仅用于兼容旧调用与导出签名。
 */
export async function updatePopupWindowRect(_rect: PopupRect | null): Promise<void> {
  return
}

/**
 * @deprecated 由 Rust 钩子实时 WindowFromPoint + GetAncestor(GA_ROOT) 判断替代，不再做异步矩形同步。
 */
export async function syncPopupWindowRectFromWindow(_popupWindow: WebviewWindow): Promise<void> {
  return
}

/**
 * 把当前小面板逻辑尺寸档位同步给 Rust（用于物理像素定位换算）
 */
export async function syncPopupLogicalSizeToBackend(width: number, height: number): Promise<void> {
  try {
    await invoke('sync_popup_logical_size', { width, height })
  } catch {
    // 非 Windows 或命令尚未注册时忽略，Rust 端默认 medium 尺寸
  }
}

/// 日历弹出窗口标签名
const CALENDAR_POPUP_LABEL = 'calendar-popup'

/// 防抖定时器
let debounceTimer: ReturnType<typeof setTimeout> | null = null

/// 防抖延迟时间（毫秒）：仅保留给托盘菜单回退入口做短合并，时钟点击已由 Rust 零延迟接管
const DEBOUNCE_DELAY = 120

/// 竞态保护状态标志
let isTransitioning = false

/// 动画持续时间（毫秒）- 用于跟踪动画状态
const ANIMATION_DURATION = 200

/// 弹出窗口尺寸配置（与 tauri.conf.json 保持一致）
const POPUP_WIDTH = 340
const POPUP_HEIGHT = 480
const POPUP_MARGIN = 8 // 与任务栏/屏幕边缘的间距

/**
 * 实时查询弹出窗口是否可见
 * 不依赖本地缓存，直接查询 Tauri 窗口状态
 */
async function isPopupWindowVisible(): Promise<boolean> {
  try {
    const popupWindow = await WebviewWindow.getByLabel(CALENDAR_POPUP_LABEL)
    if (!popupWindow) return false
    return await popupWindow.isVisible()
  } catch {
    return false
  }
}

/// 待处理的切换请求参数
interface PendingToggleParams {
  monitorType?: 'Primary' | 'Secondary'
  clockRect?: PopupRect
}
let pendingParams: PendingToggleParams = {}

/**
 * 计算弹出窗口的目标位置（相对于屏幕左上角）
 * 窗口紧贴任务栏上方显示
 * @param clockRect 时钟区域矩形
 * @param monitor 目标显示器信息
 * @returns 弹出窗口的左上角坐标
 */
export function calculatePopupPosition(
  clockRect: PopupRect,
  monitor: Monitor,
  options?: { logicalWidth?: number; logicalHeight?: number; gapPhysical?: number }
): { x: number; y: number } {
  const scale = monitor.scaleFactor && monitor.scaleFactor > 0 ? monitor.scaleFactor : 1
  // 逻辑尺寸乘显示器缩放比换算为物理像素，避免高 DPI 下飞出屏幕
  const width = Math.round((options?.logicalWidth ?? POPUP_WIDTH) * scale)
  const height = Math.round((options?.logicalHeight ?? POPUP_HEIGHT) * scale)
  const margin = Math.round(POPUP_MARGIN * scale)
  const gap = options?.gapPhysical ?? 0
  const monitorRight = monitor.position.x + monitor.size.width
  const monitorTop = monitor.position.y

  // 水平位置：弹出窗口右边缘与时钟区域右边缘对齐
  let x = clockRect.right - width

  // 垂直位置：弹出窗口紧贴时钟区域上方（即紧贴任务栏上方）
  let y = clockRect.top - height - gap

  // 水平边界检查
  if (x < monitor.position.x + margin) {
    x = monitor.position.x + margin
  }
  if (x + width > monitorRight - margin) {
    x = monitorRight - width - margin
  }

  // 垂直边界检查：如果弹出窗口超出显示器上边界，改为向下弹出
  if (y < monitorTop + margin) {
    y = clockRect.bottom + margin
  }

  return { x, y }
}

/**
 * 根据时钟区域判断点击发生在哪个显示器
 * @param clockRect 时钟区域矩形（屏幕坐标）
 * @param monitors 可用显示器列表
 * @returns 命中的显示器，如果未找到则返回 null
 */
export function findMonitorByClockRect(
  clockRect: PopupRect,
  monitors: Monitor[]
): Monitor | null {
  // 时钟中心点坐标
  const clockCenterX = (clockRect.left + clockRect.right) / 2
  const clockCenterY = (clockRect.top + clockRect.bottom) / 2

  // 查找包含时钟中心点的显示器
  for (const monitor of monitors) {
    const monitorLeft = monitor.position.x
    const monitorTop = monitor.position.y
    const monitorRight = monitor.position.x + monitor.size.width
    const monitorBottom = monitor.position.y + monitor.size.height

    if (
      clockCenterX >= monitorLeft &&
      clockCenterX <= monitorRight &&
      clockCenterY >= monitorTop &&
      clockCenterY <= monitorBottom
    ) {
      return monitor
    }
  }

  // 未找到匹配的显示器，返回 null（调用方会回退到主显示器）
  console.warn('[useCalendarPopup] 未找到匹配的显示器，将回退到主显示器')
  return null
}

/**
 * 获取主显示器
 * @param monitors 可用显示器列表
 * @returns 主显示器，如果未找到则返回第一个显示器
 */
export function getPrimaryMonitor(monitors: Monitor[]): Monitor | null {
  // Tauri API 不直接提供主显示器标识，通常主显示器在 (0, 0) 位置
  // 先尝试找位置在 (0, 0) 的显示器
  const primaryLike = monitors.find(
    (m) => m.position.x === 0 && m.position.y === 0
  )
  if (primaryLike) {
    return primaryLike
  }
  // 否则返回第一个显示器
  return monitors.length > 0 ? monitors[0] : null
}

/**
 * 手动定位窗口到指定坐标
 * @param popupWindow 弹出窗口实例
 * @param x 目标 X 坐标（物理像素）
 * @param y 目标 Y 坐标（物理像素）
 */
async function positionWindowManually(
  popupWindow: WebviewWindow,
  x: number,
  y: number
): Promise<void> {
  try {
    await popupWindow.setPosition(new PhysicalPosition(x, y))
    console.log(`[useCalendarPopup] 手动定位窗口到 (${x}, ${y})`)
  } catch (error) {
    console.error('[useCalendarPopup] 手动定位窗口失败:', error)
    throw error
  }
}

/**
 * 定位弹出窗口
 * 统一使用手动定位，确保操作正确的窗口实例
 * @param popupWindow 弹出窗口实例
 * @param clockRect 时钟区域矩形
 */
async function positionPopupWindow(
  popupWindow: WebviewWindow,
  clockRect?: PopupRect
): Promise<void> {
  // 获取所有可用显示器
  const monitors = await availableMonitors()
  console.log(`[useCalendarPopup] 检测到 ${monitors.length} 个显示器`)

  if (monitors.length === 0) {
    console.warn('[useCalendarPopup] 未检测到显示器，无法定位')
    return
  }

  if (clockRect) {
    // 有精确时钟区域坐标时，基于坐标定位
    let targetMonitor = findMonitorByClockRect(clockRect, monitors)

    if (!targetMonitor) {
      targetMonitor = getPrimaryMonitor(monitors)
      console.log('[useCalendarPopup] 目标显示器不可用，回退到主显示器')
    }

    if (targetMonitor) {
      const size = typeof popupWindow.innerSize === 'function'
        ? await popupWindow.innerSize().catch(() => null)
        : null
      const scale = targetMonitor.scaleFactor && targetMonitor.scaleFactor > 0 ? targetMonitor.scaleFactor : 1
      // 用当前真实内尺寸除以缩放比得到逻辑宽高，再精确换算回物理像素
      const logicalW = size ? Math.round(size.width / scale) : POPUP_WIDTH
      const logicalH = size ? Math.round(size.height / scale) : POPUP_HEIGHT
      const position = calculatePopupPosition(clockRect, targetMonitor, { logicalWidth: logicalW, logicalHeight: logicalH })
      await positionWindowManually(popupWindow, position.x, position.y)
    } else {
      console.warn('[useCalendarPopup] 无法确定目标显示器')
    }
  } else {
    // 没有时钟区域坐标时，定位到主显示器右下角（使用显示器缩放比换算物理尺寸与任务栏高度）
    const primaryMonitor = getPrimaryMonitor(monitors)
    if (primaryMonitor) {
      const scale = primaryMonitor.scaleFactor && primaryMonitor.scaleFactor > 0 ? primaryMonitor.scaleFactor : 1
      const physW = Math.round(POPUP_WIDTH * scale)
      const physH = Math.round(POPUP_HEIGHT * scale)
      const margin = Math.round(POPUP_MARGIN * scale)
      const x = primaryMonitor.position.x + primaryMonitor.size.width - physW - margin
      const estimatedTaskbarHeight = Math.round(48 * scale)
      const y = primaryMonitor.position.y + primaryMonitor.size.height - estimatedTaskbarHeight - physH
      await positionWindowManually(popupWindow, x, y)
    }
  }
}

/**
 * 显示日历弹出窗口
 * @param _monitorType 显示器类型（保留参数用于日志，暂未使用）
 * @param clockRect 时钟区域矩形，用于定位弹出窗口
 */
export async function showCalendarPopup(
  _monitorType?: 'Primary' | 'Secondary',
  clockRect?: PopupRect
): Promise<void> {
  // 竞态保护：如果正在过渡中，直接返回
  if (isTransitioning) {
    console.log('[useCalendarPopup] 正在过渡中，忽略显示请求')
    return
  }

  // 立即标记过渡状态，防止竞态
  isTransitioning = true

  try {
    // 实时查询：如果已经显示，直接返回
    if (await isPopupWindowVisible()) {
      console.log('[useCalendarPopup] 弹出窗口已显示，忽略重复请求')
      isTransitioning = false
      return
    }

    const popupWindow = await WebviewWindow.getByLabel(CALENDAR_POPUP_LABEL)

    if (!popupWindow) {
      console.warn('[useCalendarPopup] 弹出窗口不存在，请检查窗口配置')
      return
    }

    // 定位弹出窗口（使用 positioner 插件或手动定位）
    await positionPopupWindow(popupWindow, clockRect)

    // 显示窗口
    await popupWindow.show()
    // 在 setFocus() 之前写入窗口物理矩形，防止 Windows 鼠标钩子把窗口底部误判为时钟区域
    await syncPopupWindowRectFromWindow(popupWindow)
    await popupWindow.setFocus()

    // 通知提醒窗口精简面板已显示
    await safeTauriEmit('calendar-popup-visibility-changed', { visible: true })
    await emitPopupVisibilityChanged(true)

    console.log('[useCalendarPopup] 弹出窗口已显示')
  } catch (error) {
    console.error('[useCalendarPopup] 显示弹出窗口失败:', error)
  } finally {
    // 延迟重置过渡状态，确保动画完成
    setTimeout(() => {
      isTransitioning = false
    }, ANIMATION_DURATION)
  }
}

/**
 * 隐藏日历弹出窗口
 * @param options.force 跳过过渡状态拦截（用于 Esc、右键跳转主界面、失焦自动隐藏等视图内主动隐藏）
 */
export async function hideCalendarPopup(options?: { force?: boolean }): Promise<void> {
  // 竞态保护：如果正在过渡中，直接返回
  if (isTransitioning && !options?.force) {
    console.log('[useCalendarPopup] 正在过渡中，忽略隐藏请求')
    return
  }

  // 立即标记过渡状态，防止竞态
  isTransitioning = true

  try {
    // 实时查询：如果已经隐藏，直接返回
    if (!(await isPopupWindowVisible())) {
      console.log('[useCalendarPopup] 弹出窗口已隐藏，忽略重复请求')
      // 仍清理区域矩形与托盘菜单勾选状态，避免历史残留
      await updatePopupWindowRect(null)
      await emitPopupVisibilityChanged(false)
      isTransitioning = false
      return
    }

    const popupWindow = await WebviewWindow.getByLabel(CALENDAR_POPUP_LABEL)

    if (!popupWindow) {
      console.warn('[useCalendarPopup] 弹出窗口不存在')
      return
    }

    await popupWindow.hide()
    await updatePopupWindowRect(null)

    // 通知提醒窗口精简面板已隐藏
    await safeTauriEmit('calendar-popup-visibility-changed', { visible: false })
    // 同步托盘右键菜单「日历面板」checked 状态
    await emitPopupVisibilityChanged(false)

    console.log('[useCalendarPopup] 弹出窗口已隐藏')
  } catch (error) {
    console.error('[useCalendarPopup] 隐藏弹出窗口失败:', error)
  } finally {
    // 延迟重置过渡状态，确保动画完成
    setTimeout(() => {
      isTransitioning = false
    }, ANIMATION_DURATION)
  }
}

/**
 * 切换日历弹出窗口显隐（带防抖和竞态保护）
 * @param monitorType 显示器类型 ('Primary' | 'Secondary')
 * @param clockRect 时钟区域矩形，用于定位弹出窗口
 */
export async function toggleCalendarPopup(
  monitorType?: 'Primary' | 'Secondary',
  clockRect?: PopupRect
): Promise<void> {
  // 竞态保护：如果正在过渡中，直接返回
  if (isTransitioning) {
    console.log('[useCalendarPopup] 正在过渡中，忽略切换请求')
    return
  }

  // 保存最新参数
  pendingParams = { monitorType, clockRect }

  // 清除之前的定时器
  if (debounceTimer) {
    clearTimeout(debounceTimer)
  }

  // 设置新的防抖定时器
  debounceTimer = setTimeout(async () => {
    debounceTimer = null

    // 再次检查竞态状态
    if (isTransitioning) {
      console.log('[useCalendarPopup] 防抖后仍在过渡中，放弃切换')
      return
    }

    // 实时查询窗口可见性来决定切换方向
    const wasVisible = await isPopupWindowVisible()
    if (wasVisible) {
      await hideCalendarPopup()
      // 隐藏后状态为 false
      await emitPopupVisibilityChanged(false)
    } else {
      await showCalendarPopup(pendingParams.monitorType, pendingParams.clockRect)
      // 显示后状态为 true
      await emitPopupVisibilityChanged(true)
    }
  }, DEBOUNCE_DELAY)
}

/**
 * 安全发送 Tauri 事件（非 Tauri 环境或 emit 失败时仅告警，不影响窗口主流程）
 */
async function safeTauriEmit(event: string, payload?: unknown): Promise<void> {
  try {
    await emit(event, payload)
  } catch (error) {
    console.warn(`[useCalendarPopup] 发送事件 ${event} 失败（非 Tauri 环境可忽略）:`, error)
  }
}

/**
 * 发送弹出窗口可见性变化事件
 * 通知 Rust 端更新菜单项的 checked 状态
 */
async function emitPopupVisibilityChanged(visible: boolean): Promise<void> {
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('popup-visibility-changed', { visible })
  } catch (error) {
    console.warn('[useCalendarPopup] 发送可见性变化事件失败:', error)
  }
}

/**
 * 获取弹出窗口当前可见状态
 * 异步版本：实时查询 Tauri 窗口
 */
export async function isPopupVisible(): Promise<boolean> {
  return isPopupWindowVisible()
}

/**
 * 获取当前是否正在过渡（用于测试）
 */
export function isPopupTransitioning(): boolean {
  return isTransitioning
}

/**
 * 获取当前是否有待处理的防抖定时器（用于测试）
 */
export function hasPendingDebounce(): boolean {
  return debounceTimer !== null
}

/**
 * 重置弹出窗口状态（用于异常恢复）
 */
export function resetPopupState(): void {
  isTransitioning = false
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

/**
 * 根据窗口位置查找窗口所在的显示器
 * @param windowPosition 窗口当前位置
 * @param monitors 可用显示器列表
 * @returns 窗口所在的显示器，如果未找到则返回主显示器
 */
export function findWindowMonitor(
  windowPosition: { x: number; y: number },
  monitors: Monitor[]
): Monitor | null {
  // 查找包含窗口位置的显示器
  for (const monitor of monitors) {
    const monitorLeft = monitor.position.x
    const monitorTop = monitor.position.y
    const monitorRight = monitor.position.x + monitor.size.width
    const monitorBottom = monitor.position.y + monitor.size.height

    // 检查窗口中心点是否在显示器范围内
    if (
      windowPosition.x >= monitorLeft &&
      windowPosition.x <= monitorRight &&
      windowPosition.y >= monitorTop &&
      windowPosition.y <= monitorBottom
    ) {
      return monitor
    }
  }

  // 未找到匹配的显示器，返回主显示器
  return getPrimaryMonitor(monitors)
}

/**
 * 检查窗口边界并计算调整后的位置
 * 确保窗口在调整大小后仍然完全可见
 * @param windowPosition 窗口当前位置
 * @param windowSize 窗口当前大小
 * @param monitor 目标显示器
 * @returns 边界检查结果，包含是否需要调整和调整后的位置
 */
export function checkWindowBounds(
  windowPosition: { x: number; y: number },
  windowSize: { width: number; height: number },
  monitor: Monitor
): BoundsCheckResult {
  let { x, y } = windowPosition
  let needsAdjustment = false

  // 计算显示器边界
  const monitorLeft = monitor.position.x
  const monitorTop = monitor.position.y
  const monitorRight = monitor.position.x + monitor.size.width
  const monitorBottom = monitor.position.y + monitor.size.height

  // 左边界检查
  if (x < monitorLeft + POPUP_MARGIN) {
    x = monitorLeft + POPUP_MARGIN
    needsAdjustment = true
  }

  // 右边界检查
  if (x + windowSize.width > monitorRight - POPUP_MARGIN) {
    x = monitorRight - windowSize.width - POPUP_MARGIN
    needsAdjustment = true
  }

  // 上边界检查
  if (y < monitorTop + POPUP_MARGIN) {
    y = monitorTop + POPUP_MARGIN
    needsAdjustment = true
  }

  // 下边界检查
  if (y + windowSize.height > monitorBottom - POPUP_MARGIN) {
    y = monitorBottom - windowSize.height - POPUP_MARGIN
    needsAdjustment = true
  }

  return { needsAdjustment, x, y }
}

/**
 * 设置弹出窗口大小
 * 默认设置窗口大小后重新定位到右下角；视图内部聚焦/日常应用尺寸时传 { reposition: false, onlyIfChanged: true } 避免窗口瞬移
 * @param size 窗口尺寸类型（'small' | 'medium' | 'large'）
 * @param options.onlyIfChanged 当前尺寸与目标尺寸一致时跳过调整
 * @param options.reposition 是否重定位到右下角（默认 true，保持原有兼容行为）
 */
export async function setPopupWindowSize(
  size: PopupWindowSize,
  options?: { onlyIfChanged?: boolean; reposition?: boolean }
): Promise<void> {
  const reposition = options?.reposition ?? true
  try {
    const popupWindow = await WebviewWindow.getByLabel(CALENDAR_POPUP_LABEL)

    if (!popupWindow) {
      console.warn('[useCalendarPopup] 弹出窗口不存在，无法设置大小')
      return
    }

    // 从类型定义文件中获取尺寸配置
    const dimensions = POPUP_WINDOW_SIZES[size]

    if (!dimensions) {
      console.error(`[useCalendarPopup] 不支持的窗口尺寸: ${size}`)
      return
    }

    // 同步逻辑宽高到 Rust 小面板控制器（保证下次点时钟定位使用当前尺寸档位）
    void syncPopupLogicalSizeToBackend(dimensions.width, dimensions.height)

    // 仅在尺寸确实变化时才调整（视图获得焦点等高频场景）
    // 注意：innerSize() 返回物理像素，目标 dimensions 是逻辑像素，需用窗口所在显示器缩放比换算后比较
    if (options?.onlyIfChanged && typeof popupWindow.innerSize === 'function') {
      const currentInner = await popupWindow.innerSize()
      let scale = 1
      try {
        if (typeof popupWindow.scaleFactor === 'function') {
          scale = (await popupWindow.scaleFactor()) || 1
        }
      } catch {
        scale = 1
      }
      const expectedPhysW = Math.round(dimensions.width * scale)
      const expectedPhysH = Math.round(dimensions.height * scale)
      if (Math.abs(currentInner.width - expectedPhysW) <= 1 && Math.abs(currentInner.height - expectedPhysH) <= 1) {
        return
      }
    }

    // 获取窗口当前位置
    const currentPosition = await popupWindow.innerPosition()

    // 获取所有可用显示器
    const monitors = await availableMonitors()

    if (monitors.length === 0) {
      console.warn('[useCalendarPopup] 未检测到显示器，仅设置窗口大小')
      await popupWindow.setSize(new LogicalSize(dimensions.width, dimensions.height))
      return
    }

    // 查找窗口所在的显示器
    const targetMonitor = findWindowMonitor(
      { x: currentPosition.x, y: currentPosition.y },
      monitors
    )

    if (!targetMonitor) {
      console.warn('[useCalendarPopup] 无法确定目标显示器，仅设置窗口大小')
      await popupWindow.setSize(new LogicalSize(dimensions.width, dimensions.height))
      return
    }

    if (!reposition) {
      // 仅调整尺寸，不强制重定位到右下角；仅当新尺寸导致窗口越界时做最小平移回屏幕内
      await popupWindow.setSize(new LogicalSize(dimensions.width, dimensions.height))
      const scale = targetMonitor.scaleFactor && targetMonitor.scaleFactor > 0 ? targetMonitor.scaleFactor : 1
      const bounds = checkWindowBounds(
        { x: currentPosition.x, y: currentPosition.y },
        { width: Math.round(dimensions.width * scale), height: Math.round(dimensions.height * scale) },
        { ...targetMonitor, position: targetMonitor.position, size: targetMonitor.size }
      )
      if (bounds.needsAdjustment) {
        await popupWindow.setPosition(new PhysicalPosition(bounds.x, bounds.y))
      }
      await syncPopupWindowRectFromWindow(popupWindow)
      console.log(`[useCalendarPopup] 窗口尺寸已更新（保持原位置）: ${dimensions.width}x${dimensions.height}`)
      return
    }

    // 重新定位窗口到右下角（全程按显示器缩放比使用物理像素）
    const scale = targetMonitor.scaleFactor && targetMonitor.scaleFactor > 0 ? targetMonitor.scaleFactor : 1
    const physW = Math.round(dimensions.width * scale)
    const physH = Math.round(dimensions.height * scale)
    const margin = Math.round(POPUP_MARGIN * scale)
    const monitorRight = targetMonitor.position.x + targetMonitor.size.width
    const monitorBottom = targetMonitor.position.y + targetMonitor.size.height

    const estimatedTaskbarHeight = Math.round(48 * scale)

    const newX = monitorRight - physW - margin
    const newY = monitorBottom - estimatedTaskbarHeight - physH

    // 设置窗口大小
    await popupWindow.setSize(new LogicalSize(dimensions.width, dimensions.height))

    // 设置窗口位置
    await popupWindow.setPosition(new PhysicalPosition(newX, newY))
    console.log(`[useCalendarPopup] 窗口已调整到右下角位置: (${newX}, ${newY}), 大小: ${dimensions.width}x${dimensions.height}`)
    await syncPopupWindowRectFromWindow(popupWindow)
  } catch (error) {
    console.error('[useCalendarPopup] 设置窗口大小失败:', error)
    throw error
  }
}
