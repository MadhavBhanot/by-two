import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { Db } from './db.ts'
import { advanceTo, at } from './run.ts'
import { ensureRun, resetRun } from './seed.ts'
import { openTestDb } from './testing.ts'

let db: Db
let drop: () => Promise<void>
before(async () => void ({ db, drop } = await openTestDb()))
after(() => drop())
beforeEach(() => resetRun(db, { background: false }))

const run = (sql: string, params?: unknown[]) => db.tx((tx) => tx.query(sql, params))
const refused = (message: RegExp, sql: string, params?: unknown[]) => assert.rejects(run(sql, params), message)

/** L-042 with a warning on TSH, one open check and one open call. */
async function openCase() {
  await run(`UPDATE test_items SET state = 'REPEAT', confirmed_at = $1, verifier = 'V1' WHERE report_id = 'R-042' AND code = 'TSH'`, [at('13:10')])
  await run(`INSERT INTO cases (report_id, affected_code, desk_owner, verifier, opened_at, last_lab_at) VALUES ('R-042', 'TSH', 'D1', 'V1', $1, $1)`, [at('13:10')])
  await run(`INSERT INTO lab_checks (check_id, report_id, question, owner, opened_at, due_at) VALUES ('k1', 'R-042', 'REPEAT', 'V1', $1, $2)`, [at('13:10'), at('13:50')])
  await run(`INSERT INTO outreach (outreach_id, report_id, kind, opened_at, promised_for, next_attempt_at) VALUES ('o1', 'R-042', 'PROMISE', $1, $2, $2)`, [at('13:20'), at('14:30')])
}
const finishLabWork = async () => {
  await run(`UPDATE test_items SET state = 'VERIFIED', confirmed_at = $1, verifier = 'V1' WHERE report_id = 'R-042'`, [at('14:10')])
  await run(`UPDATE reports SET review = 'COMPLETE' WHERE report_id = 'R-042'`)
}
const RECEIPT = `INSERT INTO release_receipts VALUES ('R-042', $1, 'L-042', 'S-042', 'lab-1', $2, $3, $3)`
const ALL = ['TSH', 'LFT', 'VITD']

test('a new shift starts at 13:10 with two orders and no cases', async () => {
  const first = await ensureRun(db)
  assert.equal(first.now, at('13:10'))
  const [counts] = await run('SELECT (SELECT count(*) FROM reports) AS reports, (SELECT count(*) FROM test_items) AS tests, (SELECT count(*) FROM cases) AS cases')
  assert.deepEqual(counts, { reports: 2, tests: 5, cases: 0 })
})

test('the clock moves forward only, and a restart keeps it', async () => {
  const { runId } = await advanceTo(db, at('13:55'))
  assert.deepEqual(await ensureRun(db), { runId, now: at('13:55') })
  await assert.rejects(advanceTo(db, at('13:50')), /only moves forward/)
  assert.equal((await ensureRun(db)).now, at('13:55'))
})

test('reset returns to 13:10 under a new run ID', async () => {
  const before = await advanceTo(db, at('14:00'))
  const fresh = await resetRun(db, { background: false })
  assert.equal(fresh.now, at('13:10'))
  assert.notEqual(fresh.runId, before.runId)
})

test('one open check and one open call at most', async () => {
  await openCase()
  await refused(/one_open_check/, `INSERT INTO lab_checks (check_id, report_id, question, owner, opened_at, due_at) VALUES ('k2', 'R-042', 'REPEAT', 'V1', 1, 2)`)
  await refused(/one_open_contact/, `INSERT INTO outreach (outreach_id, report_id, kind, opened_at, next_attempt_at) VALUES ('o2', 'R-042', 'INITIAL', 1, 1)`)
})

test('a promised time cannot be changed', async () => {
  await openCase()
  await refused(/preserve the original promise/, `UPDATE outreach SET promised_for = promised_for + 600`)
})

test('a receipt is refused until it matches the finished report exactly', async () => {
  await openCase()
  await refused(/receipt disagrees/, RECEIPT, [1, ALL, at('14:45')])
  await finishLabWork()
  await refused(/receipt disagrees/, RECEIPT, [1, ['TSH', 'LFT'], at('14:45')])
  await refused(/receipt disagrees/, RECEIPT, [1, ['TSH', 'TSH', 'LFT'], at('14:45')])
  await refused(/receipt disagrees/, RECEIPT, [1, [...ALL, 'CBC'], at('14:45')])
  await refused(/receipt disagrees/, RECEIPT, [1, ALL, at('14:00')])
  await refused(/foreign key/, RECEIPT, [2, ALL, at('14:45')])
  await run(`UPDATE cases SET dispute = 'EVIDENCE'`)
  await refused(/receipt disagrees/, RECEIPT, [1, ALL, at('14:45')])
  await run(`UPDATE cases SET dispute = NULL`)
  await run(RECEIPT, [1, ALL, at('14:45')])
})

test('nobody can be told of a release before it is recorded, and a finished call stays as it was', async () => {
  await openCase()
  const tell = `UPDATE outreach SET reached_at = $1, outcome = 'REACHED_RELEASE' WHERE outreach_id = 'o1'`
  await refused(/no confirmed release/, tell, [at('14:48')])
  await finishLabWork()
  await run(RECEIPT, [1, ALL, at('14:45')])
  await refused(/no confirmed release/, tell, [at('14:40')])
  await run(tell, [at('14:48')])
  await refused(/preserve completed contact/, `UPDATE outreach SET reached_at = reached_at + 60`)
})

test('history cannot be edited or deleted', async () => {
  await run(`INSERT INTO history VALUES ('q1', 'R-042', 1, 'D1', 'V1', 'RecordHandoff', 1, 1, NULL, '{}', '{}')`)
  await refused(/append only/, `UPDATE history SET actor = 'D2'`)
  await refused(/append only/, `DELETE FROM history`)
})

test('a failure part way through leaves nothing behind', async () => {
  await assert.rejects(
    db.tx(async (tx) => {
      await tx.query(`UPDATE reports SET edit_version = 9`)
      throw new Error('stop')
    }),
    /stop/,
  )
  assert.deepEqual(await run(`SELECT DISTINCT edit_version FROM reports`), [{ edit_version: 0 }])
})
