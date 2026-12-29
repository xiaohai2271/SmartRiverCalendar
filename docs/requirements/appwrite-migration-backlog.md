# Appwrite 后端迁移与当前分支未完成需求台账

> 维护分支：`feature/appwrite-backend-migration`（从 `main@a4a50fc` / tag `v0.2.0` 切出）
> 最近盘点：2026-12-29

## 0. 当前基线与验证事实

- `origin/main` 与最新 GitHub Release 均为 `v0.2.0`；线上 Appwrite `app_releases` 最新版本为 **0.2.2**（含有效 `.sig` 签名）。
- 代码版本号已统一对齐为 **`0.3.0`**（2026-12-29 确认）；本地此前构建的 `0.2.3` 未签名 NSIS 包属于旧版本产物，不可直接当 `0.3.0` 发布。
- 线上三个入口健康可用：
  - API：<https://calendar-api.functions.app.menghuan.life/v1>（`/health` 返回 `UP`）
  - 官网：<https://calendar-web.sites.app.menghuan.life>
  - 控制台：<https://calendar-console.sites.app.menghuan.life>
- 单测现状（2026-12-29 本机实测全绿）：
  - `pnpm server:test`：14/14 通过
  - `pnpm web:test`：8/8 通过
  - `pnpm console:test`：37/37 通过
  - `pnpm test:run`：738 通过 / 1 跳过（远端冒烟默认跳过）

## 1. P0 — 合并与发布前必须闭环

| ID | 事项 | 现状与证据 | 完成标准 | 是否需人工决策/操作 |
|----|------|-----------|----------|---------------------|
| P0-1 | **提交并拆分 Appwrite 迁移改动** | 69 项改动仍全部未提交（原在受保护的 `main` 工作区，现已切到 `feature/appwrite-backend-migration`）。涵盖 `apps/` 三子工程、Rust API/同步/OAuth 改造、updater 迁移 | 剔除临时产物后按职责拆成多个中文 Angular Commit，推分支并提 PR 到 `main` | 否（可直接执行） |
| ~~P0-2~~ ✅ | **版本号策略统一（已定为 0.3.0）** | 根 `package.json`、`Cargo.toml`（含 `Cargo.lock`）、`tauri.conf.json`、`apps/{web,console,server}` 与 Function `package.json`、官网/控制台 `APP_VERSION`、两份 CHANGELOG 均已对齐 `0.3.0` | 已完成代码侧对齐；待随 P0-1 一并提交 | 已决策：`0.3.0` |
| P0-3 | **GitHub Actions 发布链路补 Secret** | `build.yml` 新增 `publish-appwrite` job 读取 `secrets.APPWRITE_API_KEY`，但仓库当前**只有 `TAURI_SIGNING_PRIVATE_KEY`，未配置 `APPWRITE_API_KEY`** | 在 GitHub 仓库 Secrets 配置 `APPWRITE_API_KEY`（可附 `vars.APPWRITE_ENDPOINT` / `APPWRITE_PROJECT_ID`） | **需配置远端 Secret** |
| P0-4 | **发布签名版 0.3.0 到 Appwrite 更新源** | 本地尚无 `0.3.0` 签名安装包（此前 `0.2.3` 未签名），线上 `download/latest` 仍指向 0.2.2 | 通过 CI 签名构建或本地使用签名私钥生成 `.sig`，执行 `pnpm release:publish` 发布 0.3.0；验证 `/v1/updater/windows/x86_64/0.2.0` 返回 `0.3.0`、`/v1/download/latest` 下载 0.3.0；线上官网/控制台重新部署以展示 `v0.3.0` | 依赖 P0-1 / P0-3 |

## 2. P1 — 线上功能与体验闭环

| ID | 事项 | 现状与证据 | 完成标准 | 是否需人工决策/操作 |
|----|------|-----------|----------|---------------------|
| P1-1 | **开启 Appwrite GitHub OAuth** | 2026-12-29 实测 OAuth URL 返回 `412 project_provider_disabled`；桌面端 GitHub 登录按钮与控制台 OAuth 均依赖它 | 在 GitHub OAuth App 配置回调 `https://app.menghuan.life/v1/account/sessions/oauth2/callback/github/6b32593800118b039205`，并在 Appwrite 控制台填入 ID/Secret 启用；网页与桌面 OAuth 全流程实测通过 | **需人工配置 GitHub OAuth App 与 Appwrite 后台** |
| P1-2 | **生产邮件 SMTP 与验证码策略** | 实例未开全局 SMTP；`REQUIRE_EMAIL_CODE=false`，未配 SMTP 时接口回显 `dev_code` | 配置 `SMTP_HOST/PORT/USERNAME/PASSWORD/EMAIL_FROM` 后设 `REQUIRE_EMAIL_CODE=true`、关闭 `dev_code` 回显并重部署 Function | **需 SMTP 账号凭据与是否强制验证码决策** |
| P1-3 | **Function `AES_KEY` 生产密钥** | README 说明未设置时使用默认密钥加密外部日历账号密码 | 生成 32 字节随机密钥写入 `.env.local` / Function 环境变量并重新部署（注意已存密文的兼容迁移） | 否（需注意旧密文兼容） |
| P1-4 | **清理旧自定义域名与文档残留** | README 声明不使用自定义域名，但运维手册第 5/6 节、域名迁移逻辑、旧 `web.sites`/`console.sites` 记录需一致性核对；`apps/server/README.md` 表数写「16 张」而命令注释写「14 张」 | 文档与 schema.mjs 表数量一致，旧域名仅保留在必要的自动迁移白名单中 | 否 |
| P1-5 | **弹窗跳转主窗口交互补齐** | `src/App.vue:271-291,366-369` 7 处 TODO：`createEvent` / `viewEvents` / `viewEventDetail` / `createTodo` / `viewTodos` 只路由跳转，未打开对应弹窗或预填日期；提醒 `view` 操作同样未完成 | 弹窗点击后能在主窗口定位日期并打开事件/待办创建或详情弹窗，补组件/单测 | 否 |
| P1-6 | **精简面板 region tracking（OpenSpec 7.x 残留）** | `src/composables/useCalendarPopup.ts:271,317` TODO：`start_tracking_popup_region` / `stop_tracking_popup_region`；`issue-19-simplified-calendar-popup` 尚余 7.3、8.3、10.3、10.4 四项未勾 | 核对 Rust 是否已有对应命令并接通；补齐设置交互、点击内部误隐藏验证与用户文档；完成后归档 OpenSpec | 否 |

## 3. P2 — 外部日历与历史欠账（需确认是否仍有效）

| ID | 事项 | 现状与证据 | 处理建议 |
|----|------|-----------|----------|
| P2-1 | 桌面 `commands.rs` 旧外部账号/同步命令桩 | `get_all_accounts`、`delete_account`、`sync_now`、`sync_all`、`get_sync_status`、`set_sync_interval` 返回空列表/模拟成功；`create_external_event` 的 Exchange 分支直接报「暂不支持创建事件」。需先确认前端是否仍调用这些命令（还是已走 Repository/SyncEngine） | 先排查调用方；无调用则删除或标注废弃，有调用则接真实实现 |
| P2-2 | GitHub Issue #80：SQLCipher 数据库加密 | OPEN，标签 `enhancement` `V0.2.0`，当前 SQLite 仍明文；代理密码明文存储问题也在 issue 描述中 | 保持 OPEN，单独立项评估密钥丢失/回退兼容风险 |
| P2-3 | GitHub Issue #58：三端账户模型与意见反馈 | OPEN。第 4 点「问题/意见反馈（高优先级）」至今无对应实现；第 1~3 点「本地/远程账户徽标、Web 未登录只读」与现有 Web 强制登录能力需对照 | 拆分「意见反馈入口」为独立 issue/迭代，其余确认是否已被现有架构覆盖 |
| P2-4 | GitHub Issue #57：主题切换与付费试用主题 | OPEN。基础明暗主题已有，动森主题与付费试用未实现 | 保持 OPEN，非当前迁移阻塞项 |

## 4. 分支、PR 与 OpenSpec 治理清单（2026-12-29 第二轮已执行）

### 4.1 分支与 PR（已完成清理与规则落地）

- **远端分支（GitHub 实测）**：目前**只剩 `main` 一个分支**。已删除 `release/v0.2.0`、`feature/v0.2.0-stabilize-release`、`feature/test-engineering-v2` 以及全部 10 个 dependabot 分支（对应 10 个积压 PR 已全部评论关闭并自动删分支——失败根因是 CI 装 pnpm 9 与 pnpm-workspace.yaml 的 overrides 不兼容）。
- **代码零丢失保护**：
  - 本地归档 tag：`archive/test-engineering-v2-local`（8e8f961，含未推送 9 提交）、`archive/test-engineering-v2-rebased`（14bf13c），远端已推送 `archive/test-engineering-v2-remote`（9ad6f95）、`archive/v0.2.0-stabilize`（96e3a37）。
- **本地分支**：只剩 `main` 与当前工作分支 `feature/appwrite-backend-migration`；残留工作树已移除，失效的 remote-tracking 引用已清理。
- **GitHub 平台保护已开启**：
  - `main` 分支保护：禁止直推（需 PR，0 审批人数强制但不阻塞自动化合并）、`enforce_admins=true`、禁止 force push、禁止删除分支；必过检查：`分支与版本规范`、`单元测试 (Vitest)`、`Web 端 E2E (Playwright)`。
  - 仓库开启 `delete_branch_on_merge: true`（PR 合并后自动删除源分支）。
- **规则与脚本已建立**：
  - 规则文档：`docs/version-and-branching.md`（分支命名、SemVer 升版与版本同步点、PR 门禁、Release SOP、Secrets 与依赖升级规则），并在 `AGENTS.md` 核心约束引用。
  - 校验脚本：`scripts/verify-release.mjs`（`pnpm verify:release`）、`scripts/verify-branch.mjs`（`pnpm verify:branch`）及 `scripts/verify-scripts.test.mjs`。
  - CI 修复：`test.yml` / `build.yml` 统一 pnpm 10 与 `packageManager: pnpm@10.22.0`、Node 22；`build.yml` 新增 `verify-release` 前置 job，修复手动触发把分支名当版本号问题，新增 `publish_appwrite` 显式开关与 `APPWRITE_API_KEY` 存在性检查；新增 `.github/dependabot.yml`（月度、限额、大版本忽略）。

### 4.2 OpenSpec 归档核对（已处理）

| 原目录 | 处置结果 |
|------|----------|
| `calendar-identity-switch`（35/35） | 已执行 `openspec archive --yes --skip-specs` → `openspec/changes/archive/2026-12-29-calendar-identity-switch` |
| `issue-5-context-menu` | 已执行 `openspec archive --yes --skip-specs` → `openspec/changes/archive/2026-12-29-issue-5-context-menu` |
| `desktop-oauth-login`（0/37） | 原多 provider 提案最终已被 **Appwrite 原生 OAuth2 Token 直连 + `/auth/oauth-exchange`** 方案取代（用户决策 OAuth 全部走 Appwrite 原生/SDK），按取代归档至 `openspec/archive/desktop-oauth-login-superseded`（附 SUPERSEDED.md 说明） |
| `web-sso-same-domain`（70/84） | 同根域 Cookie 前提已过期，移至 `openspec/archive/web-sso-same-domain-superseded`（附 SUPERSEDED.md），Web `hasSsoLogin` 已置为 `false` 关闭 Cookie 探测 |
| `issue-19-simplified-calendar-popup`（40/44） | 仅剩 7.3 / 8.3 / 10.3 / 10.4 正在 0.3.0 收尾中，完成后由主代理统一归档 |

## 5. 建议执行顺序（更新）

1. 等待 4 个代码实施代理完成并做跨端契约对齐（`batch/sync` 失败明细、OAuth `session_id`、删除的 Tauri 命令注册一致）→ 全量质量门禁（Rust + 前端 + 子工程 + 构建 + E2E）全绿。
2. 分批中文 Commit 提交 `feature/appwrite-backend-migration` 并推送到 GitHub，提 PR 到受保护的 `main`，等 CI 3 项必过检查全绿后合并（自动删除源分支）。
3. 配置 `APPWRITE_API_KEY` Secret（可用本地 `.env.local` 的 key 写入）→ 在 `main` 上打 `v0.3.0` tag 触发签名构建、GitHub Release 与 Appwrite 自动更新源发布。
4. 本地重新部署 Function、官网与控制台站点，跑线上冒烟测试与 updater/download 验证。
5. P1 线上凭据配置（GitHub OAuth Provider 启用、SMTP/AES_KEY）由用户在控制台填入凭据后完成。
