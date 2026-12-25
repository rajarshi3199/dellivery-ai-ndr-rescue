import { z } from 'zod';
import { Conversation } from '../models/Conversation.js';
import { TmsClient } from '../integrations/tms/tmsClient.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';
import { ShipmentService } from '../services/shipmentService.js';
import { defaultNdrAgent } from '../agents/ndrAgent.js';
import { loadKnownCustomerPii, startConversationWithService } from './conversationController.js';
import { getEvalTmsApiKey, hashApiKey, setEvalTmsApiKey } from '../services/evalKeyStore.js';

const evalCreateSchema = z.object({
  awb: z.string().min(1),
  tms_api_key: z.string().min(1),
});

const evalMessageSchema = z.object({
  text: z.string().min(1),
});

function buildScopedShipmentService(apiKey) {
  const client = new TmsClient({ config: { apiKey } });
  return new ShipmentService({ tmsClient: client });
}

/**
 * POST /api/eval/conversations
 * Body: { "awb": "...", "tms_api_key": "..." }
 */
export async function createEvalConversation(req, res, next) {
  try {
    const parsed = evalCreateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid request body. Required: { awb, tms_api_key }.');
    }

    const awb = parsed.data.awb.trim();
    const tmsApiKey = parsed.data.tms_api_key.trim();
    const shipmentService = buildScopedShipmentService(tmsApiKey);

    const { conversation, openingReply } = await startConversationWithService({
      awb,
      shipmentService,
      ndrAgent: defaultNdrAgent,
      isEval: true,
      tmsApiKeyRef: hashApiKey(tmsApiKey),
    });

    setEvalTmsApiKey(conversation._id, tmsApiKey);

    res.status(201).json({
      id: String(conversation._id),
      conversation_id: String(conversation._id),
      awb: conversation.awb,
      status: conversation.status,
      language: conversation.language,
      reply: openingReply,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/eval/conversations/:id/messages
 * Body: { "text": "..." }
 */
export async function postEvalConversationMessage(req, res, next) {
  try {
    const parsed = evalMessageSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid request body. Required: { text }.');
    }

    const conversation = await Conversation.findById(req.params.id);
    if (!conversation) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    const evalApiKey = getEvalTmsApiKey(conversation._id);
    if (!evalApiKey) {
      // Never silently fall back to the platform's own TMS_API_KEY.
      return res.status(409).json({
        status: 'error',
        code: 'EVAL_KEY_EXPIRED',
        message:
          'Evaluation TMS API key session is missing or expired. Create a new evaluation conversation via POST /api/eval/conversations.',
      });
    }

    const shipmentService = buildScopedShipmentService(evalApiKey);
    const knownPii = await loadKnownCustomerPii(conversation.awb);

    const result = await defaultNdrAgent.processCustomerMessage({
      conversation,
      text: parsed.data.text,
      shipmentService,
      knownPii,
    });

    res.status(200).json({
      id: String(conversation._id),
      conversation_id: String(conversation._id),
      awb: conversation.awb,
      status: result.status,
      language: result.language,
      intent: result.intent,
      failure_reason: result.failureReason || null,
      reply: result.reply,
      suppressed: result.suppressed,
      outcome: result.outcome,
    });
  } catch (err) {
    next(err);
  }
}
