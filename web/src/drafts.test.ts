import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CaseView } from '../../shared/api.ts'
import { sameTask } from './drafts.ts'

const original = {
  runId: 'shift', report: { reportId: 'R-042', editVersion: 1 },
  check: { checkId: 'first-check' }, contact: { outreachId: 'initial' },
  actions: ['RecordContact', 'RecordCheck', 'FlagConflict'],
} as CaseView

test('a new promise cannot absorb a previous call, even for the same owner', () => {
  const next = { ...original, contact: { ...original.contact!, outreachId: 'promise' } }
  assert.equal(sameTask('contact', original, next), false)
  assert.equal(sameTask('check', original, next), true)
  assert.equal(sameTask('contact', original, { ...next, contact: null }), false)
})

test('an answer cannot be applied to the next check or to a case without a check', () => {
  const next = { ...original, check: { ...original.check!, checkId: 'second-check' } }
  assert.equal(sameTask('check', original, next), false)
  assert.equal(sameTask('check', original, { ...next, check: null }), false)
  assert.equal(sameTask('contact', original, next), true)
})

test('an edit requires the same run, report and permission', () => {
  for (const form of ['contact', 'check', 'conflict'] as const) {
    assert.equal(sameTask(form, original, original), true)
    assert.equal(sameTask(form, original, { ...original, runId: 'reset' }), false)
    assert.equal(sameTask(form, original, { ...original, actions: [] }), false)
    assert.equal(sameTask(form, original, { ...original, report: { ...original.report, reportId: 'other' } }), false)
  }
})
