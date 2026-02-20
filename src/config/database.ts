import { Pool } from 'pg'

let _pool: Pool | null = null

/**
 * Returns a shared pg connection pool.
 * The pool is lazily created on first access.
 */
export function getPool(): Pool {
  if (!_pool) {
    _pool = new Pool({
      connectionString: process.env.AUDIT_DATABASE_URL,
      // Keep the audit service lightweight — small pool
      max:             5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    })

    _pool.on('error', (err) => {
      console.error('[DB Pool] unexpected error on idle client', err)
    })
  }
  return _pool
}
