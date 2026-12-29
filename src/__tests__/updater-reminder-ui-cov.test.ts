import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ReminderQueueItem } from '@/platform/types/reminder.repository'
import type { UpdateInfo } from '@/types'

// ==================== 共享可变 Mock 状态 ====================
const mockCapabilities = {
  hasAutoUpdate: true,
  hasReminderPopup: true,
  hasSystemNotification: true,
}

vi.mock('@/platform/provider', () => ({
  useCapabilities: () => mockCapabilities,
  usePlatform: () => ({ capabilities: mockCapabilities }),
}))

// updater 依赖 mock
const mockCheck = vi.fn()
const mockRelaunch = vi.fn()
const mockGetVersion = vi.fn()
const mockTauriSendNotification = vi.fn()

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => mockCheck(...args),
}))
vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: (...args: unknown[]) => mockRelaunch(...args),
}))
vi.mock('@tauri-apps/api/app', () => ({
  getVersion: (...args: unknown[]) => mockGetVersion(...args),
}))
vi.mock('@tauri-apps/plugin-notification', () => ({
  sendNotification: (...args: unknown[]) => mockTauriSendNotification(...args),
}))

// reminder-ui 动态导入依赖 mock
const mockUseSettingsStore = vi.fn()
vi.mock('@/stores/settings', () => ({
  useSettingsStore: () => mockUseSettingsStore(),
}))

const mockGetByLabel = vi.fn()
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getByLabel: (...args: unknown[]) => mockGetByLabel(...args),
  },
}))

const mockTauriEmit = vi.fn()
vi.mock('@tauri-apps/api/event', () => ({
  emit: (...args: unknown[]) => mockTauriEmit(...args),
}))

const mockPositionReminderWindow = vi.fn()
vi.mock('@/composables/useReminderPopup', () => ({
  positionReminderWindow: (...args: unknown[]) => mockPositionReminderWindow(...args),
}))

import {
  checkAndInstallUpdate,
  checkForUpdate,
  getCurrentVersion,
  getSkippedVersion,
  setSkippedVersion,
  clearSkippedVersion,
  isVersionSkipped,
  checkForUpdateDetails,
  startUpdate,
} from '@/services/updater'

import {
  onReminderPopup,
  offReminderPopup,
  resetRapidTriggerState,
  createReminderActions,
} from '@/services/reminder-ui'

function makeReminderItem(overrides: Partial<ReminderQueueItem> = {}): ReminderQueueItem {
  return {
    id: 'r-1',
    type: 'event',
    title: '周会',
    body: '10 点会议室见',
    triggerTime: 1700000000000,
    itemId: 'evt-1',
    itemData: { id: 'evt-1', title: '周会' } as unknown as ReminderQueueItem['itemData'],
    enqueuedAt: 1699999999000,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockCapabilities.hasAutoUpdate = true
  mockCapabilities.hasReminderPopup = true
  mockCapabilities.hasSystemNotification = true
  mockUseSettingsStore.mockReturnValue({ settings: { theme: 'light' } })
  mockGetVersion.mockResolvedValue('1.2.3')
  mockTauriSendNotification.mockResolvedValue(undefined)
  mockRelaunch.mockResolvedValue(undefined)
  mockTauriEmit.mockResolvedValue(undefined)
  mockPositionReminderWindow.mockResolvedValue(undefined)
  mockCheck.mockReset()
  mockGetByLabel.mockReset()
  localStorage.clear()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
})

describe('updater.ts 完整覆盖', () => {
  it('localStorage 跳过版本的增删查与匹配判断', () => {
    expect(getSkippedVersion()).toBeNull()
    setSkippedVersion('2.1.0')
    expect(getSkippedVersion()).toBe('2.1.0')
    expect(isVersionSkipped('2.1.0')).toBe(true)
    expect(isVersionSkipped('2.2.0')).toBe(false)
    clearSkippedVersion()
    expect(getSkippedVersion()).toBeNull()
    expect(isVersionSkipped('2.1.0')).toBe(false)
  })

  describe('checkAndInstallUpdate', () => {
    it('不支持自动更新时直接返回，不调用 check', async () => {
      mockCapabilities.hasAutoUpdate = false
      await checkAndInstallUpdate()
      expect(mockCheck).not.toHaveBeenCalled()
      expect(mockGetVersion).not.toHaveBeenCalled()
    })

    it('发现新版本时发送两次通知、处理全部下载事件并重启（默认 showNotification=true）', async () => {
      const downloadAndInstall = vi.fn(async (onEvent?: (e: unknown) => void) => {
        onEvent?.({ event: 'Started', data: { contentLength: 200 } })
        onEvent?.({ event: 'Progress', data: { chunkLength: 50 } })
        onEvent?.({ event: 'Progress', data: { chunkLength: 150 } })
        onEvent?.({ event: 'Finished', data: {} })
      })
      mockCheck.mockResolvedValueOnce({ version: '2.0.0', downloadAndInstall })

      await checkAndInstallUpdate()

      expect(mockCheck).toHaveBeenCalledWith({ timeout: 10000 })
      expect(mockTauriSendNotification).toHaveBeenNthCalledWith(1, {
        title: '小河日历 - 发现新版本',
        body: '新版本 2.0.0 可用，正在为您下载更新...',
      })
      expect(downloadAndInstall).toHaveBeenCalledOnce()
      expect(mockTauriSendNotification).toHaveBeenNthCalledWith(2, {
        title: '小河日历 - 更新完成',
        body: '更新已安装，应用即将重启...',
      })
      expect(mockRelaunch).toHaveBeenCalledOnce()
    })

    it('下载事件 contentLength 缺失或为 0 时走兜底分支', async () => {
      const downloadAndInstall = vi.fn(async (onEvent?: (e: unknown) => void) => {
        // contentLength undefined -> || 0
        onEvent?.({ event: 'Started', data: {} })
        // contentLength=0 -> percent 为 '未知'
        onEvent?.({ event: 'Progress', data: { chunkLength: 10 } })
        onEvent?.({ event: 'Finished', data: {} })
      })
      mockCheck.mockResolvedValueOnce({ version: '2.0.1', downloadAndInstall })

      await checkAndInstallUpdate(false)
      expect(mockTauriSendNotification).not.toHaveBeenCalled()
      expect(mockRelaunch).toHaveBeenCalledOnce()

      // Started contentLength 正常但 Progress 未开始前 contentLength=0 之外的分支：Started contentLength 为 0
      const dl2 = vi.fn(async (onEvent?: (e: unknown) => void) => {
        onEvent?.({ event: 'Started', data: { contentLength: 0 } })
        onEvent?.({ event: 'Progress', data: { chunkLength: 5 } })
      })
      mockCheck.mockResolvedValueOnce({ version: '2.0.2', downloadAndInstall: dl2 })
      await checkAndInstallUpdate(true)
      expect(mockTauriSendNotification).toHaveBeenCalledTimes(2)
    })

    it('没有可用更新时不下载也不重启', async () => {
      mockCheck.mockResolvedValueOnce(null)
      await checkAndInstallUpdate()
      expect(mockRelaunch).not.toHaveBeenCalled()
      expect(mockTauriSendNotification).not.toHaveBeenCalled()
    })

    it('检查更新抛异常时记录错误并按 showNotification 决定是否发送失败通知', async () => {
      const err = new Error('网络超时')
      mockCheck.mockRejectedValueOnce(err)
      await checkAndInstallUpdate(true)
      expect(console.error).toHaveBeenCalledWith('检查更新失败:', err)
      expect(mockTauriSendNotification).toHaveBeenCalledWith({
        title: '小河日历 - 更新失败',
        body: '检查更新时发生错误，请稍后重试',
      })
      expect(mockRelaunch).not.toHaveBeenCalled()

      mockCheck.mockRejectedValueOnce(err)
      await checkAndInstallUpdate(false)
      expect(mockTauriSendNotification).toHaveBeenCalledTimes(1)
    })
  })

  describe('checkForUpdate / getCurrentVersion', () => {
    it('checkForUpdate 覆盖不支持、有更新、无更新、异常四种情况', async () => {
      mockCapabilities.hasAutoUpdate = false
      expect(await checkForUpdate()).toBe(false)
      expect(mockCheck).not.toHaveBeenCalled()

      mockCapabilities.hasAutoUpdate = true
      mockCheck.mockResolvedValueOnce({ version: '3.0.0' })
      expect(await checkForUpdate()).toBe(true)

      mockCheck.mockResolvedValueOnce(null)
      expect(await checkForUpdate()).toBe(false)

      mockCheck.mockRejectedValueOnce(new Error('失败'))
      expect(await checkForUpdate()).toBe(false)
    })

    it('getCurrentVersion 覆盖不支持、成功与异常回退 0.0.0', async () => {
      mockCapabilities.hasAutoUpdate = false
      expect(await getCurrentVersion()).toBe('0.0.0')
      expect(mockGetVersion).not.toHaveBeenCalled()

      mockCapabilities.hasAutoUpdate = true
      mockGetVersion.mockResolvedValueOnce('9.8.7')
      expect(await getCurrentVersion()).toBe('9.8.7')

      mockGetVersion.mockRejectedValueOnce(new Error('读取失败'))
      expect(await getCurrentVersion()).toBe('0.0.0')
    })
  })

  describe('checkForUpdateDetails / startUpdate', () => {
    it('checkForUpdateDetails 覆盖无能力、无更新、跳过版本、正常返回与异常', async () => {
      mockCapabilities.hasAutoUpdate = false
      expect(await checkForUpdateDetails()).toBeNull()

      mockCapabilities.hasAutoUpdate = true
      mockCheck.mockResolvedValueOnce(null)
      expect(await checkForUpdateDetails()).toBeNull()

      setSkippedVersion('2.0.0')
      mockCheck.mockResolvedValueOnce({ version: '2.0.0' })
      expect(await checkForUpdateDetails()).toBeNull()

      mockCheck.mockResolvedValueOnce({ version: '2.1.0', body: '新特性', date: '2026-12-01' })
      expect(await checkForUpdateDetails()).toEqual({
        version: '2.1.0',
        body: '新特性',
        date: '2026-12-01',
      })

      mockCheck.mockRejectedValueOnce(new Error('请求失败'))
      expect(await checkForUpdateDetails()).toBeNull()
    })

    it('startUpdate 成功安装且不调用 relaunch，异常分支抛出明确错误', async () => {
      const downloadAndInstall = vi.fn().mockResolvedValue(undefined)
      mockCheck.mockResolvedValueOnce({ version: '2.0.0', downloadAndInstall })
      const info: UpdateInfo = { version: '2.0.0' }
      await startUpdate(info)
      expect(downloadAndInstall).toHaveBeenCalledWith()
      expect(mockRelaunch).not.toHaveBeenCalled()

      mockCapabilities.hasAutoUpdate = false
      await expect(startUpdate(info)).rejects.toThrow('当前平台不支持自动更新')
      mockCapabilities.hasAutoUpdate = true

      mockCheck.mockResolvedValueOnce(null)
      await expect(startUpdate(info)).rejects.toThrow('无法获取更新信息')

      mockCheck.mockResolvedValueOnce({ version: '2.0.1', downloadAndInstall })
      await expect(startUpdate(info)).rejects.toThrow('无法获取更新信息')
      expect(downloadAndInstall).toHaveBeenCalledTimes(1)
    })
  })
})

describe('reminder-ui.ts 完整覆盖', () => {
  const registeredCallbacks: Array<(data: any) => void> = []

  afterEach(() => {
    for (const cb of registeredCallbacks.splice(0)) {
      offReminderPopup(cb)
    }
    resetRapidTriggerState()
    delete (window as any).Notification
  })

  describe('本地弹窗回调注册/注销与降级触发', () => {
    it('非弹窗能力下通过本地回调分发数据，off 重复注销安全，回调异常不影响后续回调', async () => {
      mockCapabilities.hasReminderPopup = false
      const cb1 = vi.fn(() => { throw new Error('回调异常') })
      const cb2 = vi.fn()
      registeredCallbacks.push(cb1, cb2)

      onReminderPopup(cb1)
      onReminderPopup(cb2)
      // 注销后再次注销同一个回调，覆盖 index === -1 分支，随后重新注册
      offReminderPopup(cb1)
      offReminderPopup(cb1)
      onReminderPopup(cb1)

      const item = makeReminderItem({ type: 'todo' })
      const actions = createReminderActions()
      await actions.showStrongReminder(item)

      expect(cb1).toHaveBeenCalledTimes(1)
      expect(cb2).toHaveBeenCalledTimes(1)
      expect(cb2).toHaveBeenCalledWith({
        id: item.id,
        type: item.type,
        title: item.title,
        body: item.body,
        triggerTime: item.triggerTime,
        itemId: item.itemId,
        itemData: item.itemData,
      })
      expect(console.error).toHaveBeenCalledWith('[reminder-ui] 提醒弹窗回调执行失败:', expect.any(Error))
      expect(mockGetByLabel).not.toHaveBeenCalled()
    })
  })

  describe('showStrongReminder', () => {
    it('深色主题下不显示提醒窗口并提前返回', async () => {
      mockUseSettingsStore.mockReturnValue({ settings: { theme: 'dark' } })
      const cb = vi.fn()
      onReminderPopup(cb)
      registeredCallbacks.push(cb)

      await createReminderActions().showStrongReminder(makeReminderItem())
      expect(cb).not.toHaveBeenCalled()
      expect(mockGetByLabel).not.toHaveBeenCalled()
    })

    it('提醒窗口存在且不可见时定位、显示、聚焦、等待 200ms 并发送事件', async () => {
      const win = {
        isVisible: vi.fn().mockResolvedValue(false),
        show: vi.fn().mockResolvedValue(undefined),
        setFocus: vi.fn().mockResolvedValue(undefined),
      }
      mockGetByLabel.mockResolvedValueOnce(win)

      await createReminderActions().showStrongReminder(makeReminderItem())

      expect(mockGetByLabel).toHaveBeenCalledWith('reminder-popup')
      expect(win.isVisible).toHaveBeenCalledOnce()
      expect(mockPositionReminderWindow).toHaveBeenCalledWith(win)
      expect(win.show).toHaveBeenCalledOnce()
      expect(win.setFocus).toHaveBeenCalledOnce()
      expect(mockTauriEmit).toHaveBeenCalledWith('show-reminder', {
        id: 'r-1',
        type: 'event',
        title: '周会',
        body: '10 点会议室见',
        triggerTime: 1700000000000,
        itemId: 'evt-1',
        itemData: { id: 'evt-1', title: '周会' },
        createdAt: 1699999999000,
      })
    })

    it('提醒窗口已可见时只定位与聚焦，不调用 show', async () => {
      const win = {
        isVisible: vi.fn().mockResolvedValue(true),
        show: vi.fn().mockResolvedValue(undefined),
        setFocus: vi.fn().mockResolvedValue(undefined),
      }
      mockGetByLabel.mockResolvedValueOnce(win)

      await createReminderActions().showStrongReminder(makeReminderItem({ id: 'r-2' }))
      expect(win.show).not.toHaveBeenCalled()
      expect(win.setFocus).toHaveBeenCalledOnce()
      expect(mockTauriEmit).toHaveBeenCalledWith('show-reminder', expect.objectContaining({ id: 'r-2' }))
    })

    it('找不到提醒窗口句柄时回退到本地弹窗回调', async () => {
      mockGetByLabel.mockResolvedValueOnce(null)
      const cb = vi.fn()
      onReminderPopup(cb)
      registeredCallbacks.push(cb)

      await createReminderActions().showStrongReminder(makeReminderItem())
      expect(cb).toHaveBeenCalledOnce()
      expect(mockTauriEmit).not.toHaveBeenCalled()
    })

    it('获取窗口或定位过程抛异常时捕获错误并回退本地弹窗', async () => {
      const failure = new Error('窗口服务异常')
      mockGetByLabel.mockRejectedValueOnce(failure)
      const cb = vi.fn()
      onReminderPopup(cb)
      registeredCallbacks.push(cb)

      await createReminderActions().showStrongReminder(makeReminderItem())
      expect(console.error).toHaveBeenCalledWith('[reminder-ui] 显示提醒窗口失败:', failure)
      expect(cb).toHaveBeenCalledOnce()

      // 定位失败也走 catch 分支
      mockGetByLabel.mockResolvedValueOnce({
        isVisible: vi.fn().mockResolvedValue(true),
        show: vi.fn(),
        setFocus: vi.fn(),
      })
      mockPositionReminderWindow.mockRejectedValueOnce(new Error('定位失败'))
      await createReminderActions().showStrongReminder(makeReminderItem())
      expect(cb).toHaveBeenCalledTimes(2)
    })
  })

  describe('showSystemNotification 与浏览器通知分支', () => {
    function stubNotification(permission: NotificationPermission, requestResult?: NotificationPermission) {
      const ctor = vi.fn(function (this: unknown, _title: string, _opts?: unknown) {})
      const requestPermission = vi.fn().mockResolvedValue(requestResult ?? permission)
      ;(ctor as any).permission = permission
      ;(ctor as any).requestPermission = requestPermission
      Object.defineProperty(window, 'Notification', { value: ctor, configurable: true, writable: true })
      return { ctor, requestPermission }
    }

    it('hasSystemNotification 为 false 时不发送任何通知', async () => {
      mockCapabilities.hasSystemNotification = false
      const { ctor } = stubNotification('granted')
      await createReminderActions().showSystemNotification('标题', '正文')
      expect(mockTauriSendNotification).not.toHaveBeenCalled()
      expect(ctor).not.toHaveBeenCalled()
    })

    it('Tauri 环境发送成功时调用原生 sendNotification，失败时降级到浏览器通知', async () => {
      const { ctor } = stubNotification('granted')
      await createReminderActions().showSystemNotification('标题', '正文')
      expect(mockTauriSendNotification).toHaveBeenCalledWith({ title: '标题', body: '正文' })
      expect(ctor).not.toHaveBeenCalled()

      const err = new Error('权限拒绝')
      mockTauriSendNotification.mockRejectedValueOnce(err)
      await createReminderActions().showSystemNotification('标题2', '正文2')
      expect(console.warn).toHaveBeenCalledWith('[reminder-ui] Tauri 通知发送失败，降级为浏览器通知:', err)
      expect(ctor).toHaveBeenCalledWith('标题2', { body: '正文2' })
    })

    it('浏览器环境覆盖 permission=granted / default(授予与拒绝) / denied 及无 Notification 对象', async () => {
      mockCapabilities.hasReminderPopup = false
      const actions = createReminderActions()

      // 1. granted 直接 new Notification
      const granted = stubNotification('granted')
      await actions.showSystemNotification('t1', 'b1')
      expect(granted.ctor).toHaveBeenCalledTimes(1)
      expect(granted.requestPermission).not.toHaveBeenCalled()

      // 2. default -> 请求权限后被授予
      const defGranted = stubNotification('default', 'granted')
      await actions.showSystemNotification('t2', 'b2')
      await vi.waitFor(() => expect(defGranted.ctor).toHaveBeenCalledTimes(1))
      expect(defGranted.ctor).toHaveBeenCalledWith('t2', { body: 'b2' })

      // 3. default -> 请求权限后仍被拒绝，不 new Notification
      const defDenied = stubNotification('default', 'denied')
      await actions.showSystemNotification('t3', 'b3')
      await Promise.resolve()
      await Promise.resolve()
      expect(defDenied.requestPermission).toHaveBeenCalledOnce()
      expect(defDenied.ctor).not.toHaveBeenCalled()

      // 4. denied 直接忽略
      const denied = stubNotification('denied')
      await actions.showSystemNotification('t4', 'b4')
      expect(denied.requestPermission).not.toHaveBeenCalled()
      expect(denied.ctor).not.toHaveBeenCalled()

      // 5. window 中不存在 Notification
      const original = Object.getOwnPropertyDescriptor(window, 'Notification')
      Reflect.deleteProperty(window, 'Notification')
      expect('Notification' in window).toBe(false)
      await expect(actions.showSystemNotification('t5', 'b5')).resolves.toBeUndefined()
      if (original) Object.defineProperty(window, 'Notification', original)
    })
  })

  describe('标题闪烁定时器', () => {
    it('每秒切换标题并在 stopTitleBlink 或 30s 超时后恢复原标题，重复启动被忽略', async () => {
      vi.useFakeTimers()
      document.title = '小河日历'
      const actions = createReminderActions()

      // 未启动时调用 stop 不报错（覆盖 if (blinkInterval) false 分支）
      actions.stopTitleBlink()
      expect(document.title).toBe('小河日历')

      actions.startTitleBlink('起床啦')
      // 重复启动被忽略，不应重置 originalTitle
      vi.advanceTimersByTime(500)
      actions.startTitleBlink('第二个提醒')

      vi.advanceTimersByTime(500)
      expect(document.title).toBe('【提醒】起床啦')
      vi.advanceTimersByTime(1000)
      expect(document.title).toBe('小河日历')
      vi.advanceTimersByTime(1000)
      expect(document.title).toBe('【提醒】起床啦')

      actions.stopTitleBlink()
      expect(document.title).toBe('小河日历')
      vi.advanceTimersByTime(5000)
      expect(document.title).toBe('小河日历')

      // 再次启动并触发 30 秒自动停止
      actions.startTitleBlink('自动停止')
      vi.advanceTimersByTime(30000)
      expect(document.title).toBe('小河日历')
      vi.advanceTimersByTime(5000)
      expect(document.title).toBe('小河日历')
      actions.stopTitleBlink()
    })
  })

  describe('updateDisplayedReminder', () => {
    it('无弹窗能力时直接返回，有能力时发送 show-reminder 事件，失败时 warn 不抛出', async () => {
      const actions = createReminderActions()
      mockCapabilities.hasReminderPopup = false
      await actions.updateDisplayedReminder(makeReminderItem())
      expect(mockTauriEmit).not.toHaveBeenCalled()

      mockCapabilities.hasReminderPopup = true
      await actions.updateDisplayedReminder(makeReminderItem())
      expect(mockTauriEmit).toHaveBeenCalledWith('show-reminder', expect.objectContaining({
        id: 'r-1',
        createdAt: 1699999999000,
      }))

      const err = new Error('emit 失败')
      mockTauriEmit.mockRejectedValueOnce(err)
      await expect(actions.updateDisplayedReminder(makeReminderItem())).resolves.toBeUndefined()
      expect(console.warn).toHaveBeenCalledWith('[reminder-ui] 发送删除更新事件失败:', err)
    })
  })
})
