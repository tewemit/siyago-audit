import winston from 'winston'

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    process.env.NODE_ENV === 'prod'
      ? winston.format.json()
      : winston.format.colorize(),
    process.env.NODE_ENV !== 'prod'
      ? winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : ''
          return `${timestamp} [${level}] ${message}${metaStr}`
        })
      : winston.format.json(),
  ),
  transports: [new winston.transports.Console()],
})
