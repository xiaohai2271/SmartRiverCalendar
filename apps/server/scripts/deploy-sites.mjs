/**
 * 构建并部署纯静态官网 (apps/web) 与用户控制台 (apps/console) 到 Appwrite Sites
 * 本地执行 vite build，直接上传 dist 静态产物（Appwrite Sites 侧免构建、秒级上线）
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { requireConfig, REPO_ROOT } from './env.mjs'
import { createTarGzFromDir } from './lib/tarball.mjs'

const require = createRequire(import.meta.url)
const { Client, Sites } = require('node-appwrite')

export const SITES_DEF = {
  web: {
    siteId: 'web',
    name: 'SmartRiver Portal',
    appDir: path.join(REPO_ROOT, 'apps', 'web'),
    domains: ['calendar-web.sites.app.menghuan.life'],
  },
  console: {
    siteId: 'console',
    name: 'SmartRiver Console',
    appDir: path.join(REPO_ROOT, 'apps', 'console'),
    domains: ['calendar-console.sites.app.menghuan.life'],
  },
}

export async function deploySite(key, { skipBuild = false, extraDomains = [] } = {}) {
  const def = SITES_DEF[key]
  if (!def) throw new Error(`未知站点: ${key}（可选 web | console）`)
  const cfg = requireConfig()
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey)
  const sites = new Sites(client)

  if (!skipBuild) {
    console.log(`[site:${key}] 正在本地构建 ${def.appDir} ...`)
    // 直接调用 node 运行 vite bin，避免 pnpm/cmd 子进程包装器差异
    const viteBin = path.join(def.appDir, 'node_modules', 'vite', 'bin', 'vite.js')
    execFileSync(process.execPath, [viteBin, 'build'], {
      cwd: def.appDir,
      stdio: 'inherit',
      env: { ...process.env },
    })
  }

  const distDir = path.join(def.appDir, 'dist')
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`未找到构建产物 ${distDir}/index.html`)
  }

  // 创建或更新 Site 元数据
  const sitePayload = {
    name: def.name,
    framework: 'other',
    buildRuntime: 'node-22',
    installCommand: '',
    buildCommand: '',
    outputDirectory: './',
    fallbackFile: 'index.html',
    timeout: 30,
    enabled: true,
  }
  try {
    await sites.get({ siteId: def.siteId })
    await sites.update({
      siteId: def.siteId,
      ...sitePayload,
    })
  } catch (e) {
    if (e.status === 404 || e.code === 404) {
      await sites.create({ siteId: def.siteId, ...sitePayload })
    } else {
      throw e
    }
  }

  // 打包并上传
  const archive = createTarGzFromDir(distDir)
  const cacheDir = path.join(REPO_ROOT, 'apps', 'server', '.cache')
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.writeFileSync(path.join(cacheDir, `${key}-site.tar.gz`), archive)
  console.log(`[site:${key}] 上传静态包 ${(archive.length / 1024).toFixed(1)} KB ...`)

  const fd = new FormData()
  fd.append('code', new Blob([archive]), 'site.tar.gz')
  fd.append('activate', 'true')
  const resp = await fetch(`${cfg.endpoint}/sites/${def.siteId}/deployments`, {
    method: 'POST',
    headers: { 'X-Appwrite-Project': cfg.projectId, 'X-Appwrite-Key': cfg.apiKey },
    body: fd,
  })
  const dep = await resp.json()
  if (!resp.ok) throw new Error(`创建 Site 部署失败: ${JSON.stringify(dep)}`)

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    const d = await sites.getDeployment({ siteId: def.siteId, deploymentId: dep.$id })
    if (d.status === 'ready') break
    if (d.status === 'failed') throw new Error(`Site 部署失败: ${d.buildLogs}`)
  }

  // 绑定自定义域名规则
  const headers = { 'X-Appwrite-Project': cfg.projectId, 'X-Appwrite-Key': cfg.apiKey, 'Content-Type': 'application/json' }
  const listRules = await fetch(`${cfg.endpoint}/proxy/rules`, { headers }).then((r) => r.json())
  const domains = [...def.domains, ...extraDomains]
  for (const domain of domains) {
    if ((listRules.rules || []).some((r) => r.domain === domain)) continue
    const rr = await fetch(`${cfg.endpoint}/proxy/rules/site`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ domain, siteId: def.siteId }),
    })
    if (rr.ok) console.log(`[site:${key}] 已绑定域名 https://${domain}`)
    else console.warn(`[site:${key}] 绑定域名 ${domain} 失败: ${await rr.text()}`)
  }

  console.log(`[site:${key}] 部署完成！访问地址: https://${domains[0]}`)
  return { siteId: def.siteId, domains }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const arg = process.argv[2] || 'all'
  const tasks = arg === 'all' ? ['web', 'console'] : [arg]
  const skipBuild = process.argv.includes('--no-build')
  ;(async () => {
    for (const t of tasks) await deploySite(t, { skipBuild })
  })().catch((e) => {
    console.error('[site] 部署失败:', e.message)
    process.exit(1)
  })
}
