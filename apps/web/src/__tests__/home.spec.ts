import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import App from '../App.vue'
import HomeView from '../views/HomeView.vue'
import SiteHeader from '../components/SiteHeader.vue'
import DownloadSection from '../components/DownloadSection.vue'
import { APP_VERSION, CONSOLE_LOGIN_URL, CONSOLE_URL, DOWNLOAD_URL } from '../constants'
import rootPkg from '../../../../package.json'

describe('纯静态官网首页', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    document.body.style.overflow = ''
  })

  afterEach(() => {
    document.body.style.overflow = ''
    vi.unstubAllEnvs()
  })

  it('App 直接渲染 PublicLayout 与首页展示内容，不包含登录表单或用户菜单', () => {
    const wrapper = mount(App)

    expect(wrapper.find('.site-header').exists()).toBe(true)
    expect(wrapper.find('.hero-title').text()).toBe('小河日历')
    expect(wrapper.find('.site-footer').exists()).toBe(true)
    // 首页不提供登录表单，登录跳转外部控制台站点
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('.user-menu').exists()).toBe(false)
  })

  it('首页渲染核心功能卡片与 9 张截图预览', () => {
    const wrapper = mount(HomeView)

    const featureCards = wrapper.findAll('.feature-card')
    expect(featureCards.length).toBe(9)
    expect(featureCards[0]?.text()).toContain('多视图模式')

    const screenshotCards = wrapper.findAll('.screenshot-card')
    expect(screenshotCards.length).toBe(9)
    expect(screenshotCards[0]?.find('img').attributes('src')).toBe('/screenshots/home-view-light.png')
  })

  it('点击截图打开 Lightbox 预览，关闭后恢复页面滚动', async () => {
    const wrapper = mount(HomeView)
    const firstCard = wrapper.find('.screenshot-card')

    await firstCard.trigger('click')
    expect(wrapper.find('.lightbox-overlay').exists()).toBe(true)
    expect(wrapper.find('.lightbox-image').attributes('src')).toBe('/screenshots/home-view-light.png')
    expect(document.body.style.overflow).toBe('hidden')

    await wrapper.find('.lightbox-close').trigger('click')
    expect(wrapper.find('.lightbox-overlay').exists()).toBe(false)
    expect(document.body.style.overflow).toBe('')
  })

  it('下载区域默认指向 API Function 的 /download/latest，并展示 v0.2.0 与 Windows 安装版说明', () => {
    const wrapper = mount(DownloadSection)

    const link = wrapper.find('a.download-btn')
    expect(link.attributes('href')).toBe('https://calendar-api.functions.app.menghuan.life/v1/download/latest')
    expect(link.attributes('href')).toBe(DOWNLOAD_URL)
    expect(link.text()).toContain('Windows 安装版')
    expect(wrapper.find('.platform-version').text()).toContain(APP_VERSION)
    expect(APP_VERSION).toBe(`v${rootPkg.version}`)
  })

  it('支持通过环境变量自定义下载地址与控制台地址（去除末尾斜杠）', async () => {
    vi.stubEnv('VITE_DOWNLOAD_URL', 'https://example.com/custom/latest')
    vi.stubEnv('VITE_CONSOLE_URL', 'https://console.example.com/')
    vi.resetModules()

    const mod = await import('../constants')
    expect(mod.DOWNLOAD_URL).toBe('https://example.com/custom/latest')
    expect(mod.CONSOLE_URL).toBe('https://console.example.com')
    expect(mod.CONSOLE_LOGIN_URL).toBe('https://console.example.com/login')
  })

  it('Header 的登录与用户控制台链接均指向控制台站点，且没有本地 /login 路由链接', () => {
    const wrapper = mount(SiteHeader)

    const loginLink = wrapper.find('a.login-link')
    expect(loginLink.attributes('href')).toBe(CONSOLE_LOGIN_URL)
    expect(loginLink.attributes('href')).toBe(`${CONSOLE_URL}/login`)

    const consoleLink = wrapper.find('a.console-link')
    expect(consoleLink.attributes('href')).toBe(CONSOLE_URL)
    expect(consoleLink.text()).toBe('用户控制台')
  })

  it('移动端菜单可展开并包含跳控制台的登录链接', async () => {
    const wrapper = mount(SiteHeader)
    expect(wrapper.find('.mobile-menu').exists()).toBe(false)

    await wrapper.find('.hamburger-btn').trigger('click')
    expect(wrapper.find('.mobile-menu').exists()).toBe(true)
    const mobileConsoleLinks = wrapper.findAll('.mobile-nav-link')
    const hrefs = mobileConsoleLinks.map(l => l.attributes('href'))
    expect(hrefs).toContain(CONSOLE_LOGIN_URL)
    expect(hrefs).toContain(CONSOLE_URL)

    await wrapper.find('.hamburger-btn').trigger('click')
    expect(wrapper.find('.mobile-menu').exists()).toBe(false)
  })

  it('主题切换按钮可切换明暗主题并持久化到 localStorage', async () => {
    const wrapper = mount(SiteHeader)
    const initialTheme = document.documentElement.getAttribute('data-theme')

    await wrapper.find('.theme-toggle').trigger('click')
    const toggledTheme = document.documentElement.getAttribute('data-theme')
    expect(toggledTheme).not.toBe(initialTheme)
    expect(['light', 'dark']).toContain(toggledTheme)
    expect(localStorage.getItem('river-calendar-theme')).toBe(toggledTheme)
  })
})
