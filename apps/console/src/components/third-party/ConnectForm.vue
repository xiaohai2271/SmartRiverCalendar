<script setup lang="ts">
import { ref, watch } from 'vue'
import type { CalendarTypeConfig, ConnectAccountRequest } from '../../types'

const props = defineProps<{
  loading: boolean
  config: CalendarTypeConfig
}>()

const emit = defineEmits<{
  connect: [request: ConnectAccountRequest]
}>()

const formData = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})

// 初始化及切换日历类型时重置表单数据
watch(() => props.config, (config) => {
  const nextData: Record<string, string> = {}
  config.fields.forEach(field => {
    nextData[field.name] = ''
  })
  formData.value = nextData
  errors.value = {}
}, { immediate: true })

function validate(): boolean {
  errors.value = {}
  let isValid = true

  props.config.fields.forEach(field => {
    const value = formData.value[field.name] || ''

    if (field.required && !value) {
      errors.value[field.name] = `${field.label}不能为空`
      isValid = false
    } else if (field.validation && value && !field.validation.test(value)) {
      errors.value[field.name] = `${field.label}格式不正确`
      isValid = false
    }
  })

  return isValid
}

function handleSubmit() {
  if (!validate()) return

  emit('connect', {
    type: props.config.type,
    server_url: formData.value.server_url || undefined,
    username: formData.value.username || '',
    password: formData.value.password || '',
  })
}

function clearForm() {
  props.config.fields.forEach(field => {
    formData.value[field.name] = ''
  })
  errors.value = {}
}
</script>

<template>
  <div class="connect-form">
    <h3>连接 {{ config.label }} 账户</h3>
    <form @submit.prevent="handleSubmit">
      <div
        v-for="field in config.fields"
        :key="field.name"
        class="form-group"
      >
        <label :for="field.name">{{ field.label }}</label>
        <input
          :id="field.name"
          v-model="formData[field.name]"
          :type="field.type"
          :placeholder="field.placeholder"
          :class="{ 'input-error': errors[field.name] }"
        />
        <span v-if="errors[field.name]" class="error-text">{{ errors[field.name] }}</span>
        <span v-if="field.helpText" class="help-text">{{ field.helpText }}</span>
      </div>

      <div class="form-actions">
        <button type="submit" class="fluent-button primary" :disabled="loading">
          {{ loading ? '连接中...' : '连接' }}
        </button>
        <button type="button" class="fluent-button" @click="clearForm">
          清空
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.connect-form {
  padding: var(--space-lg);
  background: var(--bg-secondary);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-xl);
}

h3 {
  margin-bottom: var(--space-lg);
  color: var(--text-primary);
}

.form-group {
  margin-bottom: var(--space-md);
}

label {
  display: block;
  margin-bottom: var(--space-xs);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
}

input {
  width: 100%;
  padding: var(--space-sm) var(--space-md);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: var(--font-size-base);
}

input:focus {
  outline: none;
  border-color: var(--accent-color);
  box-shadow: 0 0 0 2px var(--accent-light);
}

.input-error {
  border-color: var(--danger-color);
}

.error-text {
  display: block;
  margin-top: var(--space-xs);
  color: var(--danger-color);
  font-size: var(--font-size-sm);
}

.help-text {
  display: block;
  margin-top: var(--space-xs);
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}

.form-actions {
  display: flex;
  gap: var(--space-sm);
  margin-top: var(--space-lg);
}

.primary {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: var(--accent-button-text);
}

.primary:hover {
  background: var(--accent-hover);
}

.primary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>