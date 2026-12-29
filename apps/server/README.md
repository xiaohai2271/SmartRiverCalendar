# 小河日历 Appwrite 后端运维手册（apps/server）

本目录承载原 `CalenderWeb` Spring Boot 后端在自建 **Appwrite 2.8** 上的完整替代实现。
所有凭证通过根目录 `.env.local`（已 gitignore）或环境变量提供，**仓库内不包含任何真实 API Key**。

## 1. 架构与能力复用总览

| 模块 | 实现方式 | 复用 Appwrite 能力 |
|------|----------|--------------------|
| 用户与密码哈希 | Appwrite 托管 Users（Argon2id 密码哈希） | Users API、Account `sessions/email` 密码校验 |
| 业务 Token | Function 签发 HS256 JWT（2h）+ 可撤销轮换 Refresh Token（30 天），并发刷新通过 kv_store 60 秒幂等回放窗口防误伤 | `refresh_tokens` 表存储哈希用于撤销与重放检测，`kv_store` 存短期幂等回放缓存 |
| 网页 OAuth | `apps/console` 使用 `account.createOAuth2Session` 跳转 | Appwrite 原生 OAuth2 Provider（当前支持 GitHub） |
| 桌面端 OAuth 登录 | 桌面端发起 Appwrite 原生 OAuth2 Token 授权 → 浏览器回跳桌面 `127.0.0.1` 临时监听取得 `tokenId`/`secret` → 调 `/auth/oauth-exchange` 换取业务 Token | Appwrite 原生 OAuth2 Token（`/account/tokens/oauth2/{provider}`）+ 原生会话兑换 |
| 日历/事件/待办/回收站/节假日/设置/批量同步 | `functions/api` REST 接口，响应 `{ code, message, data }` 兼容桌面 Rust 与 Web Repository | TablesDB（16 张表，行级权限 `rowSecurity`） |
| 头像存储 | Function 内 multipart 解析后上传 Bucket | Storage `avatars` Bucket（公开读，上限 2MB） |
| 外部日历同步 | CalDAV（客户端 PROPFIND/REPORT 拉取外部服务器）、Exchange EWS SOAP、Microsoft Graph REST | TablesDB 存储账号/事件 + Function `schedule` 每 30 分钟定时同步 |
| 软件自动更新 | `GET /v1/updater/{target}/{arch}/{current_version}` 返回 Tauri Updater JSON | TablesDB `app_releases` + Storage `releases` Bucket（≤300MB） |
| 官网安装包下载 | `GET /v1/download/latest` 302 重定向 | Appwrite Storage 文件下载直链 |

### 关于 CalDAV 服务端的取舍

原 Spring Boot 后端对外提供 CalDAV 协议服务端（供 Thunderbird 等客户端订阅本系统）。
实测 Appwrite 2.8 运行时会在入口处拒绝 `PROPFIND`/`REPORT`/`MKCALENDAR` 方法（函数代码不会执行，返回 500），
因此按决策**砍掉对外 CalDAV 服务端**，并从控制台移除了 CalDAV 配置页面。
用户连接 **外部** CalDAV 服务器（如 iCloud、飞书日历）作为外部日历订阅的功能保留在“第三方日历”中。

## 2. 线上资源清单（项目 `6b32593800118b039205`）

- **API Function**：`$id = api`，`node-22` 运行时，入口 `src/main.js`，零外部 npm 依赖（容器内 `commands` 为空），`timeout: 120s`，`schedule: "*/30 * * * *"`。
  - Appwrite 自动分配域名：`https://calendar-api.functions.app.menghuan.life`（Function ID 为 `api`，TLS 证书匹配 `*.functions.app.menghuan.life` 通配符，开箱即用）。
  - 路由同时兼容 `/v1/*`、`/api/v1/*`、`/api/*` 三种前缀以及根路径 `/health`。
- **静态官网（Appwrite Sites）**：`siteId = web`，默认域名 `https://calendar-web.sites.app.menghuan.life`。
- **用户控制台（Appwrite Sites）**：`siteId = console`，默认域名 `https://calendar-console.sites.app.menghuan.life`。
- **Web Platform 白名单**：已包含 `localhost`、`127.0.0.1`、`calendar-console.sites.app.menghuan.life`、`calendar-web.sites.app.menghuan.life`（OAuth 跳转与跨域 Cookie 必需）。

### 域名约定（统一使用 Appwrite 自带域名）

所有端（`.exe` 桌面端、官网、控制台）统一使用 Appwrite 自动分配并已签发证书的域名（`*.functions.app.menghuan.life`、`*.sites.app.menghuan.life`），**不使用自定义域名**。
桌面端若检测到本地 SQLite `app_settings` 或浏览器 `localStorage` 中残留旧版生产地址，会自动迁移到上述默认地址并回写。

## 2.1 桌面 `.exe` 客户端适配说明

| 模块 | 适配情况 |
|------|----------|
| 默认地址与旧配置迁移 | Rust `src-tauri/src/api/config.rs` 默认 `DEFAULT_API_URL=https://calendar-api.functions.app.menghuan.life/v1`、`DEFAULT_PLATFORM_URL=https://calendar-console.sites.app.menghuan.life`；自动迁移 SQLite 中的旧生产地址并去除末尾 `/` |
| 密码登录/注册 | 前端仍通过 `/auth/public-key` 用 RSA-OAEP-SHA256 加密密码；Rust `auth.repo.ts` 改用 `invoke` 直接透传真实错误信息（如“邮箱或密码错误”“密码复杂度不足”） |
| 自动刷新 Token | `HttpClient` 401 自动调用 `/auth/refresh` 并重试原请求（已用 Rust 原生 reqwest 实测通过） |
| 事件/待办 CRUD | Rust `RealApiClient` 请求带 `raw_array=1&client=rust`，Function 返回兼容 `EventDTO`（ISO 时间、`is_all_day`）和 `TodoDTO`（`is_completed`、数字优先级）的裸数组 |
| 桌面云同步 `/batch/sync` | 响应 `data` 为 `{ server_changes, sync_token, server_time, failed, failed_count }`；`failed` 非空时仍返回 HTTP 200 + `code: 0` 但携带失败明细 `[{ id?, client_id?, type, reason }]`，客户端必须据此保留本地 `sync_log` 对应项。更新/删除仅按明确远端 id（`server_id`/`remote_id`/`num_id`/`external_id` 数字值，或 `updated` 中无上述字段时的 `item.id` 匹配本用户 `num_id`）定位，绝不按裸 `client_id` 或本地自增 ID 猜测覆盖跨设备记录；`calendars` 表仅有 `client_id` 列、无 `external_id` 列（`events`/`todos` 的 `external_id` 用于外部日历 UID） |
| 桌面 GitHub OAuth | 桌面端本地监听 `http://127.0.0.1:<port>/callback`，浏览器直接打开 Appwrite 原生 OAuth2 Token 地址完成 GitHub 授权并回跳取得 `tokenId`/`secret`，再调用 `POST /auth/oauth-exchange` 换取业务 Token；不再经过控制台 `/client-login` 或 `/auth/client/session` 中转（0.3.0 起已移除） |
| 头像与外部图片 CSP | `tauri.conf.json` 的 `img-src` 与 `connect-src` 已放行 `https://app.menghuan.life` 与 `https://calendar-api.functions.app.menghuan.life` |
| 自动更新 | updater endpoint 已改为 `.../v1/updater/{{target}}/{{arch}}/{{current_version}}`，去掉 UpgradeLink `X-AccessKey`。更新包 `.sig` 需使用 CI Secrets 中的 `TAURI_SIGNING_PRIVATE_KEY` 签名；本地无签名私钥时仅构建未签名的 NSIS 安装包用于本地安装测试 |

## 3. 常用命令（在仓库根目录执行）

> 本地执行脚本前，确保根目录 `.env.local` 已配置：
> `APPWRITE_ENDPOINT=https://app.menghuan.life/v1`、`APPWRITE_PROJECT_ID=...`、`APPWRITE_API_KEY=...`

```bash
pnpm install            # 安装 monorepo 全部依赖

pnpm appwrite:provision # 幂等初始化：16 张表/列/索引、2 个 Bucket、Function 元数据、API 域名、Web Platform 白名单
pnpm appwrite:deploy    # 打包 functions/api 为 .tar.gz 上传部署并等待激活
pnpm appwrite:smoke     # 对线上 API 跑 16 项真实端到端冒烟测试

# 部署静态站点到 Appwrite Sites（本地构建 dist 后上传）
node apps/server/scripts/deploy-sites.mjs all       # 同时部署官网和控制台
node apps/server/scripts/deploy-sites.mjs web       # 仅部署官网
node apps/server/scripts/deploy-sites.mjs console   # 仅部署控制台
node apps/server/scripts/cleanup-smoke-data.mjs     # 清理冒烟测试产生的临时用户与数据
```

## 4. Function 环境变量说明

Function 容器内使用**非保留变量名**读取管理凭证（避开 Appwrite 保留的 `APPWRITE_` 前缀）：

| 变量名 | 用途 |
|--------|------|
| `API_ADMIN_ENDPOINT` / `API_ADMIN_PROJECT_ID` / `API_ADMIN_KEY` | Function 内部访问 TablesDB/Users/Storage 的管理端参数（由 provision 自动同步 `.env.local` 的值） |
| `JWT_SECRET` | 可选，自定义业务 JWT HMAC 密钥（≥32 字符）。未设置时自动持久化到 `kv_store` 表 |
| `AES_KEY` | 可选，外部日历账号密码 AES-256-GCM 密钥（32 字节字符串）。未设置时用默认密钥，**生产建议配置** |
| `REQUIRE_EMAIL_CODE` | 是否强制要求注册/重置验证码，默认 `false` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USERNAME` / `SMTP_PASSWORD` / `EMAIL_FROM` | 可选，自定义 SMTP 发信服务器（配置后 `/auth/email/send-code` 真正发信） |
| `CONSOLE_URL` / `SITE_URL` | 对外站点链接 |
| `EXTRA_ALLOWED_ORIGINS` | 可选，逗号分隔的额外 CORS 允许来源。默认仅放行控制台/官网域名、`localhost:3001`、`localhost:5173`、`127.0.0.1:5173`、`tauri://localhost`、`http://tauri.localhost`；非白名单 Origin 不返回 `Access-Control-Allow-Origin`，预检返回 403 |
| `ALLOW_INSECURE_TLS` | 默认关闭（Function 访问 Appwrite 管理 API 默认校验 TLS 证书）；仅在自签证书调试时显式设为 `true` |

### 认证与 Cookie 约定（0.3.0 起）

- **主认证方式为响应体 token + `Authorization: Bearer`**（Web/Console 存于 sessionStorage/localStorage，桌面存于 Rust TokenStore）。
- 登录/注册/刷新响应**不再下发半截 `access_token` Cookie**（Appwrite `res.send` 的 headers 不支持同名多数组）；`logout`/`reset-password` 仅返回一条完整的 `refresh_token=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure` 清除 Cookie，与 Cookie 属性保持一致。
- `/auth/refresh` 同时支持从 `body.refresh_token` 或 `Cookie.refresh_token` 读取；并发同一 token 请求幂等返回同一份新 token，登出后旧 token 的幂等缓存立即失效。
- 非 `ApiError` 的服务端内部异常对外固定返回 HTTP 200 + `{ code: 50001, message: '服务器内部错误', data: null }`（兼容桌面 `handle_response` 与 Web `api-client` 的 200+业务码解析），详细堆栈仅写入 Function 日志。

### 定时任务与外部同步

- `schedule`（`*/30 * * * *`）：3 并发 worker 池同步外部账号，单账号预算 50s，函数总预算 80s，超时/超额账号计入 `skipped_accounts`；查询/同步失败如实写入 `errors` 并返回 `success: false`。
- 物理清理仅在 UTC `03:00 <= 分钟 < 30` 窗口执行（每天最多一次），且仅在 `deleteRow` 真实成功返回 `true` 时累加清理计数。
- 外部同步创建的日历/事件/同步状态行均写入归属 Appwrite `user_id` 的 `read/update/delete("user:<uid>")` 行权限；外部拉取日历/事件失败直接报错（`/sync/external-calendars` 与 `/sync/external-events` 返回 HTTP 502 + 非 0 业务码），绝不伪装为空数组覆盖本地数据。

设置可选环境变量方式：写入根目录 `.env.local`（`provision.mjs` 会自动收集上述非保留变量推送到 Function 并触发重建），或在 Appwrite 控制台手动添加后运行 `pnpm appwrite:deploy`（不带 `--with-variables` 覆盖语义，保留远端现有变量）。

## 5. 邮箱验证码与找回密码说明

当前实例未开启全局 SMTP（`POST /account/tokens/email` 返回 `SMTP disabled`），因此：
- 默认 `REQUIRE_EMAIL_CODE=false`：账号密码注册直接成功；`/auth/email/send-code` 会生成 6 位验证码并保存哈希，在未配置 SMTP 时返回 `data.dev_code`（方便联调测试），生产部署邮件后应设置 `REQUIRE_EMAIL_CODE=true` 并清空 dev 回显。
- 若配置了 `SMTP_HOST` 等参数，Function 内置了零依赖 SMTP 客户端（支持 465 SSL 与 STARTTLS），无需额外安装依赖。
- `POST /auth/reset-password` 同时支持 6 位验证码重置和 Appwrite Recovery `user_id` + `secret` 模式。

## 6. 开启 Appwrite GitHub OAuth（一次性配置）

前端与后端 OAuth 兑换逻辑已完成，但当前 Appwrite 项目的 GitHub Provider 处于未启用状态（访问 OAuth URL 返回 `412 project_provider_disabled`）。开启步骤：

1. 在 GitHub → Settings → Developer settings → OAuth Apps 创建应用：
   - Homepage URL：`https://calendar-console.sites.app.menghuan.life`
   - Authorization callback URL：`https://app.menghuan.life/v1/account/sessions/oauth2/callback/github/6b32593800118b039205`（以 Appwrite 控制台 Auth → Providers → GitHub 面板显示的回调地址为准）
2. 在 Appwrite 控制台 → Auth → Settings → OAuth2 Providers 找到 **GitHub**，填入 `App ID (Client ID)` 与 `App Secret` 并启用。
3. 网页端点击 GitHub 登录即可通过 `account.createOAuth2Session` 跳转到 Appwrite OAuth，回跳 `/auth/callback`（query 携带 `userId` 与 `secret`）后由 `POST /auth/oauth-exchange` 自动兑换 Token。
4. 桌面端使用 Appwrite OAuth2 Token 地址（`/account/tokens/oauth2/github`）回跳到本机 `http://127.0.0.1:<port>/callback`（携带 `tokenId` 与 `secret`），随后同样调用 `POST /auth/oauth-exchange`（body `{ user_id: tokenId, secret }`）换取业务 Token。`localhost` 与 `127.0.0.1` 均已包含在 Appwrite Web Platform 白名单内（见第 2 节），可支持桌面本地回跳。

## 7. 软件发布与自动更新

- 客户端配置：`src-tauri/tauri.conf.json` 中 `plugins.updater.endpoints` 已指向 `https://calendar-api.functions.app.menghuan.life/v1/updater/{{target}}/{{arch}}/{{current_version}}`，保留原 minisign 公钥验签（签名由发布时 `.sig` 文件提供）。
- CI 自动发布：`.github/workflows/build.yml` 的 `publish-appwrite` job 会在 Release / 手动构建成功后，递归扫描产物上传至 `releases` Bucket 并写入 `app_releases` 表。**需在 GitHub 仓库 Secrets 中配置 `APPWRITE_API_KEY`**（可选在 Variables 配置 `APPWRITE_ENDPOINT`、`APPWRITE_PROJECT_ID`）。
- 本地手动发布：

```bash
pnpm release:publish --dir dist-ci-windows --version 0.3.0 --notes "更新说明"
```

## 8. 测试

```bash
pnpm test:run      # 主仓库全部单测（默认跳过联网测试）
pnpm web:test      # 纯静态官网组件测试（8 项）
pnpm console:test  # 用户控制台测试（37 项）
pnpm server:test   # 服务端纯逻辑测试（25 项）

# 真实联调测试（访问已部署的 Appwrite Function，勿在离线环境开启）
SMOKE_REMOTE=1 npx vitest run src/__tests__/appwrite-web-repos.smoke.test.ts
```
