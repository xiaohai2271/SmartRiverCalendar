<script setup lang="ts">
import { APP_VERSION } from '../constants'
</script>

<template>
  <section class="hero">
    <div class="hero-content">
      <img src="/logo.png" alt="小河日历" class="hero-logo" />
      <h1 class="hero-title">小河日历</h1>
      <p class="hero-subtitle">跨平台智能桌面日历，多日历管理、外部日历同步、智能提醒，让时间管理如流水般自然</p>
      <a href="#download" class="hero-cta fluent-button primary">立即下载</a>
      <p class="hero-version">{{ APP_VERSION }} · Windows / Android</p>
    </div>
  </section>
</template>

<style scoped>
.hero { min-height: 100vh; display: flex; align-items: center; justify-content: center; text-align: center; padding: var(--space-xl); background: linear-gradient(180deg, var(--bg-hero-start) 0%, var(--bg-hero-end) 100%); }
.hero-content { max-width: 800px; }
.hero-logo { width: 96px; height: 96px; margin-bottom: var(--space-lg); animation: scaleIn var(--transition-smooth) both; }
.hero-title { font-size: var(--font-size-3xl); font-weight: 700; color: var(--text-primary); margin-bottom: var(--space-md); letter-spacing: 2px; animation: fadeIn var(--transition-smooth) 0.1s both, slideUp var(--transition-smooth) 0.1s both; }
.hero-subtitle { font-size: var(--font-size-lg); color: var(--text-secondary); margin-bottom: var(--space-xl); line-height: 1.6; animation: fadeIn var(--transition-smooth) 0.2s both, slideUp var(--transition-smooth) 0.2s both; }
.hero-cta { font-size: var(--font-size-lg); padding: 14px 40px; border-radius: var(--radius-md); margin-bottom: var(--space-md); display: inline-block; animation: fadeIn var(--transition-smooth) 0.3s both, slideUp var(--transition-smooth) 0.3s both; }
.hero-version { font-size: var(--font-size-sm); color: var(--text-tertiary); animation: fadeIn var(--transition-smooth) 0.4s both; }
@media (max-width: 768px) { .hero-title { font-size: var(--font-size-2xl); } .hero-subtitle { font-size: var(--font-size-md); } .hero-cta { display: block; width: 100%; max-width: 320px; margin-left: auto; margin-right: auto; } }
@media (max-width: 480px) { .hero { padding: var(--space-md); } .hero-title { font-size: 2rem; } .hero-logo { width: 72px; height: 72px; } }
</style>
