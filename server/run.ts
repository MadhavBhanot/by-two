import type { Db, Tx } from './db.ts'
import { Refusal } from './errors.ts'

/** A time on the fixed synthetic day, in the lab's timezone, as epoch seconds. */
export const at = (hhmm: string) => Date.parse(`2026-12-22T${hhmm}:00+05:30`) / 1000

export interface Run {
  runId: string
  now: number
}

/** Moves the clock and nothing else. It never moves back. */
export function advanceTo(db: Db, instant: number, runId?: string): Promise<Run> {
  return db.tx(async (tx) => {
    const moved = await tx.query('UPDATE demo_run SET now_at = $1 WHERE now_at <= $1 AND run_id = COALESCE($2, run_id) RETURNING 1', [instant, runId ?? null])
    if (moved.length === 0) {
      if (runId && runId !== (await readRun(tx)).runId) throw new Refusal(409, 'RUN_CHANGED', 'The demo was reset. Reload to see the new shift.')
      throw new Refusal(422, 'BAD_TIME', 'The demo clock only moves forward.')
    }
    return readRun(tx)
  })
}

export async function readRun(tx: Tx): Promise<Run> {
  const [run] = await tx.query<Run>('SELECT run_id AS "runId", now_at AS now FROM demo_run')
  if (!run) throw new Error('No demo run')
  return run
}
