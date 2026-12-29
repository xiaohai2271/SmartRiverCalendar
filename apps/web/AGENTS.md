# 前端知识库（纯静态官网）

小河日历官网 — 纯静态展示站（Vue 3 + Vite + TypeScript），Fluent Design CSS Token 系统。
**本站不包含任何登录、鉴权、用户控制台或业务 API 调用。** 登录、注册、OAuth 回调、桌面端授权、用户资料、第三方日历与回收站均位于独立的控制台应用（`apps/console`，部署于 `https://calendar-console.sites.app.menghuan.life`）。

## 入口链路

`index.html` → `main.ts`（`global.css` → `style.css` → `createApp(App).mount('#app')`，无 Pinia / 无 Router）→ `App.vue` → `PublicLayout.vue`（SiteHeader + HomeView + SiteFooter）。

⚠️ `style.css` 是空 Vite scaffold 文件，禁止写入任何样式。

## 页面与组件

- `views/HomeView.vue`：组合 `HeroSection`、`FeatureSection`、`ScreenshotGallery`、`DownloadSection` 四个纯展示区块
- `components/SiteHeader.vue`：
  - 品牌标识、页内锚点（功能 / 预览 / 下载）与亮暗主题切换
  - “登录”（`${CONSOLE_URL}/login`）与“用户控制台”（`${CONSOLE_URL}`）均为外链 `<a>`，默认 `https://calendar-console.sites.app.menghuan.life`
- `components/SiteFooter.vue`：页内锚点与控制台外链（不加 GitHub 链接，软件不开源）
- `constants.ts`：
  - `APP_VERSION`（与根 `package.json` 版本对齐）
  - `CONSOLE_URL` / `CONSOLE_LOGIN_URL`：读取 `VITE_CONSOLE_URL`（默认 `https://calendar-console.sites.app.menghuan.life`）
  - `DOWNLOAD_URL`：读取 `VITE_DOWNLOAD_URL`（默认 `https://calendar-api.functions.app.menghuan.life/v1/download/latest`，由 API Function 302 重定向到最新 Windows 安装包，支持 `.msi` / `.exe`）

## 样式系统

```
tokens.css (:root 自定义属性 + [data-theme="dark"] 暗色覆盖 + 3 keyframes + .fluent-card/.fluent-button)
  ↑ @import
global.css (reset + body + scrollbar + section padding + .container)
  ↑ import in main.ts
  ↓ scoped <style> per component
```

- 所有颜色/间距/字号/圆角/阴影/过渡必须用 `var(--xxx)`，禁止硬编码
- 3 个动画：`fadeIn`、`slideUp`、`scaleIn`
- 亮暗模式通过 `data-theme` 属性切换，持久化 key 为 `river-calendar-theme`（`composables/useTheme.ts`）

## 认证与 API

- 本站**无认证逻辑、无 Token 存储、无 axios / Appwrite 依赖**。
- 仅通过 `<a href>` 外链跳转到独立控制台站点，以及通过 `<a href>` 指向 API Function 的 `/download/latest` 下载最新版本。

## 关键配置

| 文件 | 备注 |
|------|------|
| `vite.config.ts` | `base: '/'`、`strictPort: true`（3002 端口）、`host: '0.0.0.0'`，纯静态无后端代理 |
| `tsconfig.json` | strict + `types: ["vite/client"]`，`noUnusedLocals` / `noUnusedParameters` |
| `index.html` | UTF-8 中文标题与 og 标签，含 Umami 分析脚本（`cloud.umami.is`），修改时必须保留 |
| `nginx.conf` | 纯静态文件服务（SPA fallback），无 `/v1` 或 `/caldav` 反代 |
| `.env.development` / `.env.production` | `VITE_CONSOLE_URL`、`VITE_DOWNLOAD_URL` |

## 命令

```bash
pnpm web:dev      # 根目录执行：开发服务器 → http://localhost:3002
pnpm web:build    # 根目录执行：vue-tsc && vite build → dist/
pnpm web:test     # 根目录执行：vitest run（组件测试见 src/__tests__/home.spec.ts）
```

## 反模式（禁止）

- 在 `apps/web` 内添加登录页、auth store、axios、Appwrite SDK 或 Pinia（这些属于 `apps/console`）
- 使用 `as any` / `@ts-ignore`
- 修改 `style.css` 或删除 `index.html` 中的 Umami 脚本
- 修改 `vite.config.ts` 的 `base` 为非 `/` 的值
- 页脚加 GitHub 链接（软件不开源）
