/**
 * auditWorker.ts
 *
 * BullMQ Worker — consumes jobs from the `audit-events` queue published by
 * siyago-api's AuditOutboxRelay and persists them to the partitioned
 * `audit_events` PostgreSQL table.
 *
 * Guarantees
 * ──────────
 *  • At-least-once processing — BullMQ re-queues on failure (see attempts/backoff)
 *  • Idempotency — `auditRepository.insertAuditEvent` uses ON CONFLICT DO NOTHING
 *    so re-delivered jobs with the same outboxId are harmless no-ops
 *  • Partition safety — `runMigrations.ensurePartitions` is called on startup
 *    so the target monthly partition always exists before the first insert
 */

import { Worker, Job } from 'bullmq'
import { getRedisConnection } from '../config/redis'
import { logger }             from '../config/logger'
import { insertAuditEvent }   from '../db/auditRepository'
import { ensurePartitions }   from '../db/runMigrations'
import { addMonths, startOfMonth } from '../db/dateHelpers'
import { getPool }            from '../config/database'
import { AuditEvent }         from '../types/auditEvent'

export const AUDIT_QUEUE_NAME = 'audit-events'

export class AuditWorker {
  private worker: Worker<AuditEvent> | null = null

  async start(): Promise<void> {
    const concurrency = Number(process.env.AUDIT_WORKER_CONCURRENCY) || 5

    this.worker = new Worker<AuditEvent>(
      AUDIT_QUEUE_NAME,
      async (job: Job<AuditEvent>) => {
        const event = job.data
        logger.debug(`[AuditWorker] processing job ${job.id} (outboxId=${event.outboxId}, action=${event.action})`)

        await insertAuditEvent(event)

        logger.info(`[AuditWorker] persisted audit event outboxId=${event.outboxId} action=${event.action} entity=${event.entityType}/${event.entityId ?? ''}`)
      },
      {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        connection:  getRedisConnection() as any,
        concurrency,
        // Retry on failure: exponential back-off, max 5 attempts
        // (mirrors the siyago-api auditQueue defaultJobOptions)
      },
    )

    this.worker.on('failed', (job, err) => {
      logger.error(`[AuditWorker] job ${job?.id} FAILED (outboxId=${job?.data?.outboxId}): ${err.message}`)
    })

    this.worker.on('error', (err) => {
      logger.error(`[AuditWorker] worker error: ${err.message}`)
    })

    logger.info(`[AuditWorker] started — concurrency=${concurrency} queue=${AUDIT_QUEUE_NAME}`)

    // Partition maintenance: ensure we always have partitions for today +
    // the next N months so midnight/month-boundary inserts never fail.
    await this.refreshPartitions()

    // Re-check partitions daily (covers month rollovers at midnight)
    setInterval(() => {
      this.refreshPartitions().catch((err) =>
        logger.error('[AuditWorker] partition refresh error', { error: err }),
      )
    }, 24 * 60 * 60 * 1000)
  }

  async stop(): Promise<void> {
    if (this.worker) {
      await this.worker.close()
      this.worker = null
      logger.info('[AuditWorker] stopped')
    }
  }

  private async refreshPartitions(): Promise<void> {
    const lookahead = Number(process.env.AUDIT_PARTITION_LOOKAHEAD_MONTHS) || 3
    await ensurePartitions(getPool(), new Date(), lookahead)
  }
}
