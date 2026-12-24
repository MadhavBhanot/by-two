import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CaseView, HistoryItem, Outreach, QueueRow } from '../../shared/api.ts'
import { attemptNote, callNow, clock, contactNote, describe, headline, lastChase, lastContact, lateness, nextAction, parseTime, stageText, TIME_PATTERN, withheld } from './words.ts'

const at = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00+05:30`) / 1000

test('a deadline is overdue only after it passes', () => {
  assert.equal(lateness(at('13:50'), at('13:49')), null)
  assert.equal(lateness(at('13:50'), at('13:50')), 'due now')
  assert.equal(lateness(at('13:50'), at('13:55')), '5 min overdue')
  assert.equal(lateness(at('13:50'), at('15:00')), '1 h 10 min overdue')
})

test('the headline names the owner, and a dispute comes first', () => {
  const row = { case: { dispute: null }, next: { kind: 'CHECK', owner: 'V1', dueAt: at('13:50') } } as QueueRow
  assert.equal(headline(row, at('13:55')).join(' '), 'V1’s lab check is 5 min overdue')
  assert.equal(headline(row, at('13:20')).join(' '), 'V1’s lab check is due by 13:50')
  assert.equal(headline({ ...row, case: { ...row.case, dispute: 'SCOPE' } }, at('13:55')).join(' '), 'The lab evidence is in dispute')
})

test('a retry never hides the promise', () => {
  const call = { promisedFor: at('14:30'), nextAttemptAt: at('14:05'), openedAt: at('13:20') } as Outreach
  const view = { contact: call } as CaseView
  assert.equal(contactNote(call, at('13:55')), 'Promised at 13:20')
  assert.equal(attemptNote(view, at('13:55')), 'Retry 14:05')
  assert.equal(attemptNote(view, at('14:10')), 'Retry 14:05 · 5 min overdue')
  assert.equal(contactNote(call, at('14:36')), 'Promise 6 min overdue')
  call.nextAttemptAt = at('14:36')
  assert.equal(attemptNote(view, at('14:36')), 'Retry 14:36 · due now')
  call.nextAttemptAt = at('15:10')
  assert.equal(attemptNote(view, at('14:36')), 'Retry 15:10')
  call.nextAttemptAt = parseTime('09:10', at('14:36'), true)
  assert.equal(attemptNote(view, at('14:36')), 'Retry 23 Dec 09:10')
})

test('a typed time lands on the lab day, however it is written', () => {
  for (const typed of ['13:50', '1350']) assert.equal(parseTime(typed, at('13:10')), at('13:50'))
  for (const typed of ['9:05', '905', '09:05']) assert.equal(parseTime(typed, at('13:10')), at('09:05'))
  // 00:30 in the lab is still the day before in UTC.
  assert.equal(parseTime('13:50', at('00:30')), at('13:50'))
  const field = new RegExp(`^(?:${TIME_PATTERN})$`)
  for (const wrong of ['24:00', '13:60', '1:5', 'soon', '']) assert.equal(field.test(wrong), false, wrong)
})

test('a time tomorrow is stored a day later and always shows its date', () => {
  const t = parseTime('9:05', at('13:55'), true)
  assert.equal(t - at('09:05'), 86_400)
  assert.equal(clock(t), '23 Dec 09:05')
  assert.equal(clock(at('09:05')), '09:05')
})

test('a page that may be out of date never claims a release', () => {
  const row = { stage: 'RELEASED', canSayReleased: true, suggestedWording: 'Your report is available.' } as QueueRow
  assert.equal(stageText(row), 'Release confirmed')
  assert.equal(stageText(withheld(row)), 'Release needs a fresh check')
  assert.doesNotMatch(JSON.stringify(withheld(row)), /available|true/)
})

test('history says what happened, and how late a kept promise was', () => {
  const calls = [{ outreachId: 'c1', promisedFor: at('14:30') }] as Outreach[]
  const said = (action: string, data: object, time = '14:36') =>
    describe({ action, actor: 'D2', source: 'V1', occurredAt: at(time), warning: null, data } as HistoryItem, calls)

  assert.equal(said('RecordCheck', { facts: [], nextCheckAt: at('14:50') }), 'V1 told D2: still waiting. Next check by 14:50.')
  assert.equal(said('RecordContact', { outreachId: 'c1', outcome: 'NO_ANSWER', nextAttemptAt: at('14:40') }), 'D2 called, no answer. Next try 14:40.')
  const reached = { outreachId: 'c1', outcome: 'REACHED_UPDATE' }
  assert.equal(said('RecordContact', reached), 'D2 gave the patient an update. 6 min after the promised 14:30. No further call agreed.')
  assert.equal(said('RecordContact', { ...reached, nextPromiseAt: at('14:55') }, '14:30'), 'D2 gave the patient an update. Promised a call by 14:55.')
})

test('the next action belongs to the owner, and a paused case offers no lab answer', () => {
  const check = { owner: 'V1' }
  const row = { case: { deskOwner: 'D1', dispute: null }, next: { kind: 'CHECK' }, check, contact: {}, checkOverdue: true, closed: false } as QueueRow
  assert.equal(nextAction(row, 'D1', at('13:55'))?.label, 'Follow up with V1')
  assert.equal(nextAction(row, 'D2', at('13:55'))?.label, 'Take over from D1')
  assert.equal(nextAction({ ...row, case: { ...row.case, dispute: 'SCOPE' } }, 'D1', at('13:55'))?.does, 'contact')
  assert.equal(nextAction({ ...row, closed: true }, 'D2', at('13:55')), null)
})

test('a release moves the attempt forward without making a later promise overdue', () => {
  const view = {
    case: { deskOwner: 'D1' }, canSayReleased: true,
    contact: { openedAt: at('14:25'), nextAttemptAt: at('14:45'), promisedFor: at('14:55') },
    next: { kind: 'CONTACT', owner: 'D1', dueAt: at('14:45') },
    receipt: { releasedAt: at('14:45'), recordedAt: at('14:45') },
  } as CaseView
  assert.equal(callNow(view, at('14:48')), true)
  assert.equal(headline(view, at('14:48')).join(' '), 'D1 should call the patient now')
  assert.equal(attemptNote(view, at('14:48')), 'Call now · released 14:45')
  assert.equal(contactNote(view.contact!, at('14:48')), 'Promised at 14:25')
  assert.equal(callNow(withheld(view), at('14:48')), false)
  assert.doesNotMatch(attemptNote(withheld(view), at('14:48')) ?? '', /released/)
  assert.equal(callNow(view, at('14:55')), false)
  assert.equal(headline(view, at('14:58')).join(' '), 'D1’s patient call is 3 min overdue')
})

test('an earlier retry is distinct from the agreed deadline in the headline', () => {
  const row = {
    case: { deskOwner: 'D1' }, canSayReleased: true,
    contact: { nextAttemptAt: at('14:52'), promisedFor: at('14:55') },
    next: { kind: 'CONTACT', owner: 'D1', dueAt: at('14:52') },
  } as QueueRow
  assert.equal(headline(row, at('14:48')).join(' '), 'D1 should retry the call at 14:52')
  assert.equal(headline(row, at('14:52')).join(' '), 'D1 should call the patient now')
})

test('a due patient retry gets the primary action despite an older lab deadline', () => {
  const row = {
    case: { deskOwner: 'D2' }, check: { owner: 'V1' }, checkOverdue: true,
    contact: { promisedFor: at('14:30'), nextAttemptAt: at('14:36') },
    next: { kind: 'CHECK', owner: 'V1', dueAt: at('13:50') },
  } as QueueRow
  assert.equal(nextAction(row, 'D2', at('14:35'))?.does, 'check')
  assert.equal(nextAction(row, 'D2', at('14:36'))?.does, 'contact')
  assert.equal(headline(row, at('14:36')).join(' '), 'D2’s patient call is 6 min overdue')
  assert.equal(nextAction(row, 'D1', at('14:36'))?.does, 'handover')
})

test('an earlier call entered later cannot become the most recent contact on the card', () => {
  const view = {
    history: ['13:30', '14:30'].map((time) => ({
      action: 'RecordContact', actor: 'D2', occurredAt: at(time), data: { outcome: 'NO_ANSWER', nextAttemptAt: at('14:35') },
    })), outreach: [],
  } as unknown as CaseView
  assert.equal(lastContact(view), '14:30 D2 called, no answer.')
})

test('an unanswered chase identifies the desk and only appears on the matching open check', () => {
  const event = { action: 'RecordChase', data: { checkId: 'c2' }, actor: 'D2', occurredAt: at('13:55') } as HistoryItem
  const view = { history: [event], check: { checkId: 'c2', owner: 'V1' } } as CaseView
  assert.equal(lastChase(view), '13:55 D2 tried V1, no reply.')
  assert.match(describe(event, []), /original check stays open/)
  assert.equal(lastChase({ ...view, check: { ...view.check!, checkId: 'c3' } }), null)
})

test('a quarantined claim never reads as an answer in history', () => {
  const warning = 'The lab must settle the conflict.'
  const event = { action: 'RecordCheck', actor: 'D1', warning, data: { facts: [{ code: 'TSH', state: 'VERIFIED' }] } } as HistoryItem
  assert.equal(describe(event, []), 'D1 logged conflicting lab information. The lab must settle the conflict.')
})
