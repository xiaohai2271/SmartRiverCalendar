/**
 * 外部日历账号同步适配器（CalDAV 客户端订阅、Exchange EWS、Microsoft Graph）
 * 说明：本系统作为 CalDAV 客户端拉取用户自己的外部日历（如 iCloud、飞书等），
 * 而不是对外提供 CalDAV 服务端（Appwrite Function 不支持 PROPFIND 透传）。
 */
import { aesDecrypt } from '../lib/crypto.mjs'
import { Q, nextNumId } from '../lib/idgen.mjs'
import crypto from 'node:crypto'

/** 根据用户 Appwrite user_id 构造与手动创建接口一致的行级权限 */
export function rowPermsForAppUser(appUserId) {
  if (!appUserId) return []
  return [
    `read("user:${appUserId}")`,
    `update("user:${appUserId}")`,
    `delete("user:${appUserId}")`,
  ]
}

/** 解析外部账号归属用户的行权限（accounts 表只有 user_num_id，需查 profiles.user_id） */
export async function resolveAccountRowPerms(db, accountRow, ctxAuth) {
  if (ctxAuth?.appUserId) return rowPermsForAppUser(ctxAuth.appUserId)
  try {
    const profiles = await db.listAllRows('profiles', [Q.equal('num_id', [accountRow.user_num_id])], 10, 10)
    const uid = profiles.find((p) => p.num_id === accountRow.user_num_id)?.user_id
    if (uid) return rowPermsForAppUser(uid)
  } catch (e) {
    console.error(`查询账号归属用户失败 account=${accountRow.num_id}: ${e?.message || e}`)
  }
  throw new Error(`无法确定外部账号归属用户的行权限: account=${accountRow.num_id}`)
}

function basicAuth(username, password) {
  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
}

function escapeXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function stripTags(xml) {
  return String(xml || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .trim()
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' })
  } finally {
    clearTimeout(timer)
  }
}

/** 解析 ICS 文本为事件数组（支持简单折行展开与常见字段） */
export function parseIcsEvents(icsText) {
  const unfolded = String(icsText || '').replace(/\r?\n[ \t]/g, '')
  const blocks = unfolded.split('BEGIN:VEVENT').slice(1)
  const events = []
  for (const block of blocks) {
    const body = block.split('END:VEVENT')[0]
    const lines = body.split(/\r?\n/)
    const fields = {}
    for (const line of lines) {
      const colon = line.indexOf(':')
      if (colon === -1) continue
      const keyPart = line.slice(0, colon)
      const val = line.slice(colon + 1)
      const name = keyPart.split(';')[0].toUpperCase()
      if (['UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'DTSTART', 'DTEND', 'RRULE'].includes(name)) {
        fields[name] = { params: keyPart, value: val }
      }
    }
    const unescapeText = (s) => String(s || '').replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\')
    const startField = fields.DTSTART
    if (!startField) continue
    const isDateOnly = /VALUE=DATE(:|;|$)/i.test(startField.params) && !/VALUE=DATE-TIME/i.test(startField.params)
    const startTime = parseIcsDate(startField.value, startField.params)
    const endTime = fields.DTEND ? parseIcsDate(fields.DTEND.value, fields.DTEND.params) : (startTime + (isDateOnly ? 86400000 : 3600000))
    events.push({
      externalId: fields.UID?.value || cryptoId(),
      title: unescapeText(fields.SUMMARY?.value || ''),
      description: fields.DESCRIPTION ? unescapeText(fields.DESCRIPTION.value) : null,
      location: fields.LOCATION ? unescapeText(fields.LOCATION.value) : null,
      startTime,
      endTime,
      allDay: isDateOnly,
      timezone: 'UTC',
      repeatRule: fields.RRULE ? fields.RRULE.value : null,
    })
  }
  return events
}

function cryptoId() {
  return 'ev_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
}

/** 将带时区的日期时间转为 epoch ms（支持 Z、UTC、Asia/Shanghai 等 IANA 时区） */
export function zonedDateTimeToMs(y, mo, d, h, mi, s, timeZone, explicitUtc = false) {
  if (explicitUtc || !timeZone || timeZone.toUpperCase() === 'UTC') {
    return Date.UTC(y, mo - 1, d, h, mi, s)
  }
  // 先以 UTC 假设构造候选时间，再用 Intl 反推该时刻在目标时区的显示时间，求出偏移量
  const utcGuess = Date.UTC(y, mo - 1, d, h, mi, s)
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    const parts = {}
    for (const p of dtf.formatToParts(new Date(utcGuess))) parts[p.type] = p.value
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second))
    const offset = asUtc - utcGuess
    return utcGuess - offset
  } catch {
    return utcGuess
  }
}

function parseIcsDate(val, params = '') {
  const v = String(val || '').trim()
  // 去除分隔符（-、:、T）与末尾 Z，统一为 yyyyMMddHHmmss 紧凑数字串
  const isUtcZ = /Z$/i.test(v)
  const compact = v.replace(/[-:T]/gi, '').replace(/Z$/i, '')
  const tzMatch = params.match(/TZID=([^;:]+)/i)
  const tz = tzMatch ? tzMatch[1].trim() : 'UTC'
  if (compact.length === 8) {
    const y = Number(compact.slice(0, 4)), m = Number(compact.slice(4, 6)), d = Number(compact.slice(6, 8))
    return isUtcZ || !tzMatch ? Date.UTC(y, m - 1, d) : zonedDateTimeToMs(y, m, d, 0, 0, 0, tz, false)
  }
  if (compact.length >= 12) {
    const y = Number(compact.slice(0, 4)), mo = Number(compact.slice(4, 6)), da = Number(compact.slice(6, 8))
    const h = Number(compact.slice(8, 10)), mi = Number(compact.slice(10, 12)), s = Number(compact.slice(12, 14) || '0')
    return zonedDateTimeToMs(y, mo, da, h, mi, s, tz, isUtcZ)
  }
  const parsed = Date.parse(v)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

function findXmlTags(xml, tagLocal) {
  const re = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tagLocal}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?${tagLocal}>`, 'gi')
  const out = []
  let m
  while ((m = re.exec(String(xml || ''))) !== null) out.push(m[1])
  return out
}

function findXmlTag(xml, tagLocal) {
  const r = findXmlTags(xml, tagLocal)
  return r.length > 0 ? r[0] : ''
}

function getXmlAttr(xml, attr) {
  const m = String(xml || '').match(new RegExp(`${attr}\\s*=\\s*"([^"]*)"`, 'i'))
  return m ? m[1] : ''
}

/** 列外部 CalDAV 服务器的日历集合 */
async function caldavListCalendars(serverUrl, username, password) {
  const body = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><c:calendar-color/><cs:getctag/></d:prop>
</d:propfind>`
  const resp = await fetchWithTimeout(serverUrl, {
    method: 'PROPFIND',
    headers: {
      Authorization: basicAuth(username, password),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body,
  })
  if (!resp.ok) throw new Error(`CalDAV PROPFIND 失败 (${resp.status})`)
  const xml = await resp.text()
  const responses = findXmlTags(xml, 'response')
  const base = new URL(serverUrl)
  const result = []
  for (const r of responses) {
    const propstat = findXmlTag(r, 'propstat')
    const prop = findXmlTag(propstat || r, 'prop')
    const resType = findXmlTag(prop, 'resourcetype')
    if (!/<(?:[a-zA-Z0-9]+:)?calendar\b/i.test(resType)) continue
    const hrefRaw = findXmlTag(r, 'href').trim()
    if (!hrefRaw) continue
    const absUrl = hrefRaw.startsWith('http') ? hrefRaw : new URL(hrefRaw, base.origin).toString()
    const name = findXmlTag(prop, 'displayname') || decodeURIComponent(absUrl.split('/').filter(Boolean).pop() || '日历')
    const color = findXmlTag(prop, 'calendar-color') || '#0078d4'
    result.push({ id: absUrl, remoteId: absUrl, url: absUrl, name, color })
  }
  return result
}

async function caldavFetchEvents(calendarUrl, username, password, startTime, endTime) {
  const fmtIcs = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${fmtIcs(startTime)}" end="${fmtIcs(endTime)}"/></c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`
  const resp = await fetchWithTimeout(calendarUrl, {
    method: 'REPORT',
    headers: {
      Authorization: basicAuth(username, password),
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body,
  })
  if (!resp.ok) throw new Error(`CalDAV REPORT 失败 (${resp.status})`)
  const xml = await resp.text()
  const datas = findXmlTags(xml, 'calendar-data')
  const events = []
  for (const d of datas) {
    if (!d.includes('BEGIN:VEVENT')) continue
    events.push(...parseIcsEvents(d))
  }
  return events
}

/** Exchange EWS SOAP 请求 */
async function ewsSoap(serverUrl, username, password, soapAction, innerXml) {
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
  <s:Body>${innerXml}</s:Body>
</s:Envelope>`
  const url = serverUrl || 'https://outlook.office365.com/EWS/Exchange.asmx'
  const resp = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(username, password),
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: soapAction,
    },
    body: envelope,
  })
  const text = await resp.text()
  if (!resp.ok) throw new Error(`EWS 请求失败 (${resp.status})`)
  return text
}

async function ewsListEvents(serverUrl, username, password) {
  const now = Date.now()
  const start = new Date(now - 30 * 86400000).toISOString()
  const end = new Date(now + 90 * 86400000).toISOString()
  const inner = `<m:FindItem Traversal="Shallow">
    <m:ItemShape><t:BaseShape>Default</t:BaseShape></m:ItemShape>
    <m:CalendarView StartDate="${start}" EndDate="${end}" MaxEntriesReturned="200"/>
    <m:ParentFolderIds><t:DistinguishedFolderId Id="calendar"/></m:ParentFolderIds>
  </m:FindItem>`
  const xml = await ewsSoap(serverUrl, username, password, 'FindItem', inner)
  const items = findXmlTags(xml, 'CalendarItem')
  return items.map((item) => {
    const id = getXmlAttr(findXmlTag(item, 'ItemId'), 'Id')
    const start = Date.parse(findXmlTag(item, 'Start')) || Date.now()
    const end = Date.parse(findXmlTag(item, 'End')) || start + 3600000
    return {
      externalId: id || cryptoId(),
      title: stripTags(findXmlTag(item, 'Subject')) || '',
      description: stripTags(findXmlTag(item, 'Body')) || null,
      location: stripTags(findXmlTag(item, 'Location')) || null,
      startTime: start,
      endTime: end,
      allDay: /<t:IsAllDayEvent>true<\/t:IsAllDayEvent>/i.test(item),
      timezone: 'UTC',
      repeatRule: null,
    }
  })
}

export async function testExternalConnection(accountRow, env) {
  const password = accountRow.encrypted_password ? aesDecrypt(accountRow.encrypted_password, env.AES_KEY) : ''
  if (accountRow.type === 'caldav') {
    const cals = await caldavListCalendars(accountRow.server_url, accountRow.username, password)
    return Array.isArray(cals)
  }
  if (accountRow.type === 'exchange') {
    const inner = `<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape><m:FolderIds><t:DistinguishedFolderId Id="calendar"/></m:FolderIds></m:GetFolder>`
    await ewsSoap(accountRow.server_url, accountRow.username, password, 'GetFolder', inner)
    return true
  }
  if (accountRow.type === 'microsoft_graph') {
    const resp = await fetchWithTimeout('https://graph.microsoft.com/v1.0/me', {
      headers: { Authorization: `Bearer ${password}` },
    })
    return resp.ok
  }
  throw new Error(`不支持的日历类型: ${accountRow.type}`)
}

export async function listExternalCalendars(accountRow, env) {
  const password = accountRow.encrypted_password ? aesDecrypt(accountRow.encrypted_password, env.AES_KEY) : ''
  if (accountRow.type === 'caldav') {
    return caldavListCalendars(accountRow.server_url, accountRow.username, password)
  }
  if (accountRow.type === 'exchange') {
    return [{ id: 'exchange-default', remoteId: 'exchange-default', url: accountRow.server_url || '', name: 'Exchange 日历', color: '#0078d4' }]
  }
  if (accountRow.type === 'microsoft_graph') {
    const resp = await fetchWithTimeout('https://graph.microsoft.com/v1.0/me/calendars', {
      headers: { Authorization: `Bearer ${password}` },
    })
    if (!resp.ok) throw new Error(`Graph 获取日历失败 (${resp.status})`)
    const json = await resp.json()
    return (json.value || []).map((c) => ({ id: c.id, remoteId: c.id, url: c.webLink || '', name: c.name, color: '#0078d4' }))
  }
  throw new Error(`不支持的日历类型: ${accountRow.type}`)
}

export async function listExternalEvents(accountRow, calendarRemoteIdOrUrl, startTime, endTime, env) {
  const password = accountRow.encrypted_password ? aesDecrypt(accountRow.encrypted_password, env.AES_KEY) : ''
  if (accountRow.type === 'caldav') {
    const url = calendarRemoteIdOrUrl || accountRow.server_url
    return caldavFetchEvents(url, accountRow.username, password, startTime, endTime)
  }
  if (accountRow.type === 'exchange') {
    return ewsListEvents(accountRow.server_url, accountRow.username, password)
  }
  if (accountRow.type === 'microsoft_graph') {
    const url = `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(calendarRemoteIdOrUrl || '')}/calendarView?startDateTime=${new Date(startTime).toISOString()}&endDateTime=${new Date(endTime).toISOString()}&$top=200`
    const resp = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${password}` } })
    if (!resp.ok) throw new Error(`Graph 获取事件失败 (${resp.status})`)
    const json = await resp.json()
    return (json.value || []).map((e) => ({
      externalId: e.id,
      title: e.subject || '',
      description: e.body?.content || null,
      location: e.location?.displayName || null,
      startTime: Date.parse(e.start?.dateTime + (e.start?.dateTime.endsWith('Z') ? '' : 'Z')) || Date.now(),
      endTime: Date.parse(e.end?.dateTime + (e.end?.dateTime.endsWith('Z') ? '' : 'Z')) || Date.now() + 3600000,
      allDay: Boolean(e.isAllDay),
      timezone: e.start?.timeZone || 'UTC',
      repeatRule: null,
    }))
  }
  throw new Error(`不支持的日历类型: ${accountRow.type}`)
}

export async function createExternalEvent(accountRow, calendarUrl, event, env) {
  try {
    const password = accountRow.encrypted_password ? aesDecrypt(accountRow.encrypted_password, env.AES_KEY) : ''
    if (accountRow.type === 'caldav') {
      const base = calendarUrl || accountRow.server_url
      const uid = `${Date.now()}@smartriver.calendar`
      const ics = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SmartRiverCalendar//EN',
        'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
        `DTSTART:${new Date(event.startTime).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
        `DTEND:${new Date(event.endTime).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`,
        `SUMMARY:${escapeXml(event.title || '事件')}`,
        ...(event.description ? [`DESCRIPTION:${escapeXml(event.description)}`] : []),
        'END:VEVENT', 'END:VCALENDAR',
      ].join('\r\n')
      const fileUrl = base.endsWith('/') ? `${base}${uid}.ics` : `${base}/${uid}.ics`
      const resp = await fetchWithTimeout(fileUrl, {
        method: 'PUT',
        headers: { Authorization: basicAuth(accountRow.username, password), 'Content-Type': 'text/calendar; charset=utf-8' },
        body: ics,
      })
      return resp.ok ? { success: true, external_id: uid } : { success: false, error: `PUT 失败 (${resp.status})` }
    }
    return { success: false, error: '该类型暂不支持在服务端创建外部事件，请在客户端本地同步' }
  } catch (e) {
    return { success: false, error: e.message }
  }
}

export async function updateExternalEvent() {
  return { success: false, error: '请通过客户端本地编辑后云同步更新外部事件' }
}

/** 同步一个外部账号的所有日历事件到本地 TablesDB（upsert 去重，不重复插入） */
export async function syncExternalAccount(ctx, accountRow) {
  const { db } = ctx
  const env = ctx.env || process.env
  const userNumId = accountRow.user_num_id
  // rowSecurity 开启时必须写入真实归属用户权限，不能写空数组导致用户读不到数据
  const userRowPerms = await resolveAccountRowPerms(db, accountRow, ctx.auth)

  const now = Date.now()
  const remoteCals = await listExternalCalendars(accountRow, env)
  let syncedCalendars = 0
  let createdEvents = 0
  let updatedEvents = 0

  // 拉取该用户本地已有日历（一次查全，减少请求）
  const localCals = await db.listAllRows('calendars', [Q.equal('user_num_id', [userNumId])])
  const localEvents = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId])])

  for (const rc of remoteCals) {
    // 1. 匹配或创建本地日历（calendars 表无 external_id 列；client_id 限长 64，用哈希标记外部日历键）
    const extKey = `ext_${crypto.createHash('sha256').update(`${accountRow.num_id}:${rc.remoteId || rc.id}`).digest('hex').slice(0, 32)}`
    let cal = localCals.find((c) => c.client_id === extKey)
    if (!cal) {
      cal = localCals.find((c) => c.account_num_id === accountRow.num_id && c.name === rc.name)
    }
    if (!cal) {
      const calData = {
        num_id: await nextNumId(db, 'calendars', 'num_id'),
        user_num_id: userNumId,
        name: String(rc.name || '外部日历').slice(0, 100),
        color: rc.color || '#0078d4',
        type: accountRow.type === 'caldav' ? 'caldav' : 'exchange',
        account_num_id: accountRow.num_id,
        visible: true,
        sync_enabled: true,
        client_id: extKey,
        created_at: now,
        updated_at: now,
      }
      cal = await db.createRow('calendars', calData, userRowPerms)
      localCals.push(cal)
    } else if (cal.deleted_at != null) {
      await db.updateRow('calendars', cal.$id, { deleted_at: null, updated_at: now })
    }
    syncedCalendars++

    // 2. 拉取远程事件并 upsert（按 calendar_num_id + external_id 匹配，不重复插入）
    // 远端拉取失败必须抛出错误计入失败，绝不能当作空日历继续覆盖本地数据
    const events = await listExternalEvents(accountRow, rc.url || rc.remoteId || rc.id, now - 30 * 86400000, now + 90 * 86400000, env)
    for (const ev of events) {
      const existing = localEvents.find((e) => e.calendar_num_id === cal.num_id && e.external_id === ev.externalId && e.deleted_at == null)
      if (existing) {
        await db.updateRow('events', existing.$id, {
          title: String(ev.title || '').slice(0, 500),
          description: ev.description ?? null,
          start_time: ev.startTime,
          end_time: ev.endTime,
          all_day: Boolean(ev.allDay),
          location: ev.location ?? null,
          timezone: ev.timezone || 'UTC',
          updated_at: now,
        })
        updatedEvents++
      } else {
        const created = await db.createRow('events', {
          num_id: await nextNumId(db, 'events', 'num_id'),
          user_num_id: userNumId,
          title: String(ev.title || '无标题').slice(0, 500),
          description: ev.description ?? null,
          start_time: ev.startTime,
          end_time: ev.endTime,
          all_day: Boolean(ev.allDay),
          calendar_num_id: cal.num_id,
          timezone: ev.timezone || 'UTC',
          location: ev.location ?? null,
          external_id: ev.externalId,
          repeat_rule: ev.repeatRule ? String(ev.repeatRule) : null,
          created_at: now,
          updated_at: now,
        }, userRowPerms)
        localEvents.push(created)
        createdEvents++
      }
    }

    // 3. 更新 sync_state
    const states = await db.listAllRows('sync_states', [
      Q.equal('user_num_id', [userNumId]),
      Q.equal('account_num_id', [accountRow.num_id]),
      Q.equal('calendar_num_id', [cal.num_id]),
    ])
    const stData = { last_sync_at: now, sync_token: String(now) }
    if (states[0]) {
      await db.updateRow('sync_states', states[0].$id, stData)
    } else {
      await db.createRow('sync_states', {
        user_num_id: userNumId,
        account_num_id: accountRow.num_id,
        calendar_num_id: cal.num_id,
        ...stData,
      }, userRowPerms)
    }
  }

  return {
    status: 'completed',
    account_id: accountRow.num_id,
    message: '同步完成',
    total_calendars: remoteCals.length,
    synced_calendars: syncedCalendars,
    created_events: createdEvents,
    updated_events: updatedEvents,
    synced_events: createdEvents + updatedEvents,
  }
}
