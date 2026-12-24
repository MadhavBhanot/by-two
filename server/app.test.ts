import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { at } from './run.ts'
import { startTestApi } from './testing.ts'

let api: Awaited<ReturnType<typeof startTestApi>>
before(async () => void (api = await startTestApi()))
after(() => api.stop())

test('the API reports the current shift', async () => {
  const { status, body } = await api.call(null, 'GET', '/api/health')
  assert.deepEqual([status, body.ok, body.now], [200, true, at('13:10')])
})

test('an unknown API route is a JSON 404, not a page', async () => {
  const { status, body } = await api.call(null, 'GET', '/api/nope')
  assert.deepEqual([status, body.error], [404, 'NOT_FOUND'])
})

test('unreadable input is the caller’s mistake, not a fault', async () => {
  const d1 = (await api.call(null, 'POST', '/api/session', { actor: 'D1' })).body.token
  for (const ref of ['%00', '%ZZ']) {
    const { status, body } = await api.call(d1, 'GET', `/api/orders/${ref}`)
    assert.deepEqual([ref, status, body.error], [ref, 400, 'INVALID'])
  }
})
