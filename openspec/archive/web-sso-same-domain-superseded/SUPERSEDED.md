# 已废弃归档说明（SUPERSEDED）

- 原提案：`web-sso-same-domain`（同根域 HttpOnly Cookie SSO）
- 废弃日期：2026-12-29（随 `v0.3.0` 重构收敛清理）
- 废弃原因：设计前提是主应用与 `RiverCalenderWeb` 处于同一根域、共享 HttpOnly Cookie。当前架构已迁移到自建 Appwrite 跨子域部署（API `calendar-api.functions.app.menghuan.life`、控制台 `calendar-console.sites.app.menghuan.life`），认证方式改为 `POST /auth/login` / `/auth/refresh` 签发短期 Bearer JWT（HS256）+ 可轮换 Refresh Token，由响应体返回 token 存于前端存储，**不再依赖跨站共享 Cookie 会话**。
- 代码处置：
  - Web 端 `capabilities.hasSsoLogin` 已调整为 `false`，初始化不再探测 Cookie SSO；
  - `IAuthRepository` 中的 `detectSsoSession` / `notifySsoEvent` / `subscribeSsoEvents` 仅作为接口兼容保留（返回未登录/本地广播），后续版本评估是否从接口中移除。
- 剩余 14 项未勾选任务（同根域手测、创建旧 SSO PR 等）不再执行，特此关闭。
