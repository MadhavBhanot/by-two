import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CaseView, HistoryItem, OrderView } from '../../shared/api.ts'
import { entryFor, momentAt, STORIES, storyProgress } from './story.ts'
import { parseTime } from './words.ts'

const at = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00+05:30`) / 1000

test('each story only moves forward, and starts where a reset leaves the clock', () => {
  for (const moments of Object.values(STORIES)) {
    const times = moments.map((m) => parseTime(m.time, at('13:10')))
    assert.deepEqual(times, [...new Set(times)].sort((a, b) => a - b))
    assert.equal(times[0], at('13:10'))
  }
})

test('the card follows the clock to the end of the story', () => {
  const shown = (story: 'main' | 'missed', now: string) => {
    const { current, next } = momentAt(story, at(now))
    return [current.time, next?.time]
  }
  assert.deepEqual(shown('main', '13:10'), ['13:10', '13:20'])
  assert.deepEqual(shown('missed', '13:20'), ['13:20', '13:55'])
  // Switching stories part way through lands on the last moment already passed.
  assert.deepEqual(shown('main', '13:55'), ['13:50', '14:10'])
  assert.deepEqual(shown('main', '14:48'), ['14:48', undefined])
})

const order = { report: { reportId: 'R-042', orderRef: 'L-042' }, caseStatus: 'NONE', now: at('13:10') } as OrderView
const handoff = {
  action: 'RecordHandoff', actor: 'D1', occurredAt: at('13:10'),
  data: {
    verifier: 'V1', orderRef: 'L-042', affectedCode: 'TSH', nextCheckAt: at('13:50'),
    facts: [{ code: 'TSH', state: 'REPEAT' }, { code: 'VITD', state: 'BATCH_WAIT' }, { code: 'LFT', state: 'VERIFIED' }],
  },
} as HistoryItem
const view = (time: string, ...history: HistoryItem[]) => ({
  report: order.report, now: at(time), case: { openedAt: at('13:10') }, history,
} as CaseView)

test('the guide checks the original order, actor, test states and next deadline', () => {
  assert.deepEqual(storyProgress('main', order), { count: 0, issue: '' })
  assert.deepEqual(storyProgress('main', view('13:20', handoff)), { count: 1, issue: '' })
  const data = handoff.data as { facts: unknown[] }
  for (const changed of [
    { ...handoff, actor: 'D2' },
    { ...handoff, warning: 'A conflict' },
    { ...handoff, data: { ...data, nextCheckAt: at('13:51') } },
    { ...handoff, data: { ...data, facts: data.facts.slice(0, 2) } },
    { ...handoff, data: { ...data, orderRef: 'L-043' } },
  ]) {
    const progress = storyProgress('main', view('13:10', changed as HistoryItem))
    assert.ok(progress.issue)
    assert.equal(progress.count, 0)
  }
})

test('a later call cannot fill in an earlier promise, and a clock alone cannot move the story', () => {
  const contact = {
    action: 'RecordContact', actor: 'D1', occurredAt: at('13:20'),
    data: { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:30'), decisionAt: at('15:00') },
  } as HistoryItem
  assert.deepEqual(storyProgress('main', view('13:20', contact, handoff)), { count: 2, issue: '' })
  assert.ok(storyProgress('main', view('13:50', handoff)).issue)
  assert.ok(storyProgress('main', view('13:55', contact, handoff)).issue)
  assert.ok(storyProgress('main', view('13:20', { ...contact, occurredAt: at('14:25') }, handoff)).issue)
  for (const data of [
    { outcome: 'REACHED_UPDATE' },
    { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:30') },
    { outcome: 'REACHED_UPDATE', nextPromiseAt: at('14:31'), decisionAt: at('15:00') },
    { outcome: 'NO_ANSWER', nextAttemptAt: at('13:30') },
    { outcome: 'UNVERIFIED', nextAttemptAt: at('13:30') },
  ]) {
    const progress = storyProgress('main', view('13:20', { ...contact, data } as HistoryItem, handoff))
    assert.equal(progress.count, 1)
    assert.ok(progress.issue)
  }
})

test('a missing target never becomes a handoff, a release claim or a null dereference', () => {
  const call = STORIES.main[1]!
  const target = { ...view('13:20', handoff), actions: ['RecordContact'] } as CaseView
  assert.throws(() => entryFor(call, target, target.now), /no longer applies/)
  assert.throws(() => entryFor(call, { ...order, now: target.now }, target.now), /no longer applies/)
  assert.throws(() => entryFor(STORIES.main[2]!, { ...target, now: at('13:50'), actions: ['RecordCheck'] }, at('13:50')), /no longer applies/)
})
