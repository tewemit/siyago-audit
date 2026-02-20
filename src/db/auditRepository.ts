/**
 * auditRepository.ts
 *
 * All writes to the `audit_events` partitioned table go through this module.
 * Raw SQL is used intentionally — Prisma does not support writing to
 * range-partitioned tables and the audit service has no other Prisma models.
 */

import { getPool } from '../config/database'
import { AuditEvent } from '../types/auditEvent'
import { logger } from '../config/logger'

const INSERT_SQL = `
INSERT INTO audit_events (
  outbox_id,
  actor_id, actor_email, actor_role, organization_id,
  action, entity_type, entity_id, payload,
  ip_address, user_agent, endpoint,
  reason, trace_id,
  occurred_at
) VALUES (
  $1,
  $2, $3, $4, $5,
  $6, $7, $8, $9,
  $10, $11, $12,
  $13, $14,
  $15
)
ON CONFLICT DO NOTHING
`
// ON CONFLICT DO NOTHING — idempotent if the relay re-delivers the same outboxId

/**
 * Persist one AuditEvent to the partitioned audit_events table.
 * Postgres will automatically route the row to the correct monthly partition
 * based on `occurred_at`.
 */
export async function insertAuditEvent(event: AuditEvent): Promise<void> {
  const pool = getPool()
  const occurredAt = new Date(event.occurredAt)

  await pool.query(INSERT_SQL, [
    event.outboxId,                        // $1  outbox_id
    event.actorId        ?? null,          // $2  actor_id
    event.actorEmail     ?? null,          // $3  actor_email
    event.actorRole      ?? null,          // $4  actor_role
    event.organizationId ?? null,          // $5  organization_id
    event.action,                          // $6  action
    event.entityType,                      // $7  entity_type
    event.entityId       ?? null,          // $8  entity_id
    event.payload        ?? null,          // $9  payload  (pg handles JSONB)
    event.ipAddress      ?? null,          // $10 ip_address
    event.userAgent      ?? null,          // $11 user_agent
    event.endpoint       ?? null,          // $12 endpoint
    event.reason         ?? null,          // $13 reason
    event.traceId        ?? null,          // $14 trace_id
    occurredAt,                            // $15 occurred_at
  ])
}

/**
 * Fetch audit events for a specific entity — useful for the admin audit-log UI.
 *
 * @param entityType  e.g. 'Booking'
 * @param entityId    e.g. '42'
 * @param limit       max rows (default 100)
 */
export async function getEntityHistory(
  entityType: string,
  entityId:   string,
  limit = 100,
): Promise<AuditEvent[]> {
  const pool = getPool()
  const { rows } = await pool.query(
    `SELECT * FROM audit_events
     WHERE entity_type = $1 AND entity_id = $2
     ORDER BY occurred_at DESC
     LIMIT $3`,
    [entityType, entityId, limit],
  )
  return rows.map(rowToEvent)
}

/**
 * Fetch recent activity for a specific actor (user).
 */
export async function getActorHistory(
  actorId: number,
  limit = 100,
): Promise<AuditEvent[]> {
  const pool = getPool()
  const { rows } = await pool.query(
    `SELECT * FROM audit_events
     WHERE actor_id = $1
     ORDER BY occurred_at DESC
     LIMIT $2`,
    [actorId, limit],
  )
  return rows.map(rowToEvent)
}

// ─── row mapper ──────────────────────────────────────────────────────────────

function rowToEvent(row: Record<string, unknown>): AuditEvent {
  return {
    outboxId:       Number(row['outbox_id']),
    actorId:        row['actor_id']        != null ? Number(row['actor_id'])        : null,
    actorEmail:     (row['actor_email']    as string | null) ?? null,
    actorRole:      (row['actor_role']     as string | null) ?? null,
    organizationId: row['organization_id'] != null ? Number(row['organization_id']) : null,
    action:         row['action']      as string,
    entityType:     row['entity_type'] as string,
    entityId:       (row['entity_id']    as string | null) ?? null,
    payload:        (row['payload']      as Record<string, unknown> | null) ?? null,
    ipAddress:      (row['ip_address']   as string | null) ?? null,
    userAgent:      (row['user_agent']   as string | null) ?? null,
    endpoint:       (row['endpoint']     as string | null) ?? null,
    occurredAt:     (row['occurred_at']  as Date).toISOString(),
    reason:         (row['reason']       as string | null) ?? null,
    traceId:        (row['trace_id']     as string | null) ?? null,
  }
}
