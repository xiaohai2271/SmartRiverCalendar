// 精简面板 / 提醒窗口 → 主窗口导航分发逻辑
// 抽离为纯依赖注入的工厂函数，便于单元测试覆盖各 action、非法日期、找不到目标等分支

import { useRouter, type Router } from 'vue-router'
import { useCalendarStore } from '@/stores/calendar'
import { useTodoStore } from '@/stores/todo'
import { usePlatform } from '@/platform/provider'
import { usePendingNavigation, parseLocalDateStr, formatLocalDateStr, getLocalDayRange } from './usePendingNavigation'
import type { CalendarEvent, PopupNavigationPayload } from '@/types'
import type { usePendingNavigation as UsePendingNavigationType } from './usePendingNavigation'

export interface ReminderActionPayloadLike {
  action: 'dismiss' | 'snooze' | 'complete' | 'view'
  reminderId?: string
  itemId?: string
  type?: 'event' | 'todo'
  snoozeTime?: number
}

export interface PopupNavigationDeps {
  router: Pick<Router, 'push'>
  calendarStore: {
    events: CalendarEvent[]
    currentDate?: Date
    setView: (view: 'day' | 'week' | 'month' | 'year') => void
    navigateToDate: (date: Date) => void
    selectDate: (date: Date) => void
  }
  todoStore: {
    todos: Array<{ id: string }>
    initialize: () => Promise<unknown>
  }
  pendingNav: ReturnType<typeof UsePendingNavigationType>
  eventRepo: {
    getByTimeRange: (start: number, end: number) => Promise<CalendarEvent[]>
    getAll?: () => Promise<CalendarEvent[]>
  }
  notify?: (message: string) => void
}

/**
 * 默认轻提示：使用浮动 DOM 提示，避免侵入全局样式与组件依赖
 */
function defaultNotify(message: string): void {
  console.warn('[PopupNavigation]', message)
  if (typeof document === 'undefined') return
  const el = document.createElement('div')
  el.textContent = message
  el.setAttribute('role', 'status')
  Object.assign(el.style, {
    position: 'fixed',
    top: '32px',
    left: '50%',
    transform: 'translateX(-50%)',
    background: 'var(--bg-secondary, #2b2b2b)',
    color: 'var(--text-primary, #fff)',
    padding: '10px 18px',
    borderRadius: '8px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
    zIndex: '10000',
    fontSize: '13px',
    pointerEvents: 'none'
  })
  document.body.appendChild(el)
  setTimeout(() => el.remove(), 3000)
}

export function createPopupNavigationHandler(deps: PopupNavigationDeps) {
  const { router, calendarStore, todoStore, pendingNav, eventRepo } = deps
  const notify = deps.notify ?? defaultNotify

  function locateCalendarDay(date: Date): void {
    calendarStore.setView('day')
    calendarStore.navigateToDate(date)
    calendarStore.selectDate(date)
  }

  /**
   * 查找事件：优先内存 events，找不到时按日期当天范围（或无日期时全量）查 eventRepo
   */
  async function findEventById(itemId: string, dateStr?: string): Promise<CalendarEvent | null> {
    const cached = calendarStore.events.find(e => String(e.id) === String(itemId))
    if (cached) return cached

    try {
      if (dateStr) {
        const range = getLocalDayRange(dateStr)
        if (range) {
          const list = await eventRepo.getByTimeRange(range.start, range.end)
          return list.find(e => String(e.id) === String(itemId)) ?? null
        }
      }
      if (eventRepo.getAll) {
        const all = await eventRepo.getAll()
        return all.find(e => String(e.id) === String(itemId)) ?? null
      }
    } catch (error) {
      console.error('[PopupNavigation] 查询事件失败:', error)
    }
    return null
  }

  /**
   * 打开事件详情（或指定日期无 id 时只定位）
   */
  async function openEventDetail(itemId: string | undefined, dateStr?: string): Promise<void> {
    if (dateStr) {
      const date = parseLocalDateStr(dateStr)
      if (!date) return
      locateCalendarDay(date)
    }

    if (!itemId) return

    const event = await findEventById(itemId, dateStr)
    if (!event) {
      notify('未找到对应的事件，已定位到当天日期')
      if (!dateStr) {
        // 没有日期且找不到事件时不做额外跳转
        return
      }
      return
    }

    // 定位到事件实际开始日期（提醒查看时无 date 参数，需要据此定位当天）
    const eventDate = new Date(event.startTime)
    if (!dateStr || formatLocalDateStr(eventDate) !== dateStr) {
      locateCalendarDay(new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate()))
    }

    pendingNav.publishIntent({
      target: 'event-detail',
      itemId: String(event.id),
      date: formatLocalDateStr(new Date(event.startTime))
    })
  }

  async function handlePopupNavigate(payload: PopupNavigationPayload): Promise<void> {
    switch (payload.action) {
      case 'createEvent': {
        const date = parseLocalDateStr(payload.date)
        if (!date) return
        await router.push('/calendar')
        pendingNav.publishIntent({
          target: 'event-create',
          date: formatLocalDateStr(date)
        })
        break
      }

      case 'viewEvents': {
        const date = parseLocalDateStr(payload.date)
        if (!date) return
        await router.push('/calendar')
        locateCalendarDay(date)
        break
      }

      case 'viewEventDetail': {
        if (payload.date) {
          const date = parseLocalDateStr(payload.date)
          if (!date) return
          await router.push('/calendar')
          await openEventDetail(payload.eventId, formatLocalDateStr(date))
        } else if (payload.eventId) {
          await router.push('/calendar')
          await openEventDetail(payload.eventId)
        } else {
          console.warn('[PopupNavigation] viewEventDetail 缺少日期或事件 ID:', payload)
        }
        break
      }

      case 'createTodo': {
        const date = parseLocalDateStr(payload.date)
        if (!date) return
        await router.push('/todos')
        pendingNav.publishIntent({
          target: 'todo-create',
          date: formatLocalDateStr(date)
        })
        break
      }

      case 'viewTodos': {
        const date = parseLocalDateStr(payload.date)
        if (!date) return
        await router.push('/todos')
        pendingNav.publishIntent({
          target: 'todo-due-date',
          date: formatLocalDateStr(date)
        })
        break
      }

      case 'openMain':
        await router.push('/')
        break

      default:
        console.warn('[PopupNavigation] 未支持的弹窗导航动作:', payload)
    }
  }

  /**
   * 处理提醒弹窗「查看」分支（不含 dismiss/snooze/complete）
   */
  async function handleReminderView(payload: ReminderActionPayloadLike): Promise<void> {
    if (!payload.itemId) return

    if (payload.type === 'event') {
      await router.push('/calendar')
      await openEventDetail(payload.itemId)
    } else if (payload.type === 'todo') {
      try {
        await todoStore.initialize()
      } catch (error) {
        console.error('[PopupNavigation] 初始化待办失败:', error)
      }
      const todo = todoStore.todos.find(t => String(t.id) === String(payload.itemId))
      if (!todo) {
        notify('未找到对应的待办事项')
        await router.push('/todos')
        return
      }
      await router.push('/todos')
      pendingNav.publishIntent({
        target: 'todo-detail',
        itemId: String(todo.id)
      })
    }
  }

  return { handlePopupNavigate, handleReminderView }
}

/**
 * Vue 组合式入口：自动装配 router / store / platform
 */
export function usePopupNavigation() {
  const router = useRouter()
  const calendarStore = useCalendarStore()
  const todoStore = useTodoStore()
  const pendingNav = usePendingNavigation()
  const { eventRepo } = usePlatform()

  return createPopupNavigationHandler({
    router,
    calendarStore: {
      get events() {
        return calendarStore.events
      },
      setView: calendarStore.setView,
      navigateToDate: calendarStore.navigateToDate,
      selectDate: calendarStore.selectDate
    },
    todoStore: {
      get todos() {
        return todoStore.todos
      },
      initialize: todoStore.initialize
    },
    pendingNav,
    eventRepo: {
      getByTimeRange: (s, e) => eventRepo.getByTimeRange(s, e),
      getAll: () => eventRepo.getAll()
    }
  })
}
