/**
 * 主仓库真实 Web Repository 对接自建 Appwrite API Function 的端到端联调测试
 *
 * 默认跳过（避免日常离线单测访问外网），执行方式：
 *   SMOKE_REMOTE=1 npx vitest run src/__tests__/appwrite-web-repos.smoke.test.ts
 */
import { describe, it, expect } from 'vitest'
import { WebApiClient } from '@/platform/web/api-client'
import { WebAuthRepository } from '@/platform/web/auth.repo'
import { WebCalendarRepository } from '@/platform/web/calendar.repo'
import { WebEventRepository } from '@/platform/web/event.repo'
import { WebTodoRepository } from '@/platform/web/todo.repo'
const BASE = 'https://calendar-api.functions.app.menghuan.life/v1'

describe.skipIf(import.meta.env.VITE_SMOKE_REMOTE !== '1' && !(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.SMOKE_REMOTE)('Web Repository ↔ Appwrite Function 真实联调', () => {
  it('AuthRepository(RSA) 登录 + Calendar/Event/Todo Repository 完整 CRUD', async () => {
    const client = new WebApiClient()
    client.setApiUrl(BASE)
    const authRepo = new WebAuthRepository(client)

    // 1. 通过 authRepo.getPublicKey() 用 RSA-OAEP-SHA256 加密密码
    const email = `webrepo_${Date.now().toString(36)}@example.com`
    const password = 'RepoTest123!@'

    const pubB64 = await authRepo.getPublicKey()
    expect(pubB64.length).toBeGreaterThan(300)

    // 使用 WebCrypto 与 src/services/rsa.ts 相同算法加密
    const binary = atob(pubB64)
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
    const key = await crypto.subtle.importKey('spki', bytes.buffer, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt'])
    const enc = (plain: string) => crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, new TextEncoder().encode(plain)).then((buf) => btoa(String.fromCharCode(...new Uint8Array(buf))))

    const reg = await authRepo.register(email, await enc(password), '联调用户')
    expect(reg.accessToken).toBeTruthy()

    const login = await authRepo.login(email, await enc(password))
    expect(login.accessToken).toBeTruthy()
    expect(client.getAccessToken()).toBe(login.accessToken)

    // 2. Calendar Repository
    const calRepo = new WebCalendarRepository(client)
    const initialCals = await calRepo.getAll()
    expect(initialCals.length).toBeGreaterThanOrEqual(1)

    const cal = await calRepo.create({ name: '联调日历', color: '#123456', type: 'online', visible: true, syncEnabled: true })
    expect(cal.name).toBe('联调日历')

    // 3. Event Repository（camelCase 转换校验）
    const evRepo = new WebEventRepository(client)
    const now = Date.now()
    const ev = await evRepo.create({ title: '联调事件', startTime: now, endTime: now + 3600000, allDay: false, calendarId: Number(cal.id), timezone: 'Asia/Shanghai' })
    expect(ev.title).toBe('联调事件')
    const byCal = await evRepo.getByCalendarId(Number(cal.id))
    expect(byCal.some((e) => e.id === ev.id)).toBe(true)

    // 4. Todo Repository
    const tdRepo = new WebTodoRepository(client)
    const td = await tdRepo.create({ title: '联调待办', priority: 'high', calendarId: Number(cal.id), completed: false })
    expect(td.title).toBe('联调待办')
    const tdList = await tdRepo.getByCalendarId(Number(cal.id))
    expect(tdList.some((t) => t.id === td.id)).toBe(true)

    // 5. 清理
    await evRepo.delete(Number(ev.id))
    await tdRepo.delete(Number(td.id))
    await calRepo.delete(Number(cal.id))
  }, 60000)
})
