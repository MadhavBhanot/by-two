import { createApi } from '../server/app.ts'
import { openDb } from '../server/db.ts'
import { ensureRun } from '../server/seed.ts'

// Vercel's entry point. Instances share nothing, so the shift has to live in a hosted Postgres.
const url = process.env.DATABASE_URL
if (!url) throw new Error('Set DATABASE_URL to a hosted Postgres.')
const db = await openDb({ url })
await ensureRun(db)

export default createApi(db)
