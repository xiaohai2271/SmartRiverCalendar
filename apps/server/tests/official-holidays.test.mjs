import test from 'node:test'
import assert from 'node:assert/strict'
import { handleOfficialHolidayRoute, validateOfficialHolidayPayload, OFFICIAL_HOLIDAY_KV_KEY } from '../functions/api/src/routes/holidays.mjs'

function makeDb(initialRows = []) {
  const rows = [...initialRows]
  return {
    rows,
    async listAllRows() { return rows },
    async createRow(tableId, data) {
      const row = { $id: 'row_' + (rows.length + 1), ...data }
      rows.push(row)
      return row
    },
    async updateRow(_tableId, id, data) {
      const idx = rows.findIndex((r) => r.$id === id)
      rows[idx] = { ...rows[idx], ...data }
      return rows[idx]
    },
  }
}

test('官方节假日接口首次自动播种并返回 2027 官方放假与补班', async () => {
  const db = makeDb()
  const res = await handleOfficialHolidayRoute({ db, query: {}, headers: {}, body: {} }, '/official-holidays', 'GET')
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['Access-Control-Allow-Origin'], '*')
  const json = JSON.parse(res.body)
  assert.equal(json.code, 0)
  assert.equal(json.data.holidays['2027-02-05'], '春节')
  assert.equal(json.data.holidays['2027-02-13'], '春节')
  assert.equal(json.data.holidays['2027-02-14'], undefined)
  assert.equal(json.data.makeupDays['2027-01-31'], '春节调休')
  assert.equal(json.data.makeupDays['2027-02-14'], '春节调休')
  assert.equal(json.data.makeupDays['2027-05-08'], '劳动节调休')
  assert.equal(json.data.holidays['2027-06-09'], '端午节')
  assert.equal(json.data.holidays['2027-09-15'], '中秋节')
  assert.equal(json.data.makeupDays['2027-09-26'], '国庆节调休')
  assert.equal(json.data.makeupDays['2027-10-09'], '国庆节调休')
  assert.equal(db.rows.length, 1)
  assert.equal(db.rows[0].kv_key, OFFICIAL_HOLIDAY_KV_KEY)
})

test('按 year 过滤只返回对应年份，非法年份返回 400', async () => {
  const db = makeDb()
  const res = await handleOfficialHolidayRoute({ db, query: { year: '2027' }, headers: {}, body: {} }, '/official-holidays', 'GET')
  const json = JSON.parse(res.body)
  assert.equal(json.data.year, 2027)
  assert.ok(Object.keys(json.data.holidays).every((d) => d.startsWith('2027-')))
  assert.ok(Object.keys(json.data.makeupDays).every((d) => d.startsWith('2027-')))

  const bad = await handleOfficialHolidayRoute({ db, query: { year: 'abc' }, headers: {}, body: {} }, '/official-holidays', 'GET')
  assert.equal(bad.statusCode, 400)
})

test('修改 kv_store 中的数据后客户端无需升级即可拿到最新版本', async () => {
  const db = makeDb()
  await handleOfficialHolidayRoute({ db, query: {}, headers: {}, body: {} }, '/official-holidays', 'GET')
  // 模拟后台直接修改数据库 JSON 增加 2028 节假日（无需重新部署 Function）
  db.rows[0].kv_value = JSON.stringify({
    version: 2028010101,
    updatedAt: Date.now(),
    holidays: { '2028-01-01': '元旦', '2028-01-26': '春节' },
    makeupDays: { '2028-01-22': '春节调休' },
  })
  const res = await handleOfficialHolidayRoute({ db, query: { year: '2028' }, headers: {}, body: {} }, '/official-holidays', 'GET')
  const json = JSON.parse(res.body)
  assert.equal(json.data.version, 2028010101)
  assert.equal(json.data.holidays['2028-01-26'], '春节')
  assert.equal(json.data.makeupDays['2028-01-22'], '春节调休')
})

test('POST 更新鉴权与数据校验', () => {
  assert.equal(validateOfficialHolidayPayload({ holidays: { '2027-01-01': '元旦' } }), null)
  assert.ok(validateOfficialHolidayPayload({ holidays: { 'bad-date': 'x' } }))
  assert.ok(validateOfficialHolidayPayload({ holidays: null }))

  return (async () => {
    const prev = process.env.HOLIDAY_ADMIN_KEY
    process.env.HOLIDAY_ADMIN_KEY = 'secret-key'
    try {
      const db = makeDb()
      const denied = await handleOfficialHolidayRoute({ db, query: {}, headers: {}, body: {} }, '/official-holidays', 'POST')
      assert.equal(denied.statusCode, 403)

      const okRes = await handleOfficialHolidayRoute({
        db, query: {}, headers: { 'x-holiday-admin-key': 'secret-key' },
        body: { holidays: { '2028-01-01': '元旦' }, makeupDays: {} },
      }, '/official-holidays', 'POST')
      assert.equal(JSON.parse(okRes.body).code, 0)
    } finally {
      if (prev === undefined) delete process.env.HOLIDAY_ADMIN_KEY
      else process.env.HOLIDAY_ADMIN_KEY = prev
    }
  })()
})
