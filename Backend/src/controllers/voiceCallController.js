import { z } from 'zod';
import { defaultVoiceCallService, VoiceCallError } from '../services/voiceCallService.js';
import { VOICE_SCENARIOS } from '../integrations/voice/mockVoiceProvider.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';

const initiateSchema = z
  .object({
    conversationId: z.string().trim().min(1).optional(),
    awb: z.string().trim().min(1).optional(),
    scenario: z.enum(VOICE_SCENARIOS).optional().default('confirm_delivery'),
    testMode: z.boolean().optional().default(false),
  })
  .refine((data) => Boolean(data.conversationId || data.awb), {
    message: 'Either conversationId or awb is required.',
  });

export async function initiateMockVoiceCall(req, res, next) {
  try {
    const parsed = initiateSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid mock voice call request.', {
        meta: parsed.error.flatten().fieldErrors,
      });
    }

    const call = await defaultVoiceCallService.initiateMockCall({
      conversationId: parsed.data.conversationId || null,
      awb: parsed.data.awb || null,
      scenario: parsed.data.scenario,
      testMode: parsed.data.testMode,
      triggerSource: 'operator',
    });

    res.status(201).json({
      status: 'ok',
      isMock: true,
      isTestCall: Boolean(call.isTestCall),
      data: call,
    });
  } catch (err) {
    if (err instanceof VoiceCallError) {
      return res.status(err.statusCode).json({
        status: 'error',
        code: err.code,
        message: err.message,
      });
    }
    return next(err);
  }
}

export async function listVoiceCalls(req, res, next) {
  try {
    const calls = await defaultVoiceCallService.listCalls({
      awb: req.query.awb || null,
      status: req.query.status || null,
      language: req.query.language || null,
      limit: req.query.limit || 50,
    });
    res.status(200).json({
      status: 'ok',
      isMock: true,
      data: calls,
    });
  } catch (err) {
    next(err);
  }
}

export async function getVoiceCallStats(_req, res, next) {
  try {
    const stats = await defaultVoiceCallService.getStats();
    res.status(200).json({
      status: 'ok',
      stats,
    });
  } catch (err) {
    next(err);
  }
}

export async function listCalledConversationIds(_req, res, next) {
  try {
    const conversationIds = await defaultVoiceCallService.listCalledConversationIds();
    res.status(200).json({
      status: 'ok',
      isMock: true,
      conversationIds,
    });
  } catch (err) {
    next(err);
  }
}

export async function getVoiceCallDetail(req, res, next) {
  try {
    const call = await defaultVoiceCallService.getCallById(req.params.id);
    if (!call) {
      return res.status(404).json({
        status: 'error',
        message: 'Voice call record not found.',
      });
    }
    res.status(200).json({
      status: 'ok',
      isMock: true,
      data: call,
    });
  } catch (err) {
    next(err);
  }
}
