import { Router } from 'express';
import { getTmsHealth, getTmsSyncStatus, syncTmsNdr } from '../controllers/tmsController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });
const canOperate = requireOperatorAuth({ allowedRoles: ['operator', 'admin'] });

router.get('/health', getTmsHealth);
router.post('/sync', canOperate, syncTmsNdr);
router.get('/sync/status', canRead, getTmsSyncStatus);

export default router;
