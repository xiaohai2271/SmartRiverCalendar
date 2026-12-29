# 用户控制台（apps/console）工作指南

本目录是小河日历**独立的用户控制台站点**（包名 `smartriver-console`），与纯静态官网 `apps/web` 分离部署。

## 基本约定

- 开发端口：`3001`（`strictPort: true`）；官网 `apps/web` 开发端口为 `3002`。
- 线上域名统一使用 Appwrite 自带域名：控制台 `https://calendar-console.sites.app.menghuan.life`、官网 `https://calendar-web.sites.app.menghuan.life`（证书由 Appwrite 自动签发）。官网地址通过 `VITE_SITE_URL` 注入。
- 路由入口 `/`：已登录跳转 `/console/profile`，未登录跳转 `/login`。
- 仅保留 `/auth/callback` 承接网页端 OAuth 回跳（使用官方 Appwrite SDK `account.createOAuth2Session` 发起，回跳参数 `userId`/`tokenId` + `secret` 经 `/auth/oauth-exchange` 换取业务 Token）。桌面端 OAuth 直连 Appwrite 原生 OAuth2 Token 回跳本机 `127.0.0.1` 监听，不再经过 `/client-login`（该页面已移除）。
- 已移除本系统作为 CalDAV 服务端的页面、路由、类型与组件；**保留第三方日历连接（Exchange / CalDAV 账号）**。

## 认证与 API

- **Appwrite 原生 SDK**：`src/services/appwrite.ts` 导出 `appwriteClient`、`account` 和常量。OAuth 使用 `account.createOAuth2Session({ provider: OAuthProvider.Github, success, failure })`。
- **业务 API Function**：`VITE_API_BASE_URL`（`https://calendar-api.functions.app.menghuan.life/v1`），请求头 `Authorization: Bearer <access_token>`（Function 签发的 HS256 短期 JWT；同时兼容直接传 Appwrite Session Secret）。
- **统一响应壳**：`{ code, message, data }`，`code === 0` 成功。业务错误统一抛 `ApiError(code, message)`，并挂载 `error.response = { data: { code, message } }` 兼容旧调用方。
- **Token 存储**：`localStorage` 的 `access_token` / `refresh_token`；`stores/auth.ts` 初始化时从 localStorage 恢复，40102/40103 触发自动刷新。
- **密码传输**：HTTPS 明文直接传给 API Function，**不使用 RSA 加密**（`services/rsa.ts` 已删除）。
- **OAuth 换会话**：`POST /auth/oauth-exchange`（body `{ user_id, secret }`）换取 `TokenResponse`。

## 样式与组件规范

遵守 `apps/web/AGENTS.md` 的 CSS 规范：

- 颜色、间距、字号、圆角、阴影、过渡统一使用 `var(--xxx)` token，禁止硬编码颜色。
- `src/style.css` 保持原样，不写入样式；不引入任何 UI 组件库。
- Vue 组件使用 `<script setup lang="ts">` 三段式，注释使用中文，禁止 `as any` / `@ts-ignore`。
- `index.html` 必须保留 Umami 统计脚本。

## 常用命令

```bash
pnpm --filter smartriver-console dev
pnpm --filter smartriver-console build
pnpm --filter smartriver-console test
```
