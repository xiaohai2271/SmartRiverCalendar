#!/usr/bin/env node
/**
 * 分支命名规范校验脚本（本地与 CI 通用）
 *
 * 规则来源：docs/version-and-branching.md
 */

const ALLOWED_RE =
  /^(main|feature\/[a-z0-9][a-z0-9-]*|fix\/[a-z0-9][a-z0-9-]*|bugfix\/[a-z0-9][a-z0-9-]*|hotfix\/v\d+\.\d+\.\d+-[a-z0-9-]+|release\/v\d+\.\d+\.\d+|chore\/[a-z0-9][a-z0-9-]*|docs\/[a-z0-9][a-z0-9-]*|test\/[a-z0-9][a-z0-9-]*|dependabot\/[a-z0-9_/.-]+)$/i

const FORBIDDEN_RE = /(^|\/)master$|develop|^dev$|(^|\/)(temp|tmp)(\/|-|$)|-(rebased|backup|bak|old|new|v2)$/i

export function validateBranchName(name) {
  const clean = String(name || '').trim().replace(/^refs\/heads\//, '')
  if (!clean) return '分支名不能为空'
  if (FORBIDDEN_RE.test(clean)) return `分支名 "${clean}" 属于禁止模式（禁止 master/dev/temp 或 -rebased/-backup/-old/-v2 等临时分支）`
  if (clean.endsWith('/') || clean.includes('//') || clean.includes('..')) return `分支名 "${clean}" 含非法路径片段`
  if (!ALLOWED_RE.test(clean)) {
    return `分支名 "${clean}" 不符合规范。请使用 feature/<描述>、fix/<描述>、bugfix/<描述>、hotfix/vX.Y.Z-<描述>、release/vX.Y.Z 等 kebab-case 命名`
  }
  return null
}

function main() {
  const args = process.argv.slice(2)
  const name = args[0] || process.env.BRANCH_NAME || process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME
  const err = validateBranchName(name)
  if (err) {
    console.error(`[verify-branch] ✗ ${err}`)
    process.exit(1)
  }
  console.log(`[verify-branch] ✓ 分支命名合规：${name}`)
}

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
