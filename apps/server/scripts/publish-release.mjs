import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadEnvFiles } from './env.mjs'

export const DEFAULT_APPWRITE_ENDPOINT = 'https://app.menghuan.life/v1'
export const DEFAULT_APPWRITE_PROJECT_ID = '6b32593800118b039205'
export const STORAGE_BUCKET_ID = 'releases'
export const DATABASE_ID = 'main'
export const TABLE_ID = 'app_releases'
export const DEFAULT_CHANNEL = 'stable'

const INSTALLER_EXTENSIONS = new Set(['.exe', '.msi', '.appimage', '.dmg'])

/**
 * 规范化平台名称（如 macos -> darwin，win32 -> windows）
 */
function normalizeTarget(target) {
  if (!target) return ''
  const lower = String(target).toLowerCase()
  if (lower === 'macos' || lower === 'osx' || lower === 'mac') return 'darwin'
  if (lower === 'win' || lower === 'win32') return 'windows'
  return lower
}

/**
 * 规范化 CPU 架构名称
 */
function normalizeArch(arch) {
  if (!arch) return ''
  const lower = String(arch).toLowerCase()
  if (lower === 'arm64' || lower === 'arm64-v8a') return 'aarch64'
  if (lower === 'amd64' || lower === 'x64') return 'x86_64'
  return lower
}

/**
 * 根据安装包文件名与可选 target/arch 推断 Tauri updater 平台 key
 * 支持调用方式：
 *   resolvePlatformKey('xxx.exe', { target, arch })
 *   resolvePlatformKey({ filePath, target, arch })
 *   resolvePlatformKey('xxx.dmg', 'aarch64')
 */
export function resolvePlatformKey(input, optionsOrArch, maybeArch) {
  let filePath = ''
  let target = ''
  let arch = ''

  if (input && typeof input === 'object') {
    filePath = input.filePath || input.file || input.name || ''
    target = input.target || input.platform || ''
    arch = input.arch || ''
  } else {
    filePath = String(input || '')
    if (optionsOrArch && typeof optionsOrArch === 'object') {
      target = optionsOrArch.target || optionsOrArch.platform || ''
      arch = optionsOrArch.arch || ''
    } else {
      arch = optionsOrArch || ''
      target = maybeArch || ''
    }
  }

  if (!target && !arch && typeof input === 'object' && input.platform) {
    target = input.platform
  }

  const lowerPath = filePath.toLowerCase()
  const baseName = path.basename(lowerPath)

  // 若显式传入完整 target-arch（如 --platform windows-x86_64 或 --target windows-x86_64）
  let normalizedTarget = normalizeTarget(target)
  if (normalizedTarget.includes('-')) {
    const parts = normalizedTarget.split('-')
    return `${parts[0]}-${parts.slice(1).join('-')}`
  }

  // 按扩展名推断操作系统
  let ext = path.extname(baseName).toLowerCase()
  if (baseName.endsWith('.appimage')) ext = '.appimage'

  if (!normalizedTarget) {
    if (ext === '.exe' || ext === '.msi') normalizedTarget = 'windows'
    else if (ext === '.appimage') normalizedTarget = 'linux'
    else if (ext === '.dmg') normalizedTarget = 'darwin'
    else throw new Error(`无法推断安装包的平台类型: ${filePath}`)
  }

  // 按文件名推断 CPU 架构
  let normalizedArch = normalizeArch(arch)
  if (!normalizedArch) {
    if (/arm64|aarch64/.test(baseName)) normalizedArch = 'aarch64'
    else if (/x64|x86_64|amd64/.test(baseName)) normalizedArch = 'x86_64'
    else if (normalizedTarget === 'darwin' && ext === '.dmg') normalizedArch = 'aarch64'
    else normalizedArch = 'x86_64'
  }

  return `${normalizedTarget}-${normalizedArch}`
}

/**
 * 处理同一版本下 .exe（NSIS）与 .msi 的 key 分配：
 * 若存在 .exe，则 .exe 占主 key windows-x86_64，.msi 放到 windows-x86_64-msi，避免覆盖 NSIS 包。
 */
export function resolveArtifactPlatformKey(filePath, allFilePaths = [], options = {}) {
  const explicit = options.platform || options.target
  const baseKey = resolvePlatformKey(filePath, {
    target: explicit,
    arch: options.arch,
  })

  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.msi' && !options.arch && !explicit) {
    const hasExeForSamePlatform = allFilePaths.some((other) => {
      const otherPath = typeof other === 'string' ? other : other.filePath || ''
      return (
        path.extname(otherPath).toLowerCase() === '.exe' &&
        resolvePlatformKey(otherPath) === baseKey
      )
    })
    if (hasExeForSamePlatform) return `${baseKey}-msi`
  }
  return baseKey
}

/**
 * 构建单个平台在 platforms JSON 中的存储条目
 */
export function buildUpdaterPlatformsEntry({ fileId, url, signature, format }) {
  const entry = {
    file_id: fileId,
    url,
    signature: String(signature ?? '').trim(),
    format: format || 'exe',
  }
  return entry
}

/**
 * 拼接公开 Bucket 安装包下载地址
 */
export function buildFileDownloadUrl(endpoint, projectId, fileId) {
  const cleanEndpoint = endpoint.replace(/\/+$/, '')
  return `${cleanEndpoint}/storage/buckets/releases/files/${encodeURIComponent(fileId)}/download?project=${encodeURIComponent(projectId)}`
}

/**
 * 合并已有与新增的 platforms（支持 JSON 字符串或对象），返回合并后的对象
 */
export function mergeReleasePlatforms(existingPlatforms, incomingPlatforms = {}) {
  let base = {}
  if (typeof existingPlatforms === 'string' && existingPlatforms.trim()) {
    try {
      const parsed = JSON.parse(existingPlatforms)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed
    } catch {
      base = {}
    }
  } else if (existingPlatforms && typeof existingPlatforms === 'object' && !Array.isArray(existingPlatforms)) {
    base = { ...existingPlatforms }
  }
  return { ...base, ...incomingPlatforms }
}

/**
 * 构建写入 app_releases 表的行数据（字段名严格对齐表契约）
 */
export function buildReleaseRowData({
  version,
  notes = '',
  channel = DEFAULT_CHANNEL,
  pubDate,
  platforms = {},
  createdAt = Date.now(),
}) {
  return {
    version: String(version).replace(/^v/, ''),
    notes: notes || '',
    channel: channel || DEFAULT_CHANNEL,
    pub_date: pubDate || new Date().toISOString(),
    platforms: typeof platforms === 'string' ? platforms : JSON.stringify(platforms),
    published: true,
    created_at: createdAt,
  }
}

/**
 * 递归收集目录中的所有安装包与对应 .sig 文件
 */
export function collectInstallerArtifacts(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results

  const walk = (currentDir) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase()
        if (lowerName.endsWith('.appimage')) {
          if (!lowerName.endsWith('.appimage.tar.gz')) results.push(fullPath)
        } else if (INSTALLER_EXTENSIONS.has(path.extname(lowerName))) {
          results.push(fullPath)
        }
      }
    }
  }

  walk(dir)
  return results.sort()
}

/**
 * 解析命令行参数
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const options = {}
  const valueFlags = new Set([
    'file', 'sig', 'version', 'platform', 'target', 'arch',
    'notes', 'channel', 'endpoint', 'project-id', 'latest-json', 'dir',
  ])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    if (valueFlags.has(key)) {
      options[key] = argv[++i]
    } else {
      options[key] = true
    }
  }
  return options
}

/**
 * 读取根 package.json 中的默认版本号
 */
export function readDefaultVersion() {
  const rootPkgUrl = new URL('../../../package.json', import.meta.url)
  const pkg = JSON.parse(fs.readFileSync(fileURLToPath(rootPkgUrl), 'utf8'))
  return pkg.version
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 带有限重试与合并的 Upsert，避免多平台并发发布互相覆盖 platforms
 */
async function upsertReleaseRow({ tablesDB, Query, ID, version, notes, channel, newPlatforms }) {
  const maxAttempts = 6
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const list = await tablesDB.listRows({
        databaseId: DATABASE_ID,
        tableId: TABLE_ID,
        queries: [Query.equal('version', version), Query.limit(1)],
      })
      const existing = list.rows?.[0]
      const merged = mergeReleasePlatforms(existing?.platforms, newPlatforms)
      const data = buildReleaseRowData({
        version,
        notes: notes || existing?.notes || '',
        channel: channel || existing?.channel || DEFAULT_CHANNEL,
        pubDate: new Date().toISOString(),
        platforms: merged,
      })

      if (existing) {
        return await tablesDB.updateRow({
          databaseId: DATABASE_ID,
          tableId: TABLE_ID,
          rowId: existing.$id,
          data,
        })
      }

      try {
        return await tablesDB.createRow({
          databaseId: DATABASE_ID,
          tableId: TABLE_ID,
          rowId: ID.unique(),
          data,
        })
      } catch (err) {
        if (err?.code === 409) {
          // 并发创建唯一索引冲突，进入下一轮合并更新
          await sleep(200 * attempt)
          continue
        }
        throw err
      }
    } catch (err) {
      if (attempt >= maxAttempts) throw err
      await sleep(300 * attempt)
    }
  }
}

async function publishToAppwrite(options) {
  const endpoint = (options.endpoint || process.env.APPWRITE_ENDPOINT || DEFAULT_APPWRITE_ENDPOINT).replace(/\/+$/, '')
  const projectId = options['project-id'] || process.env.APPWRITE_PROJECT_ID || DEFAULT_APPWRITE_PROJECT_ID
  const apiKey = process.env.APPWRITE_API_KEY || ''
  const dryRun = Boolean(options['dry-run'])

  const version = String(options.version || process.env.APP_VERSION || readDefaultVersion()).replace(/^v/, '')
  const notes = options.notes ?? process.env.RELEASE_NOTES ?? ''
  const channel = options.channel || DEFAULT_CHANNEL

  // 汇总待发布的安装包任务列表
  /** @type {Array<{ filePath: string, sigPath?: string, platformKey: string }>} */
  const tasks = []

  if (options['latest-json']) {
    const latestJson = JSON.parse(fs.readFileSync(options['latest-json'], 'utf8'))
    const newPlatforms = {}
    for (const [key, value] of Object.entries(latestJson.platforms || {})) {
      newPlatforms[key] = buildUpdaterPlatformsEntry({
        fileId: '',
        url: value.url,
        signature: value.signature,
        format: key.includes('windows') ? 'exe' : key.includes('darwin') ? 'dmg' : 'appimage',
      })
    }
    console.log(`从 latest.json 读取版本 ${version}，平台：${Object.keys(newPlatforms).join(', ')}`)
    if (dryRun) {
      console.log('[dry-run] 合并后的 platforms:', JSON.stringify(newPlatforms, null, 2))
      return
    }
    if (!apiKey) throw new Error('缺少环境变量 APPWRITE_API_KEY')
    const { Client, TablesDB, ID, Query } = await import('node-appwrite')
    const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey)
    const tablesDB = new TablesDB(client)
    const row = await upsertReleaseRow({
      tablesDB, Query, ID, version,
      notes: notes || latestJson.notes || '',
      channel,
      newPlatforms,
    })
    console.log(`已更新 app_releases 记录: ${row.$id} (version=${version})`)
    return
  }

  if (options.file) {
    const sigPath = options.sig || `${options.file}.sig`
    const platformKey = resolveArtifactPlatformKey(options.file, [options.file], options)
    tasks.push({ filePath: options.file, sigPath, platformKey })
  }

  if (options.dir) {
    const files = collectInstallerArtifacts(options.dir)
    const allPaths = files
    for (const filePath of files) {
      const key = resolveArtifactPlatformKey(filePath, allPaths, options)
      // 同一 platformKey 若已有多个文件（例如多个不同版本残留），全部上传并以后一个为准
      const sigCandidate = `${filePath}.sig`
      const sigPath = fs.existsSync(sigCandidate) ? sigCandidate : undefined
      tasks.push({ filePath, sigPath, platformKey: key })
    }
  }

  if (tasks.length === 0) {
    throw new Error('未找到可发布的安装包。请使用 --file、--dir 或 --latest-json 指定。')
  }

  // 每个平台只保留最后一个任务（如 .exe 和 .msi 已分到不同 key，不会冲突）
  const taskByPlatform = new Map()
  for (const task of tasks) {
    if (!task.sigPath) {
      console.warn(`警告：未找到签名文件 ${task.filePath}.sig，跳过该平台产物`)
      continue
    }
    taskByPlatform.set(task.platformKey, task)
  }
  const finalTasks = [...taskByPlatform.values()]
  if (finalTasks.length === 0) {
    throw new Error('没有同时具备 .sig 签名文件的安装包可发布')
  }

  console.log(`准备发布版本 ${version}（channel=${channel}）到 ${endpoint}，平台数：${finalTasks.length}`)

  if (dryRun) {
    for (const task of finalTasks) {
      console.log(`[dry-run] ${task.platformKey} <- ${task.filePath} (sig: ${task.sigPath})`)
    }
    return
  }

  if (!apiKey) throw new Error('缺少环境变量 APPWRITE_API_KEY')

  const { Client, Storage, TablesDB, ID, Query } = await import('node-appwrite')
  const { InputFile } = await import('node-appwrite/file')

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey)
  const storage = new Storage(client)
  const tablesDB = new TablesDB(client)

  const summary = []
  for (const task of finalTasks) {
    const buffer = fs.readFileSync(task.filePath)
    const filename = path.basename(task.filePath)
    const signature = fs.readFileSync(task.sigPath, 'utf8').trim()
    const format = path.extname(filename).slice(1).toLowerCase()

    console.log(`上传安装包：${filename} -> bucket ${STORAGE_BUCKET_ID} ...`)
    const file = await storage.createFile({
      bucketId: STORAGE_BUCKET_ID,
      fileId: ID.unique(),
      file: InputFile.fromBuffer(buffer, filename),
    })
    const url = buildFileDownloadUrl(endpoint, projectId, file.$id)
    const entry = buildUpdaterPlatformsEntry({ fileId: file.$id, url, signature, format })

    const newPlatforms = { [task.platformKey]: entry }
    await upsertReleaseRow({
      tablesDB, Query, ID, version, notes, channel, newPlatforms,
    })

    summary.push({ platform: task.platformKey, fileId: file.$id, filename, url })
    console.log(`已发布 ${task.platformKey}: ${url}`)
  }

  console.log('\n发布摘要：')
  console.log(JSON.stringify({ version, channel, notes, platforms: summary }, null, 2))
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const options = parseArgs()
  if (options.help) {
    console.log(`用法:
  node apps/server/scripts/publish-release.mjs --file <安装包> [--sig <签名>] --version <x.y.z> [--platform windows-x86_64] [--notes "..."] [--channel stable]
  node apps/server/scripts/publish-release.mjs --dir <产物目录> [--version <x.y.z>] [--notes "..."]
  node apps/server/scripts/publish-release.mjs --latest-json <latest.json> [--version <x.y.z>]

环境变量: APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, APP_VERSION, TAURI_PLATFORM, TAURI_ARCH`)
    process.exit(0)
  }

  // 自动加载根目录 .env.local（本地发布无需手动导出 APPWRITE_API_KEY）
  loadEnvFiles()

  // 兼容 TAURI_PLATFORM / TAURI_ARCH 环境变量
  if (!options.platform && !options.target && process.env.TAURI_PLATFORM) {
    options.target = process.env.TAURI_PLATFORM
  }
  if (!options.arch && process.env.TAURI_ARCH) {
    options.arch = process.env.TAURI_ARCH
  }

  publishToAppwrite(options).catch((err) => {
    console.error('发布失败:', err)
    process.exit(1)
  })
}
