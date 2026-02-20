import IORedis from 'ioredis'

let _connection: IORedis | null = null

/**
 * Shared IORedis connection for BullMQ Worker.
 * Must set `maxRetriesPerRequest: null` — BullMQ requirement.
 */
export function getRedisConnection(): IORedis {
  if (_connection) return _connection

  _connection = new IORedis({
    host:     process.env.AUDIT_REDIS_HOST     || '127.0.0.1',
    port:     Number(process.env.AUDIT_REDIS_PORT) || 6379,
    db:       Number(process.env.AUDIT_REDIS_DB)   || 0,
    password: process.env.AUDIT_REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
    retryStrategy: (times) => Math.min(times * 200, 5000),
    ...(process.env.AUDIT_REDIS_TLS_ENABLED === 'true'
      ? { tls: { rejectUnauthorized: process.env.NODE_ENV === 'production' } }
      : {}),
  })

  _connection.on('error', (err) => {
    console.error('[Redis] connection error', err.message)
  })

  return _connection
}
