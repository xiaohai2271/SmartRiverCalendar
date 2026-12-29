<script setup lang="ts">
import { CONSOLE_LOGIN_URL, CONSOLE_URL } from '../constants'
</script>

<template>
  <footer class="site-footer">
    <div class="container">
      <nav class="footer-links" aria-label="底部导航">
        <a href="#features" class="footer-link">核心功能</a>
        <a href="#screenshots" class="footer-link">界面预览</a>
        <a href="#download" class="footer-link">立即下载</a>
        <a :href="CONSOLE_URL" class="footer-link">用户控制台</a>
        <a :href="CONSOLE_LOGIN_URL" class="footer-link">登录账号</a>
      </nav>
      <p class="footer-copy">© 2026 小河日历. All rights reserved.</p>
    </div>
  </footer>
</template>

<style scoped>
.site-footer { padding: var(--space-2xl) var(--space-xl); background: var(--bg-tertiary); border-top: 1px solid var(--border-color); }
.footer-links { display: flex; justify-content: center; flex-wrap: wrap; gap: var(--space-lg); margin-bottom: var(--space-md); }
.footer-link { color: var(--text-secondary); font-size: var(--font-size-sm); text-decoration: none; transition: color var(--transition-fast); }
.footer-link:hover { color: var(--accent-color); }
.footer-copy { font-size: var(--font-size-sm); color: var(--text-tertiary); text-align: center; }
</style>
