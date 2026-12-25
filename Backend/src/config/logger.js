import pino from 'pino';
import { env } from './env.js';

export const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      'req.headers["x-operator-key"]',
      'req.headers["x-goog-api-key"]',
      'req.headers["idempotency-key"]',
      'req.body.tms_api_key',
      'OPERATOR_API_KEY',
      'EVALUATOR_API_KEY',
      'TMS_API_KEY',
      'LLM_API_KEY',
      'MONGODB_URI',
    ],
    censor: '[REDACTED]',
  },
});
