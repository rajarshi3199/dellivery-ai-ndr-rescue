/**
 * Open-access operator context middleware.
 * API-key authentication has been intentionally removed per project configuration
 * so all existing dashboard routes are directly accessible without entering a key.
 * All existing business logic, safety guardrails, PII masking, and integrations remain intact.
 */
export function requireOperatorAuth() {
  return (req, _res, next) => {
    const id = String(req.headers['x-operator-id'] || 'operator').trim() || 'operator';
    req.operator = {
      id,
      role: 'operator',
      isEvaluator: false,
      readOnly: false,
      authenticated: true,
    };
    return next();
  };
}
