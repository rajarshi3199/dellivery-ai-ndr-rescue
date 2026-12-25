import { Router } from 'express';
import { env } from '../config/env.js';
import healthRoutes from './healthRoutes.js';
import authRoutes from './authRoutes.js';
import tmsRoutes from './tmsRoutes.js';
import shipmentRoutes from './shipmentRoutes.js';
import conversationRoutes from './conversationRoutes.js';
import metricsRoutes from './metricsRoutes.js';
import brandRoutes from './brandRoutes.js';
import voiceCallRoutes from './voiceCallRoutes.js';
import evalRoutes from './evalRoutes.js';
import demoRoutes from './demoRoutes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/tms', tmsRoutes);
router.use('/shipments', shipmentRoutes);
router.use('/conversations', conversationRoutes);
router.use('/metrics', metricsRoutes);
router.use('/brands', brandRoutes);
router.use('/voice-calls', voiceCallRoutes);

// Strictly isolated Hackathon Demo Mode sandbox (zero MongoDB / TMS / LLM access)
if (env.ENABLE_DEMO_MODE) {
  router.use('/demo', demoRoutes);
}

// Strictly gate evaluation endpoints behind ENABLE_EVAL_ENDPOINTS=true
if (env.ENABLE_EVAL_ENDPOINTS) {
  router.use('/eval', evalRoutes);
}

export default router;
