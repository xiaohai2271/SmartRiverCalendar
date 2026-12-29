import { describe, it, expect, vi, beforeEach } from 'vitest'

// 模拟 Tauri 环境：safeInvoke 内部会检查 isTauri()
beforeEach(() => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: {},
    writable: true,
    configurable: true,
  })
})

const mockInvoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke: mockInvoke }))

describe('clockHook API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockReset()
  })

  it('enableClockHook 返回检测方式名称', async () => {
    mockInvoke.mockResolvedValue('窗口句柄查找')
    const { enableClockHook } = await import('../utils/tauri')
    expect(await enableClockHook()).toBe('窗口句柄查找')
  })

  it('disableClockHook 调用正确命令', async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { disableClockHook } = await import('../utils/tauri')
    await disableClockHook()
    // safeInvoke 会传递 undefined 作为第二个参数
    expect(mockInvoke).toHaveBeenCalledWith('disable_clock_hook', undefined)
  })

  it('setClockHookBlockPopup 传递 block 参数', async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { setClockHookBlockPopup } = await import('../utils/tauri')
    await setClockHookBlockPopup(true)
    expect(mockInvoke).toHaveBeenCalledWith('set_clock_hook_block_popup', { block: true })
  })

  it('getClockHookStatus 返回状态字符串', async () => {
    mockInvoke.mockResolvedValue('窗口句柄查找')
    const { getClockHookStatus } = await import('../utils/tauri')
    expect(await getClockHookStatus()).toBe('窗口句柄查找')
  })

  it('isClockHookAvailable 返回可用状态', async () => {
    mockInvoke.mockResolvedValue(true)
    const { isClockHookAvailable } = await import('../utils/tauri')
    expect(await isClockHookAvailable()).toBe(true)
  })

  it('非 Tauri 环境下返回默认值', async () => {
    // 完全删除 Tauri 环境标记属性（而不是设置为 undefined）
    delete (window as any).__TAURI_INTERNALS__
    
    // 重置模块缓存以确保重新导入
    vi.resetModules()
    
    const { enableClockHook } = await import('../utils/tauri')
    expect(await enableClockHook()).toBe('')
    // invoke 不应被调用
    expect(mockInvoke).not.toHaveBeenCalled()
  })

  it('setClockHookEnabled(true) 调用 set_clock_hook_enabled 并返回结构化状态', async () => {
    mockInvoke.mockResolvedValue({ enabled: true, available: true, method: 'UI 自动化定位', clockCount: 1 })
    const { setClockHookEnabled } = await import('../utils/tauri')
    const status = await setClockHookEnabled(true)
    expect(mockInvoke).toHaveBeenCalledWith('set_clock_hook_enabled', { enabled: true })
    expect(status.enabled).toBe(true)
    expect(status.method).toBe('UI 自动化定位')
    expect(status.clockCount).toBe(1)
  })

  it('setClockHookEnabled(false) 立即传递关闭指令', async () => {
    mockInvoke.mockResolvedValue({ enabled: false, available: false, method: '', clockCount: 0 })
    const { setClockHookEnabled } = await import('../utils/tauri')
    const status = await setClockHookEnabled(false)
    expect(mockInvoke).toHaveBeenCalledWith('set_clock_hook_enabled', { enabled: false })
    expect(status.enabled).toBe(false)
  })

  it('setClockHookEnabled 在命令失败时抛出真实错误（供设置页回滚开关）', async () => {
    mockInvoke.mockRejectedValue(new Error('SetWindowsHookExW 失败'))
    const { setClockHookEnabled } = await import('../utils/tauri')
    await expect(setClockHookEnabled(true)).rejects.toThrow('SetWindowsHookExW 失败')
  })

  it('getClockHookStatusInfo 返回后端实时定位状态', async () => {
    mockInvoke.mockResolvedValue({ enabled: true, available: false, method: '', clockCount: 0 })
    const { getClockHookStatusInfo } = await import('../utils/tauri')
    const status = await getClockHookStatusInfo()
    expect(mockInvoke).toHaveBeenCalledWith('get_clock_hook_status_info')
    expect(status.enabled).toBe(true)
    expect(status.available).toBe(false)
  })

  it('syncPopupLogicalSize 同步逻辑宽高参数', async () => {
    mockInvoke.mockResolvedValue(undefined)
    const { syncPopupLogicalSize } = await import('../utils/tauri')
    await syncPopupLogicalSize(280, 400)
    expect(mockInvoke).toHaveBeenCalledWith('sync_popup_logical_size', { width: 280, height: 400 })
  })
})
