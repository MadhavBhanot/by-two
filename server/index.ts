import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import express from 'express'
import { createApi } from './app.ts'
import { openDb } from './db.ts'
import { ensureRun } from './seed.ts'

const dev = process.argv.includes('--dev')
const port = Number(process.env.PORT ?? 3000)
const root = resolve(import.meta.dirname, '..')
const dist = resolve(root, 'dist')

if (!dev && !existsSync(resolve(dist, 'index.html'))) {
  fail('The page has not been built yet. Run "npm run build" first.')
}

// The port is claimed first, so a second copy exits before it can open the same database folder.
// Local only: the demo routes have no login, so other machines must not reach them.
const ready = Promise.withResolvers<express.Express>()
const server = createServer((req, res) => void ready.promise.then((app) => app(req, res)))
await new Promise<void>((listening) => {
  server.once('error', (error) => fail(`Could not start on port ${port}: ${error.message}`))
  server.listen(port, '127.0.0.1', listening)
})

const url = process.env.DATABASE_URL
if (url && !new URL(url).password && !process.env.PGPASSWORD) {
  fail('DATABASE_URL is set without a password. Fill in PGPASSWORD in .env, or remove DATABASE_URL to use the built-in database.')
}
const dir = resolve(root, 'data', 'postgres')
const db = await openDb({ url, dir }).catch((error: Error) =>
  fail(`Could not open the database: ${error.message}${url ? '' : `\nIf the app was cut off while it was running, delete ${dir} and start again. It holds only demo data.`}`))
await ensureRun(db).catch((error: Error) => fail(`Could not open the database: ${error.message}`))
const app = createApi(db)

if (dev) {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({
    configFile: resolve(root, 'vite.config.ts'),
    root: resolve(root, 'web'),
    // Node's watch mode restarts forever on the temporary file the default loader writes.
    configLoader: 'native',
    server: { middlewareMode: true },
  })
  app.use(vite.middlewares)
} else {
  app.use(express.static(dist))
}

ready.resolve(app)
console.log(`By Two is running at http://localhost:${port} on ${url ? 'the Postgres server in .env' : 'its built-in database'}`)

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
