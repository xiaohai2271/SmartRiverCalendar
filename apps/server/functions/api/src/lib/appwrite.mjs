/**
 * Appwrite REST 轻量客户端（基于 Node 原生 http/https 模块）
 * 使用原生 http.request 而非全局 fetch，以避免 Appwrite Function 运行时的 fetch 补丁
 * 自动向 /account/* 注入内置 X-Appwrite-Key 导致匿名密码登录失效的问题。
 */
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'

export const DATABASE_ID = 'main'

function resolveTlsVerify() {
  // 默认校验服务端证书；仅在显式设置 ALLOW_INSECURE_TLS=true 时关闭（自签证书调试场景）
  return process.env.ALLOW_INSECURE_TLS !== 'true'
}

function rawHttpRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr)
    const isHttps = u.protocol === 'https:'
    const mod = isHttps ? https : http
    let payload = body
    const outHeaders = { ...headers }
    if (payload && !(Buffer.isBuffer(payload) || typeof payload === 'string')) {
      payload = JSON.stringify(payload)
    }
    if (payload) {
      const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8')
      outHeaders['Content-Length'] = String(buf.length)
      payload = buf
    }
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers: outHeaders,
      timeout: timeoutMs,
      rejectUnauthorized: resolveTlsVerify(),
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        resolve({
          status: res.statusCode || 200,
          headers: res.headers || {},
          body: Buffer.concat(chunks),
        })
      })
    })
    req.on('timeout', () => req.destroy(new Error('Appwrite 请求超时')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

export class AppwriteHttpClient {
  constructor({ endpoint, projectId, apiKey, session = '' }) {
    this.endpoint = String(endpoint || '').replace(/\/$/, '')
    this.projectId = projectId
    this.apiKey = apiKey || ''
    this.session = session || ''
  }

  asSession(session, { withApiKey = false } = {}) {
    // 默认不带 API Key：否则 Appwrite 优先将请求识别为应用角色，访问 /account 等用户接口会报 missing scopes (account)
    return new AppwriteHttpClient({
      endpoint: this.endpoint,
      projectId: this.projectId,
      apiKey: withApiKey ? this.apiKey : '',
      session,
    })
  }

  headers(extra = {}, contentType = 'application/json') {
    const h = {
      'X-Appwrite-Project': this.projectId,
      ...extra,
    }
    if (contentType) h['Content-Type'] = contentType
    if (this.apiKey) h['X-Appwrite-Key'] = this.apiKey
    if (this.session) h['X-Appwrite-Session'] = this.session
    return h
  }

  async raw(method, path, body = null, headers = {}, timeoutMs = 20000) {
    let payload = body
    let ct = null
    if (body instanceof FormData) {
      // 将 Web FormData 转为 Buffer multipart
      const { buffer, contentType } = await formDataToBuffer(body)
      payload = buffer
      ct = contentType
    } else if (body !== null && body !== undefined && !(Buffer.isBuffer(body) || typeof body === 'string')) {
      ct = 'application/json'
    }
    const h = this.headers(headers, ct)
    const resp = await rawHttpRequest(`${this.endpoint}${path}`, { method, headers: h, body: payload, timeoutMs })
    const text = resp.body.toString('utf8')
    const getSetCookie = () => {
      const sc = resp.headers['set-cookie']
      if (!sc) return []
      return Array.isArray(sc) ? sc : [sc]
    }
    return {
      ok: resp.status >= 200 && resp.status < 300,
      status: resp.status,
      headers: {
        get: (name) => {
          const k = Object.keys(resp.headers).find((key) => key.toLowerCase() === name.toLowerCase())
          return k ? resp.headers[k] : null
        },
        getSetCookie,
      },
      async json() { return JSON.parse(text) },
      async text() { return text },
    }
  }

  async call(method, path, body, headers = {}, timeoutMs = 30000) {
    const resp = await this.raw(method, path, body, headers, timeoutMs)
    const text = await resp.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = { message: text } }
    if (!resp.ok) {
      const err = new Error(json?.message || `Appwrite 请求失败 (${resp.status})`)
      err.code = json?.code || resp.status
      err.type = json?.type || ''
      err.status = resp.status
      throw err
    }
    return json
  }

  listRows(tableId, queries = []) {
    const q = queries.map((item) => typeof item === 'string' ? item : JSON.stringify(item))
    const qs = q.map((item) => `queries[]=${encodeURIComponent(item)}`).join('&')
    return this.call('GET', `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows${qs ? `?${qs}` : ''}`)
  }

  async listAllRows(tableId, filters = [], limit = 100, maxTotal = 5000) {
    const rows = []
    let cursor = ''
    // 调用方可能已传入 Q.limit(n)，需去重避免 Appwrite 报重复 limit 查询错误
    const baseFilters = filters.filter((f) => (typeof f === 'string' ? !f.includes('"method":"limit"') : f?.method !== 'limit'))
    const explicitLimit = filters.find((f) => (typeof f === 'string' ? f.includes('"method":"limit"') : f?.method === 'limit'))
    const explicitLimitVal = explicitLimit
      ? Number(typeof explicitLimit === 'string' ? JSON.parse(explicitLimit).values?.[0] : explicitLimit.values?.[0])
      : 0
    const pageLimit = Number.isFinite(explicitLimitVal) && explicitLimitVal > 0 ? explicitLimitVal : limit
    while (rows.length < maxTotal) {
      const remaining = maxTotal - rows.length
      const q = [...baseFilters, { method: 'limit', values: [Math.min(pageLimit, remaining)] }]
      if (cursor) q.push({ method: 'cursorAfter', values: [cursor] })
      const res = await this.listRows(tableId, q)
      const batch = res.rows || []
      rows.push(...batch)
      if (batch.length < Math.min(pageLimit, remaining)) break
      cursor = batch[batch.length - 1].$id
    }
    return rows
  }

  getRow(tableId, rowId) {
    return this.call('GET', `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows/${encodeURIComponent(rowId)}`)
  }

  createRow(tableId, data, permissions = [], rowId = crypto.randomBytes(16).toString('hex')) {
    return this.call('POST', `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows`, {
      rowId,
      data,
      permissions,
    })
  }

  updateRow(tableId, rowId, data) {
    return this.call('PATCH', `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows/${encodeURIComponent(rowId)}`, { data })
  }

  async deleteRow(tableId, rowId) {
    try {
      await this.call('DELETE', `/tablesdb/${DATABASE_ID}/tables/${tableId}/rows/${encodeURIComponent(rowId)}`)
      return true
    } catch (e) {
      if (e.status === 404) return false
      throw e
    }
  }

  async createFile(bucketId, fileName, buffer, mimeType = 'application/octet-stream') {
    const boundary = '----RiverBoundary' + crypto.randomBytes(8).toString('hex')
    const parts = []
    const appendField = (name, value) => {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'))
    }
    appendField('fileId', crypto.randomBytes(10).toString('hex'))
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName.replace(/"/g, '')}"\r\nContent-Type: ${mimeType}\r\n\r\n`, 'utf8'))
    parts.push(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer))
    parts.push(Buffer.from('\r\n', 'utf8'))
    parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
    const bodyBuf = Buffer.concat(parts)
    const h = this.headers({ 'Content-Type': `multipart/form-data; boundary=${boundary}` }, null)
    const resp = await rawHttpRequest(`${this.endpoint}/storage/buckets/${bucketId}/files`, {
      method: 'POST',
      headers: h,
      body: bodyBuf,
    })
    const text = resp.body.toString('utf8')
    const json = JSON.parse(text)
    if (resp.status < 200 || resp.status >= 300) {
      const err = new Error(json.message || '上传文件失败')
      err.status = resp.status
      throw err
    }
    return json
  }

  fileDownloadUrl(bucketId, fileId) {
    return `${this.endpoint}/storage/buckets/${bucketId}/files/${fileId}/download?project=${this.projectId}`
  }

  fileViewUrl(bucketId, fileId) {
    return `${this.endpoint}/storage/buckets/${bucketId}/files/${fileId}/view?project=${this.projectId}`
  }

  async deleteFile(bucketId, fileId) {
    try {
      await this.call('DELETE', `/storage/buckets/${bucketId}/files/${fileId}`)
    } catch (e) {
      if (e.status !== 404) throw e
    }
  }
}

async function formDataToBuffer(fd) {
  const boundary = '----RiverFd' + crypto.randomBytes(8).toString('hex')
  const chunks = []
  for (const [key, value] of fd.entries()) {
    if (typeof value === 'string') {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`, 'utf8'))
    } else if (value && typeof value.arrayBuffer === 'function') {
      const buf = Buffer.from(await value.arrayBuffer())
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"; filename="${value.name || 'file.bin'}"\r\nContent-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`, 'utf8'))
      chunks.push(buf)
      chunks.push(Buffer.from('\r\n', 'utf8'))
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { buffer: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}
