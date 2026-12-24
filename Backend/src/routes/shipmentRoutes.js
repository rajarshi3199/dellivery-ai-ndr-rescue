import { Router } from 'express';
import {
  getShipmentByAwb,
  getShipmentTimeline,
  listShipments,
} from '../controllers/shipmentController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });

router.get('/', canRead, listShipments);
router.get('/:awb', canRead, getShipmentByAwb);
router.get('/:awb/timeline', canRead, getShipmentTimeline);

export default router;
