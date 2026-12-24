import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { CaseView } from '../shared/api.ts'
import { createApi } from './app.ts'
import { openDb } from './db.ts'
import { advanceTo, at } from './run.ts'
import { resetRun } from './seed.ts'

/** In memory by default. "npm run test:db" sets DATABASE_URL and uses a throwaway schema on that server. */
export async function openTestDb() {
  const db = await openDb({ url: process.env.DATABASE_URL, schema: `by_two_test_${randomBytes(4).toString('hex')}` })
  return {
    db,
    query: <T = Record<string, any>>(sql: string, params?: unknown[]) => db.tx((tx) => tx.query<T>(sql, params)),
    async drop() {
      await db.tx((tx) => tx.exec(`DROP SCHEMA IF EXISTS ${db.schema} CASCADE`))
      await db.close()
    },
  }
}

/** The real API over HTTP, with one signed-in tab per desk colleague. */
export async function startTestApi() {
  const { db, query, drop } = await openTestDb()
  await resetRun(db, { background: false })
  const server = createApi(db).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as any }
  }
  type Tab = Awaited<ReturnType<typeof tab>>
  const tab = async (actor: string) => {
    const { body } = await call(null, 'POST', '/api/session', { actor })
    return {
      get: (path: string) => call(body.token, 'GET', path),
      send: (reportId: string, command: unknown) => call(body.token, 'POST', `/api/cases/${reportId}/commands`, command),
    }
  }
  /** Moves the clock to a time and records something about L-042 as of then. */
  const act = async (who: Tab, type: string, time: string, data: Record<string, unknown>, change: Record<string, unknown> = {}) => {
    const run = await advanceTo(db, at(time))
    const current: CaseView = (await who.get('/api/cases/R-042')).body
    return who.send('R-042', {
      type, runId: run.runId, requestId: randomUUID(), expectedVersion: current.report.editVersion, occurredAt: run.now,
      data: {
        ...(type === 'RecordCheck' && { checkId: current.check?.checkId, verifier: 'V1', facts: [] }),
        ...(type === 'RecordContact' && { outreachId: current.contact?.outreachId }),
        ...data,
      },
      ...change,
    })
  }
  return {
    db,
    query,
    call,
    act,
    /** The simulator sends prepared evidence about L-042 at a given time. */
    async evidence(time: string, fixtureId: string, change: Record<string, unknown> = {}) {
      const run = await advanceTo(db, at(time))
      const current: CaseView = (await this.d1.get('/api/cases/R-042')).body
      return call(null, 'POST', '/demo/evidence', {
        runId: run.runId, requestId: randomUUID(), expectedVersion: current.report.editVersion, reportId: 'R-042', fixtureId, ...change,
      })
    },
    d1: await tab('D1'),
    d2: await tab('D2'),
    async stop() {
      server.close()
      await drop()
    },
  }
}

/** V1 at 13:10: liver panel done, vitamin D waiting for its batch, TSH needs a repeat, back at 13:50. */
export const handoff = (runId: string, change: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => ({
  type: 'RecordHandoff',
  runId,
  requestId: randomUUID(),
  expectedVersion: 0,
  occurredAt: at('13:10'),
  ...change,
  data: {
    orderRef: 'L-042',
    sampleRef: 'S-042',
    edition: 1,
    verifier: 'V1',
    affectedCode: 'TSH',
    facts: [
      { code: 'LFT', state: 'VERIFIED' },
      { code: 'VITD', state: 'BATCH_WAIT' },
      { code: 'TSH', state: 'REPEAT' },
    ],
    nextCheckAt: at('13:50'),
    ...data,
  },
})
