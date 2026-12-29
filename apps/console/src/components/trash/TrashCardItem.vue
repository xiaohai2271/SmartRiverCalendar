<script setup lang="ts">
import { ref, watch } from 'vue'
import type { TrashItem } from '../../types'
import { itemKey } from '../../types'
import { useTrashItem } from '../../composables/useTrashItem'

const props = defineProps<{
  item: TrashItem
  selected: boolean
  errorMessage?: string
}>()

const emit = defineEmits<{
  (e: 'restore', item: TrashItem): void
  (e: 'delete', item: TrashItem): void
  (e: 'toggle-select', key: string): void
}>()

const { entityTitle, entityIcon, deletedTimeText } = useTrashItem(() => props.item)

const showError = ref(false)
const localError = ref('')

watch(() => props.errorMessage, (val) => {
  if (val) {
    localError.value = val
    showError.value = true
    setTimeout(() => { showError.value = false }, 3000)
  }
})

function onToggleSelect(): void {
  emit('toggle-select', itemKey(props.item))
}

function onRestore(): void {
  emit('restore', props.item)
}

function onDelete(): void {
  emit('delete', props.item)
}
</script>

<template>
  <div class="trash-card" :class="{ selected }">
    <label class="card-checkbox">
      <input type="checkbox" :checked="selected" @change="onToggleSelect" :aria-label="'选择 ' + entityTitle" />
    </label>
    <div class="card-body">
      <span class="type-icon">{{ entityIcon }}</span>
      <span class="card-title">{{ entityTitle }}</span>
      <span class="card-time">{{ deletedTimeText }}</span>
    </div>
    <div class="card-actions">
      <button class="fluent-button restore-btn" @click="onRestore">恢复</button>
      <button class="fluent-button delete-btn" @click="onDelete">删除</button>
    </div>
    <div v-if="showError" class="inline-error">{{ localError }}</div>
  </div>
</template>

<style scoped>
.trash-card { position: relative; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); padding: var(--space-lg); display: flex; flex-direction: column; align-items: center; gap: var(--space-sm); transition: all var(--transition-fast); }
.trash-card:hover { box-shadow: var(--shadow-md); transform: translateY(-2px); }
.trash-card.selected { border-color: var(--accent-color); background: var(--accent-light); }
.card-checkbox { position: absolute; top: var(--space-sm); right: var(--space-sm); }
.card-checkbox input { width: 16px; height: 16px; cursor: pointer; accent-color: var(--accent-color); }
.card-body { display: flex; flex-direction: column; align-items: center; gap: var(--space-xs); padding: var(--space-md) 0; }
.type-icon { font-size: 32px; }
.card-title { font-size: var(--font-size-base); color: var(--text-primary); text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.card-time { font-size: var(--font-size-sm); color: var(--text-tertiary); }
.card-actions { display: flex; gap: var(--space-sm); width: 100%; }
.restore-btn { flex: 1; padding: var(--space-xs); font-size: var(--font-size-sm); color: var(--accent-color); justify-content: center; }
.delete-btn { flex: 1; padding: var(--space-xs); font-size: var(--font-size-sm); color: var(--danger-color); justify-content: center; }
.inline-error { font-size: var(--font-size-sm); color: var(--danger-color); text-align: center; animation: slideUp var(--transition-fast); }
</style>
