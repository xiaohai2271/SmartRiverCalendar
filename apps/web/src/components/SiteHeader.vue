<script setup lang="ts">
import { ref } from 'vue'
import { useTheme } from '../composables/useTheme'
import { CONSOLE_LOGIN_URL, CONSOLE_URL } from '../constants'

const { isDark, toggleTheme } = useTheme()
const showMobileMenu = ref(false)

function toggleMobileMenu() {
  showMobileMenu.value = !showMobileMenu.value
}

function closeMobileMenu() {
  showMobileMenu.value = false
}
</script>

<template>
  <header class="site-header">
    <div class="header-container">
      <a href="/" class="brand">
        <svg class="brand-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="3" y="4" width="18" height="17" rx="2" stroke="currentColor" stroke-width="2"/>
          <line x1="3" y1="9" x2="21" y2="9" stroke="currentColor" stroke-width="2"/>
          <line x1="7" y1="2" x2="7" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="17" y1="2" x2="17" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <rect x="7" y="12" width="2" height="2" fill="currentColor"/>
          <rect x="11" y="12" width="2" height="2" fill="currentColor"/>
          <rect x="15" y="12" width="2" height="2" fill="currentColor"/>
          <rect x="7" y="16" width="2" height="2" fill="currentColor"/>
          <rect x="11" y="16" width="2" height="2" fill="currentColor"/>
        </svg>
        <span class="brand-text">小河日历</span>
      </a>
      <nav class="header-nav desktop-nav">
        <a href="#features" class="nav-anchor">功能</a>
        <a href="#screenshots" class="nav-anchor">预览</a>
        <a href="#download" class="nav-anchor">下载</a>
        <button class="theme-toggle" @click="toggleTheme" :title="isDark ? '切换浅色模式' : '切换深色模式'">
          <svg v-if="isDark" class="theme-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/>
          </svg>
          <svg v-else class="theme-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="5" fill="currentColor"/>
            <line x1="12" y1="1" x2="12" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="12" y1="21" x2="12" y2="23" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="1" y1="12" x2="3" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="21" y1="12" x2="3" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </button>
        <a :href="CONSOLE_LOGIN_URL" class="login-link">登录</a>
        <a :href="CONSOLE_URL" class="fluent-button primary console-link">用户控制台</a>
      </nav>
      <button class="hamburger-btn" @click="toggleMobileMenu" :aria-expanded="showMobileMenu">
        <svg v-if="!showMobileMenu" class="hamburger-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <line x1="3" y1="6" x2="21" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="3" y1="18" x2="21" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <svg v-else class="hamburger-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <line x1="18" y1="6" x2="6" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="6" y1="6" x2="18" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </button>
    </div>
    <div v-if="showMobileMenu" class="mobile-menu" @click.self="closeMobileMenu">
      <div class="mobile-menu-content">
        <button class="mobile-theme-toggle" @click="toggleTheme">
          <svg v-if="isDark" class="theme-icon-large" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/>
          </svg>
          <svg v-else class="theme-icon-large" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="5" fill="currentColor"/>
            <line x1="12" y1="1" x2="12" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="12" y1="21" x2="12" y2="23" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="1" y1="12" x2="3" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="21" y1="12" x2="3" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
          <span>{{ isDark ? '深色模式' : '浅色模式' }}</span>
        </button>
        <a href="#features" class="mobile-nav-link" @click="closeMobileMenu">核心功能</a>
        <a href="#download" class="mobile-nav-link" @click="closeMobileMenu">下载应用</a>
        <a :href="CONSOLE_LOGIN_URL" class="mobile-nav-link" @click="closeMobileMenu">登录</a>
        <a :href="CONSOLE_URL" class="mobile-nav-link primary" @click="closeMobileMenu">用户控制台</a>
      </div>
    </div>
  </header>
</template>

<style scoped>
.site-header { position: sticky; top: 0; z-index: 100; height: 56px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); backdrop-filter: blur(10px); }
.header-container { max-width: 1200px; height: 100%; margin: 0 auto; padding: 0 var(--space-xl); display: flex; align-items: center; justify-content: space-between; }
.brand { display: flex; align-items: center; gap: var(--space-sm); font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); text-decoration: none; transition: color var(--transition-fast); }
.brand:hover { color: var(--accent-color); }
.brand-icon { width: 28px; height: 28px; color: var(--accent-color); }
.brand-text { display: block; }
.header-nav { display: flex; align-items: center; gap: var(--space-md); }
.nav-anchor { color: var(--text-secondary); font-size: var(--font-size-base); text-decoration: none; transition: color var(--transition-fast); }
.nav-anchor:hover { color: var(--accent-color); }
.login-link { color: var(--text-primary); font-size: var(--font-size-base); font-weight: 500; text-decoration: none; padding: var(--space-xs) var(--space-sm); transition: color var(--transition-fast); }
.login-link:hover { color: var(--accent-color); }
.console-link { text-decoration: none; white-space: nowrap; }
.theme-toggle { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; padding: 0; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); cursor: pointer; transition: all var(--transition-fast); }
.theme-toggle:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.theme-icon { width: 18px; height: 18px; color: var(--text-secondary); }
.hamburger-btn { display: none; align-items: center; justify-content: center; width: 40px; height: 40px; padding: 0; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); cursor: pointer; transition: all var(--transition-fast); }
.hamburger-btn:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.hamburger-icon { width: 20px; height: 20px; color: var(--text-primary); }
.mobile-menu { display: none; position: absolute; top: 56px; left: 0; right: 0; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); box-shadow: var(--shadow-lg); animation: slideDown var(--transition-normal); }
.mobile-menu-content { display: flex; flex-direction: column; padding: var(--space-md); gap: var(--space-sm); }
.mobile-theme-toggle { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-md); background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); color: var(--text-primary); font-size: var(--font-size-base); cursor: pointer; transition: all var(--transition-fast); }
.mobile-theme-toggle:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.theme-icon-large { width: 20px; height: 20px; color: var(--text-secondary); }
.mobile-nav-link { display: flex; align-items: center; justify-content: center; padding: var(--space-md); color: var(--text-primary); font-size: var(--font-size-base); font-weight: 500; text-decoration: none; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); transition: all var(--transition-fast); }
.mobile-nav-link:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.mobile-nav-link.primary { background: var(--accent-color); border-color: var(--accent-color); color: var(--accent-button-text); }
.mobile-nav-link.primary:hover { background: var(--accent-hover); }
@keyframes slideDown { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
@media (max-width: 768px) { .header-container { padding: 0 var(--space-md); } .desktop-nav { display: none; } .hamburger-btn { display: flex; } .mobile-menu { display: block; } }
@media (max-width: 480px) { .header-container { padding: 0 var(--space-sm); } .brand-text { font-size: var(--font-size-md); } }
</style>
