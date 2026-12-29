<script setup lang="ts">
import { watch } from 'vue'

const props = defineProps<{
  visible: boolean
  title: string
  message: string
  confirmText?: string
  danger?: boolean
  confirming?: boolean
}>()

const emit = defineEmits<{
  (e: 'confirm'): void
  (e: 'cancel'): void
}>()

function handleOverlayClick(): void {
  if (!props.confirming) {
    emit('cancel')
  }
}

function handleConfirm(): void {
  emit('confirm')
}

function handleCancel(): void {
  if (!props.confirming) {
    emit('cancel')
  }
}

watch(() => props.visible, (val) => {
  if (val) {
    document.body.style.overflow = 'hidden'
  } else {
    document.body.style.overflow = ''
  }
})
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="confirm-overlay" @click="handleOverlayClick">
      <div class="confirm-dialog" @click.stop>
        <h3 class="confirm-title">{{ title }}</h3>
        <p class="confirm-message">{{ message }}</p>
        <div class="confirm-actions">
          <button class="fluent-button cancel-btn" @click="handleCancel" :disabled="confirming">取消</button>
          <button class="fluent-button confirm-btn" :class="{ danger }" @click="handleConfirm" :disabled="confirming">
            <span v-if="confirming" class="spinner"></span>
            {{ confirming ? '处理中...' : (confirmText || '确认') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.confirm-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: var(--overlay-medium); display: flex; align-items: center; justify-content: center; z-index: 200; animation: fadeIn var(--transition-fast); }
.confirm-dialog { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); padding: var(--space-xl); max-width: 400px; width: 90%; animation: scaleIn var(--transition-fast); }
.confirm-title { font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); margin: 0 0 var(--space-md) 0; }
.confirm-message { font-size: var(--font-size-base); color: var(--text-secondary); margin: 0 0 var(--space-xl) 0; line-height: var(--line-height); }
.confirm-actions { display: flex; justify-content: flex-end; gap: var(--space-sm); }
.confirm-btn.danger { background: var(--danger-color); border-color: var(--danger-color); color: white; }
.confirm-btn.danger:hover { background: var(--danger-hover); }
.confirm-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.spinner { display: inline-block; width: 14px; height: 14px; border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: spin 0.6s linear infinite; margin-right: var(--space-xs); }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 480px) {
  .confirm-dialog { padding: var(--space-lg); width: 95%; }
  .confirm-actions { flex-direction: column-reverse; }
  .confirm-btn, .cancel-btn { width: 100%; }
}
</style>
