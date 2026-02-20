/**
 * runMigrations.ts
 *
 * Creates the long-term `audit_events` partitioned table and ensures monthly
 * child partitions exist for the configured lookahead window.
 *
 * Run once manually:   npm run migrate
 * Also called on startup from app.ts to auto-provision upcoming partitions.
 *
 * Architecture decision — why partitioned, not plain table?
 * ──────────────────────────────────────────────────────────
 *  SaaS audit logs grow indefinitely. Without partitioning:
 *   • VACUUM struggles on a 100M-row table
 *   • Dropping old data requires a slow DELETE scan
 *  With range partitioning by `occurred_at`:
 *   • Each month is a separate physical file — queries that filter by date
 *     only touch the relevant partition(s) (partition pruning)
 *   • Archiving / dropping a month = DROP TABLE on the child partition (instant)
 *   • VACUUM works on small, bounded child tables
 */

import path from 'path'
import dotenv from 'dotenv'

const env = process.env.NODE_ENV || 'local'
if (env !== 'prod' && env !== 'production') {
  dotenv.config({ path: path.resolve(process.cwd(), `.env.${env}`) })
}

import { Pool } from 'pg'
import { getPool } from '../config/database'
import { logger } from '../config/logger'
import { addMonths, startOfMonth, format } from './dateHelpers'

// ─────────────────────────────────────────────────────────────────────────────
// Parent table DDL — created once.
// Partitioned by RANGE on `occurred_at` (the business timestamp).
// `id` is BIGSERIAL; we include `occurred_at` in the PK so Postgres can
// route inserts to the right partition without reading the parent.
// ─────────────────────────────────────────────────────────────────────────────
const CREATE_PARENT_TABLE = `
CREATE TABLE IF NOT EXISTS audit_events (
  id              BIGSERIAL,
  outbox_id       BIGINT,

  -- WHO
  actor_id        INTEGER,
  actor_email     TEXT,
  actor_role      TEXT,
  organization_id INTEGER,

  -- WHAT
  action          TEXT        NOT NULL,
  entity_type     TEXT        NOT NULL,
  entity_id       TEXT,
  payload         JSONB,

  -- WHERE
  ip_address      TEXT,
  user_agent      TEXT,
  endpoint        TEXT,

  -- WHY
  reason          TEXT,
  trace_id        TEXT,

  -- WHEN
  occurred_at     TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (id, occurred_at)   -- partition key must be part of PK
)
PARTITION BY RANGE (occurred_at);
`

// GIN index on payload for fast JSONB lookups inside each partition
const CREATE_PAYLOAD_INDEX = `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relname = 'idx_audit_events_payload'
  ) THEN
    -- Note: on partitioned tables index creation must be on child partitions;
    -- this index template will be inherited automatically by new partitions
    -- created via CREATE TABLE ... PARTITION OF with the same index.
    -- For existing partitions call ensurePartitions() which adds the index.
    NULL;
  END IF;
END$$;
`

// ─────────────────────────────────────────────────────────────────────────────
// Partition helper — one child table per calendar month
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns the SQL to create one monthly partition (if it doesn't exist yet).
 *
 * e.g. for March 2026:
 *   table name : audit_events_2026_03
 *   range      : [2026-03-01, 2026-04-01)
 */
function buildPartitionSQL(year: number, month: number): string {
  const pad   = (n: number) => String(n).padStart(2, '0')
  const name  = `audit_events_${year}_${pad(month)}`
  const from  = `${year}-${pad(month)}-01`
  const nextM = month === 12 ? 1 : month + 1
  const nextY = month === 12 ? year + 1 : year
  const to    = `${nextY}-${pad(nextM)}-01`

  return `
CREATE TABLE IF NOT EXISTS ${name}
PARTITION OF audit_events
FOR VALUES FROM ('${from}') TO ('${to}');

CREATE INDEX IF NOT EXISTS idx_${name}_occurred_at
  ON ${name} (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_${name}_actor
  ON ${name} (actor_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_${name}_entity
  ON ${name} (entity_type, entity_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_${name}_action
  ON ${name} (action, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_${name}_payload
  ON ${name} USING GIN (payload);
`.trim()
}

/**
 * Ensure monthly partitions exist from `startDate` for `lookaheadMonths`.
 */
export async function ensurePartitions(
  pool: Pool,
  startDate: Date,
  lookaheadMonths: number,
): Promise<void> {
  for (let i = 0; i < lookaheadMonths; i++) {
    const d = addMonths(startOfMonth(startDate), i)
    const sql = buildPartitionSQL(d.getFullYear(), d.getMonth() + 1)
    await pool.query(sql)
    logger.debug('[Migrations] ensured partition for %s-%s',
      d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'))
  }
}

/**
 * Run all migrations: create parent table + partitions for current month
 * plus AUDIT_PARTITION_LOOKAHEAD_MONTHS ahead.
 */
export async function runMigrations(): Promise<void> {
  const pool            = getPool()
  const lookahead       = Number(process.env.AUDIT_PARTITION_LOOKAHEAD_MONTHS) || 3

  logger.info('[Migrations] creating audit_events partitioned table …')
  await pool.query(CREATE_PARENT_TABLE)
  await pool.query(CREATE_PAYLOAD_INDEX)
  logger.info('[Migrations] parent table ready')

  logger.info('[Migrations] provisioning %d month partition(s) …', lookahead)
  await ensurePartitions(pool, new Date(), lookahead)
  logger.info('[Migrations] partition setup complete')
}

// ─── CLI entry-point ─────────────────────────────────────────────────────────
if (require.main === module) {
  runMigrations()
    .then(() => {
      logger.info('[Migrations] done')
      process.exit(0)
    })
    .catch((err) => {
      logger.error('[Migrations] failed', { error: err })
      process.exit(1)
    })
}
