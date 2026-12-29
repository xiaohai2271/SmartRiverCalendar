<script setup lang="ts">
import type { CalendarTypeConfig } from '../../types'

defineProps<{
  types: CalendarTypeConfig[]
  selected: string
}>()

const emit = defineEmits<{
  'update:selected': [value: string]
}>()

function handleChange(event: Event) {
  const target = event.target as HTMLSelectElement
  emit('update:selected', target.value)
}
</script>

<template>
  <div class="calendar-type-selector">
    <label for="calendar-type">日历类型</label>
    <select
      id="calendar-type"
      :value="selected"
      @change="handleChange"
      class="fluent-select"
    >
      <option
        v-for="type in types"
        :key="type.type"
        :value="type.type"
      >
        {{ type.icon }} {{ type.label }}
      </option>
    </select>
    <p v-if="types.find(t => t.type === selected)?.description" class="type-description">
      {{ types.find(t => t.type === selected)?.description }}
    </p>
  </div>
</template>

<style scoped>
.calendar-type-selector {
  margin-bottom: var(--space-lg);
}

label {
  display: block;
  margin-bottom: var(--space-xs);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
}

.fluent-select {
  width: 100%;
  padding: var(--space-sm) var(--space-md);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: var(--font-size-base);
  cursor: pointer;
}

.fluent-select:focus {
  outline: none;
  border-color: var(--accent-color);
  box-shadow: 0 0 0 2px var(--accent-light);
}

.type-description {
  margin-top: var(--space-xs);
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}
</style>