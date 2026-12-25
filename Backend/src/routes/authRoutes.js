import { Router } from 'express';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });

router.get('/session', canRead, (req, res) => {
  res.status(200).json({
    status: 'ok',
    session: {
      id: req.operator?.id || 'operator',
      role: req.operator?.role || 'viewer',
      isEvaluator: Boolean(req.operator?.isEvaluator),
      readOnly: Boolean(req.operator?.readOnly || req.operator?.role === 'viewer'),
      authenticated: Boolean(req.operator?.authenticated),
    },
  });
});

export default router;
