# 已按实际方案落地并取代原提案（SUPERSEDED）

- 原提案：`desktop-oauth-login`（多 provider `oauthLogin(provider)` + `OAuthLoginButton.vue` + `AuthStore.oauthStatus` 重构）
- 归档日期：2026-12-29（随 `v0.3.0` 重构收敛清理）

## 说明

原提案 `tasks.md` 的 37 项未勾选**不代表代码未写**，而是实际落地时改了实现路径，且用户最终明确决策「OAuth 全部走 Appwrite 原生能力（SDK），不再自建中转协议」：

| 原提案设想 | 最终落地方案（v0.3.0） |
|------------|------------------------|
| `IAuthRepository.oauthLogin(provider)` + `AuthStore.oauthLogin` | `IAuthRepository.loginWithOAuth(params)`（`src/platform/tauri/auth.repo.ts` 单次 `invoke('auth_oauth_start')` 直接返回 Token） |
| 新建 `OAuthLoginButton.vue` 并删除 `GithubLoginButton.vue` | 保留并改造 `src/components/profile/GithubLoginButton.vue`（移除模拟登录，接 `loginWithOAuth`） |
| 自建 Session/PKCE 后台轮询（或曾短暂实现的控制台 `/client-login` 中转） | **最终方案：Appwrite 原生 OAuth2 Token 直连**——桌面 Rust 在 `127.0.0.1:0` 起一次性本地监听并打开浏览器访问 Appwrite `/account/tokens/oauth2/github`（与官方 SDK `createOAuth2Token` 相同端点），授权回跳直接拿 `tokenId`/`secret`，调后端 `/auth/oauth-exchange`（内部即 Appwrite `/account/sessions/token`）换取业务 Token。网页与控制台统一使用官方 `appwrite` SDK `account.createOAuth2Session`。自建 `client_sessions` 读写、`/client-login` 页面与 PKCE 轮询模块均已删除。 |

- 原提案的剩余设想（WeChat/QQ 多 provider 统一按钮、`AuthStore.oauthStatus` 状态机）不属于 `v0.3.0` 范围，不再按原提案执行，故归档。
- **仍需线上配置项**：Appwrite 项目的 GitHub OAuth Provider 尚未在控制台填入 Client ID/Secret 启用（实测返回 `412 project_provider_disabled`）。启用后网页与桌面 OAuth 即可按原生流程直接跑通。
