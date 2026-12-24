import { logger } from '../config/logger.js';
import { TmsError } from '../integrations/tms/tmsErrors.js';
import { LlmError } from '../integrations/llm/geminiClient.js';
import { VoiceCallError } from '../services/voiceCallService.js';
import { sanitizeErrorMessage } from '../utils/conversationPii.js';
import { maskPii } from '../utils/piiMask.js';

export function errorHandler(err, _req, res, _next) {
  if (err instanceof VoiceCallError) {
    const safeMsg = sanitizeErrorMessage(err.message);
    logger.warn({ code: err.code, statusCode: err.statusCode }, `Voice call error: ${safeMsg}`);
    return res.status(err.statusCode).json({
      status: 'error',
      code: err.code,
      message: safeMsg,
    });
  }

  if (err instanceof LlmError) {
    const httpStatus =
      err.code === 'LLM_CONFIG_ERROR'
        ? 503
        : err.code === 'LLM_AUTH_ERROR'
          ? 502
          : err.statusCode === 429
            ? 429
            : 502;
    const safeMsg = sanitizeErrorMessage(err.message);
    logger.error({ code: err.code, statusCode: httpStatus }, `LLM error: ${safeMsg}`);
    return res.status(httpStatus).json({
      status: 'error',
      code: err.code,
      message: safeMsg,
    });
  }

  if (err instanceof TmsError) {
    const httpStatus =
      err.code === 'TMS_CONFIG_ERROR'
        ? 503
        : err.code === 'TMS_AMBIGUOUS_WRITE'
          ? 409
          : err.code === 'TMS_UNEXPECTED_SCHEMA'
            ? 502
            : err.statusCode || 502;

    const safeMsg = sanitizeErrorMessage(err.message);
    const safeMeta = err.meta ? maskPii(err.meta) : null;
    logger.error(
      { code: err.code, statusCode: httpStatus, meta: safeMeta },
      `TMS error: ${safeMsg}`
    );

    return res.status(httpStatus).json({
      status: 'error',
      code: err.code,
      message: safeMsg,
      ...(safeMeta ? { meta: safeMeta } : {}),
    });
  }

  const statusCode = err.statusCode || err.status || 500;
  const safeMsg = sanitizeErrorMessage(err.message);
  logger.error({ err: { name: err.name, message: safeMsg }, statusCode }, 'Unhandled request error');

  return res.status(statusCode).json({
    status: 'error',
    message: statusCode >= 500 ? 'Internal server error' : safeMsg,
  });
}
