# siyago-audit

Standalone audit microservice for the Homastay / Siyago platform.

## Architecture overview

```
siyago-api                        siyago-audit
──────────────────────────────    ─────────────────────────────────────
Business logic                    BullMQ Worker
  + AuditLogger.withTransaction() │  └─ auditWorker.ts
      │                           │       │
      ▼  (one DB transaction)     │       ▼ (raw SQL INSERT)
  audit_outbox (PostgreSQL)       │  audit_events  ← partitioned by month
      │                           │  ├─ audit_events_2026_01
      │  AuditOutboxRelay         │  ├─ audit_events_2026_02
      │  (every 30 s)             │  └─ audit_events_2026_03 …
      └──────── BullMQ ──────────►│
               audit-events queue
```

### Key design decisions

| Concern | Decision | Why |
|---|---|---|
| Atomicity | Transactional Outbox Pattern | Business record + audit row in one Postgres transaction — no two-phase commit needed |
| Transport | BullMQ (Redis) | Durable, at-least-once delivery, automatic retries, job dedup via `jobId` |
| Storage | Monthly-partitioned `audit_events` table | Efficient time-range queries, instant archival (`DROP TABLE` on child partition), no VACUUM pain on 100M+ rows |
| Idempotency | `ON CONFLICT DO NOTHING` on `outbox_id` | Safe to re-deliver the same BullMQ job |
| Sensitive data | `[REDACTED]` substitution in `auditLogger.ts` | Password, token, secret fields never stored |

## 5-W audit fields

| W | Field(s) |
|---|---|
| **Who** | `actor_id`, `actor_email`, `actor_role`, `organization_id` |
| **What** | `action`, `entity_type`, `entity_id`, `payload` (before/after diff) |
| **Where** | `ip_address`, `user_agent`, `endpoint` |
| **When** | `occurred_at` |
| **Why** | `reason`, `trace_id` (OpenTelemetry correlation) |

## Getting started

### Prerequisites
- Node.js ≥ 18
- PostgreSQL (same instance as siyago-api, or a separate DB)
- Redis (same instance as siyago-api)

### Setup

```bash
cd siyago-audit
npm install

# configure
cp .env.example .env.local
# edit .env.local with your DB + Redis credentials

# create the partitioned table
npm run migrate

# start in dev mode
npm run local
```

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `AUDIT_DATABASE_URL` | — | PostgreSQL connection string |
| `AUDIT_REDIS_HOST` | `127.0.0.1` | Redis host |
| `AUDIT_REDIS_PORT` | `6379` | Redis port |
| `AUDIT_REDIS_DB` | `0` | Redis DB index |
| `AUDIT_REDIS_PASSWORD` | — | Redis password (optional) |
| `AUDIT_REDIS_TLS_ENABLED` | `false` | Enable TLS for Redis |
| `AUDIT_WORKER_CONCURRENCY` | `5` | Parallel jobs processed |
| `AUDIT_PARTITION_LOOKAHEAD_MONTHS` | `3` | Pre-create N future partitions |

## Using `auditLogger` in siyago-api

### Pattern 1 — wrap business logic (fully atomic)

```typescript
import { auditLogger } from '../services/auditLogger'

const booking = await auditLogger.withTransaction(
  {
    actorId:    req.user.id,
    actorEmail: req.user.email,
    actorRole:  req.user.role,
    action:     'BOOKING_CREATED',
    entityType: 'Booking',
    ipAddress:  req.ip,
    endpoint:   `${req.method} ${req.path}`,
  },
  async (tx) => tx.booking.create({ data: bookingData }),
  (result) => ({ entityId: String(result.id) }),  // ← enrich after creation
)
```

### Pattern 2 — attach to an existing transaction

```typescript
await prisma.$transaction(async (tx) => {
  const property = await tx.property.update({ where: { id }, data })
  await auditLogger.logWithTx(tx, {
    action:    'PROPERTY_UPDATED',
    entityType: 'Property',
    entityId:   String(property.id),
    payload:    { before: oldData, after: property },
  })
})
```

### Pattern 3 — standalone (login / logout events)

```typescript
await auditLogger.log({
  actorId:    user.id,
  actorEmail: user.email,
  action:     'USER_LOGGED_IN',
  entityType: 'User',
  entityId:   String(user.id),
  ipAddress:  req.ip,
})
```

## Partition management

Partitions are created automatically on startup and refreshed daily.
To manually provision extra partitions:

```bash
AUDIT_PARTITION_LOOKAHEAD_MONTHS=6 npm run migrate
```

To archive / drop an old month:

```sql
-- Instant — no table scan, no lock on the parent table
DROP TABLE IF EXISTS audit_events_2025_01;
```
