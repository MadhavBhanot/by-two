import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { CaseView, QueueView } from '../shared/api.ts'
import { advanceTo, at } from './run.ts'
import { resetRun } from './seed.ts'
import { handoff, startTestApi } from './testing.ts'

let api: Awaited<ReturnType<typeof startTestApi>>
before(async () => void (api = await startTestApi()))
after(() => api.stop())
beforeEach(async () => {
  const { runId } = await resetRun(api.db, { background: false })
  assert.equal((await api.d1.send('R-042', handoff(runId))).status, 200)
})

const view = async (tab = api.d1): Promise<CaseView> => (await tab.get('/api/cases/R-042')).body
const ok = async (sent: ReturnType<typeof api.act>) => {
  const res = await sent
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res
}
const refused = async (sent: ReturnType<typeof api.act>, status: number, code: string) => {
  const res = await sent
  assert.deepEqual([res.status, res.body.error], [status, code])
}
const states = (c: CaseView) => Object.fromEntries(c.tests.map((t) => [t.code, t.state]))

const V = (code: string) => ({ code, state: 'VERIFIED' })
const firstCall = () => ok(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:30'), decisionAt: at('15:00') }))
const answer1350 = () => ok(api.act(api.d1, 'RecordCheck', '13:50', { facts: [V('VITD'), { code: 'TSH', state: 'REPEAT' }], nextCheckAt: at('14:10') }))
const answer1410 = () => ok(api.act(api.d1, 'RecordCheck', '14:10', { facts: [V('TSH')], review: 'SENT', nextCheckAt: at('14:20') }))
const answer1420 = () => ok(api.act(api.d1, 'RecordCheck', '14:20', { review: 'ACCEPTED', nextCheckAt: at('14:50') }))

test('A2: silence makes the check overdue and proves nothing. A failed early call leaves the promise alone.', async () => {
  await firstCall()
  await ok(api.act(api.d1, 'RecordContact', '13:52', { outcome: 'NO_ANSWER', nextAttemptAt: at('14:25') }))
  await advanceTo(api.db, at('13:55'))
  const c = await view()
  assert.equal(c.checkOverdue, true)
  assert.equal(c.now - c.check!.dueAt, 5 * 60)
  assert.deepEqual(states(c), { LFT: 'VERIFIED', VITD: 'BATCH_WAIT', TSH: 'REPEAT' })
  assert.equal(c.case.lastLabAt, at('13:10'))
  assert.deepEqual([c.contact!.promisedFor, c.contact!.reachedAt, c.contactOverdue], [at('14:30'), null, false])
  assert.deepEqual(c.next, { kind: 'CHECK', owner: 'V1', dueAt: at('13:50') })
  assert.equal(c.suggestedWording, 'I’m checking with the lab. I can’t confirm availability yet. I’ll update you by 2:30 pm.')
})

test('the suggested words never repeat a promise that has passed, and name tomorrow', async () => {
  const said = async () => (await view()).suggestedWording.split('yet.')[1]!.trim()
  await firstCall()
  await advanceTo(api.db, at('14:30'))
  assert.equal(await said(), 'I’ll update you by 2:30 pm.')
  await advanceTo(api.db, at('14:31'))
  assert.equal(await said(), '')
  await ok(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('09:30') + 86_400 }))
  assert.equal(await said(), 'I’ll update you by 9:30 am on 23 December.')
})

test('A3: a handover keeps both deadlines, shuts out the old tab, and records the late call as late', async () => {
  await firstCall()
  await advanceTo(api.db, at('13:55'))
  const old = await view()
  assert.deepEqual((await view(api.d2)).actions, ['AcceptHandover', 'FlagConflict'])
  await ok(api.act(api.d2, 'AcceptHandover', '13:55', { fromOwner: 'D1' }))

  const taken = await view(api.d2)
  assert.equal(taken.case.deskOwner, 'D2')
  assert.deepEqual([taken.check, taken.contact], [old.check, old.contact])
  assert.deepEqual(taken.actions, ['RecordCheck', 'RecordChase', 'RecordContact', 'FlagConflict'])

  const call = { outcome: 'NO_ANSWER', nextAttemptAt: at('14:36') }
  await refused(api.act(api.d1, 'RecordContact', '13:56', call, { expectedVersion: old.report.editVersion }), 409, 'STALE')
  await refused(api.act(api.d1, 'RecordContact', '13:56', call), 403, 'NOT_OWNER')

  await ok(api.act(api.d2, 'RecordContact', '14:30', call))
  await advanceTo(api.db, at('14:31'))
  assert.equal((await view()).contactOverdue, true, 'a planned retry must not hide the missed promise')
  await ok(api.act(api.d2, 'RecordContact', '14:36', { outcome: 'REACHED_UPDATE' }))

  const [promise, ...rest] = (await view()).outreach.filter((o) => o.kind === 'PROMISE')
  assert.equal(rest.length, 0)
  assert.equal(promise!.reachedAt! - promise!.promisedFor!, 6 * 60)
  assert.deepEqual((await view()).history.map((h) => h.actor), ['D2', 'D2', 'D2', 'D1', 'D1'])
})

test('A4: three verified tests are still not a release', async () => {
  await firstCall()
  await answer1350()
  assert.equal((await view()).check!.question, 'REPEAT')
  await answer1410()
  const c = await view()
  assert.deepEqual(states(c), { LFT: 'VERIFIED', VITD: 'VERIFIED', TSH: 'VERIFIED' })
  assert.deepEqual(c.tests.map((t) => t.confirmedAt), [at('13:10'), at('14:10'), at('13:50')])
  assert.deepEqual([c.report.review, c.stage, c.canSayReleased, c.receipt], ['SENT', 'REVIEW_SENT', false, null])
  assert.deepEqual([c.check!.question, c.check!.dueAt], ['REVIEW_ACCEPTANCE', at('14:20')])
  assert.equal(c.checks.filter((k) => k.endedAt === null).length, 1)
  assert.equal(c.contact!.promisedFor, at('14:30'))
})

test('A5: a repeated call saves once, and an outdated copy of it is refused', async () => {
  await firstCall()
  await answer1350()
  await answer1410()
  await answer1420()
  assert.equal((await view()).check!.question, 'RELEASE')

  const call = { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:55') }
  const { outreachId } = (await view()).contact!
  const same = { requestId: 'call-042-1425', expectedVersion: 5 }
  const first = await ok(api.act(api.d1, 'RecordContact', '14:25', { ...call, outreachId }, same))
  assert.deepEqual(await api.act(api.d1, 'RecordContact', '14:25', { ...call, outreachId }, same), first)
  await refused(api.act(api.d1, 'RecordContact', '14:25', { ...call, outreachId }, { expectedVersion: 5 }), 409, 'STALE')

  const c = await view()
  const promises = c.outreach.filter((o) => o.kind === 'PROMISE')
  assert.deepEqual(promises.map((o) => [o.promisedFor, o.reachedAt]), [[at('14:30'), at('14:25')], [at('14:55'), null]])
  assert.equal(c.history.filter((h) => h.occurredAt === at('14:25')).length, 1)
  assert.equal(c.contactAfterDecision, false)
})

test('A8, first half: a failure between closing a check and opening the next leaves the old one intact', async () => {
  const before = await view()
  await api.db.tx((tx) => tx.exec(`CREATE TRIGGER storage_fault BEFORE INSERT ON lab_checks FOR EACH ROW EXECUTE FUNCTION refuse('disk trouble')`))
  const data = { facts: [V('VITD')], nextCheckAt: at('14:10') }
  const same = { requestId: 'check-1350' }
  const logged = console.error
  console.error = () => {}
  await refused(api.act(api.d1, 'RecordCheck', '13:50', data, same), 500, 'FAULT').finally(() => (console.error = logged))
  const after = await view()
  assert.deepEqual([after.tests, after.checks, after.case, after.history, after.report], [before.tests, before.checks, before.case, before.history, before.report])

  await api.db.tx((tx) => tx.exec('DROP TRIGGER storage_fault ON lab_checks'))
  await ok(api.act(api.d1, 'RecordCheck', '13:50', data, same))
  assert.equal((await view()).history.length, 2)
})

test('"still waiting" is a real answer and changes no test', async () => {
  await ok(api.act(api.d1, 'RecordCheck', '13:50', { facts: [], nextCheckAt: at('14:10') }))
  const c = await view()
  assert.deepEqual(states(c), { LFT: 'VERIFIED', VITD: 'BATCH_WAIT', TSH: 'REPEAT' })
  assert.deepEqual([c.case.lastLabAt, c.check!.question, c.check!.dueAt], [at('13:50'), 'REPEAT', at('14:10')])
})

test('when the repeat clears first, the lab is asked about the remaining work', async () => {
  await ok(api.act(api.d1, 'RecordCheck', '13:50', { facts: [V('TSH')], nextCheckAt: at('14:10') }))
  const c = await view()
  assert.deepEqual([c.check!.question, c.stage], ['REMAINING_WORK', 'REMAINING_WORK'])
  await refused(api.act(api.d1, 'RecordCheck', '13:55', { review: 'SENT', nextCheckAt: at('14:10') }), 422, 'UNSUPPORTED')
})

test('a first call that fails stays a first call and promises nothing', async () => {
  await ok(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'UNVERIFIED', nextAttemptAt: at('13:40') }))
  const c = await view()
  assert.deepEqual(c.outreach.map((o) => [o.kind, o.nextAttemptAt, o.reachedAt]), [['INITIAL', at('13:40'), null]])
  assert.equal(c.case.decisionAt, null)
})

test('a promise after the patient has to leave is recorded with a warning', async () => {
  await ok(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('15:30'), decisionAt: at('15:00') }))
  assert.equal((await view()).contactAfterDecision, true)
})

const answer = { nextCheckAt: at('14:10') }
const REFUSED: [string, string, Record<string, unknown>, number, string, Record<string, unknown>?][] = [
  ['taking back a verified test', 'RecordCheck', { ...answer, facts: [{ code: 'LFT', state: 'REPEAT' }] }, 422, 'UNSUPPORTED'],
  ['a second repeat', 'RecordCheck', { ...answer, facts: [{ code: 'VITD', state: 'REPEAT' }] }, 422, 'UNSUPPORTED'],
  ['review accepted before it was sent', 'RecordCheck', { ...answer, facts: [V('VITD'), V('TSH')], review: 'ACCEPTED' }, 422, 'UNSUPPORTED'],
  ['an answer to another check', 'RecordCheck', { ...answer, checkId: 'R-042-check-9' }, 409, 'NOT_OPEN'],
  ['an answer older than the last one', 'RecordCheck', answer, 422, 'BAD_TIME', { occurredAt: at('13:05') }],
  ['a call before it was needed', 'RecordContact', { outcome: 'REACHED_UPDATE' }, 422, 'BAD_TIME', { occurredAt: at('13:05') }],
  ['a call already completed', 'RecordContact', { outreachId: 'R-042-call-9', outcome: 'REACHED_UPDATE' }, 409, 'NOT_OPEN'],
  ['a failed call without a next attempt', 'RecordContact', { outcome: 'NO_ANSWER' }, 400, 'INVALID'],
  ['a release claim with no proof', 'RecordContact', { outcome: 'REACHED_RELEASE' }, 422, 'NO_RELEASE'],
  ['release evidence from the desk', 'ReceiveEvidence', {}, 400, 'INVALID'],
  ['a promise earlier than the call', 'RecordContact', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('13:30') }, 422, 'BAD_TIME'],
  ['taking over your own case', 'AcceptHandover', { fromOwner: 'D1' }, 422, 'ALREADY_OWNER'],
]
for (const [name, type, data, status, code, change] of REFUSED) {
  test(`refused without a trace: ${name}`, async () => {
    const before = await view()
    await refused(api.act(api.d1, type, '13:50', data, change), status, code)
    const now = await view()
    assert.deepEqual([now.tests, now.checks, now.outreach, now.case, now.history], [before.tests, before.checks, before.outreach, before.case, before.history])
  })
}

test('the seeded shift has three quiet background cases that never go overdue during the story', async () => {
  await resetRun(api.db)
  const queue = async (): Promise<QueueView> => (await api.d1.get('/api/queue')).body
  const start = await queue()
  assert.equal(start.now, at('13:10'))
  assert.deepEqual(
    start.rows.map((r) => [r.report.orderRef, r.case.deskOwner, r.stage, r.check!.question, r.check!.dueAt, r.contact!.promisedFor, r.case.decisionAt]),
    [
      ['L-057', 'D1', 'REVIEW_SENT', 'REVIEW_ACCEPTANCE', at('15:00'), at('15:20'), at('16:15')],
      ['L-031', 'D2', 'REPEAT', 'REPEAT', at('15:10'), at('15:30'), at('16:30')],
      ['L-068', 'D1', 'REVIEW_ACCEPTED', 'RELEASE', at('15:20'), at('15:45'), null],
    ],
  )
  await advanceTo(api.db, at('14:55'))
  assert.deepEqual((await queue()).rows.map((r) => r.urgency), ['UPCOMING', 'UPCOMING', 'UPCOMING'])
})

test('a time no calendar can show is refused, so one bad save cannot break the page for everyone', async () => {
  await refused(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'REACHED_UPDATE', nextPromiseAt: 9e15 }), 400, 'INVALID')
  await refused(api.act(api.d1, 'RecordCheck', '13:50', { nextCheckAt: 9e15 }), 400, 'INVALID')
})

test('a patient cannot have to leave before the call in which they said so', async () => {
  await refused(api.act(api.d1, 'RecordContact', '13:20', { outcome: 'REACHED_UPDATE', decisionAt: at('13:00') }), 422, 'BAD_TIME')
})

test('an overdue promise remains urgent even when the proposed retry misses departure', async () => {
  await firstCall()
  await answer1350()
  await answer1410()
  await answer1420()
  await ok(api.act(api.d1, 'RecordContact', '14:30', { outcome: 'NO_ANSWER', nextAttemptAt: at('15:10') }))
  await advanceTo(api.db, at('14:31'))
  const c = await view()
  assert.equal(c.contactAfterDecision, true)
  assert.equal(c.contactOverdue, true)
  assert.deepEqual(c.next, { kind: 'CONTACT', owner: 'D1', dueAt: at('14:30') })
  assert.equal(c.contact!.promisedFor, at('14:30'))
  assert.equal(c.contact!.nextAttemptAt, at('15:10'))
  await ok(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'UNVERIFIED', nextAttemptAt: at('14:35') }))
  assert.equal((await view()).contactAfterDecision, false)
})

test('a backfilled missed call stays in history without replacing a newer retry or becoming the last call', async () => {
  await firstCall()
  await ok(api.act(api.d1, 'RecordContact', '14:30', { outcome: 'NO_ANSWER', nextAttemptAt: at('14:35') }))
  const recent = await view()
  await ok(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'UNVERIFIED', nextAttemptAt: at('15:30') }, { occurredAt: at('13:30') }))
  const c = await view()
  assert.deepEqual(c.contact, recent.contact)
  assert.deepEqual(c.history.map((h) => h.occurredAt), ['14:30', '13:30', '13:20', '13:10'].map(at))
  assert.equal(c.history[1]!.recordedAt, at('14:31'))
  await refused(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'NO_ANSWER', nextAttemptAt: at('13:45') }, { occurredAt: at('13:30') }), 409, 'ATTEMPT_EXISTS')
  await refused(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'NO_ANSWER', nextAttemptAt: at('14:50') }, { occurredAt: at('14:30') }), 409, 'ATTEMPT_EXISTS')
  await refused(api.act(api.d1, 'RecordContact', '14:31', { outcome: 'REACHED_UPDATE' }, { occurredAt: at('14:20') }), 422, 'BAD_TIME')
  assert.deepEqual(await view(), c)
})

test('contradictory facts at the same minute pause the whole answer before any change', async () => {
  await ok(api.act(api.d1, 'RecordCheck', '13:50', { facts: [{ code: 'TSH', state: 'REPEAT' }], nextCheckAt: at('14:10') }))
  const before = await view()
  const { body } = await ok(api.act(api.d1, 'RecordCheck', '13:50', {
    facts: [V('VITD'), V('TSH')], review: 'SENT', nextCheckAt: at('14:20'),
  }))
  assert.match(body.warning, /conflicts/)
  const c = await view()
  assert.deepEqual([c.stage, c.case.dispute, c.canSayReleased], ['DISPUTED', 'EVIDENCE', false])
  assert.deepEqual([c.tests, c.checks, c.contact, c.report.review], [before.tests, before.checks, before.contact, before.report.review])
  assert.equal(c.history[0]!.warning, body.warning)
  assert.deepEqual(c.actions, ['RecordContact'])
})

test('the intake minute allows matching assertions, but cannot prove that the repeat was verified', async () => {
  await ok(api.act(api.d1, 'RecordCheck', '13:10', { facts: [V('LFT'), { code: 'TSH', state: 'REPEAT' }], nextCheckAt: at('13:50') }))
  const before = await view()
  assert.equal(before.case.dispute, null)
  await ok(api.act(api.d1, 'RecordCheck', '13:10', { facts: [V('TSH')], nextCheckAt: at('13:55') }))
  const c = await view()
  assert.equal(c.case.dispute, 'EVIDENCE')
  assert.deepEqual(c.tests, before.tests)
})

test('trying V1 with no reply records a desk event and leaves both commitments and the lab evidence alone', async () => {
  await firstCall()
  const { check } = await view()
  const chase = { checkId: check!.checkId }
  assert.ok(!(await view()).actions.includes('RecordChase'))
  await refused(api.act(api.d1, 'RecordChase', '13:49', chase), 422, 'BAD_TIME')
  await advanceTo(api.db, at('13:50'))
  const before = await view()
  assert.ok(before.actions.includes('RecordChase'))
  await refused(api.act(api.d2, 'RecordChase', '13:50', chase), 403, 'NOT_OWNER')
  await refused(api.act(api.d1, 'RecordChase', '13:50', { checkId: 'other' }), 409, 'NOT_OPEN')
  await refused(api.act(api.d1, 'RecordChase', '13:50', { ...chase, facts: [V('TSH')] }), 400, 'INVALID')
  const same = { requestId: 'chase-1', expectedVersion: before.report.editVersion }
  const first = await ok(api.act(api.d1, 'RecordChase', '13:50', chase, same))
  assert.deepEqual(await api.act(api.d1, 'RecordChase', '13:50', chase, same), first)
  await refused(api.act(api.d1, 'RecordChase', '13:50', chase), 409, 'ATTEMPT_EXISTS')
  const c = await view()
  assert.deepEqual([c.case, c.checks, c.tests, c.outreach], [before.case, before.checks, before.tests, before.outreach])
  assert.ok(!c.actions.includes('RecordChase'))
  assert.equal(c.history.length, before.history.length + 1)
  assert.deepEqual([c.history[0]!.action, c.history[0]!.source], ['RecordChase', 'D1'])
  await advanceTo(api.db, at('13:51'))
  assert.ok((await view()).actions.includes('RecordChase'))
  await ok(api.act(api.d1, 'RecordChase', '13:51', chase))
  assert.equal((await view()).checkOverdue, true)
  await ok(api.act(api.d1, 'RecordCheck', '13:52', { facts: [V('TSH')], nextCheckAt: at('14:10') }))
  await refused(api.act(api.d1, 'RecordChase', '13:52', chase), 409, 'NOT_OPEN')
})

test('an active dispute blocks a chase as well as a lab update', async () => {
  const { check } = await view()
  await ok(api.act(api.d1, 'FlagConflict', '13:50', { reason: 'SCOPE' }))
  await refused(api.act(api.d1, 'RecordChase', '13:50', { checkId: check!.checkId }), 422, 'DISPUTED')
  assert.ok(!(await view()).actions.includes('RecordChase'))
})

test('reaching the patient in the same minute as a miss needs explicit confirmation', async () => {
  await firstCall()
  await ok(api.act(api.d1, 'RecordContact', '14:30', { outcome: 'NO_ANSWER', nextAttemptAt: at('14:36') }))
  const before = await view()
  await refused(api.act(api.d1, 'RecordContact', '14:30', { outcome: 'REACHED_UPDATE' }), 409, 'CONFIRM_RETRY')
  assert.deepEqual(await view(), before)
  await ok(api.act(api.d1, 'RecordContact', '14:30', { outcome: 'REACHED_UPDATE', confirmedRetry: true }))
  const after = await view()
  assert.equal(after.contact, null)
  assert.equal(after.history.length, before.history.length + 1)
})

test('a new desk owner can only record personal calls from the handover onward', async () => {
  await firstCall()
  await ok(api.act(api.d2, 'AcceptHandover', '13:55', { fromOwner: 'D1' }))
  const before = await view(api.d2)
  await refused(api.act(api.d2, 'RecordContact', '13:55', { outcome: 'REACHED_UPDATE' }, { occurredAt: at('13:50') }), 422, 'BAD_TIME')
  await refused(api.act(api.d2, 'RecordContact', '13:55', { outcome: 'NO_ANSWER', nextAttemptAt: at('14:01') }, { occurredAt: at('13:54') }), 422, 'BAD_TIME')
  assert.deepEqual(await view(api.d2), before)
  await ok(api.act(api.d2, 'RecordContact', '13:55', { outcome: 'REACHED_UPDATE' }))
  assert.equal((await view(api.d2)).history[0]!.actor, 'D2')
})

test('a chase follows the current owner and cannot be backdated into the previous shift', async () => {
  const chase = { checkId: (await view()).check!.checkId }
  await ok(api.act(api.d2, 'AcceptHandover', '13:55', { fromOwner: 'D1' }))
  await refused(api.act(api.d1, 'RecordChase', '13:55', chase), 403, 'NOT_OWNER')
  await refused(api.act(api.d2, 'RecordChase', '13:55', chase, { occurredAt: at('13:51') }), 422, 'BAD_TIME')
  await ok(api.act(api.d2, 'RecordChase', '13:55', chase))
  const c = await view()
  assert.deepEqual([c.history[0]!.actor, c.history[0]!.action, c.check!.dueAt], ['D2', 'RecordChase', at('13:50')])
})
