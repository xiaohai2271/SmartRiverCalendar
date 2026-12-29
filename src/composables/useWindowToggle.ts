// 窗口切换事件监听 composable
// 时钟区域点击由 Rust popup_controller 直接驱动 calendar-popup 显隐（零 300ms 防抖、零双跳竞态）
// 前端仅处理：托盘图标点击切主窗口、托盘菜单「日历面板」、窗口隐藏同步菜单勾选

import { listen, emit } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

/// 窗口切换请求来源
interface WindowToggleRequest {
  source: 'ClockArea' | 'TrayIcon'
  monitorType?: 'Primary' | 'Secondary'
  clockRect?: { left: number; top: number; right: number; bottom: number }
}

/// 精简日历切换请求来源
interface PopupToggleRequest {
  source: 'TrayMenu'
}

/// 初始化窗口切换事件监听
export async function initWindowToggleListener() {
  await listen<WindowToggleRequest>('window-toggle-request', async (event) => {
    const { source } = event.payload

    if (source === 'ClockArea') {
      // 新版：时钟区域显隐由 Rust 端 popup_controller 同步完成，前端不再二次 toggle（避免关掉又打开）
      return
    }
    await toggleMainWindow()
  })

  // 托盘右键菜单「日历面板」：直接走 Rust 无延迟状态机定位切换
  await listen<PopupToggleRequest>('popup-toggle-request', async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('toggle_calendar_popup_native')
    } catch {
      const { toggleCalendarPopup } = await import('./useCalendarPopup')
      await toggleCalendarPopup()
    }
  })

  await listen('popup-hidden', async () => {
    console.log('[useWindowToggle] 收到 popup-hidden 事件，更新菜单状态')
    await emit('popup-visibility-changed', { visible: false })
  })
}

/// 切换主窗口显隐
async function toggleMainWindow() {
  const mainWindow = getCurrentWindow()
  const isVisible = await mainWindow.isVisible()
  if (isVisible) {
    await mainWindow.hide()
  } else {
    await mainWindow.show()
    await mainWindow.setFocus()
  }
}
