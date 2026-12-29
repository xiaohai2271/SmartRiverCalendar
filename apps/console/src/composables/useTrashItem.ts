import { computed } from 'vue'
import type { TrashItem } from '../types'

/**
 * 回收站条目的通用计算属性
 */
export function useTrashItem(item: () => TrashItem) {
  const entityTitle = computed(() => {
    const data = item().entity_data
    if (item().entity_type === 'calendar') return (data as { name: string }).name
    return (data as { title: string }).title
  })

  const entityIcon = computed(() => {
    switch (item().entity_type) {
      case 'calendar': return '📅'
      case 'event': return '📋'
      case 'todo': return '✅'
    }
  })

  const entityLabel = computed(() => {
    switch (item().entity_type) {
      case 'calendar': return '日历'
      case 'event': return '事件'
      case 'todo': return '待办'
    }
  })

  const deletedTimeText = computed(() => {
    const diff = Date.now() - item().deleted_at
    const minutes = Math.floor(diff / (1000 * 60))
    if (minutes < 1) return '刚刚'
    if (minutes < 60) return `${minutes} 分钟前`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours} 小时前`
    const days = Math.floor(hours / 24)
    if (days === 1) return '1 天前'
    if (days < 7) return `${days} 天前`
    const date = new Date(item().deleted_at)
    return `${date.getMonth() + 1}月${date.getDate()}日`
  })

  return { entityTitle, entityIcon, entityLabel, deletedTimeText }
}
