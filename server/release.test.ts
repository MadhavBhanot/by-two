import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { CaseView, Evidence } from '../shared/api.ts'
import { execute } from './commands.ts'
import { FIXTURES } from './fixtures.ts'
import { advanceTo, at, readRun } from './run.ts'
import { resetRun } from './seed.ts'
import { handoff, startTestApi } from './testing.ts'

let api: Awaited<ReturnType<typeof startTestApi>>
let runId: string
before(async () => void (api = await startTestApi()))
after(() => api.stop())

type Reply = Promise<{ status: number; body: any }>
const ok = async (sent: Reply) => {
  const res = await sent
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body
}
const refused = async (sent: Reply, status: number, code: string) => {
  const { status: got, body } = await sent
  assert.deepEqual([got, body.error], [status, code])
}
const view = async (): Promise<CaseView> => (await api.d1.get('/api/cases/R-042')).body
const facts = ({ now: _, ...rest }: CaseView) => rest
const V = (code: string) => ({ code, state: 'VERIFIED' })
const AVAILABLE = 'Your report is available through the lab’s usual channel.'

// Every test starts at the end of A5: review accepted, V1 checking at 14:50, D1 calling at 14:55.
beforeEach(async () => {
  ;({ runId } = await resetRun(api.db, { background: false }))
  await ok(api.d1.send('R-042', handoff(runId)))
  await ok(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:30'), decisionAt: at('15:00') }))
  await ok(api.act(api.d1, 'RecordCheck', '13:50', { facts: [V('VITD')], nextCheckAt: at('14:10') }))
  await ok(api.act(api.d1, 'RecordCheck', '14:10', { facts: [V('TSH')], review: 'SENT', nextCheckAt: at('14:20') }))
  await ok(api.act(api.d1, 'RecordCheck', '14:20', { review: 'ACCEPTED', nextCheckAt: at('14:50') }))
  await ok(api.act(api.d1, 'RecordContact', '14:25', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:55') }))
})
const release = () => api.evidence('14:45', 'R-042-release')
const tellPatient = (time = '14:48') => api.act(api.d1, 'RecordContact', time, { outcome: 'REACHED_RELEASE' })

test('A6: another report’s release changes nothing', async () => {
  await advanceTo(api.db, at('14:45'))
  const before = await view()
  await refused(api.evidence('14:45', 'R-043-release'), 422, 'UNRELATED')
  assert.deepEqual(await view(), before)
})

test('A6: an incomplete release pauses the case and keeps every commitment', async () => {
  const before = await view()
  const ack = await ok(api.evidence('14:45', 'R-042-incomplete'))
  assert.match(ack.warning, /tests covered do not match/)
  const c = await view()
  assert.deepEqual([c.case.dispute, c.stage, c.canSayReleased, c.receipt, c.report.review], ['SCOPE', 'DISPUTED', false, null, 'ACCEPTED'])
  assert.deepEqual([c.checks, c.outreach], [before.checks, before.outreach])
  assert.deepEqual(c.actions, ['RecordContact'])
  // Even the correct record cannot settle it here. That is the lab's job.
  await refused(release(), 422, 'DISPUTED')
  await refused(tellPatient(), 422, 'NO_RELEASE')
  await ok(api.act(api.d1, 'RecordContact', '14:50', { outcome: 'REACHED_UPDATE' }))
})

test('A6: the exact release ends only the lab check, and the call is still owed', async () => {
  await ok(release())
  const c = await view()
  assert.deepEqual([c.stage, c.canSayReleased, c.closed, c.report.review], ['RELEASED', true, false, 'COMPLETE'])
  assert.deepEqual([c.check, c.checks.at(-1)!.outcome], [null, 'ANSWERED'])
  assert.deepEqual([c.contact!.kind, c.contact!.promisedFor, c.contact!.nextAttemptAt, c.contact!.reachedAt], ['PROMISE', at('14:55'), at('14:45'), null])
  assert.deepEqual([c.next!.kind, c.urgency, c.suggestedWording], ['CONTACT', 'DUE', AVAILABLE])
})

test('A7: a repeated receipt adds nothing, and the last call closes the case', async () => {
  await ok(release())
  const before = await view()
  assert.equal((await ok(release())).editVersion, before.report.editVersion)
  assert.deepEqual(await view(), before)

  await ok(tellPatient())
  const c = await view()
  assert.deepEqual([c.closed, c.check, c.contact, c.report.editVersion], [true, null, null, 8])
  const promises = c.outreach.filter((o) => o.kind === 'PROMISE')
  assert.deepEqual(promises.map((p) => p.reachedAt! <= p.promisedFor!), [true, true])
  assert.deepEqual((await api.d1.get('/api/queue')).body.rows, [])
  assert.equal((await api.d1.get('/api/orders/L-042')).body.caseStatus, 'CLOSED')
  assert.equal((await api.query('SELECT count(*) AS n FROM release_receipts'))[0]!.n, 1)
})

test('a closed case cannot be transferred even when the command names its current owner and version', async () => {
  await ok(release())
  await ok(tellPatient())
  const closed = await view()
  await refused(api.act(api.d2, 'AcceptHandover', '14:48', { fromOwner: 'D1' }), 409, 'NOT_OPEN')
  assert.deepEqual(await view(), closed)
})

test('a same-minute retry needs confirmation before a release can close', async () => {
  await ok(release())
  await ok(api.act(api.d1, 'RecordContact', '14:48', { outcome: 'UNVERIFIED', nextAttemptAt: at('14:52') }))
  await refused(tellPatient(), 409, 'CONFIRM_RETRY')
  assert.equal((await view()).closed, false)
  await ok(api.act(api.d1, 'RecordContact', '14:48', { outcome: 'REACHED_RELEASE', confirmedRetry: true }))
  assert.equal((await view()).closed, true)
})

test('an older unanswered call cannot defer the immediate contact due on release', async () => {
  await ok(release())
  await ok(api.act(api.d1, 'RecordContact', '14:48', { outcome: 'NO_ANSWER', nextAttemptAt: at('15:30') }, { occurredAt: at('14:40') }))
  const c = await view()
  assert.deepEqual([c.contact!.nextAttemptAt, c.history[0]!.action], [at('14:45'), 'ReceiveEvidence'])
  assert.equal(c.history[1]!.occurredAt, at('14:40'))
  await ok(tellPatient())
  assert.equal((await view()).closed, true)
})

test('A7: a dispute after closing reopens the case and keeps the past', async () => {
  await ok(release())
  await ok(tellPatient())
  const closed = await view()
  assert.deepEqual(closed.actions, ['FlagConflict'])
  // Anyone at the desk may raise a concern, not only the owner.
  await ok(api.act(api.d2, 'FlagConflict', '15:05', { reason: 'EVIDENCE' }))
  const c = await view()
  assert.deepEqual([c.closed, c.canSayReleased, c.urgency], [false, false, 'DISPUTED'])
  assert.notEqual(c.suggestedWording, AVAILABLE)
  assert.deepEqual([c.check!.question, c.check!.dueAt], ['RECONCILE', at('15:05')])
  assert.deepEqual([c.contact!.kind, c.contact!.nextAttemptAt], ['INITIAL', at('15:05')])
  assert.deepEqual(c.receipt, closed.receipt)
  assert.deepEqual(c.outreach.slice(0, 3), closed.outreach)
  assert.equal((await api.d1.get('/api/queue')).body.rows.length, 1)
  await refused(api.act(api.d2, 'FlagConflict', '15:06', { reason: 'EVIDENCE' }), 422, 'DISPUTED')
})

test('A8, second half: a failure while saving the receipt also undoes the review', async () => {
  await advanceTo(api.db, at('14:45'))
  const before = await view()
  await api.db.tx((tx) => tx.exec(`CREATE TRIGGER storage_fault BEFORE INSERT ON release_receipts FOR EACH ROW EXECUTE FUNCTION refuse('disk trouble')`))
  const logged = console.error
  console.error = () => {}
  const same = { requestId: 'receipt-042' }
  await refused(api.evidence('14:45', 'R-042-release', same), 500, 'FAULT').finally(() => (console.error = logged))
  assert.deepEqual(await view(), before)
  await api.db.tx((tx) => tx.exec('DROP TRIGGER storage_fault ON release_receipts'))
  const first = await ok(api.evidence('14:45', 'R-042-release', same))
  assert.deepEqual(await ok(api.evidence('14:45', 'R-042-release', { ...same, expectedVersion: 6 })), first)
  assert.equal((await view()).report.editVersion, before.report.editVersion + 1)
})

test('A9: an earlier call entered late counts, but cannot stand in for the final call', async () => {
  await ok(release())
  await refused(api.act(api.d1, 'RecordContact', '14:47', { outcome: 'REACHED_RELEASE' }, { occurredAt: at('14:40') }), 422, 'NO_RELEASE')
  await ok(api.act(api.d1, 'RecordContact', '14:47', { outcome: 'REACHED_UPDATE' }, { occurredAt: at('14:40') }))
  const c = await view()
  assert.equal(c.outreach.find((o) => o.promisedFor === at('14:55'))!.reachedAt, at('14:40'))
  assert.deepEqual([c.contact!.kind, c.contact!.nextAttemptAt, c.closed], ['FINAL', at('14:47'), false])
  await refused(api.act(api.d1, 'RecordContact', '14:48', { outcome: 'REACHED_UPDATE' }), 422, 'UNSUPPORTED')
  await ok(tellPatient('14:49'))
  assert.equal((await view()).closed, true)
})

test('a release before anyone promised a call still creates one', async () => {
  await ok(api.act(api.d1, 'RecordContact', '14:40', { outcome: 'REACHED_UPDATE' }))
  assert.equal((await view()).contact, null)
  await ok(release())
  assert.deepEqual([(await view()).contact!.kind, (await view()).urgency], ['FINAL', 'DUE'])
})

const good = FIXTURES['R-042-release']
const MISMATCHES: [string, Partial<Evidence>, string][] = [
  ['another edition', { edition: 2 }, 'IDENTITY'],
  ['another sample', { sampleRef: 'S-099' }, 'IDENTITY'],
  ['a test listed twice', { codes: ['LFT', 'LFT', 'TSH'] }, 'SCOPE'],
  ['an extra test', { codes: [...good.codes, 'CBC'] }, 'SCOPE'],
  ['no completed review', { reviewedAt: null }, 'EVIDENCE'],
  ['release before the last lab confirmation', { reviewedAt: at('14:15'), releasedAt: at('14:15') }, 'EVIDENCE'],
  ['review after release', { reviewedAt: at('14:46') }, 'EVIDENCE'],
]
const send = async (change: Partial<Evidence>, requestId: string) => {
  const data = { ...good, ...change }
  const { report } = await view()
  return execute(api.db, 'SIM', 'R-042', { type: 'ReceiveEvidence', runId, requestId, expectedVersion: report.editVersion, occurredAt: data.releasedAt, data })
}
for (const [name, change, reason] of MISMATCHES) {
  test(`evidence pauses the case: ${name}`, async () => {
    await advanceTo(api.db, at('14:46'))
    assert.ok((await send(change, 'odd')).warning)
    const c = await view()
    assert.deepEqual([c.case.dispute, c.receipt, c.canSayReleased], [reason, null, false])
  })
}

test('different evidence after a valid release pauses the case and keeps the original proof', async () => {
  await ok(release())
  const { receipt } = await view()
  await send({ sourceRef: 'LAB-REL-042-B' }, 'second')
  const c = await view()
  assert.deepEqual([c.case.dispute, c.canSayReleased, c.receipt], ['EVIDENCE', false, receipt])
})

test('a release while a repeat is outstanding pauses the case and verifies nothing', async () => {
  ;({ runId } = await resetRun(api.db, { background: false }))
  await ok(api.d1.send('R-042', handoff(runId)))
  await ok(release())
  const c = await view()
  assert.equal(c.case.dispute, 'EVIDENCE')
  assert.equal(c.tests.find((t) => t.code === 'TSH')!.state, 'REPEAT')
})

test('a release still counts when nobody recorded that the review was accepted', async () => {
  ;({ runId } = await resetRun(api.db, { background: false }))
  await ok(api.d1.send('R-042', handoff(runId)))
  await ok(api.act(api.d1, 'RecordCheck', '14:10', { facts: [V('VITD'), V('TSH')], review: 'SENT', nextCheckAt: at('14:20') }))
  await ok(release())
  const c = await view()
  assert.deepEqual([c.canSayReleased, c.checks.at(-1)!.outcome], [true, 'SUPERSEDED'])
})

test('verified tests alone never mean released, even when no review is needed', async () => {
  await ok(api.d1.send('R-043', handoff(runId, {}, { orderRef: 'L-043', sampleRef: 'S-043', facts: [V('LFT'), { code: 'TSH', state: 'REPEAT' }] })))
  const { report, check } = (await api.d1.get('/api/cases/R-043')).body
  await ok(api.d1.send('R-043', {
    type: 'RecordCheck', runId, requestId: 'all-043', expectedVersion: report.editVersion, occurredAt: at('14:00'),
    data: { checkId: check.checkId, verifier: 'V1', facts: [V('TSH')], nextCheckAt: at('14:50') },
  }))
  const waiting: CaseView = (await api.d1.get('/api/cases/R-043')).body
  assert.deepEqual([waiting.stage, waiting.canSayReleased, waiting.check!.question], ['AWAITING_RELEASE', false, 'RELEASE'])
  assert.notEqual(waiting.suggestedWording, AVAILABLE)
  await ok(api.evidence('14:45', 'R-043-release', { reportId: 'R-043', expectedVersion: 2 }))
  assert.equal((await api.d1.get('/api/cases/R-043')).body.canSayReleased, true)
})

test('no desk session can submit a receipt', async () => {
  await advanceTo(api.db, at('14:45'))
  const before = await view()
  const forged = { type: 'ReceiveEvidence', runId, requestId: 'forged', expectedVersion: before.report.editVersion, occurredAt: at('14:45'), data: good }
  await refused(api.d1.send('R-042', forged), 400, 'INVALID')
  await assert.rejects(execute(api.db, 'D1', 'R-042', forged as any), /Only the lab/)
  await refused(api.evidence('14:45', 'made-up'), 404, 'NOT_FOUND')
  await refused(api.evidence('14:45', '__proto__'), 404, 'NOT_FOUND')
  await refused(api.evidence('14:45', 'R-042-release', { codes: good.codes }), 400, 'INVALID')
  assert.deepEqual(facts(await view()), facts(before))
})

test('evidence from the future is refused', async () => {
  await refused(api.evidence('14:44', 'R-042-release'), 422, 'BAD_TIME')
})

test('the simulator moves the clock forward and resets to a full shift', async () => {
  const demo = (path: string, body: unknown = {}) => api.call(null, 'POST', `/demo/${path}`, body)
  const before = await view()
  assert.deepEqual(await ok(demo('advance', { runId, to: at('14:30') })), { runId, now: at('14:30') })
  assert.deepEqual([(await view()).tests, (await view()).history], [before.tests, before.history])
  await refused(demo('advance', { runId, to: at('14:00') }), 422, 'BAD_TIME')
  const fresh = await ok(demo('reset'))
  assert.equal(fresh.now, at('13:10'))
  await refused(demo('advance', { runId, to: at('14:40') }), 409, 'RUN_CHANGED')
  assert.equal((await api.db.tx(readRun)).now, at('13:10'))
  assert.equal((await api.d1.get('/api/queue')).body.rows.length, 3)
})

test('a release disputed before the patient heard leaves a call that can be recorded truthfully', async () => {
  await ok(api.act(api.d1, 'RecordContact', '14:40', { outcome: 'REACHED_UPDATE' }))
  await ok(release())
  await ok(api.act(api.d1, 'FlagConflict', '14:46', { reason: 'EVIDENCE' }))
  await refused(tellPatient('14:47'), 422, 'NO_RELEASE')
  await ok(api.act(api.d1, 'RecordContact', '14:47', { outcome: 'REACHED_UPDATE' }))
  const c = await view()
  assert.deepEqual([c.closed, c.contact, c.stage], [false, null, 'DISPUTED'])
})

test('the final call may be entered late, with the time it really happened', async () => {
  await ok(release())
  await ok(api.act(api.d1, 'RecordContact', '14:47', { outcome: 'REACHED_UPDATE' }, { occurredAt: at('14:40') }))
  await ok(api.act(api.d1, 'RecordContact', '14:48', { outcome: 'REACHED_RELEASE' }, { occurredAt: at('14:46') }))
  assert.equal((await view()).closed, true)
})
