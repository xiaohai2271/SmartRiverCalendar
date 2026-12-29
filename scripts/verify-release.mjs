#!/usr/bin/env node
/**
 * 版本一致性与发布前置校验脚本
 *
 * 规则来源：docs/version-and-branching.md
 * 1. 校验版本号来源三处核心清单一致：package.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json
 * 2. 校验子工程 package.json 与 apps/web、apps/console 的 APP_VERSION 与根版本一致
 * 3. 校验 CHANGELOG.md 与 CHANGELOG_USER.md 存在对应版本段落
 * 4. --tag vX.Y.Z：校验 tag 版本与代码版本完全一致（CI 下校验 tag 指向提交已合入 origin/main）
 * 5. --expect-version X.Y.Z：手动触发构建发布时要求代码版本与期望版本一致（禁止用分支名当版本号）
 */

import { readFileSync, existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

export function parseSemver(input) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(input || '').trim().replace(/^v/, ''))
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] || null }
}

function readText(rel) {
  const p = join(ROOT, rel)
  if (!existsSync(p)) throw new Error(`缺少必需文件: ${rel}`)
  return readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
}

export function collectVersions() {
  const rootPkg = JSON.parse(readText('package.json'))
  const cargoToml = readText('src-tauri/Cargo.toml')
  const cargoMatch = cargoToml.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)
  const tauriConf = JSON.parse(readText('src-tauri/tauri.conf.json'))

  const subPkgs = [
    'apps/web/package.json',
    'apps/console/package.json',
    'apps/server/package.json',
    'apps/server/functions/api/package.json',
  ].map((rel) => ({ rel, version: JSON.parse(readText(rel)).version }))

  const constMatch = (rel) => {
    const m = readText(rel).match(/APP_VERSION\s*=\s*'v([^']+)'/)
    return m ? m[1] : null
  }

  return {
    root: rootPkg.version,
    cargo: cargoMatch ? cargoMatch[1] : null,
    tauri: tauriConf.version,
    subs: subPkgs,
    webConst: constMatch('apps/web/src/constants.ts'),
    consoleConst: constMatch('apps/console/src/constants.ts'),
    changelog: readText('CHANGELOG.md'),
    userChangelog: readText('CHANGELOG_USER.md'),
  }
}

export function verifyRelease({ tag, expectVersion, skipChangelog = false } = {}) {
  const errors = []
  const v = collectVersions()
  const semver = parseSemver(v.root)
  if (!semver) errors.push(`package.json 版本号 "${v.root}" 不是合法的语义化版本 X.Y.Z`)

  const checkEqual = (label, actual, expected) => {
    if (actual !== expected) errors.push(`${label} 版本不一致: 期望 ${expected}，实际 ${actual ?? '未找到'}`)
  }

  checkEqual('src-tauri/Cargo.toml', v.cargo, v.root)
  checkEqual('src-tauri/tauri.conf.json', v.tauri, v.root)
  checkEqual('apps/web/src/constants.ts APP_VERSION', v.webConst, v.root)
  checkEqual('apps/console/src/constants.ts APP_VERSION', v.consoleConst, v.root)
  for (const sub of v.subs) checkEqual(sub.rel, sub.version, v.root)

  if (!skipChangelog && v.root) {
    if (!new RegExp(`## \\[${v.root.replace(/\./g, '\\.')}\\]`).test(v.changelog)) {
      errors.push(`CHANGELOG.md 缺少 [${v.root}] 段落`)
    }
    if (!new RegExp(`## \\[V${v.root.replace(/\./g, '\\.')}\\]`, 'i').test(v.userChangelog)) {
      errors.push(`CHANGELOG_USER.md 缺少 [V${v.root}] 段落`)
    }
  }

  if (tag) {
    const tagVer = tag.replace(/^v/, '')
    checkEqual(`Git tag ${tag}`, tagVer, v.root)
    if (!tag.startsWith('v')) errors.push(`正式发版 tag 必须以 v 开头（收到: ${tag}）`)
  }

  if (expectVersion) {
    checkEqual('--expect-version 指定版本', expectVersion.replace(/^v/, ''), v.root)
  }

  return { version: v.root, errors }
}

function isTagOnMain(tag) {
  try {
    execSync('git fetch origin main --quiet', { cwd: ROOT, stdio: 'pipe' })
  } catch {
    // 无网络或非 git 环境跳过远端拉取
  }
  try {
    execSync(`git merge-base --is-ancestor ${tag} origin/main`, { cwd: ROOT, stdio: 'pipe' })
    return true
  } catch {
    return false
  }
}

function main() {
  const args = process.argv.slice(2)
  const getArg = (name) => {
    const idx = args.indexOf(name)
    return idx >= 0 ? args[idx + 1] : undefined
  }
  const tag = getArg('--tag') || (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined)
  const expectVersion = getArg('--expect-version')

  const { version, errors } = verifyRelease({ tag, expectVersion })

  if (tag && !errors.some((e) => e.includes('Git tag'))) {
    if (process.env.GITHUB_ACTIONS === 'true' || args.includes('--require-on-main')) {
      if (!isTagOnMain(tag)) errors.push(`tag ${tag} 指向的提交不在 origin/main 上，禁止从未合并代码发布正式版`)
    }
  }

  if (errors.length) {
    console.error(`[verify-release] 版本/发布校验失败（当前版本 ${version}）：`)
    for (const e of errors) console.error(`  ✗ ${e}`)
    process.exit(1)
  }
  console.log(`[verify-release] ✓ 版本一致性校验通过：${version}${tag ? `（tag ${tag}）` : ''}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
