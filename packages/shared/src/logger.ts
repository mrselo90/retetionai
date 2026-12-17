/**
 * Structured Logging Utility
 * Uses Pino for fast, structured JSON logging
 */

import pino from 'pino';

export interface LogContext {
  merchantId?: string;
  userId?: string;
  requestId?: string;
  correlationId?: string;
  [key: string]: any;
}

// Create logger instance
const isDevelopment = process.env.NODE_ENV === 'development';

/**
 * Personal data that must not reach the log stream. Callers should log ids, not
 * contact details; this is the backstop for when one slips through. Paths are
 * kept to well-known keys (top level and one level down) so ordinary logs keep
 * their shape.
 */
export const LOG_REDACT_PATHS = [
  'phone',
  'email',
  'to',
  'customerPhone',
  'customerEmail',
  'fromPhone',
  'toPhone',
  'from_phone',
  'to_phone',
  'authorization',
  'accessToken',
  'access_token',
  '*.phone',
  '*.email',
  '*.customerPhone',
  '*.customerEmail',
  '*.authorization',
  '*.accessToken',
  '*.access_token',
  'payload.customer',
  'headers.authorization',
  'req.headers.authorization',
  'req.headers.cookie',
];

export const logger = pino({
  level: process.env.LOG_LEVEL || (isDevelopment ? 'debug' : 'info'),
  transport: isDevelopment
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
  formatters: {
    level: (label) => {
      return { level: label };
    },
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
  // Log rotation: Use pino/file transport in production for file rotation
  // In production, configure external log rotation (logrotate, etc.)
  // For now, logs go to stdout/stderr (handled by process manager)
});

/**
 * Create a child logger with context
 */
export function createLogger(context: LogContext = {}) {
  return logger.child(context);
}

/**
 * Helper functions for common log operations
 */
export const log = {
  debug: (message: string, context?: LogContext) => {
    logger.debug(context || {}, message);
  },
  info: (message: string, context?: LogContext) => {
    logger.info(context || {}, message);
  },
  warn: (message: string, context?: LogContext) => {
    logger.warn(context || {}, message);
  },
  error: (message: string, error?: Error | unknown, context?: LogContext) => {
    const errorContext: LogContext = {
      ...context,
    };

    if (error instanceof Error) {
      errorContext.error = {
        name: error.name,
        message: error.message,
        stack: error.stack,
      };
    } else if (error) {
      errorContext.error = error;
    }

    logger.error(errorContext, message);
  },
};

export default logger;
