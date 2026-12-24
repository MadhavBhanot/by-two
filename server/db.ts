import { mkdirSync } from 'node:fs'

export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>
  /** Several statements at once, without parameters. */
  exec(sql: string): Promise<void>
}

export interface Db {
  schema: string
  /** Everything inside commits together or not at all. */
  tx<T>(work: (tx: Tx) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface DbOptions {
  /** A Postgres server. Without it, Postgres runs inside this process. */
  url?: string
  /** Folder for the built-in Postgres. Without it, data lives in memory. */
  dir?: string
  schema?: string
}

export async function openDb({ url, dir, schema = 'by_two' }: DbOptions): Promise<Db> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Unsafe schema name')
  const usePrivateSchema = `SET LOCAL search_path TO ${schema}`
  return url ? openServer(url, schema, usePrivateSchema) : openBuiltIn(dir, schema, usePrivateSchema)
}

async function openServer(url: string, schema: string, usePrivateSchema: string): Promise<Db> {
  const { default: pg } = await import('pg')
  const local = ['localhost', '127.0.0.1'].includes(new URL(url).hostname)
  const pool = new pg.Pool({
    connectionString: url,
    // shortcut: encrypted, but the server certificate is not checked. Add Supabase's CA before real data.
    ssl: local ? false : { rejectUnauthorized: false },
    max: 4,
    connectionTimeoutMillis: 10_000,
    // Epoch seconds and counts fit a JavaScript number. The driver returns bigint as text by default.
    types: {
      getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
        oid === pg.types.builtins.INT8 ? Number : pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser,
    },
  })
  pool.on('error', (error) => console.error(`Idle database connection lost: ${error.message}`))

  return {
    schema,
    async tx(work) {
      const client = await pool.connect()
      let broken: Error | undefined
      try {
        await client.query('BEGIN')
        await client.query(usePrivateSchema)
        const result = await work({
          query: async (sql, params) => (await client.query(sql, params)).rows,
          exec: async (sql) => void (await client.query(sql)),
        })
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK').catch((e: Error) => (broken = e))
        throw error
      } finally {
        client.release(broken)
      }
    },
    close: () => pool.end(),
  }
}

async function openBuiltIn(dir: string | undefined, schema: string, usePrivateSchema: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite')
  if (dir) mkdirSync(dir, { recursive: true })
  const lite = await PGlite.create(dir)
  return {
    schema,
    tx: (work) =>
      lite.transaction(async (t) => {
        await t.exec(usePrivateSchema)
        return work({
          query: async <T>(sql: string, params?: unknown[]) => (await t.query<T>(sql, params)).rows,
          exec: async (sql) => void (await t.exec(sql)),
        })
      }),
    close: () => lite.close(),
  }
}
