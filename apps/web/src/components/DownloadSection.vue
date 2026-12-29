<script setup lang="ts">
import { APP_VERSION, DOWNLOAD_URL } from '../constants'
</script>

<template>
  <section class="download" id="download">
    <div class="container">
      <h2 class="section-title">下载小河日历</h2>
      <p class="section-desc">选择适合你的平台，开始高效的时间管理之旅</p>
      <div class="download-card fluent-card">
        <div class="platform-icon">🖥️</div>
        <h3 class="platform-name">Windows 安装版</h3>
        <p class="platform-version">{{ APP_VERSION }} · Windows 10/11</p>
        <a :href="DOWNLOAD_URL" class="download-btn fluent-button primary">下载 Windows 安装版</a>
        <p class="platform-note">提供 .msi 与 .exe 安装包，自动获取最新版本；本地优先离线可用</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.download { padding: var(--space-3xl) var(--space-xl); background: var(--bg-section); }
.section-title { text-align: center; font-size: var(--font-size-2xl); font-weight: 700; color: var(--text-primary); margin-bottom: var(--space-sm); }
.section-desc { text-align: center; font-size: var(--font-size-md); color: var(--text-secondary); margin-bottom: var(--space-2xl); }
.download-card { max-width: 480px; margin: 0 auto; padding: var(--space-2xl); text-align: center; }
.platform-icon { font-size: 48px; margin-bottom: var(--space-md); }
.platform-name { font-size: var(--font-size-xl); font-weight: 600; color: var(--text-primary); margin-bottom: var(--space-xs); }
.platform-version { font-size: var(--font-size-base); color: var(--text-secondary); margin-bottom: var(--space-lg); }
.download-btn { font-size: var(--font-size-lg); padding: 14px 48px; border-radius: var(--radius-md); margin-bottom: var(--space-md); display: inline-block; }
.download-btn:hover { transform: translateY(-1px); }
.platform-note { font-size: var(--font-size-sm); color: var(--text-tertiary); }
@media (max-width: 480px) { .download { padding: var(--space-2xl) var(--space-md); } .download-card { padding: var(--space-lg); } .download-btn { display: block; width: 100%; } .section-title { font-size: var(--font-size-xl); } }
</style>
