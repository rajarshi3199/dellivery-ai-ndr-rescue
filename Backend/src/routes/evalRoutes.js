import { Router } from 'express';
import {
  createEvalConversation,
  postEvalConversationMessage,
} from '../controllers/evalController.js';

const router = Router();

router.post('/conversations', createEvalConversation);
router.post('/conversations/:id/messages', postEvalConversationMessage);

export default router;
