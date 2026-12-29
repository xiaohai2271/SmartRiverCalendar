<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'

const screenshots = [
  { src: "/screenshots/home-view-light.png", label: "首页" },
  { src: "/screenshots/month-view-light.png", label: "月视图" },
  { src: "/screenshots/week-view-light.png", label: "周视图" },
  { src: "/screenshots/day-view-light.png", label: "日视图" },
  { src: "/screenshots/year-view-light.png", label: "年视图" },
  { src: "/screenshots/todos-view-light.png", label: "待办事项" },
  { src: "/screenshots/settings-view-light.png", label: "设置页面" },
  { src: "/screenshots/calendar-popup-light.png", label: "精简面板" },
  { src: "/screenshots/reminder-popup-current.png", label: "提醒弹窗" }
]

const activeImage = ref<string | null>(null)

const openPreview = (src: string) => {
  activeImage.value = src
  document.body.style.overflow = 'hidden'
}

const closePreview = () => {
  activeImage.value = null
  document.body.style.overflow = ''
}

const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && activeImage.value) {
    closePreview()
  }
}

onMounted(() => {
  document.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <section class="screenshots" id="screenshots">
    <div class="container">
      <h2 class="section-title">预览</h2>
      <p class="section-desc">一睹小河日历的简洁优雅界面</p>
      <div class="screenshots-scroll">
        <div v-for="(shot, index) in screenshots" :key="index" class="screenshot-card fluent-card" @click="openPreview(shot.src)">
          <img :src="shot.src" :alt="shot.label" loading="lazy" class="screenshot-img" />
          <p class="screenshot-label">{{ shot.label }}</p>
        </div>
      </div>
    </div>
  </section>

  <!-- Lightbox 预览 -->
  <Transition name="lightbox">
    <div v-if="activeImage" class="lightbox-overlay" @click="closePreview">
      <button class="lightbox-close" @click.stop="closePreview">&times;</button>
      <img :src="activeImage" alt="预览图" class="lightbox-image" @click.stop />
    </div>
  </Transition>
</template>

<style scoped>
.screenshots { padding: var(--space-3xl) var(--space-xl); background: var(--bg-hero-start); }
.container { max-width: 1200px; margin: 0 auto; }
.section-title { text-align: center; font-size: var(--font-size-2xl); font-weight: 700; color: var(--text-primary); margin-bottom: var(--space-sm); }
.section-desc { text-align: center; font-size: var(--font-size-md); color: var(--text-secondary); margin-bottom: var(--space-2xl); }
.screenshots-scroll { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--space-lg); align-items: start; }
.screenshot-card { overflow: hidden; padding: var(--space-sm); display: flex; flex-direction: column; cursor: pointer; transition: transform var(--transition-fast); }
.screenshot-card:hover { transform: translateY(-4px); }
.screenshot-img { width: 100%; height: auto; object-fit: cover; border-radius: var(--radius-sm); display: block; aspect-ratio: 4 / 3; }
.screenshot-label { text-align: center; font-size: var(--font-size-sm); color: var(--text-secondary); margin-top: var(--space-sm); padding-bottom: var(--space-xs); }

/* Lightbox 样式 */
.lightbox-overlay {
  position: fixed;
  inset: 0;
  background: var(--overlay-heavy);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  padding: var(--space-xl);
}

.lightbox-image {
  max-width: 90vw;
  max-height: 90vh;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-2xl);
}

.lightbox-close {
  position: absolute;
  top: var(--space-lg);
  right: var(--space-lg);
  width: 48px;
  height: 48px;
  border: none;
  border-radius: 50%;
  background: var(--overlay-light);
  color: white;
  font-size: 28px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background var(--transition-fast);
  backdrop-filter: blur(10px);
}

.lightbox-close:hover {
  background: var(--overlay-light-hover);
}

/* 过渡动画 */
.lightbox-enter-active,
.lightbox-leave-active {
  transition: opacity var(--transition-smooth);
}

.lightbox-enter-from,
.lightbox-leave-to {
  opacity: 0;
}

@media (max-width: 768px) { 
  .screenshots-scroll { grid-template-columns: repeat(2, 1fr); } 
  .section-title { font-size: var(--font-size-xl); }
  .lightbox-close { top: var(--space-md); right: var(--space-md); width: 40px; height: 40px; font-size: 24px; }
}

@media (max-width: 480px) { 
  .screenshots-scroll { grid-template-columns: 1fr; } 
  .screenshots { padding: var(--space-2xl) var(--space-md); }
  .lightbox-overlay { padding: var(--space-md); }
}
</style>
