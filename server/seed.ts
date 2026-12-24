import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { command, type Actor, type Command } from '../shared/api.ts'
import type { TestCode } from '../shared/tests.ts'
import { executeIn } from './commands.ts'
import type { Db, Tx } from './db.ts'
import { at, readRun, type Run } from './run.ts'

const SCHEMA = readFileSync(resolve(import.meta.dirname, 'schema.sql'), 'utf8')

interface Order {
  n: string
  estimate: string
  review: 'REQUIRED' | 'NOT_REQUIRED'
  tests: TestCode[]
}
const STORY: Order[] = [
  { n: '042', estimate: '14:00', review: 'REQUIRED', tests: ['LFT', 'VITD', 'TSH'] },
  // The ordinary order. It never needs a case.
  { n: '043', estimate: '15:00', review: 'NOT_REQUIRED', tests: ['LFT', 'TSH'] },
]
const BACKGROUND: Order[] = [
  { n: '057', estimate: '15:30', review: 'REQUIRED', tests: ['LFT', 'TSH'] },
  { n: '031', estimate: '16:00', review: 'REQUIRED', tests: ['LFT', 'VITD'] },
  { n: '068', estimate: '16:00', review: 'REQUIRED', tests: ['LFT', 'TSH'] },
]

type Step = [time: string, actor: Actor, order: string, type: Command['type'], data: Record<string, unknown>]
const verified = (...codes: TestCode[]) => codes.map((code) => ({ code, state: 'VERIFIED' }))
const repeat = (code: TestCode) => ({ affectedCode: code, facts: [...verified('LFT'), { code, state: 'REPEAT' }] })

/** Every event is before 13:10 and every deadline after 14:55, so these stay quiet during the L-042 story. */
const BACKGROUND_STEPS: Step[] = [
  ['12:00', 'D1', '068', 'RecordHandoff', { ...repeat('TSH'), nextCheckAt: at('12:40') }],
  ['12:05', 'D1', '068', 'RecordContact', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('15:45') }],
  ['12:10', 'D1', '057', 'RecordHandoff', { ...repeat('TSH'), nextCheckAt: at('12:50') }],
  ['12:15', 'D1', '057', 'RecordContact', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('15:20'), decisionAt: at('16:15') }],
  ['12:30', 'D2', '031', 'RecordHandoff', { ...repeat('VITD'), nextCheckAt: at('15:10') }],
  ['12:35', 'D2', '031', 'RecordContact', { outcome: 'REACHED_UPDATE', nextPromiseAt: at('15:30'), decisionAt: at('16:30') }],
  ['12:40', 'D1', '068', 'RecordCheck', { facts: verified('TSH'), review: 'SENT', nextCheckAt: at('13:00') }],
  ['12:50', 'D1', '057', 'RecordCheck', { facts: verified('TSH'), review: 'SENT', nextCheckAt: at('15:00') }],
  ['13:00', 'D1', '068', 'RecordCheck', { facts: [], review: 'ACCEPTED', nextCheckAt: at('15:20') }],
]

interface SeedOptions {
  /** The three other open cases in the queue. */
  background?: boolean
}

/** Uses the saved shift if there is one, so a restart keeps the clock and data. */
export function ensureRun(db: Db): Promise<Run> {
  return db.tx(async (tx) => {
    const [found] = await tx.query<{ t: string | null }>('SELECT to_regclass($1)::text AS t', [`${db.schema}.demo_run`])
    return found?.t ? readRun(tx) : createRun(tx, db.schema, {})
  })
}

/** Discards the synthetic shift and starts a new one. Only this app's own schema is touched. */
export function resetRun(db: Db, options: SeedOptions = {}): Promise<Run> {
  return db.tx((tx) => createRun(tx, db.schema, options))
}

async function createRun(tx: Tx, schema: string, { background = true }: SeedOptions): Promise<Run> {
  await tx.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`)
  await tx.exec(SCHEMA)
  const runId = randomUUID()
  await tx.query('INSERT INTO demo_run VALUES (1, $1, $2)', [runId, at('08:00')])

  for (const o of background ? [...STORY, ...BACKGROUND] : STORY) {
    await tx.query(
      'INSERT INTO reports (report_id, order_ref, sample_ref, edition, estimate_at, review) VALUES ($1, $2, $3, 1, $4, $5)',
      [`R-${o.n}`, `L-${o.n}`, `S-${o.n}`, at(o.estimate), o.review],
    )
    await tx.query(`INSERT INTO test_items (report_id, code, state) SELECT $1, unnest($2::text[]), 'UNKNOWN'`, [`R-${o.n}`, o.tests])
  }
  if (background) await playBackground(tx, runId)

  await tx.query('UPDATE demo_run SET now_at = $1', [at('13:10')])
  return readRun(tx)
}

/** Goes through the same commands as the desk, so seeded cases cannot break the rules. */
async function playBackground(tx: Tx, runId: string) {
  const versions = new Map<string, number>()
  const checks = new Map<string, string>()
  const calls = new Map<string, string>()
  for (const [time, actor, n, type, data] of BACKGROUND_STEPS) {
    const id = `R-${n}`
    const version = versions.get(id) ?? 0
    await tx.query('UPDATE demo_run SET now_at = $1', [at(time)])
    const extra =
      type === 'RecordHandoff'
        ? { orderRef: `L-${n}`, sampleRef: `S-${n}`, edition: 1, verifier: 'V1' }
        : type === 'RecordCheck'
          ? { checkId: checks.get(id), verifier: 'V1' }
          : { outreachId: calls.get(id) }
    const input = { type, runId, requestId: `seed-${n}-${version + 1}`, expectedVersion: version, occurredAt: at(time), data: { ...extra, ...data } }
    await executeIn(tx, actor, id, command.parse(input))
    versions.set(id, version + 1)
    if (type !== 'RecordContact') checks.set(id, `${id}-check-${version + 1}`)
    if (type === 'RecordHandoff') calls.set(id, `${id}-call-${version + 1}`)
  }
}
