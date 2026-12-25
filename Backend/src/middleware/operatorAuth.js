import crypto from 'node:crypto';
import { env } from '../config/env.js';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Operator authentication & role authorization middleware.
 * - In production, fails closed (503) if OPERATOR_API_KEY is not configured.
 * - When OPERATOR_API_KEY is configured, requires matching Bearer token or x-operator-key header.
 * - When OPERATOR_API_KEY is not configured in dev/test, allows local access while attaching
 *   a safe local operator identity so automated M2/M3 local tests continue cleanly.
 */
export function requireOperatorAuth({ allowedRoles = ['operator', 'admin', 'viewer'] } = {}) {
  return (req, res, next) => {
    const operatorKey = String(env.OPERATOR_API_KEY || '').trim();
    const evaluatorKey = String(env.EVALUATOR_API_KEY || '').trim();
    const isProduction = env.NODE_ENV === 'production';

    if (!operatorKey && !evaluatorKey) {
      if (isProduction) {
        return res.status(503).json({
          status: 'error',
          code: 'OPERATOR_AUTH_NOT_CONFIGURED',
          message: 'OPERATOR_API_KEY must be configured in production.',
        });
      }
      req.operator = {
        id: String(req.headers['x-operator-id'] || 'local-operator').trim(),
        role: String(req.headers['x-operator-role'] || 'operator').trim().toLowerCase(),
        isEvaluator: false,
        readOnly: false,
        authenticated: false,
      };
      if (!allowedRoles.includes(req.operator.role)) {
        return res.status(403).json({
          status: 'error',
          code: 'FORBIDDEN',
          message: `Role "${req.operator.role}" is not permitted for this action.`,
        });
      }
      return next();
    }

    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerKey = String(req.headers['x-operator-key'] || '').trim();
    const provided = bearer || headerKey;

    if (!provided) {
      return res.status(401).json({
        status: 'error',
        code: 'UNAUTHORIZED',
        message: 'Valid operator credentials are required.',
      });
    }

    // Operator key check takes precedence only when OPERATOR_API_KEY is configured and matches.
    if (operatorKey && safeEqual(provided, operatorKey)) {
      const role = String(req.headers['x-operator-role'] || 'operator').trim().toLowerCase();
      if (!allowedRoles.includes(role)) {
        return res.status(403).json({
          status: 'error',
          code: 'FORBIDDEN',
          message: `Role "${role}" is not permitted for this action.`,
        });
      }
      req.operator = {
        id: String(req.headers['x-operator-id'] || 'operator').trim(),
        role,
        isEvaluator: false,
        readOnly: role === 'viewer',
        authenticated: true,
      };
      return next();
    }

    // Dedicated read-only evaluator key: ALWAYS enforces viewer role server-side.
    // Never trusts client-supplied x-operator-role header.
    if (evaluatorKey && safeEqual(provided, evaluatorKey)) {
      if (!allowedRoles.includes('viewer')) {
        return res.status(403).json({
          status: 'error',
          code: 'FORBIDDEN',
          message: 'Evaluator access is read-only. Write operations are not permitted.',
        });
      }
      req.operator = {
        id: String(req.headers['x-operator-id'] || 'evaluator').trim(),
        role: 'viewer',
        isEvaluator: true,
        readOnly: true,
        authenticated: true,
      };
      return next();
    }

    return res.status(401).json({
      status: 'error',
      code: 'UNAUTHORIZED',
      message: 'Valid operator credentials are required.',
    });
  };
}
