export class TmsError extends Error {
  constructor(message, { code = 'TMS_ERROR', statusCode = null, retryable = false, cause = null, meta = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.cause = cause;
    this.meta = meta;
  }
}

export class TmsConfigError extends TmsError {
  constructor(message) {
    super(message, { code: 'TMS_CONFIG_ERROR', retryable: false });
  }
}

export class TmsAuthError extends TmsError {
  constructor(message, statusCode = 401, meta = null) {
    super(message, { code: 'TMS_AUTH_ERROR', statusCode, retryable: false, meta });
  }
}

export class TmsRateLimitError extends TmsError {
  constructor(message, { retryAfterMs = 2000, meta = null } = {}) {
    super(message, { code: 'TMS_RATE_LIMIT', statusCode: 429, retryable: true, meta });
    this.retryAfterMs = retryAfterMs;
  }
}

export class TmsValidationError extends TmsError {
  constructor(message, { statusCode = 400, meta = null } = {}) {
    super(message, { code: 'TMS_VALIDATION_ERROR', statusCode, retryable: false, meta });
  }
}

export class TmsNotFoundError extends TmsError {
  constructor(message, { meta = null } = {}) {
    super(message, { code: 'TMS_NOT_FOUND', statusCode: 404, retryable: false, meta });
  }
}

export class TmsConflictError extends TmsError {
  constructor(message, { meta = null } = {}) {
    super(message, { code: 'TMS_CONFLICT', statusCode: 409, retryable: false, meta });
  }
}

export class TmsServerError extends TmsError {
  constructor(message, { statusCode = 500, meta = null } = {}) {
    super(message, { code: 'TMS_SERVER_ERROR', statusCode, retryable: true, meta });
  }
}

export class TmsNetworkError extends TmsError {
  constructor(message, { cause = null, isTimeout = false, meta = null } = {}) {
    super(message, {
      code: isTimeout ? 'TMS_TIMEOUT' : 'TMS_NETWORK_ERROR',
      retryable: true,
      cause,
      meta,
    });
    this.isTimeout = isTimeout;
  }
}

export class TmsAmbiguousWriteError extends TmsError {
  constructor(message, { idempotencyKey = null, cause = null, meta = null } = {}) {
    super(message, {
      code: 'TMS_AMBIGUOUS_WRITE',
      retryable: false,
      cause,
      meta: { ...(meta || {}), idempotencyKey },
    });
    this.idempotencyKey = idempotencyKey;
  }
}

export class TmsResponseSchemaError extends TmsError {
  constructor(message, { observedShape = null } = {}) {
    super(message, {
      code: 'TMS_UNEXPECTED_SCHEMA',
      retryable: false,
      meta: { observedShape },
    });
    this.observedShape = observedShape;
  }
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue === undefined || headerValue === null) return null;
  const raw = String(headerValue).trim();
  if (!raw) return null;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }

  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return null;
}

export function classifyAxiosError(error) {
  if (error instanceof TmsError) return error;

  if (error?.response) {
    const { status, headers, data } = error.response;
    const errorObj = data && typeof data === 'object' ? data.error : null;
    const responseMessage =
      (errorObj && typeof errorObj === 'object' && errorObj.message) ||
      (typeof errorObj === 'string' && errorObj) ||
      (data && typeof data === 'object' && (data.message || data.detail)) ||
      `TMS responded with HTTP ${status}`;
    const meta = {
      status,
      tmsErrorCode: (errorObj && typeof errorObj === 'object' && errorObj.code) || null,
      retryAfterHeader: headers?.['retry-after'] ?? null,
    };

    if (status === 401 || status === 403) {
      return new TmsAuthError(responseMessage, status, meta);
    }
    if (status === 404) {
      return new TmsNotFoundError(responseMessage, { meta });
    }
    if (status === 409) {
      return new TmsConflictError(responseMessage, { meta });
    }
    if (status === 429) {
      const retryAfterMs = parseRetryAfterMs(headers?.['retry-after']) ?? 2000;
      return new TmsRateLimitError(responseMessage, { retryAfterMs, meta });
    }
    if (status >= 400 && status < 500) {
      return new TmsValidationError(responseMessage, { statusCode: status, meta });
    }
    if (status >= 500) {
      return new TmsServerError(responseMessage, { statusCode: status, meta });
    }
  }

  const isTimeout = error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT';
  return new TmsNetworkError(
    isTimeout ? 'TMS request timed out' : `TMS network error: ${error?.message || 'unknown'}`,
    {
      cause: error,
      isTimeout,
      meta: { code: error?.code || null },
    }
  );
}
