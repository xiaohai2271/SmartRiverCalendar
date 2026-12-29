export const APP_VERSION = 'v0.3.0'

/** 控制台站点地址（登录、注册与用户管理均在独立控制台站点完成） */
export const CONSOLE_URL = (import.meta.env.VITE_CONSOLE_URL || 'https://calendar-console.sites.app.menghuan.life').replace(/\/+$/, '')

/** 控制台登录页地址 */
export const CONSOLE_LOGIN_URL = `${CONSOLE_URL}/login`

/** 最新版本下载地址（API Function 302 重定向到最新 Windows 安装包） */
export const DOWNLOAD_URL = import.meta.env.VITE_DOWNLOAD_URL || 'https://calendar-api.functions.app.menghuan.life/v1/download/latest'
