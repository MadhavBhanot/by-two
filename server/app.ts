import express, { type ErrorRequestHandler, type Request } from 'express'
import { z } from 'zod'
import { advanceInput, command, evidenceInput, sessionInput, type Actor, type ApiError } from '../shared/api.ts'
import { execute } from './commands.ts'
import type { Db } from './db.ts'
import { Refusal } from './errors.ts'
import { FIXTURES } from './fixtures.ts'
import { findOrder, getCase, listOpen } from './queries.ts'
import { advanceTo, readRun } from './run.ts'
import { resetRun } from './seed.ts'

export function createApi(db: Db) {
  const app = express()
  app.disable('x-powered-by')
  app.use(['/api', '/demo'], express.json())

  // shortcut: demo sessions with no password, so the token just names the colleague and works on any server instance.
  // Replace with real staff login before a pilot.
  const actorOf = (req: Request): Actor => {
    const session = sessionInput.safeParse({ actor: req.get('authorization')?.match(/^Bearer demo-(D\d)$/)?.[1] })
    if (!session.success) throw new Refusal(401, 'NO_SESSION', 'Choose a desk colleague to continue.')
    return session.data.actor
  }

  app.get('/api/health', async (_req, res) => {
    res.json({ ok: true, ...(await db.tx(readRun)) })
  })

  // Each browser tab holds its own token, so changing one tab never changes another.
  app.post('/api/session', (req, res) => {
    const { actor } = sessionInput.parse(req.body)
    res.json({ token: `demo-${actor}`, actor })
  })

  app.get('/api/queue', async (req, res) => {
    actorOf(req)
    res.json(await listOpen(db))
  })
  app.get('/api/orders/:orderRef', async (req, res) => {
    actorOf(req)
    res.json(await findOrder(db, req.params.orderRef))
  })
  app.get('/api/cases/:reportId', async (req, res) => {
    const actor = actorOf(req)
    res.json(await getCase(db, req.params.reportId, actor))
  })
  app.post('/api/cases/:reportId/commands', async (req, res) => {
    const actor = actorOf(req)
    res.json(await execute(db, actor, req.params.reportId, command.parse(req.body)))
  })

  // The simulator plays the lab and the clock. It accepts only the names of prepared evidence.
  app.post('/demo/evidence', async (req, res) => {
    const { reportId, fixtureId, ...envelope } = evidenceInput.parse(req.body)
    if (!Object.hasOwn(FIXTURES, fixtureId)) throw new Refusal(404, 'NOT_FOUND', 'There is no prepared evidence with this name.')
    const data = FIXTURES[fixtureId as keyof typeof FIXTURES]
    res.json(await execute(db, 'SIM', reportId, { ...envelope, type: 'ReceiveEvidence', occurredAt: data.releasedAt, data }))
  })
  app.post('/demo/advance', async (req, res) => {
    const { runId, to } = advanceInput.parse(req.body)
    res.json(await advanceTo(db, to, runId))
  })
  app.post('/demo/reset', async (_req, res) => {
    res.json(await resetRun(db))
  })

  // Keeps a mistyped route from falling through to the page and returning HTML.
  app.use(['/api', '/demo'], () => {
    throw new Refusal(404, 'NOT_FOUND', 'No such route.')
  })
  app.use(['/api', '/demo'], onError)

  return app
}

const onError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error)
  const reply = (status: number, code: string, message: string) =>
    res.status(status).json({ error: code, message } satisfies ApiError)

  if (error instanceof Refusal) return reply(error.status, error.code, error.message)
  if (error instanceof z.ZodError) return reply(400, 'INVALID', z.prettifyError(error))
  // Postgres class 22 is text or numbers it cannot store.
  if (error.status === 400 || error.type?.startsWith('entity.') || error.type === 'encoding.unsupported' || /^22...$/.test(error.code ?? '')) return reply(400, 'INVALID', 'The request could not be read.')

  console.error(error)
  // Postgres classes for lost connections, limits, shutdowns and lock trouble, plus network errors.
  if (/^(08|40|53|55|57)...$|^E[A-Z]+$/.test(error.code ?? '') || /timeout|terminated/i.test(error.message ?? '')) {
    return reply(503, 'UNAVAILABLE', 'The database is not available right now. Nothing was confirmed as saved.')
  }
  return reply(500, 'FAULT', 'Something went wrong. Nothing was confirmed as saved.')
}
