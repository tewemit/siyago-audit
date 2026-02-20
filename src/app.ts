/**
 * siyago-audit — entry point
 *
 * Boot sequence:
 *   1. Load .env file for the current NODE_ENV
 *   2. Run DB migrations (creates audit_events partitioned table + partitions)
 *   3. Start the BullMQ AuditWorker
 *   4. Register graceful-shutdown handlers
 */

import path   from 'path'
import dotenv from 'dotenv'

const env = process.env.NODE_ENV || 'local'
if (env !== 'prod' && env !== 'production') {
  const envFile = `.env.${env}`
  dotenv.config({ path: path.resolve(process.cwd(), envFile) })
  console.log(`🌍 siyago-audit loading environment: ${env} (${envFile})`)
} else {
  console.log(`🌍 siyago-audit running in ${env} mode — using system environment variables`)
}

import { logger }       from './config/logger'
import { runMigrations } from './db/runMigrations'
import { AuditWorker }  from './workers/auditWorker'

async function main(): Promise<void> {
  // ── 1. Apply DB migrations ────────────────────────────────────────────────
  logger.info('[Bootstrap] running DB migrations …')
  await runMigrations()
  logger.info('[Bootstrap] migrations complete')

  // ── 2. Start worker ───────────────────────────────────────────────────────
  const worker = new AuditWorker()
  await worker.start()
  logger.info('[Bootstrap] siyago-audit is ready ✔')

  // ── 3. Graceful shutdown ──────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    logger.info(`[Bootstrap] ${signal} received — shutting down …`)
    await worker.stop()
    process.exit(0)
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT',  () => shutdown('SIGINT'))

  // Surface unhandled promise rejections instead of silently swallowing them
  process.on('unhandledRejection', (reason) => {
    logger.error('[Bootstrap] unhandledRejection', { reason })
  })
}

main().catch((err) => {
  logger.error('[Bootstrap] fatal startup error', { error: err })
  process.exit(1)
})
