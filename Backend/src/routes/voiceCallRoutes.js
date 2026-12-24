import { Router } from 'express';
import {
  getVoiceCallDetail,
  getVoiceCallStats,
  initiateMockVoiceCall,
  listCalledConversationIds,
  listVoiceCalls,
} from '../controllers/voiceCallController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });
const canOperate = requireOperatorAuth({ allowedRoles: ['operator', 'admin'] });

router.get('/stats', canRead, getVoiceCallStats);
router.get('/called-conversations', canRead, listCalledConversationIds);
router.get('/', canRead, listVoiceCalls);
router.get('/:id', canRead, getVoiceCallDetail);
router.post('/mock', canOperate, initiateMockVoiceCall);

export default router;
