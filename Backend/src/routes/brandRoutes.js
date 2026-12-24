import { Router } from 'express';
import { createBrand, listBrands, upsertBrand } from '../controllers/brandController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });
const canOperate = requireOperatorAuth({ allowedRoles: ['operator', 'admin'] });

router.get('/', canRead, listBrands);
router.post('/', canOperate, createBrand);
router.put('/:brandKey', canOperate, upsertBrand);

export default router;
