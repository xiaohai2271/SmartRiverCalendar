# 小河日历分支管理与版本发布规则

> 生效日期：2026-12-29（自 `v0.3.0` 起强制执行）
> 本文件是分支命名、版本号管理、PR 合并与版本发布的**唯一权威规则**。`AGENTS.md` 中的简版约定以本文件为准。

## 一、核心原则（红线）

1. **`main` 是唯一长期分支，受 GitHub 分支保护**：
   - 禁止直接向 `main` push（包括日常开发），所有变更必须通过 Pull Request 合入。
   - 禁止在本地 `main` 分支上直接写业务代码后暂留未提交改动；任何开发前先 `git switch -c feature/...`。
2. **没有 `master` / `develop` / 长期 `release/*` 分支**：
   - 仓库唯一默认分支是 `main`。
   - `release/vX.Y.Z` 只允许在正式封版期短暂存在，打 tag 并发布后**必须删除本地与远端分支**。
3. **分支即用即删**：
   - 仓库已开启 `delete_branch_on_merge: true`，PR 合并到 `main` 后 GitHub 自动删除源分支。
   - 本地合并后执行 `git branch -d <branch>` 删除本地分支。
   - 废弃分支若含未合入代码，先用 `archive/<名称>` 归档 tag 指向最后提交（本地与远端各一份），再删除分支，确保零代码丢失。
4. **禁止派生平行分支**：不再使用 `-rebased`、`-v2`、`-backup`、`-old` 派生新分支。历史分支需要重做时，先归档旧分支再从最新 `origin/main` 切新分支。

## 二、分支命名与生命周期规范

| 分支前缀 | 格式与示例 | 来源基线 | 目标合并分支 | 生命周期 |
|----------|------------|----------|--------------|----------|
| `main` | `main`（唯一） | — | — | 永久保留，仅通过 PR 更新 |
| `feature/` | `feature/appwrite-backend-migration`（小写 kebab-case，英文描述） | 最新 `origin/main` | `main` | 合并后立即删除 |
| `fix/` | `fix/refresh-token-race`（推荐统一用 `fix/`，历史 `bugfix/` 兼容） | 最新 `origin/main` | `main` | 合并后立即删除 |
| `hotfix/` | `hotfix/v0.3.1-crash-on-startup` | 最新已发布 tag（如 `v0.3.0`） | `main` | 发布后打补丁 tag 并删除分支 |
| `release/` | `release/v0.3.0` | 最新 `origin/main` | `main`（仅封版与 CHANGELOG 微调） | 发版后立即删除 |
| `chore/` `docs/` `test/` | `chore/update-ci-pnpm` | 最新 `origin/main` | `main` | 合并后立即删除 |
| `dependabot/` | `dependabot/npm_and_yarn/...` | `main` | `main` | 合并或关闭时删除 |

**命名自动校验**：`node scripts/verify-branch.mjs` 与 CI「分支与版本规范」job 强制拦截非法分支名（如 `temp/*`、`*-rebased`、`*-backup`、`*-v2`）。

## 三、版本号规则（语义化版本 SemVer）

### 1. 格式

- 代码与 tag 一律使用 `MAJOR.MINOR.PATCH`（如 `0.3.0`），**禁止在同一发布线上反复覆盖同一版本号**（不允许发完 0.2.3 又改回 0.2.0 发新包）。
- 对应 Git tag 统一为 `vX.Y.Z`（带 `v` 前缀，如 `v0.3.0`）。
- 预发布版本仅允许显式 `-beta.N` / `-rc.N`，并走 GitHub Pre-release，不进正式自动更新源。

### 2. 升版时机

| 变更类型 | 版本位变化 | 示例 |
|----------|------------|------|
| 重大架构重构、跨版本特性收敛、破坏性变更 | MINOR +1，PATCH 归零（0.x 阶段） | `0.2.0` → `0.3.0` |
| 常规缺陷修复、健壮性补丁、体验小改进（无新功能） | PATCH +1 | `0.3.0` → `0.3.1` |
| 严重线上紧急热修 | 基于上一 tag 切 `hotfix/vX.Y.Z-...` | `v0.3.0` → `0.3.1` |

**禁止版本回跳**：新版本号必须严格大于当前线上 Appwrite 更新源（`app_releases` 最新记录）与 `origin/main` 已发布的最高 tag。

### 3. 版本号同步点（缺一不可）

修改版本号必须**一次性同步以下所有位置**（由 `node scripts/verify-release.mjs` 自动校验）：

1. `package.json`（`version`，同时固定 `packageManager: "pnpm@10.22.0"`）
2. `src-tauri/Cargo.toml`（`[package].version`）与 `src-tauri/Cargo.lock` 中 `xiaohe-calendar` 包版本
3. `src-tauri/tauri.conf.json`（`version`）
4. `apps/web/package.json`、`apps/console/package.json`、`apps/server/package.json`、`apps/server/functions/api/package.json`
5. `apps/web/src/constants.ts`（`APP_VERSION = 'vX.Y.Z'`）与 `apps/console/src/constants.ts`（`APP_VERSION = 'vX.Y.Z'`）
6. `CHANGELOG.md` 新增 `## [X.Y.Z] - YYYY-MM-DD` 段落，`CHANGELOG_USER.md` 新增 `## [VX.Y.Z] - YYYY-MM-DD` 段落

## 四、Commit 与 PR 规则

1. **Commit 信息**：使用中文，遵循 Angular Commit 规范：`<type>(<scope>): <中文描述>`（`type` 为 `feat` / `fix` / `refactor` / `perf` / `test` / `docs` / `chore` / `ci` / `release`），每个提交内容单一。
2. **PR 合并策略**：通过 PR 合入 `main`；仓库已开启 `delete_branch_on_merge`，合入后 GitHub 自动删除远端分支，本地随即 `git branch -d` 清理。
3. **分支保护必过门禁（Required checks）**：
   - `分支与版本规范` —— 校验分支命名、版本一致性、脚本存在性
   - `单元测试 (Vitest)` —— 主仓库单测 + Web/Console/Server 测试
   - `Web 端 E2E (Playwright)` —— Playwright 核心流程回归（使用 pnpm 10 `--frozen-lockfile` 必须能安装）
4. **质量门禁（提交 PR 前本地必须全绿）**：
   ```bash
   node scripts/verify-release.mjs      # 版本一致性
   node scripts/verify-branch.mjs       # 分支命名
   pnpm test:run                        # 主仓库单测
   pnpm server:test                     # Appwrite 后端测试
   pnpm web:test                        # 官网测试
   pnpm console:test                    # 控制台测试
   pnpm build                           # 主前端类型检查与构建
   cargo test --lib                     # 在 src-tauri 目录运行
   ```
5. **OpenSpec / 需求文档同步**：业务流程变更须同步 `.agents/skills/calendar-business-flows/`；已完成 OpenSpec change 及时 `openspec archive`，不得长期滞留未归档已完成项。

## 五、正式发布标准流程（Release SOP）

以发布 `0.3.0` 为例，**严禁直接在 GitHub 网页上随意创建指向旧 commit 的 Release**：

1. **确认版本已合入主干**：所有 `0.3.0` 代码、版本号与 CHANGELOG 已通过 PR 合入 `origin/main`。
2. **线上更新源版本预检**：确认线上 Appwrite `app_releases` 当前最高版本（如 `0.2.2`）小于 `0.3.0`。
3. **打 Tag 触发正式构建与发布**：
   ```bash
   git checkout main
   git pull --ff-only origin main
   git tag -a v0.3.0 -m "release: 发布 v0.3.0"
   git push origin v0.3.0
   ```
   - `Build Release` workflow 的 `build-windows` / `build-linux` / `build-macos` 使用 `TAURI_SIGNING_PRIVATE_KEY` 生成带 `.sig` 签名的安装包。
   - `release` job 自动把安装包挂载到 GitHub Release `v0.3.0`。
   - `publish-appwrite` job 先执行 `node scripts/verify-release.mjs --tag v0.3.0`（校验 tag 版本 = 代码版本，且 tag 在 `origin/main` 上），再执行 `publish-release.mjs` 上传至 Appwrite `releases` Bucket 并写入 `app_releases`。
   - 手动触发 `workflow_dispatch` 必须显式传入 `version` 输入参数（如 `0.3.0`），且仅允许从 `main` 分支触发，防止把分支名当版本号写入更新源。
4. **部署 Web 资产**（若本次涉及官网/控制台/API 代码变更）：
   ```bash
   pnpm appwrite:deploy                           # 部署 API Function（涉及后端代码时）
   node apps/server/scripts/deploy-sites.mjs all   # 重新部署官网与控制台站点
   pnpm appwrite:smoke                            # 线上 16 项冒烟测试
   ```
5. **发版后线上验证**（必须全部通过才算发布完成）：
   - `https://calendar-api.functions.app.menghuan.life/v1/updater/windows/x86_64/0.2.0` 返回 `version` 为 `0.3.0` 且带有效签名；
   - `https://calendar-api.functions.app.menghuan.life/v1/download/latest` 302 指向 `0.3.0` 安装包；
   - 官网展示版本为 `v0.3.0`；GitHub Release `v0.3.0` 已创建且非 Draft。
6. **清理现场**：删除本次 `release/*` 或临时分支（本地+远端），确认远端只剩 `main`。

## 六、Secrets 与依赖升级规则

1. **必需 Secrets / Variables**：
   - Secret `TAURI_SIGNING_PRIVATE_KEY`（必需，用于生成 `.sig`）
   - Secret `APPWRITE_API_KEY`（**发布到 Appwrite 必需**，用于 CI 上传安装包与更新表）
   - Variable `APPWRITE_ENDPOINT`（默认 `https://app.menghuan.life/v1`）、`APPWRITE_PROJECT_ID`（默认 `6b32593800118b039205`）
   - 真实 API Key 只放 `.env.local`（已 gitignore）或 GitHub Secrets，**严禁写入仓库文件**。
2. **pnpm 版本一致性**：`package.json` 中声明唯一的 `"packageManager": "pnpm@10.22.0"` 作为真源；所有 GitHub Actions workflow 使用 `pnpm/action-setup@v4` **不带 `version` 输入**（否则 action 会报 `Multiple versions of pnpm specified`），统一安装 `packageManager` 指定的 pnpm 10，杜绝 pnpm 9 读 pnpm 10 `pnpm-workspace.yaml` 导致 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`。
3. **依赖升级规则**：
   - 不在版本封版重构分支上混入无关大版本依赖升级。
   - Dependabot 升级若涉及 `overrides` 包（如 `nanoid`），必须同步更新 `pnpm-workspace.yaml` 并本地执行 `pnpm install --lockfile-only` 刷新 lockfile 后再提 PR；非 overrides 的普通升级若因 CI pnpm 版本报错，应先修 CI pnpm 版本再让机器人 `@dependabot rebase`。
   - 若同一依赖产生多个冲突 PR，统一在单独 `chore/update-deps-*` 分支一次性升级并关闭零散机器人 PR。
