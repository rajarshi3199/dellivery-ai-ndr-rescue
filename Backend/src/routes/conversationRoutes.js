import { Router } from 'express';
import {
  createConversation,
  getConversation,
  getConversationMessages,
  listConversations,
  postOperatorReply,
  resumeConversation,
  sendConversationMessage,
  takeoverConversation,
  triggerReminder,
} from '../controllers/conversationController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });
const canOperate = requireOperatorAuth({ allowedRoles: ['operator', 'admin'] });

router.post('/', canOperate, createConversation);
router.get('/', canRead, listConversations);
router.get('/:id', canRead, getConversation);
router.get('/:id/messages', canRead, getConversationMessages);
router.post('/:id/messages', canOperate, sendConversationMessage);
router.post('/:id/operator-reply', canOperate, postOperatorReply);
router.post('/:id/reminder', canOperate, triggerReminder);
router.post('/:id/takeover', canOperate, takeoverConversation);
router.post('/:id/resume', canOperate, resumeConversation);

export default router;
