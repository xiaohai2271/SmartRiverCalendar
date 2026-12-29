/**
 * 软件更新检查与安装包下载路由（Tauri Updater 兼容协议）
 */
import { Q } from '../lib/idgen.mjs'

/** 解析 semver 比较：a > b 返回正数 */
export function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('-')[0].split('.').map(Number)
  const pb = String(b || '0').replace(/^v/i, '').split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0
    if (x !== y) return x - y
  }
  return 0
}

export async function handleUpdaterRoute(ctx, route, method) {
  const { db, req, env } = ctx

  // Tauri Updater 检查更新：GET /updater/{target}/{arch}/{current_version}
  const upMatch = route.match(/^\/updater\/([^/]+)\/([^/]+)\/([^/]+)$/)
  if (upMatch && method === 'GET') {
    const [, target, arch, currentVersion] = upMatch.map(decodeURIComponent)
    const platformKey = `${target}-${arch}`

    const rows = await db.listAllRows('app_releases', [
      Q.equal('published', [true]),
      Q.orderDesc('created_at'),
    ], 50, 50)
    let latest = null
    for (const r of rows) {
      if (compareVersions(r.version, currentVersion) <= 0) continue
      let platforms = {}
      try { platforms = typeof r.platforms === 'string' ? JSON.parse(r.platforms || '{}') : (r.platforms || {}) } catch { platforms = {} }
      // 支持 NSIS exe 优先，以及回退 msi
      const entry = platforms[platformKey] || (platformKey === 'windows-x86_64' ? platforms['windows-x86_64-msi'] : null)
      if (!entry) continue
      if (!latest || compareVersions(r.version, latest.version) > 0) {
        latest = { ...r, _entry: entry }
      }
    }

    if (!latest) {
      return { statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' }
    }
    const entry = latest._entry
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify({
        version: String(latest.version).replace(/^v/i, ''),
        notes: latest.notes || '',
        pub_date: latest.pub_date || new Date(latest.created_at || Date.now()).toISOString(),
        platforms: {
          [platformKey]: {
            signature: entry.signature || '',
            url: entry.url || db.fileDownloadUrl('releases', entry.file_id),
          },
        },
      }),
    }
  }

  // 官网下载最新安装包：GET /download/latest 302 重定向到 Appwrite Storage 文件下载地址
  if (route === '/download/latest' && method === 'GET') {
    const format = String(ctx.query.format || '').toLowerCase()
    const rows = await db.listAllRows('app_releases', [
      Q.equal('published', [true]),
      Q.orderDesc('created_at'),
    ], 50, 50)
    for (const r of rows) {
      let platforms = {}
      try { platforms = typeof r.platforms === 'string' ? JSON.parse(r.platforms || '{}') : (r.platforms || {}) } catch { platforms = {} }
      const candidates = format === 'msi'
        ? [platforms['windows-x86_64-msi'], platforms['windows-x86_64']]
        : [platforms['windows-x86_64'], platforms['windows-x86_64-msi']]
      const chosen = candidates.find(Boolean)
      if (chosen) {
        const url = chosen.url || db.fileDownloadUrl('releases', chosen.file_id)
        return {
          statusCode: 302,
          headers: {
            Location: url,
            'Access-Control-Allow-Origin': '*',
          },
          body: '',
        }
      }
    }
    return {
      statusCode: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ code: 40401, message: '暂无可下载的安装包，请前往 GitHub Releases 获取' }),
    }
  }

  void req
  void env
  return null
}
