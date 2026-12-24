import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { CaseView } from '../shared/api.ts'
import { entryFor, storyProgress, STORIES, type StoryName } from '../web/src/story.ts'
import { advanceTo, at } from './run.ts'
import { resetRun } from './seed.ts'
import { startTestApi } from './testing.ts'

test('"Do it for me" can play both demo stories to the end', async () => {
  const api = await startTestApi()
  try {
    for (const [name, moments] of Object.entries(STORIES)) {
      await resetRun(api.db, { background: false })
      for (const m of moments) {
        const tab = m.desk ? api.d2 : api.d1
        const { runId, now } = await advanceTo(api.db, at(m.time))
        if (m.does === 'ReceiveEvidence') {
          assert.equal((await api.evidence(m.time, 'R-042-release')).status, 200)
        } else {
          const order = (await tab.get('/api/orders/L-042')).body
          const target = order.caseStatus === 'NONE' ? order : (await tab.get('/api/cases/R-042')).body
          const [type, occurredAt, data] = entryFor(m, target, now)
          const { status, body } = await tab.send('R-042', { type, runId, requestId: randomUUID(), expectedVersion: target.report.editVersion, occurredAt, data })
          assert.equal(status, 200, `${name} ${m.time}: ${JSON.stringify(body)}`)
        }
        const after: CaseView = (await tab.get('/api/cases/R-042')).body
        assert.deepEqual(storyProgress(name as StoryName, after), { count: moments.indexOf(m) + 1, issue: '' }, `${name} ${m.time}`)
      }
      const end: CaseView = (await api.d2.get('/api/cases/R-042')).body
      assert.equal(end.closed, name === 'main')
      if (name === 'main') {
        const final = end.history[0]!
        const data = { outcome: 'NO_ANSWER' as const, outreachId: 'attempt', nextAttemptAt: at('14:52') }
        const missed = storyProgress('main', { ...end, closed: false, history: [{ ...final, data }, ...end.history.slice(1)] })
        assert.equal(missed.count, moments.length - 1)
        assert.match(missed.issue, /No answer.*14:52/)
        assert.equal(missed.retryAt, at('14:52'))
        const retried = {
          ...end, now: at('14:52'),
          history: [{ ...final, occurredAt: at('14:52') }, { ...final, data }, ...end.history.slice(1)],
        }
        assert.deepEqual(storyProgress('main', retried), { count: moments.length, issue: '' })
        assert.ok(storyProgress('main', { ...retried, closed: false }).issue)
        assert.ok(storyProgress('main', { ...end, closed: false }).issue)
        const reopened = { ...end, closed: false, canSayReleased: false, case: { ...end.case, dispute: 'IDENTITY' as const } }
        assert.match(storyProgress('main', reopened).issue, /disputed/)
      } else {
        const chase = { ...end.history[0]!, action: 'RecordChase', data: { checkId: end.check!.checkId } }
        const withChase = storyProgress('missed', { ...end, history: [chase, ...end.history] })
        assert.deepEqual(withChase, { count: moments.length, issue: '' })
      }
    }
  } finally {
    await api.stop()
  }
})
