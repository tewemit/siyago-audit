/**
 * AuditEvent — the shape of every job on the BullMQ `audit-events` queue.
 * This type is intentionally duplicated from siyago-api/src/types/audit.ts
 * so that siyago-audit has zero runtime dependency on the API service.
 */

export interface AuditEvent {
  outboxId: number

  // WHO
  actorId?:        number | null
  actorEmail?:     string | null
  actorRole?:      string | null
  organizationId?: number | null

  // WHAT
  action:      string
  entityType:  string
  entityId?:   string | null
  payload?:    Record<string, unknown> | null

  // WHERE
  ipAddress?: string | null
  userAgent?: string | null
  endpoint?:  string | null

  // WHEN — ISO-8601 string from siyago-api
  occurredAt: string

  // WHY
  reason?:  string | null
  traceId?: string | null
}
