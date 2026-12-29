/**
 * 读取项目 Appwrite 环境变量：优先系统环境变量，其次仓库根目录 .env.local / .env
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '../../..')
export const SERVER_DIR = path.resolve(__dirname, '..')

export function loadEnvFiles() {
  for (const file of ['.env', '.env.local', 'apps/server/.env.local']) {
    const full = path.join(REPO_ROOT, file)
    if (!fs.existsSync(full)) continue
    const content = fs.readFileSync(full, 'utf8')
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
      if (process.env[key] === undefined) process.env[key] = val
    }
  }
  return {
    endpoint: (process.env.APPWRITE_ENDPOINT || 'https://app.menghuan.life/v1').replace(/\/$/, ''),
    projectId: process.env.APPWRITE_PROJECT_ID || '6b32593800118b039205',
    apiKey: process.env.APPWRITE_API_KEY || '',
  }
}

export function requireConfig() {
  const cfg = loadEnvFiles()
  if (!cfg.apiKey) {
    throw new Error('缺少 APPWRITE_API_KEY，请在根目录 .env.local 或环境变量中配置后再运行部署脚本')
  }
  return cfg
}
