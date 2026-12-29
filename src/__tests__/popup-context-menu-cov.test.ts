import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import PopupContextMenu from '@/components/popup/PopupContextMenu.vue'

function setWindowSize(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, writable: true, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, writable: true, configurable: true })
}

describe('PopupContextMenu 覆盖率测试', () => {
  let wrapper: VueWrapper<any> | undefined

  function createWrapper(props: Partial<InstanceType<typeof PopupContextMenu>['$props']> = {}) {
    wrapper = mount(PopupContextMenu, {
      props: {
        visible: false,
        position: { x: 100, y: 120 },
        date: '2026-12-29',
        hasEvents: true,
        hasTodos: true,
        ...props,
      },
      global: {
        stubs: {
          Teleport: { template: '<div class="teleport-stub"><slot /></div>' },
        },
      },
    })
    return wrapper
  }

  beforeEach(() => {
    setWindowSize(1280, 800)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.restoreAllMocks()
  })

  it('visible 为 false 时不渲染菜单，切换为 true 后渲染并自动聚焦', async () => {
    const w = createWrapper({ visible: false })
    expect(w.find('.popup-context-menu').exists()).toBe(false)

    await w.setProps({ visible: true })
    await nextTick()
    await nextTick()

    const menu = w.find('.popup-context-menu')
    expect(menu.exists()).toBe(true)
    expect(menu.findAll('.menu-item')).toHaveLength(5)
    expect(menu.findAll('.menu-divider')).toHaveLength(2)
    expect(menu.text()).toContain('创建日程')
    expect(menu.text()).toContain('查看当日日程')
    expect(menu.text()).toContain('创建待办')
    expect(menu.text()).toContain('查看待办')
    expect(menu.text()).toContain('在主界面打开')
    // 初始 focusedIndex=0，第一项应有 focused 类
    expect(menu.findAll('.menu-item')[0].classes()).toContain('focused')
  })

  it('hasEvents / hasTodos 为 false 时显示提示样式与文案', () => {
    const w = createWrapper({ visible: true, hasEvents: false, hasTodos: false })
    const items = w.findAll('.menu-item')
    expect(items[1].classes()).toContain('hint')
    expect(items[3].classes()).toContain('hint')
    expect(w.findAll('.menu-hint')).toHaveLength(2)
    expect(w.findAll('.menu-hint')[0].text()).toBe('暂无日程')
    expect(w.findAll('.menu-hint')[1].text()).toBe('暂无待办')

    // 切换为 true 后提示消失
    return w.setProps({ hasEvents: true, hasTodos: true }).then(async () => {
      await nextTick()
      expect(w.findAll('.menu-item')[1].classes()).not.toContain('hint')
      expect(w.findAll('.menu-hint')).toHaveLength(0)
    })
  })

  it.each([
    [0, 'createEvent'],
    [1, 'viewEvents'],
    [2, 'createTodo'],
    [3, 'viewTodos'],
    [4, 'openMain'],
  ])('点击第 %i 个菜单项触发对应 action 并关闭菜单', async (index, action) => {
    const w = createWrapper({ visible: true })
    await w.findAll('.menu-item')[index].trigger('click')

    expect(w.emitted('action')).toEqual([[{ action, date: '2026-12-29' }]])
    expect(w.emitted('update:visible')).toEqual([[false]])
  })

  it('无日程/待办时点击提示项也会发出对应 action', async () => {
    const w = createWrapper({ visible: true, hasEvents: false, hasTodos: false })
    await w.findAll('.menu-item')[1].trigger('click')
    expect(w.emitted('action')?.[0]).toEqual([{ action: 'viewEvents', date: '2026-12-29' }])
  })

  it('键盘 ArrowDown / ArrowUp 在可用项间循环导航并跳过禁用项', async () => {
    const w = createWrapper({ visible: true, hasEvents: false, hasTodos: false })
    await w.setProps({ visible: false })
    await w.setProps({ visible: true })
    await nextTick()
    await nextTick()

    const menu = w.find('.popup-context-menu')
    const getFocused = () =>
      w.findAll('.menu-item').findIndex(el => el.classes().includes('focused'))

    // 可用索引为 [0, 2, 4]，初始为 0
    expect(getFocused()).toBe(0)
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(getFocused()).toBe(2)
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(getFocused()).toBe(4)
    // 末尾继续向下回绕到 0
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(getFocused()).toBe(0)
    // 向上回绕到末尾 4
    await menu.trigger('keydown', { key: 'ArrowUp' })
    expect(getFocused()).toBe(4)
    await menu.trigger('keydown', { key: 'ArrowUp' })
    expect(getFocused()).toBe(2)
  })

  it('键盘 Enter 与 Space 执行当前聚焦项，Escape 关闭菜单，其他按键不触发', async () => {
    const w = createWrapper({ visible: true, hasEvents: true, hasTodos: true })
    const menu = w.find('.popup-context-menu')

    await menu.trigger('keydown', { key: 'ArrowDown' })
    await menu.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('action')?.[0]).toEqual([{ action: 'viewEvents', date: '2026-12-29' }])
    expect(w.emitted('update:visible')).toEqual([[false]])

    // 先关闭再重新打开（模拟父组件响应 update:visible），focusedIndex 重置为 0，Space 执行 createEvent
    await w.setProps({ visible: false })
    await w.setProps({ visible: true })
    await nextTick()
    await menu.trigger('keydown', { key: ' ' })
    expect(w.emitted('action')?.[1]).toEqual([{ action: 'createEvent', date: '2026-12-29' }])

    // 未识别按键不触发任何 action / close
    await menu.trigger('keydown', { key: 'Tab' })
    expect(w.emitted('action')).toHaveLength(2)

    await menu.trigger('keydown', { key: 'Escape' })
    expect(w.emitted('update:visible')).toEqual([[false], [false], [false]])
  })

  it('聚焦项变为不可用（属性动态变化）时 Enter 不执行，方向键恢复导航', async () => {
    const w = createWrapper({ visible: true, hasEvents: true, hasTodos: true })
    const menu = w.find('.popup-context-menu')

    // 移到索引 1 (viewEvents)
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(w.findAll('.menu-item')[1].classes()).toContain('focused')

    // 将 viewEvents 禁用，focusedIndex 仍为 1，不在 enabledItems 中
    await w.setProps({ hasEvents: false })
    await menu.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('action')).toBeUndefined()

    // currentIndex = indexOf(1) = -1，按 ArrowDown 后 newIndex=0 -> 跳到第一个可用项 0
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(w.findAll('.menu-item')[0].classes()).toContain('focused')

    // 再测试向上方向：先移到 2，再禁用后向上，currentIndex=-1 + (-1) = -2 < 0 -> 回绕到最后一个可用项
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(w.findAll('.menu-item')[2].classes()).toContain('focused')
    await w.setProps({ hasTodos: false })
    // 当前 focusedIndex=2 仍可用，改为聚焦索引 3 (viewTodos) 后禁用它
    await w.setProps({ hasTodos: true })
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(w.findAll('.menu-item')[3].classes()).toContain('focused')
    await w.setProps({ hasTodos: false })
    await menu.trigger('keydown', { key: 'ArrowUp' })
    expect(w.findAll('.menu-item')[4].classes()).toContain('focused')
  })

  it('点击菜单外部关闭菜单，点击菜单内部不触发外部关闭，隐藏时移除监听', async () => {
    const outsideBtn = document.createElement('button')
    document.body.appendChild(outsideBtn)
    try {
      const w = createWrapper({ visible: false })
      await w.setProps({ visible: true })
      await nextTick()
      await nextTick()

      // 点击菜单内部：contains(e.target) 为 true，不关闭
      w.find('.popup-context-menu').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(w.emitted('update:visible')).toBeUndefined()

      // 点击外部：关闭
      outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(w.emitted('update:visible')).toEqual([[false]])

      // visible 变为 false 后移除监听
      await w.setProps({ visible: false })
      outsideBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(w.emitted('update:visible')).toEqual([[false]])

      // 再次打开后卸载，onUnmounted 清理监听
      await w.setProps({ visible: true })
      await nextTick()
      const removeSpy = vi.spyOn(document, 'removeEventListener')
      w.unmount()
      wrapper = undefined
      expect(removeSpy).toHaveBeenCalledWith('click', expect.any(Function), true)
    } finally {
      outsideBtn.remove()
    }
  })

  it('位置超出右下边界时自动收缩，超出左上或屏幕过小时限制在最小 padding', async () => {
    setWindowSize(800, 600)
    const w = createWrapper({ visible: true, position: { x: 750, y: 550 } })
    expect(w.find('.popup-context-menu').attributes('style')).toContain('left: 592px')
    expect(w.find('.popup-context-menu').attributes('style')).toContain('top: 312px')

    // 屏幕比菜单还小，右下计算结果为负，最终被 Math.max(padding, x/y) 兜底为 8px
    setWindowSize(150, 100)
    await w.setProps({ position: { x: 140, y: 90 } })
    await nextTick()
    expect(w.find('.popup-context-menu').attributes('style')).toContain('left: 8px')
    expect(w.find('.popup-context-menu').attributes('style')).toContain('top: 8px')

    // 负坐标同样被限制为 8px
    setWindowSize(1280, 800)
    await w.setProps({ position: { x: -50, y: -30 } })
    await nextTick()
    expect(w.find('.popup-context-menu').attributes('style')).toContain('left: 8px')
    expect(w.find('.popup-context-menu').attributes('style')).toContain('top: 8px')
  })
})
