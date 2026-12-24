import { env } from '../config/env.js';
import { getDatabaseState } from '../config/database.js';

export function getHealth(_req, res) {
  res.status(200).json({
    status: 'ok',
    service: 'dellivery-ndr-rescue-backend',
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    database: {
      state: getDatabaseState(),
    },
    integrations: {
      tmsConfigured: Boolean(env.TMS_BASE_URL && env.TMS_API_KEY),
      llmConfigured: Boolean(env.LLM_API_KEY),
    },
    evaluationEndpointsEnabled: env.ENABLE_EVAL_ENDPOINTS,
  });
}
