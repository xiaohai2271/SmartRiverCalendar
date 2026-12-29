/**
 * 幂等初始化 Appwrite 项目资源：TablesDB、数据表列与索引、Storage Bucket、Function 配置、域名规则
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { requireConfig, SERVER_DIR } from './env.mjs'
import { DATABASE_ID, TABLES, BUCKETS, API_FUNCTION_ID, API_FUNCTION_DOMAIN } from '../schema.mjs'

const require = createRequire(import.meta.url)
const { Client, TablesDB, Storage, Functions } = require('node-appwrite')

export function createServices(cfg) {
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey)
  return { client, tablesDB: new TablesDB(client), storage: new Storage(client), functions: new Functions(client) }
}

function buildColumnPayload(col) {
  // TablesDB createTable 内联列参数
  const base = { key: col.key, type: col.type, required: Boolean(col.required), array: false }
  if (col.type === 'varchar') base.size = col.size || 255
  if (col.default !== undefined && col.default !== null) base.default = col.default
  return base
}

export async function ensureDatabase(tablesDB, databaseId = DATABASE_ID, name = 'SmartRiverCalendar') {
  try {
    await tablesDB.get({ databaseId })
  } catch (e) {
    if (e.status === 404 || e.code === 404) {
      await tablesDB.create({ databaseId, name })
      console.log(`[provision] 已创建数据库 ${databaseId}`)
    } else {
      throw e
    }
  }
}

export async function ensureTable(tablesDB, tableDef) {
  const { databaseId = DATABASE_ID, $id: tableId, name, rowSecurity = true, columns, indexes = [] } = tableDef
  let existing = null
  try {
    existing = await tablesDB.getTable({ databaseId, tableId })
  } catch (e) {
    if (e.status !== 404 && e.code !== 404) throw e
  }

  if (!existing) {
    await tablesDB.createTable({
      databaseId,
      tableId,
      name,
      permissions: [],
      rowSecurity,
      columns: columns.map(buildColumnPayload),
    })
    console.log(`[provision] 已创建表 ${tableId}（${columns.length} 列）`)
    await new Promise((r) => setTimeout(r, 1500))
  } else {
    const existingKeys = new Set((existing.columns || []).map((c) => c.key))
    for (const col of columns) {
      if (existingKeys.has(col.key)) continue
      await createSingleColumn(tablesDB, databaseId, tableId, col)
      console.log(`[provision] 已为 ${tableId} 补充列 ${col.key} (${col.type})`)
    }
    if (rowSecurity && !existing.rowSecurity) {
      await tablesDB.updateTable({ databaseId, tableId, name, permissions: [], rowSecurity: true }).catch(() => undefined)
    }
  }

  // 索引（列索引需等待列状态 available）
  await new Promise((r) => setTimeout(r, 1000))
  const latestTable = await tablesDB.getTable({ databaseId, tableId })
  const existingIdxKeys = new Set((latestTable.indexes || []).map((i) => i.key))
  for (const idx of indexes) {
    if (existingIdxKeys.has(idx.key)) continue
    try {
      if (idx.type === 'unique') {
        await tablesDB.createIndex({ databaseId, tableId, key: idx.key, type: 'unique', columns: idx.columns, orders: idx.orders })
      } else {
        await tablesDB.createIndex({ databaseId, tableId, key: idx.key, type: 'key', columns: idx.columns, orders: idx.orders })
      }
      console.log(`[provision] 已为 ${tableId} 创建索引 ${idx.key}`)
    } catch (e) {
      if (e.status === 409 || e.code === 409) continue
      console.warn(`[provision] 创建索引 ${idx.key} 警告: ${e.message}`)
    }
  }
}

async function createSingleColumn(tablesDB, databaseId, tableId, col) {
  if (col.type === 'varchar') {
    return tablesDB.createVarcharColumn({ databaseId, tableId, key: col.key, size: col.size || 255, required: Boolean(col.required), array: false, ...(col.default !== undefined && col.default !== null ? { default: col.default } : {}) })
  }
  if (col.type === 'text') {
    return tablesDB.createTextColumn({ databaseId, tableId, key: col.key, required: Boolean(col.required), array: false })
  }
  if (col.type === 'integer') {
    return tablesDB.createIntegerColumn({ databaseId, tableId, key: col.key, required: Boolean(col.required), array: false, ...(col.default !== undefined && col.default !== null ? { default: col.default } : {}) })
  }
  if (col.type === 'boolean') {
    return tablesDB.createBooleanColumn({ databaseId, tableId, key: col.key, required: Boolean(col.required), array: false, ...(col.default !== undefined && col.default !== null ? { default: col.default } : {}) })
  }
  throw new Error(`不支持的列类型: ${col.type}`)
}

export async function ensureBuckets(storage) {
  for (const b of BUCKETS) {
    try {
      await storage.getBucket({ bucketId: b.$id })
      await storage.updateBucket({
        bucketId: b.$id,
        name: b.name,
        permissions: b.permissions,
        fileSecurity: b.fileSecurity,
        maximumFileSize: b.maximumFileSize,
        allowedFileExtensions: b.allowedFileExtensions,
      }).catch(() => undefined)
    } catch (e) {
      if (e.status === 404 || e.code === 404) {
        await storage.createBucket({
          bucketId: b.$id,
          name: b.name,
          permissions: b.permissions,
          fileSecurity: b.fileSecurity,
          maximumFileSize: b.maximumFileSize,
          allowedFileExtensions: b.allowedFileExtensions,
        })
        console.log(`[provision] 已创建 Bucket ${b.$id}`)
      } else {
        throw e
      }
    }
  }
}

export async function ensureFunctionMetadata(functions) {
  const fnPayload = {
    functionId: API_FUNCTION_ID,
    name: 'SmartRiver API',
    runtime: 'node-22',
    execute: ['any'],
    enabled: true,
    logging: true,
    entrypoint: 'src/main.js',
    commands: '',
    timeout: 120,
    schedule: '*/30 * * * *',
  }
  try {
    await functions.get({ functionId: API_FUNCTION_ID })
    await functions.update({
      functionId: API_FUNCTION_ID,
      name: fnPayload.name,
      runtime: fnPayload.runtime,
      execute: fnPayload.execute,
      enabled: fnPayload.enabled,
      logging: fnPayload.logging,
      entrypoint: fnPayload.entrypoint,
      commands: fnPayload.commands,
      timeout: fnPayload.timeout,
      schedule: fnPayload.schedule,
    })
  } catch (e) {
    if (e.status === 404 || e.code === 404) {
      await functions.create(fnPayload)
      console.log(`[provision] 已创建 Function ${API_FUNCTION_ID}`)
    } else {
      throw e
    }
  }
}

/** 同步 Function 环境变量（避免使用 Appwrite 保留的 APPWRITE_ 前缀，内置连接参数另存为非保留名） */
export async function syncFunctionVariables(functions, cfg, extraEnv = {}) {
  const vars = {
    // 注意：Appwrite Function 运行时内置注入 APPWRITE_ENDPOINT、APPWRITE_PROJECT_ID、APPWRITE_KEY（动态临时 Key）。
    // 但临时 Key 作用域可能受限，为保证稳定使用管理 API Key，自定义非保留变量名 `API_ADMIN_KEY`。
    API_ADMIN_ENDPOINT: cfg.endpoint,
    API_ADMIN_PROJECT_ID: cfg.projectId,
    API_ADMIN_KEY: cfg.apiKey,
    CONSOLE_URL: process.env.CONSOLE_URL || 'https://calendar-console.sites.app.menghuan.life',
    SITE_URL: process.env.SITE_URL || 'https://calendar-web.sites.app.menghuan.life',
    REQUIRE_EMAIL_CODE: process.env.REQUIRE_EMAIL_CODE || 'false',
    ...extraEnv,
  }
  for (const optKey of ['AES_KEY', 'JWT_SECRET', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USERNAME', 'SMTP_PASSWORD', 'EMAIL_FROM', 'COOKIE_DOMAIN']) {
    if (process.env[optKey]) vars[optKey] = process.env[optKey]
  }
  const existing = await functions.listVariables({ functionId: API_FUNCTION_ID }).catch(() => ({ variables: [] }))
  const existingMap = new Map((existing.variables || []).map((v) => [v.key, v]))
  for (const [key, value] of Object.entries(vars)) {
    if (!value) continue
    const ex = existingMap.get(key)
    try {
      if (ex) {
        await functions.updateVariable({ functionId: API_FUNCTION_ID, variableId: ex.$id, key, value })
      } else {
        await functions.createVariable({ functionId: API_FUNCTION_ID, variableId: `v_${key}`.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32), key, value })
      }
    } catch (e) {
      console.warn(`[provision] 同步变量 ${key} 失败: ${e.message}`)
    }
  }
  console.log(`[provision] 已同步 ${Object.keys(vars).length} 个 Function 环境变量`)
}

/** 确保函数域名规则绑定（*.functions.app.menghuan.life，证书已通配） */
export async function ensureProxyDomain(client, domain = API_FUNCTION_DOMAIN) {
  const endpoint = client.config.endpoint
  const project = client.config.project
  const key = client.config.key
  const headers = { 'X-Appwrite-Project': project, 'X-Appwrite-Key': key, 'Content-Type': 'application/json' }
  const listResp = await fetch(`${endpoint}/proxy/rules`, { headers })
  const list = listResp.ok ? await listResp.json() : { rules: [] }
  const found = (list.rules || []).find((r) => r.domain === domain)
  if (found) {
    if (found.deploymentResourceId !== API_FUNCTION_ID) {
      await fetch(`${endpoint}/proxy/rules/${found.$id}`, { method: 'DELETE', headers })
    } else {
      return found
    }
  }
  const createResp = await fetch(`${endpoint}/proxy/rules/function`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ domain, functionId: API_FUNCTION_ID }),
  })
  if (!createResp.ok) {
    const err = await createResp.text()
    throw new Error(`绑定函数域名 ${domain} 失败: ${err}`)
  }
  console.log(`[provision] 已绑定函数域名 https://${domain}`)
  return createResp.json()
}

export async function provisionAll() {
  const cfg = requireConfig()
  const { client, tablesDB, storage, functions } = createServices(cfg)
  console.log(`[provision] 目标实例: ${cfg.endpoint} (项目 ${cfg.projectId})`)
  await ensureDatabase(tablesDB)
  for (const t of TABLES) {
    await ensureTable(tablesDB, t)
  }
  await ensureBuckets(storage)
  await ensureFunctionMetadata(functions)
  await syncFunctionVariables(functions, cfg)
  await ensureProxyDomain(client)
  await ensureWebPlatforms(cfg)
  console.log('[provision] 全部基础资源初始化完成！')
}

/** 确保 Appwrite 项目 Web Platform 白名单包含官网、控制台与本地开发域名（OAuth / Session 跨域必需） */
export async function ensureWebPlatforms(cfg) {
  const headers = { 'X-Appwrite-Project': cfg.projectId, 'X-Appwrite-Key': cfg.apiKey, 'Content-Type': 'application/json' }
  const domains = [
    ['webconsolesites', 'calendar-console.sites.app.menghuan.life'],
    ['webwebsites', 'calendar-web.sites.app.menghuan.life'],
    ['localhost', 'localhost'],
    ['webconsolelocal', '127.0.0.1'],
  ]
  const listR = await fetch(`${cfg.endpoint}/projects/${cfg.projectId}/platforms`, { headers })
  const list = listR.ok ? await listR.json() : { platforms: [] }
  const existing = new Set((list.platforms || []).map((p) => p.hostname))
  for (const [platformId, hostname] of domains) {
    if (existing.has(hostname)) continue
    await fetch(`${cfg.endpoint}/projects/${cfg.projectId}/platforms`, {
      method: 'POST', headers, body: JSON.stringify({ platformId, type: 'web', name: `Web - ${hostname}`, hostname }),
    })
  }
  console.log('[provision] 已确认 Web Platform 白名单域名')
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  provisionAll().catch((e) => {
    console.error('[provision] 失败:', e.message, e.response || '')
    process.exit(1)
  })
}
