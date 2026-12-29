/**
 * 清理冒烟测试期间产生的测试用户与测试数据（仅删除 smoke_/repo_/webrepo_/ui_e2e_ 等测试邮箱）
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { requireConfig } from './env.mjs'

const require = createRequire(import.meta.url)
const { Client, Users, TablesDB, Query } = require('node-appwrite')

const TEST_EMAIL_PREFIXES = ['smoke_', 'smoke_rsa_', 'repo_', 'webrepo_', 'ui_e2e_', 'rustlive_', 'clientlogin_']

export async function cleanupSmokeData() {
  const cfg = requireConfig()
  const client = new Client().setEndpoint(cfg.endpoint).setProject(cfg.projectId).setKey(cfg.apiKey)
  const users = new Users(client)
  const tablesDB = new TablesDB(client)

  let cursor = ''
  let deletedUsers = 0
  const numIds = []
  while (true) {
    const list = await users.list({ queries: [Query.limit(100), ...(cursor ? [Query.cursorAfter(cursor)] : [])] })
    for (const u of list.users) {
      if (u.email && TEST_EMAIL_PREFIXES.some((p) => u.email.toLowerCase().startsWith(p))) {
        await users.delete({ userId: u.$id }).catch(() => undefined)
        deletedUsers++
      }
    }
    if (list.users.length < 100) break
    cursor = list.users[list.users.length - 1].$id
  }

  // 清理 profiles 中对应测试行
  const profiles = await tablesDB.listRows({ databaseId: 'main', tableId: 'profiles', queries: [Query.limit(100)] })
  const allTables = ['profiles', 'calendars', 'events', 'todos', 'accounts', 'app_settings', 'user_holidays', 'sync_states']
  const businessTables = ['calendars', 'events', 'todos', 'accounts', 'app_settings', 'user_holidays', 'sync_states']
  for (const p of profiles.rows) {
    if (!users) continue
  }
  // 收集已删除的 profile user_num_id：直接扫描孤儿 profiles（其 user_id 在 Appwrite Users 中已不存在）
  const existingUsers = await users.list({ queries: [Query.limit(100)] })
  const existingIds = new Set(existingUsers.users.map((u) => u.$id))
  let cursorP = ''
  while (true) {
    const batch = await tablesDB.listRows({ databaseId: 'main', tableId: 'profiles', queries: [Query.limit(100), ...(cursorP ? [Query.cursorAfter(cursorP)] : [])] })
    for (const p of batch.rows) {
      if (!existingIds.has(p.user_id)) {
        numIds.push(p.num_id)
        await tablesDB.deleteRow({ databaseId: 'main', tableId: 'profiles', rowId: p.$id }).catch(() => undefined)
      }
    }
    if (batch.rows.length < 100) break
    cursorP = batch.rows[batch.rows.length - 1].$id
  }

  const validSet = new Set(numIds)
  for (const t of businessTables) {
    let cur = ''
    while (true) {
      const res = await tablesDB.listRows({ databaseId: 'main', tableId: t, queries: [Query.limit(100), ...(cur ? [Query.cursorAfter(cur)] : [])] })
      for (const row of res.rows) {
        if (row.user_num_id != null && validSet.has(row.user_num_id)) {
          await tablesDB.deleteRow({ databaseId: 'main', tableId: t, rowId: row.$id }).catch(() => undefined)
        }
      }
      if (res.rows.length < 100) break
      cur = res.rows[res.rows.length - 1].$id
    }
  }
  // 清理 refresh_tokens 与 client_sessions 中的残留测试数据
  for (const t of ['refresh_tokens', 'client_sessions', 'verification_codes']) {
    const res = await tablesDB.listRows({ databaseId: 'main', tableId: t, queries: [Query.limit(100)] })
    for (const row of res.rows) {
      if (t === 'refresh_tokens' && !existingIds.has(row.user_id)) {
        await tablesDB.deleteRow({ databaseId: 'main', tableId: t, rowId: row.$id }).catch(() => undefined)
      } else if (t === 'client_sessions' && row.status === 'CONFIRMED') {
        await tablesDB.deleteRow({ databaseId: 'main', tableId: t, rowId: row.$id }).catch(() => undefined)
      }
    }
  }
  console.log(`[cleanup] 已删除测试用户 ${deletedUsers} 个，清理测试 profiles ${numIds.length} 条及其业务数据。`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  cleanupSmokeData().catch((e) => { console.error(e); process.exit(1) })
}
