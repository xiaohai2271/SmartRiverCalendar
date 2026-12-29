<script setup lang="ts">
import { ref, onMounted, computed, nextTick, onBeforeUnmount } from 'vue'
import { useAuthStore } from '../stores/auth'

const authStore = useAuthStore()

const successMessage = ref('')
const isEditingDisplayName = ref(false)
const displayNameInput = ref('')
const loading = ref(false)
const showAvatarEdit = ref(false)

// Crop state
const sourceImage = ref<HTMLImageElement | null>(null)
const cropZoom = ref(1)
const cropOffsetX = ref(0)
const cropOffsetY = ref(0)
const isDragging = ref(false)
const dragStartX = ref(0)
const dragStartY = ref(0)
const dragStartOffsetX = ref(0)
const dragStartOffsetY = ref(0)
const fileName = ref('')
const fileSizeError = ref('')
const cropCanvasRef = ref<HTMLCanvasElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const previewDataUrl = ref('')

const CROP_DISPLAY_SIZE = 240
const OUTPUT_SIZE = 256
const MAX_FILE_SIZE = 400 * 1024

const providerText = computed(() => {
  const provider = authStore.user?.provider || 'local'
  if (provider === 'local') return '密码登录'
  return provider
})

onMounted(async () => {
  if (!authStore.user) {
    await authStore.fetchProfile()
  }
})

function startEditDisplayName(): void {
  displayNameInput.value = authStore.user?.display_name || ''
  isEditingDisplayName.value = true
}

function cancelEditDisplayName(): void {
  isEditingDisplayName.value = false
  displayNameInput.value = ''
}

async function saveDisplayName(): Promise<void> {
  if (!displayNameInput.value.trim()) return
  loading.value = true
  try {
    await authStore.updateProfile({ display_name: displayNameInput.value.trim() })
    showSuccess('显示名称已更新')
    isEditingDisplayName.value = false
  } finally {
    loading.value = false
  }
}

function openAvatarEdit(): void {
  sourceImage.value = null
  cropZoom.value = 1
  cropOffsetX.value = 0
  cropOffsetY.value = 0
  fileName.value = ''
  fileSizeError.value = ''
  previewDataUrl.value = ''
  showAvatarEdit.value = true
}

function closeAvatarEdit(): void {
  showAvatarEdit.value = false
  resetCropState()
}

function resetCropState(): void {
  sourceImage.value = null
  cropZoom.value = 1
  cropOffsetX.value = 0
  cropOffsetY.value = 0
  fileName.value = ''
  fileSizeError.value = ''
  previewDataUrl.value = ''
  isDragging.value = false
}

function triggerFileInput(): void {
  fileInputRef.value?.click()
}

function onFileSelected(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    fileSizeError.value = '请选择图片文件'
    return
  }
  fileName.value = file.name
  fileSizeError.value = ''
  previewDataUrl.value = ''

  const reader = new FileReader()
  reader.onload = (e) => {
    const img = new Image()
    img.onload = () => {
      sourceImage.value = img
      // Calculate initial zoom to fit image in crop area
      const minDim = Math.min(img.width, img.height)
      cropZoom.value = CROP_DISPLAY_SIZE / minDim
      cropOffsetX.value = 0
      cropOffsetY.value = 0
      nextTick(() => {
        drawCropCanvas()
        updatePreview()
      })
    }
    img.src = e.target?.result as string
  }
  reader.readAsDataURL(file)
  // Reset input so re-selecting same file works
  input.value = ''
}

// --- Crop canvas rendering ---
function drawCropCanvas(): void {
  const canvas = cropCanvasRef.value
  const img = sourceImage.value
  if (!canvas || !img) return

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const size = CROP_DISPLAY_SIZE
  canvas.width = size
  canvas.height = size

  const zoom = cropZoom.value
  const ox = cropOffsetX.value
  const oy = cropOffsetY.value

  const drawW = img.width * zoom
  const drawH = img.height * zoom
  const drawX = (size - drawW) / 2 + ox
  const drawY = (size - drawH) / 2 + oy

  // Clear
  ctx.clearRect(0, 0, size, size)

  // Draw image
  ctx.drawImage(img, drawX, drawY, drawW, drawH)

  // Dark overlay outside circle
  // 注意：canvas 的 fillStyle 不支持 CSS 变量，使用硬编码颜色
  ctx.save()
  ctx.fillStyle = 'rgba(0,0,0,0.5)'
  ctx.beginPath()
  ctx.rect(0, 0, size, size)
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2, true)
  ctx.fill()
  ctx.restore()

  // Circle border
  // 注意：canvas 的 strokeStyle 不支持 CSS 变量，使用硬编码颜色
  ctx.save()
  ctx.strokeStyle = 'rgba(255,255,255,0.8)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

function updatePreview(): void {
  const img = sourceImage.value
  if (!img) return

  const canvas = document.createElement('canvas')
  canvas.width = OUTPUT_SIZE
  canvas.height = OUTPUT_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // Clip to circle
  ctx.beginPath()
  ctx.arc(OUTPUT_SIZE / 2, OUTPUT_SIZE / 2, OUTPUT_SIZE / 2, 0, Math.PI * 2)
  ctx.clip()

  // Map crop area from display to source image coords
  const displayToOutput = OUTPUT_SIZE / CROP_DISPLAY_SIZE
  const zoom = cropZoom.value
  const ox = cropOffsetX.value
  const oy = cropOffsetY.value

  const drawW = img.width * zoom
  const drawH = img.height * zoom
  const drawX = ((CROP_DISPLAY_SIZE - drawW) / 2 + ox) * displayToOutput
  const drawY = ((CROP_DISPLAY_SIZE - drawH) / 2 + oy) * displayToOutput

  ctx.drawImage(img, drawX, drawY, drawW * displayToOutput, drawH * displayToOutput)

  previewDataUrl.value = canvas.toDataURL('image/jpeg', 0.85)
}

// --- Drag handlers ---
function onDragStart(clientX: number, clientY: number): void {
  if (!sourceImage.value) return
  isDragging.value = true
  dragStartX.value = clientX
  dragStartY.value = clientY
  dragStartOffsetX.value = cropOffsetX.value
  dragStartOffsetY.value = cropOffsetY.value
}

function onDragMove(clientX: number, clientY: number): void {
  if (!isDragging.value) return
  const dx = clientX - dragStartX.value
  const dy = clientY - dragStartY.value
  cropOffsetX.value = dragStartOffsetX.value + dx
  cropOffsetY.value = dragStartOffsetY.value + dy
  drawCropCanvas()
}

function onDragEnd(): void {
  if (!isDragging.value) return
  isDragging.value = false
  updatePreview()
}

function onMouseDown(e: MouseEvent): void {
  e.preventDefault()
  onDragStart(e.clientX, e.clientY)
}

function onMouseMove(e: MouseEvent): void {
  onDragMove(e.clientX, e.clientY)
}

function onMouseUp(): void {
  onDragEnd()
}

function onTouchStart(e: TouchEvent): void {
  if (e.touches.length !== 1) return
  e.preventDefault()
  const touch = e.touches[0]
  onDragStart(touch.clientX, touch.clientY)
}

function onTouchMove(e: TouchEvent): void {
  if (e.touches.length !== 1) return
  e.preventDefault()
  const touch = e.touches[0]
  onDragMove(touch.clientX, touch.clientY)
}

function onTouchEnd(): void {
  onDragEnd()
}

function onZoomChange(e: Event): void {
  const input = e.target as HTMLInputElement
  cropZoom.value = parseFloat(input.value)
  drawCropCanvas()
  updatePreview()
}

// --- Compress & upload ---
function compressToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality)
  })
}

async function compressAvatar(): Promise<Blob | null> {
  const img = sourceImage.value
  if (!img) return null

  let outputSize = OUTPUT_SIZE

  const renderCanvas = (): HTMLCanvasElement => {
    const canvas = document.createElement('canvas')
    canvas.width = outputSize
    canvas.height = outputSize
    const ctx = canvas.getContext('2d')
    if (!ctx) return canvas

    ctx.beginPath()
    ctx.arc(outputSize / 2, outputSize / 2, outputSize / 2, 0, Math.PI * 2)
    ctx.clip()

    const displayToOutput = outputSize / CROP_DISPLAY_SIZE
    const zoom = cropZoom.value
    const ox = cropOffsetX.value
    const oy = cropOffsetY.value

    const drawW = img.width * zoom
    const drawH = img.height * zoom
    const drawX = ((CROP_DISPLAY_SIZE - drawW) / 2 + ox) * displayToOutput
    const drawY = ((CROP_DISPLAY_SIZE - drawH) / 2 + oy) * displayToOutput

    ctx.drawImage(img, drawX, drawY, drawW * displayToOutput, drawH * displayToOutput)
    return canvas
  }

  for (let quality = 0.9; quality >= 0.3; quality -= 0.1) {
    const canvas = renderCanvas()
    const blob = await compressToBlob(canvas, quality)
    if (blob && blob.size <= MAX_FILE_SIZE) {
      return blob
    }
  }

  for (outputSize = 192; outputSize >= 64; outputSize -= 32) {
    for (let quality = 0.9; quality >= 0.3; quality -= 0.1) {
      const canvas = renderCanvas()
      const blob = await compressToBlob(canvas, quality)
      if (blob && blob.size <= MAX_FILE_SIZE) {
        return blob
      }
    }
  }

  return null
}

async function confirmAvatar(): Promise<void> {
  fileSizeError.value = ''
  loading.value = true
  try {
    const blob = await compressAvatar()
    if (!blob) {
      fileSizeError.value = '图片无法压缩至 400KB 以下，请选择更小的图片'
      return
    }
    const file = new File([blob], 'avatar.jpg', { type: 'image/jpeg' })
    await authStore.uploadAvatar(file)
    showSuccess('头像已更新')
    showAvatarEdit.value = false
    resetCropState()
  } finally {
    loading.value = false
  }
}

async function removeAvatar(): Promise<void> {
  loading.value = true
  try {
    await authStore.deleteAvatar()
    showSuccess('头像已移除')
    showAvatarEdit.value = false
    resetCropState()
  } finally {
    loading.value = false
  }
}

function showSuccess(message: string): void {
  successMessage.value = message
  setTimeout(() => {
    successMessage.value = ''
  }, 3000)
}

// Clean up on unmount
onBeforeUnmount(() => {
  resetCropState()
})
</script>

<template>
  <div class="profile-view">
    <div v-if="successMessage" class="success-banner">
      {{ successMessage }}
    </div>

    <div class="profile-card fluent-card">
      <!-- 头像区域 -->
      <div class="avatar-section">
        <div class="avatar-container">
          <img v-if="authStore.user?.avatar_url" :src="authStore.user.avatar_url" alt="头像" class="avatar-image" />
          <div v-else class="avatar-placeholder">
            {{ authStore.user?.display_name?.[0] || authStore.user?.email?.[0] || '?' }}
          </div>
        </div>
        <button class="edit-avatar-link" @click="openAvatarEdit">
          修改头像
        </button>

        <!-- 头像编辑弹窗 -->
        <div v-if="showAvatarEdit" class="avatar-edit-overlay" @click.self="closeAvatarEdit">
          <div class="avatar-edit-panel">
            <h4 class="edit-title">修改头像</h4>

            <!-- 隐藏文件输入 -->
            <input ref="fileInputRef" type="file" accept="image/*" class="hidden-input" @change="onFileSelected" />

            <!-- 未选择图片时：选择按钮 -->
            <div v-if="!sourceImage" class="select-section">
              <button class="fluent-button primary" @click="triggerFileInput">选择图片</button>
              <p class="select-hint">支持 JPG、PNG、WebP 格式，最大 400KB</p>
            </div>

            <!-- 已选择图片时：裁切区域 -->
            <div v-else class="crop-section">
              <!-- 文件名 -->
              <div class="file-name">{{ fileName }}</div>

              <!-- 裁切画布 -->
              <div class="crop-canvas-wrapper"
                @mousedown="onMouseDown"
                @mousemove="onMouseMove"
                @mouseup="onMouseUp"
                @mouseleave="onMouseUp"
                @touchstart="onTouchStart"
                @touchmove="onTouchMove"
                @touchend="onTouchEnd"
              >
                <canvas ref="cropCanvasRef" class="crop-canvas"></canvas>
              </div>

              <!-- 缩放滑块 -->
              <div class="zoom-row">
                <span class="zoom-label">缩放</span>
                <input type="range" class="zoom-slider" :min="0.1" :max="5" step="0.01" :value="cropZoom" @input="onZoomChange" />
              </div>

              <!-- 预览 -->
              <div class="preview-row">
                <span class="preview-label">预览</span>
                <div class="preview-circle">
                  <img v-if="previewDataUrl" :src="previewDataUrl" alt="预览" class="preview-img" />
                </div>
              </div>

              <!-- 大小错误 -->
              <div v-if="fileSizeError" class="size-error">{{ fileSizeError }}</div>

              <!-- 重新选择 -->
              <button class="fluent-button reselect-btn" @click="triggerFileInput">重新选择</button>
            </div>

            <div class="edit-actions">
              <button class="fluent-button" @click="closeAvatarEdit">取消</button>
              <button class="fluent-button remove-btn" :disabled="loading" @click="removeAvatar">移除头像</button>
              <button class="fluent-button primary" :disabled="loading || !sourceImage" @click="confirmAvatar">确认上传</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 信息表单 -->
      <div class="info-section">
        <div class="info-row">
          <div class="info-label">显示名称</div>
          <div class="info-content">
            <template v-if="isEditingDisplayName">
              <div class="edit-inline">
                <input v-model="displayNameInput" type="text" class="fluent-input" placeholder="请输入显示名称" />
                <div class="edit-buttons">
                  <button class="fluent-button" @click="cancelEditDisplayName">取消</button>
                  <button class="fluent-button primary" :disabled="!displayNameInput.trim() || loading" @click="saveDisplayName">保存</button>
                </div>
              </div>
            </template>
            <template v-else>
              <span class="info-value">{{ authStore.user?.display_name || '-' }}</span>
              <button class="fluent-button edit-btn" @click="startEditDisplayName">修改</button>
            </template>
          </div>
        </div>

        <div class="info-row">
          <div class="info-label">邮箱</div>
          <div class="info-content">
            <span class="info-value">{{ authStore.user?.email || '-' }}</span>
            <span class="badge">{{ providerText }}</span>
          </div>
        </div>

        <div class="info-row">
          <div class="info-label">用户 ID</div>
          <div class="info-content">
            <span class="info-value id-value">#{{ authStore.user?.id || '-' }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile-view { animation: fadeIn var(--transition-normal); max-width: 480px; margin: 0 auto; }
.success-banner { background: var(--success-light); color: var(--success-text); padding: var(--space-md) var(--space-lg); border-radius: var(--radius-md); margin-bottom: var(--space-lg); animation: slideUp var(--transition-fast); text-align: center; }
.profile-card { padding: var(--space-2xl); display: flex; flex-direction: column; align-items: center; }
.profile-card:hover { transform: none; box-shadow: var(--shadow-fluent); }
.avatar-section { display: flex; flex-direction: column; align-items: center; margin-bottom: var(--space-xl); position: relative; }
.avatar-container { width: 96px; height: 96px; border-radius: 50%; overflow: hidden; background: var(--accent-light); display: flex; align-items: center; justify-content: center; box-shadow: var(--shadow-md); }
.avatar-image { width: 100%; height: 100%; object-fit: cover; }
.avatar-placeholder { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; font-size: var(--font-size-2xl); font-weight: 600; color: var(--accent-color); }
.edit-avatar-link { margin-top: var(--space-sm); font-size: var(--font-size-sm); color: var(--accent-color); background: transparent; border: none; cursor: pointer; text-decoration: underline; transition: color var(--transition-fast); }
.edit-avatar-link:hover { color: var(--accent-hover); }
.avatar-edit-overlay { position: fixed; inset: 0; background: var(--overlay-dark); display: flex; align-items: center; justify-content: center; z-index: 200; animation: fadeIn var(--transition-fast); }
.avatar-edit-panel { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); padding: var(--space-xl); width: 90%; max-width: 380px; animation: scaleIn var(--transition-fast); display: flex; flex-direction: column; align-items: center; }
.edit-title { font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); margin-bottom: var(--space-lg); text-align: center; }
.hidden-input { display: none; }
.select-section { display: flex; flex-direction: column; align-items: center; gap: var(--space-sm); margin-bottom: var(--space-lg); }
.select-hint { font-size: var(--font-size-sm); color: var(--text-tertiary); }
.crop-section { display: flex; flex-direction: column; align-items: center; width: 100%; margin-bottom: var(--space-lg); }
.file-name { font-size: var(--font-size-sm); color: var(--text-secondary); margin-bottom: var(--space-sm); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; }
.crop-canvas-wrapper { width: 240px; height: 240px; border-radius: 50%; overflow: hidden; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; background: var(--bg-tertiary); }
.crop-canvas-wrapper:active { cursor: grabbing; }
.crop-canvas { width: 240px; height: 240px; display: block; }
.zoom-row { display: flex; align-items: center; gap: var(--space-sm); width: 100%; max-width: 240px; margin-top: var(--space-md); }
.zoom-label { font-size: var(--font-size-sm); color: var(--text-secondary); flex-shrink: 0; }
.zoom-slider { flex: 1; -webkit-appearance: none; appearance: none; height: 4px; border-radius: 2px; background: var(--border-strong); outline: none; cursor: pointer; }
.zoom-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%; background: var(--accent-color); cursor: pointer; border: none; }
.zoom-slider::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; background: var(--accent-color); cursor: pointer; border: none; }
.preview-row { display: flex; align-items: center; gap: var(--space-md); margin-top: var(--space-md); }
.preview-label { font-size: var(--font-size-sm); color: var(--text-secondary); }
.preview-circle { width: 64px; height: 64px; border-radius: 50%; overflow: hidden; background: var(--bg-tertiary); display: flex; align-items: center; justify-content: center; }
.preview-img { width: 100%; height: 100%; object-fit: cover; }
.size-error { font-size: var(--font-size-sm); color: var(--input-error-text); margin-top: var(--space-sm); text-align: center; }
.reselect-btn { margin-top: var(--space-sm); font-size: var(--font-size-sm); padding: var(--space-xs) var(--space-md); }
.edit-actions { display: flex; gap: var(--space-sm); justify-content: center; flex-wrap: wrap; width: 100%; }
.remove-btn { color: var(--input-error-text); border-color: var(--input-error-border); }
.info-section { width: 100%; }
.info-row { display: flex; align-items: center; padding: var(--space-md) 0; border-bottom: 1px solid var(--border-color); gap: var(--space-md); }
.info-row:last-child { border-bottom: none; }
.info-label { width: 80px; font-size: var(--font-size-sm); font-weight: 500; color: var(--text-secondary); flex-shrink: 0; }
.info-content { flex: 1; display: flex; align-items: center; gap: var(--space-sm); flex-wrap: wrap; }
.info-value { font-size: var(--font-size-base); color: var(--text-primary); }
.id-value { font-family: monospace; color: var(--text-tertiary); font-size: var(--font-size-sm); }
.badge { display: inline-flex; align-items: center; padding: var(--space-xs) var(--space-sm); background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-sm); font-size: var(--font-size-sm); color: var(--text-secondary); }
.edit-inline { flex: 1; display: flex; flex-direction: column; gap: var(--space-sm); }
.edit-buttons { display: flex; gap: var(--space-sm); }
.edit-btn { padding: var(--space-xs) var(--space-md); font-size: var(--font-size-sm); }
.fluent-input { width: 100%; padding: var(--space-sm) var(--space-md); background: var(--input-bg); border: 1px solid var(--input-border); border-radius: var(--input-radius); font-size: var(--font-size-base); color: var(--text-primary); font-family: var(--font-family); transition: border-color var(--transition-fast); }
.fluent-input:focus { outline: none; border-color: var(--input-focus-border); }
@media (max-width: 768px) {
  .profile-view { padding: 0 var(--space-sm); }
  .profile-card { padding: var(--space-xl); }
  .avatar-container { width: 80px; height: 80px; }
  .avatar-placeholder { font-size: var(--font-size-xl); }
  .info-row { flex-direction: column; align-items: flex-start; gap: var(--space-xs); padding: var(--space-sm) 0; }
  .info-label { width: auto; }
  .avatar-edit-panel { padding: var(--space-lg); }
}
@media (max-width: 480px) {
  .profile-card { padding: var(--space-lg); }
  .avatar-container { width: 72px; height: 72px; }
  .crop-canvas-wrapper { width: 200px; height: 200px; }
  .crop-canvas { width: 200px; height: 200px; }
  .zoom-row { max-width: 200px; }
  .edit-actions { flex-direction: column; }
  .edit-actions .fluent-button { width: 100%; }
}
</style>
