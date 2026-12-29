<script setup lang="ts">
import type { TrashItem } from '../../types'
import { itemKey } from '../../types'
import TrashCardItemComponent from './TrashCardItem.vue'

defineProps<{
  items: TrashItem[]
  selectedIds: Set<string>
  errorMap: Map<string, string>
}>()

const emit = defineEmits<{
  (e: 'restore', item: TrashItem): void
  (e: 'delete', item: TrashItem): void
  (e: 'toggle-select', key: string): void
}>()
</script>

<template>
  <div class="card-grid">
    <TrashCardItemComponent
      v-for="item in items"
      :key="itemKey(item)"
      :item="item"
      :selected="selectedIds.has(itemKey(item))"
      :error-message="errorMap.get(itemKey(item))"
      @restore="emit('restore', $event)"
      @delete="emit('delete', $event)"
      @toggle-select="emit('toggle-select', $event)"
    />
  </div>
</template>

<style scoped>
.card-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--space-lg); }
@media (max-width: 768px) {
  .card-grid { grid-template-columns: repeat(2, 1fr); gap: var(--space-md); }
}
@media (max-width: 480px) {
  .card-grid { grid-template-columns: 1fr; gap: var(--space-sm); }
}
</style>
