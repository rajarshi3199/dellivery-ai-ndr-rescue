import { Router } from 'express';
import {
  getDailyTrends,
  getEvaluationSummary,
  getFailureReasonDistribution,
  getLanguageDistribution,
  getOverviewMetrics,
} from '../controllers/metricsController.js';
import { requireOperatorAuth } from '../middleware/operatorAuth.js';

const router = Router();
const canRead = requireOperatorAuth({ allowedRoles: ['viewer', 'operator', 'admin'] });

router.get('/overview', canRead, getOverviewMetrics);
router.get('/failure-reasons', canRead, getFailureReasonDistribution);
router.get('/languages', canRead, getLanguageDistribution);
router.get('/daily-trends', canRead, getDailyTrends);
router.get('/evaluation-summary', canRead, getEvaluationSummary);

export default router;
