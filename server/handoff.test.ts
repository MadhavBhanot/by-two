import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { advanceTo, at } from './run.ts'
import { resetRun } from './seed.ts'
import { handoff, startTestApi } from './testing.ts'

let api: Awaited<ReturnType<typeof startTestApi>>
let runId: string
before(async () => void (api = await startTestApi()))
after(() => api.stop())
beforeEach(async () => void ({ runId } = await resetRun(api.db, { background: false })))

const counts = async () =>
  (
    await api.query(`SELECT (SELECT count(*) FROM cases) AS cases, (SELECT count(*) FROM lab_checks) AS checks,
      (SELECT count(*) FROM outreach WHERE kind = 'INITIAL') AS calls, (SELECT count(*) FROM outreach WHERE kind = 'PROMISE') AS promises,
      (SELECT count(*) FROM history) AS history, (SELECT max(edit_version) FROM reports) AS version`)
  )[0]
const NOTHING = { cases: 0, checks: 0, calls: 0, promises: 0, history: 0, version: 0 }
const ONE_CASE = { cases: 1, checks: 1, calls: 1, promises: 0, history: 1, version: 1 }

test('A1: one warning adds one case, one check, one first call and no promise. L-043 adds nothing.', async () => {
  const ordinary = await api.d1.get('/api/orders/L-043')
  assert.equal(ordinary.body.caseStatus, 'NONE')
  assert.deepEqual((await api.d1.get('/api/queue')).body.rows, [])

  const saved = await api.d1.send('R-042', handoff(runId, { requestId: 'warn-042' }))
  assert.deepEqual(saved, { status: 200, body: { requestId: 'warn-042', reportId: 'R-042', runId, editVersion: 1 } })
  assert.deepEqual(await counts(), ONE_CASE)

  const { rows } = (await api.d2.get('/api/queue')).body
  assert.equal(rows.length, 1)
  assert.equal(rows[0].report.orderRef, 'L-042')
  assert.equal(rows[0].case.deskOwner, 'D1')
  assert.deepEqual(rows[0].next, { kind: 'CONTACT', owner: 'D1', dueAt: at('13:10') })
  assert.equal(rows[0].urgency, 'DUE')
  assert.equal(rows[0].check.dueAt, at('13:50'))
})

test('the case shows only what was confirmed, and claims no release', async () => {
  await api.d1.send('R-042', handoff(runId, {}, { facts: [{ code: 'TSH', state: 'REPEAT' }] }))
  const { body } = await api.d1.get('/api/cases/R-042')
  assert.deepEqual(body.tests.map((t: any) => [t.code, t.state, t.confirmedAt]), [
    ['LFT', 'UNKNOWN', null],
    ['TSH', 'REPEAT', at('13:10')],
    ['VITD', 'UNKNOWN', null],
  ])
  assert.equal(body.stage, 'REPEAT')
  assert.equal(body.canSayReleased, false)
  assert.equal(body.receipt, null)
  assert.equal(body.suggestedWording, 'I’m checking with the lab. I can’t confirm availability yet.')
  assert.deepEqual([body.history.length, body.history[0].actor, body.history[0].source], [1, 'D1', 'V1'])
})

test('time passing makes work overdue and changes no fact', async () => {
  await api.d1.send('R-042', handoff(runId))
  const before = (await api.d1.get('/api/cases/R-042')).body
  await advanceTo(api.db, at('14:05'))
  const later = (await api.d1.get('/api/cases/R-042')).body
  assert.deepEqual([later.urgency, later.checkOverdue, later.contactOverdue, later.estimatePassed], ['OVERDUE', true, true, true])
  assert.deepEqual(later.tests, before.tests)
  assert.equal(later.case.lastLabAt, at('13:10'))
})

test('a retry returns the saved answer, even after the clock moved', async () => {
  const command = handoff(runId)
  const first = await api.d1.send('R-042', command)
  await advanceTo(api.db, at('13:30'))
  assert.deepEqual(await api.d1.send('R-042', command), first)
  assert.deepEqual(await counts(), ONE_CASE)
})

test('the same request sent twice at once creates one case', async () => {
  const command = handoff(runId)
  const [a, b] = await Promise.all([api.d1.send('R-042', command), api.d1.send('R-042', command)])
  assert.deepEqual([a.status, b.status], [200, 200])
  assert.deepEqual(await counts(), ONE_CASE)
})

test('a used request ID with different content, or from another colleague, is refused', async () => {
  const command = handoff(runId)
  await api.d1.send('R-042', command)
  const changed = await api.d1.send('R-042', { ...command, data: { ...command.data, nextCheckAt: at('13:55') } })
  assert.deepEqual([changed.status, changed.body.error], [409, 'REQUEST_REUSED'])
  const other = await api.d2.send('R-042', command)
  assert.deepEqual([other.status, other.body.error], [409, 'REQUEST_REUSED'])
  assert.deepEqual(await counts(), ONE_CASE)
})

test('two colleagues entering the same warning get one case', async () => {
  const [a, b] = await Promise.all([api.d1.send('R-042', handoff(runId)), api.d2.send('R-042', handoff(runId))])
  assert.deepEqual([a.status, b.status].sort(), [200, 409])
  const again = await api.d2.send('R-042', handoff(runId, { expectedVersion: 1 }))
  assert.deepEqual([again.status, again.body.error], [409, 'CASE_EXISTS'])
  assert.deepEqual(await counts(), ONE_CASE)
})

test('a tab from before a reset cannot write', async () => {
  const stale = handoff(runId)
  await resetRun(api.db, { background: false })
  const res = await api.d1.send('R-042', stale)
  assert.deepEqual([res.status, res.body.error], [409, 'RUN_CHANGED'])
  assert.deepEqual(await counts(), NOTHING)
})

const TWO_REPEATS = [{ code: 'TSH', state: 'REPEAT' }, { code: 'LFT', state: 'REPEAT' }]
const REFUSED: [string, number, string, Record<string, unknown>, Record<string, unknown>][] = [
  ['wrong sample', 422, 'NO_MATCH', {}, { sampleRef: 'S-043' }],
  ['wrong order', 422, 'NO_MATCH', {}, { orderRef: 'L-043' }],
  ['wrong report edition', 422, 'NO_MATCH', {}, { edition: 2 }],
  ['a test this report does not cover', 422, 'UNKNOWN_TEST', {}, { facts: [{ code: 'TSH', state: 'REPEAT' }, { code: 'CBC', state: 'VERIFIED' }] }],
  ['the same test twice', 422, 'UNKNOWN_TEST', {}, { facts: [{ code: 'TSH', state: 'REPEAT' }, { code: 'TSH', state: 'VERIFIED' }] }],
  ['two repeats at once', 422, 'UNSUPPORTED', {}, { facts: TWO_REPEATS }],
  ['an ordinary batch wait', 422, 'UNSUPPORTED', {}, { affectedCode: 'VITD', facts: [{ code: 'VITD', state: 'BATCH_WAIT' }] }],
  ['a warning from the future', 422, 'BAD_TIME', { occurredAt: at('13:11') }, {}],
  ['a next check before the warning', 422, 'BAD_TIME', {}, { nextCheckAt: at('13:10') }],
  ['an old page version', 409, 'STALE', { expectedVersion: 3 }, {}],
  ['an extra field', 400, 'INVALID', { actor: 'D2' }, {}],
]
for (const [name, status, error, change, data] of REFUSED) {
  test(`refused without a trace: ${name}`, async () => {
    const res = await api.d1.send('R-042', handoff(runId, change, data))
    assert.deepEqual([res.status, res.body.error], [status, error])
    assert.deepEqual(await counts(), NOTHING)
  })
}

test('unknown references and missing sessions are refused', async () => {
  assert.equal((await api.d1.get('/api/orders/L-04')).status, 404)
  assert.equal((await api.d1.get('/api/cases/R-042')).status, 404)
  assert.equal((await api.d1.send('R-999', handoff(runId))).status, 404)
  assert.equal((await api.call(null, 'GET', '/api/queue')).status, 401)
  for (const token of ['made-up', 'demo-D3', 'demo-SIM']) assert.equal((await api.call(token, 'GET', '/api/queue')).status, 401)
  assert.equal((await api.call(null, 'POST', '/api/session', { actor: 'V1' })).status, 400)
})

test('the queue puts disputes first, then the earliest obligation', async () => {
  await api.d1.send('R-042', handoff(runId))
  const other = handoff(runId, {}, { orderRef: 'L-043', sampleRef: 'S-043', facts: [{ code: 'TSH', state: 'REPEAT' }], nextCheckAt: at('13:30') })
  await api.d2.send('R-043', other)
  const order = async () => (await api.d1.get('/api/queue')).body.rows.map((r: any) => r.report.orderRef)
  // Both first calls are due now, so the earlier estimate decides.
  assert.deepEqual(await order(), ['L-042', 'L-043'])
  await api.query(`UPDATE outreach SET next_attempt_at = $1`, [at('14:30')])
  assert.deepEqual(await order(), ['L-043', 'L-042'])
  await api.query(`UPDATE cases SET dispute = 'EVIDENCE' WHERE report_id = 'R-042'`)
  assert.deepEqual(await order(), ['L-042', 'L-043'])
})
