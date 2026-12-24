import crypto from 'node:crypto';
import { VoiceCall } from '../models/VoiceCall.js';
import { Conversation } from '../models/Conversation.js';
import { Shipment } from '../models/Shipment.js';
import { BrandConfig } from '../models/BrandConfig.js';
import { defaultMockVoiceProvider } from '../integrations/voice/mockVoiceProvider.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from './timelineService.js';
import { getEffectiveBrandConfig } from './brandConfigService.js';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';

export function isVoiceTestModeAllowed() {
  // Hard-block test mode in production regardless of ALLOW_VOICE_TEST_MODE.
  return env.NODE_ENV !== 'production' && env.ALLOW_VOICE_TEST_MODE === true;
}

export class VoiceCallError extends Error {
  constructor(message, { code = 'VOICE_CALL_ERROR', statusCode = 400 } = {}) {
    super(message);
    this.name = 'VoiceCallError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class VoiceCallService {
  constructor({
    voiceProvider = defaultMockVoiceProvider,
    voiceCallModel = VoiceCall,
    conversationModel = Conversation,
    shipmentModel = Shipment,
    brandConfigModel = BrandConfig,
    log = logger,
  } = {}) {
    this.voiceProvider = voiceProvider;
    this.voiceCallModel = voiceCallModel;
    this.conversationModel = conversationModel;
    this.shipmentModel = shipmentModel;
    this.brandConfigModel = brandConfigModel;
    this.log = log;
  }

  async _resolveConversation({ conversationId, awb }) {
    if (conversationId) {
      return this.conversationModel.findById(conversationId);
    }
    if (awb) {
      return this.conversationModel.findOne({ awb: String(awb).trim() }).sort({ updatedAt: -1 });
    }
    return null;
  }

  /**
   * Initiates a single mock outbound voice call for an eligible conversation/reminder cycle.
   * - Never places a real phone call.
   * - Never logs customer phone numbers or PII.
   * - Enforces STOP/opt-out, human takeover, resolved/closed suppression, and duplicate protection.
   * - Never triggers an unconfirmed TMS write-back.
   */
  async initiateMockCall({
    conversationId = null,
    awb = null,
    scenario = 'no_answer',
    triggerSource = 'operator',
    reminderCycle = 1,
    testMode = false,
    now = new Date(),
  } = {}) {
    if (testMode && !isVoiceTestModeAllowed()) {
      throw new VoiceCallError(
        'Voice call test mode is disabled (never allowed in production; requires ALLOW_VOICE_TEST_MODE=true in dev).',
        { code: 'VOICE_TEST_MODE_DISABLED', statusCode: 403 }
      );
    }

    const conv = await this._resolveConversation({ conversationId, awb });
    if (!conv) {
      throw new VoiceCallError('Eligible conversation not found for voice call.', {
        code: 'VOICE_CALL_NOT_FOUND',
        statusCode: 404,
      });
    }

    // Opt-out, human-takeover, and resolved/closed rules ALWAYS apply (even in testMode)
    const shipment = await this.shipmentModel.findOne({ awb: conv.awb }).select('optedOut status').lean();
    if (conv.status === 'opted_out' || shipment?.optedOut) {
      throw new VoiceCallError('Cannot call a customer who has opted out (STOP).', {
        code: 'VOICE_CALL_OPTED_OUT',
        statusCode: 409,
      });
    }

    if (conv.status === 'human_takeover' || conv.humanTakeover?.active) {
      throw new VoiceCallError('Cannot call a shipment under active human takeover.', {
        code: 'VOICE_CALL_HUMAN_TAKEOVER',
        statusCode: 409,
      });
    }

    if (conv.status === 'resolved' || conv.status === 'closed_politely') {
      throw new VoiceCallError(`Cannot call a conversation that is already ${conv.status}.`, {
        code: 'VOICE_CALL_CASE_CLOSED',
        statusCode: 409,
      });
    }

    let reminderCycleKey;
    const priorCount = await this.voiceCallModel.countDocuments({ conversationId: String(conv._id) });
    const attemptNumber = priorCount + 1;

    if (testMode) {
      reminderCycleKey = `voice-test:${conv._id}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`;
    } else {
      reminderCycleKey = `voice:${conv._id}:cycle:${reminderCycle}`;
      // Explicit pre-check + unique index catch guarantees zero duplicate calls even before index sync completes
      const existing = await this.voiceCallModel.findOne({ reminderCycleKey }).lean();
      if (existing) {
        throw new VoiceCallError(
          `A mock voice call has already been initiated for AWB ${conv.awb} in this reminder cycle.`,
          { code: 'VOICE_CALL_DUPLICATE', statusCode: 409 }
        );
      }
    }

    // Database-level duplicate-call protection
    let callDoc;
    try {
      callDoc = await this.voiceCallModel.create({
        awb: conv.awb,
        conversationId: String(conv._id),
        reminderCycleKey,
        provider: this.voiceProvider.getProviderName(),
        isMock: true,
        isTestCall: Boolean(testMode),
        language: conv.language || 'en',
        status: 'initiated',
        attemptNumber,
        scenario,
        triggerSource,
        initiatedAt: now,
        stateHistory: [
          {
            status: 'initiated',
            at: now,
            note: testMode
              ? 'Dev test-mode mock outbound voice call queued.'
              : 'Mock outbound voice call queued.',
          },
        ],
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw new VoiceCallError(
          `A mock voice call has already been initiated for AWB ${conv.awb} in this reminder cycle.`,
          { code: 'VOICE_CALL_DUPLICATE', statusCode: 409 }
        );
      }
      throw err;
    }

    const callId = String(callDoc._id);

    await recordTimelineEvent({
      dedupeKey: `voice:${callId}:initiated`,
      awb: conv.awb,
      source: 'ai_agent',
      actor: 'ai_agent',
      eventType: TIMELINE_EVENTS.VOICE_CALL_INITIATED,
      status: 'initiated',
      occurredAt: now,
      conversationId: String(conv._id),
      details: {
        voiceCallId: callId,
        provider: callDoc.provider,
        isMock: true,
        isTestCall: Boolean(testMode),
        language: callDoc.language,
        attemptNumber,
        triggerSource,
      },
    });

    const result = await this.voiceProvider.initiateCall({
      brand: conv.brand || 'Dellivery partner',
      language: conv.language || 'en',
      scenario,
      now,
    });

    const brandConfig = await getEffectiveBrandConfig(conv.brand, {
      brandConfigModel: this.brandConfigModel,
    });
    const rtoBlockedByBrand =
      result.outcome === 'rto_requested' && brandConfig.allowRtoConfirmation === false;

    const updatedCall = await this.voiceCallModel.findByIdAndUpdate(
      callDoc._id,
      {
        $set: {
          status: result.status,
          scenario: result.scenario,
          outcome: result.outcome,
          transcript: result.transcript,
          stateHistory: result.stateHistory,
          ringingAt: result.ringingAt,
          answeredAt: result.answeredAt,
          endedAt: result.endedAt,
          durationSeconds: result.durationSeconds,
          failureReason: result.failureReason,
          requiresConfirmation: rtoBlockedByBrand
            ? false
            : ['delivery_confirmed', 'slot_requested', 'address_correction_requested', 'rto_requested'].includes(
                result.outcome
              ),
        },
      },
      { returnDocument: 'after' }
    );

    if (result.answeredAt) {
      await recordTimelineEvent({
        dedupeKey: `voice:${callId}:answered`,
        awb: conv.awb,
        source: 'ai_agent',
        actor: 'ai_agent',
        eventType: TIMELINE_EVENTS.VOICE_CALL_ANSWERED,
        status: 'answered',
        occurredAt: result.answeredAt,
        conversationId: String(conv._id),
        details: { voiceCallId: callId, isMock: true, language: result.language },
      });
    }

    if (result.status === 'no_answer') {
      await recordTimelineEvent({
        dedupeKey: `voice:${callId}:no_answer`,
        awb: conv.awb,
        source: 'ai_agent',
        actor: 'ai_agent',
        eventType: TIMELINE_EVENTS.VOICE_CALL_NO_ANSWER,
        status: 'no_answer',
        occurredAt: result.endedAt,
        conversationId: String(conv._id),
        details: { voiceCallId: callId, isMock: true, outcome: result.outcome },
      });
    } else if (result.status === 'busy') {
      await recordTimelineEvent({
        dedupeKey: `voice:${callId}:busy`,
        awb: conv.awb,
        source: 'ai_agent',
        actor: 'ai_agent',
        eventType: TIMELINE_EVENTS.VOICE_CALL_BUSY,
        status: 'busy',
        occurredAt: result.endedAt,
        conversationId: String(conv._id),
        details: { voiceCallId: callId, isMock: true, outcome: result.outcome, failureReason: result.failureReason },
      });
    } else if (result.status === 'failed') {
      await recordTimelineEvent({
        dedupeKey: `voice:${callId}:failed`,
        awb: conv.awb,
        source: 'ai_agent',
        actor: 'ai_agent',
        eventType: TIMELINE_EVENTS.VOICE_CALL_FAILED,
        status: 'failed',
        occurredAt: result.endedAt,
        conversationId: String(conv._id),
        details: { voiceCallId: callId, isMock: true, failureReason: result.failureReason },
      });
    } else {
      await recordTimelineEvent({
        dedupeKey: `voice:${callId}:completed`,
        awb: conv.awb,
        source: 'ai_agent',
        actor: 'ai_agent',
        eventType: TIMELINE_EVENTS.VOICE_CALL_COMPLETED,
        status: 'completed',
        occurredAt: result.endedAt,
        conversationId: String(conv._id),
        details: {
          voiceCallId: callId,
          isMock: true,
          outcome: result.outcome,
          durationSeconds: result.durationSeconds,
          requiresConfirmation: updatedCall.requiresConfirmation,
        },
      });
    }

    // Apply existing conversation workflow rules ONLY for non-test calls.
    // Dev test-mode scenario calls never lock/escalate the thread or perform TMS write-backs.
    if (!testMode) {
      const noteText = `[Mock Voice Call — ${result.status}] Outcome: ${result.outcome}. No real call placed.`;
      conv.messages.push({
        role: 'system',
        text: noteText,
        maskedText: noteText,
        language: conv.language,
        intent: `voice_${result.outcome}`,
        kind: 'handoff',
        createdAt: result.endedAt,
      });

      if (result.outcome === 'delivery_confirmed') {
        conv.lastIntent = 'reattempt';
        conv.status = 'awaiting_confirmation';
        conv.pendingAction = {
          type: 'reattempt',
          data: { note: 'Customer confirmed delivery interest on mock voice call; date/slot confirmation required.' },
          awaitingConfirmation: false,
        };
      } else if (result.outcome === 'slot_requested') {
        conv.lastIntent = 'reattempt';
        conv.status = 'active';
        conv.pendingAction = {
          type: 'reattempt',
          data: { note: 'Customer requested another slot on mock voice call; valid IST date/slot required.' },
          awaitingConfirmation: false,
        };
      } else if (result.outcome === 'address_correction_requested') {
        conv.lastIntent = 'address_update';
        conv.status = 'active';
        conv.pendingAction = {
          type: 'address_update',
          data: {},
          awaitingConfirmation: false,
        };
      } else if (result.outcome === 'rto_requested') {
        if (rtoBlockedByBrand) {
          conv.lastIntent = 'rto';
          conv.status = 'escalated_to_ops';
          conv.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
          conv.outcome = {
            action: 'rto',
            status: 'escalated_brand_policy',
            details: { reason: 'Automated RTO confirmation disabled by brand policy', voiceCallId: callId },
            tmsConfirmed: false,
            tmsActionId: null,
            idempotencyKey: null,
            completedAt: result.endedAt,
          };
        } else {
          conv.lastIntent = 'rto';
          conv.status = 'awaiting_confirmation';
          conv.pendingAction = {
            type: 'rto',
            data: { rto_reason: 'Customer reported never ordered (mock voice call)' },
            awaitingConfirmation: true,
          };
        }
      } else if (result.status === 'no_answer' || result.status === 'busy' || result.status === 'failed') {
        conv.status = 'escalated_to_ops';
        conv.outcome = {
          action: 'no_reply',
          status: 'escalated_to_ops',
          details: { reason: `Mock voice call ${result.status}`, voiceCallId: callId },
          tmsConfirmed: false,
          tmsActionId: null,
          idempotencyKey: null,
          completedAt: result.endedAt,
        };
        await recordTimelineEvent({
          dedupeKey: `closed:${conv._id}:escalated_to_ops`,
          awb: conv.awb,
          source: 'ai_agent',
          actor: 'ai_agent',
          eventType: TIMELINE_EVENTS.CONVERSATION_CLOSED,
          status: 'escalated_to_ops',
          occurredAt: result.endedAt,
          conversationId: String(conv._id),
          details: { reason: `mock_voice_call_${result.status}`, voiceCallId: callId },
        });
      }

      await conv.save();
    }

    this.log.info(
      {
        integration: 'mock_voice',
        awb: conv.awb,
        voiceCallId: callId,
        status: updatedCall.status,
        outcome: updatedCall.outcome,
        isMock: true,
        isTestCall: Boolean(testMode),
      },
      'Mock outbound voice call completed'
    );

    return updatedCall;
  }

  async listCalls({ awb = null, status = null, language = null, limit = 50 } = {}) {
    const filter = {};
    if (awb) filter.awb = { $regex: String(awb).trim(), $options: 'i' };
    if (status) filter.status = String(status);
    if (language) filter.language = String(language);
    return this.voiceCallModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(1, Number(limit) || 50), 200))
      .lean();
  }

  async getCallById(id) {
    return this.voiceCallModel.findById(id).lean();
  }

  async getLatestNonTestCallForConversation(conversationId) {
    return this.voiceCallModel
      .findOne({ conversationId: String(conversationId), isTestCall: { $ne: true } })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
  }

  async listCalledConversationIds() {
    const ids = await this.voiceCallModel.distinct('conversationId', { isTestCall: { $ne: true } });
    return ids.map(String);
  }

  async _computeGroupStats(baseFilter) {
    const [totalCalls, answeredCalls, missedCalls, busyCalls, failedCalls, completedCalls] =
      await Promise.all([
        this.voiceCallModel.countDocuments(baseFilter),
        this.voiceCallModel.countDocuments({ ...baseFilter, answeredAt: { $ne: null } }),
        this.voiceCallModel.countDocuments({ ...baseFilter, status: 'no_answer' }),
        this.voiceCallModel.countDocuments({ ...baseFilter, status: 'busy' }),
        this.voiceCallModel.countDocuments({ ...baseFilter, status: 'failed' }),
        this.voiceCallModel.countDocuments({ ...baseFilter, status: 'completed' }),
      ]);

    const callSuccessRate =
      totalCalls > 0 ? Number(((answeredCalls / totalCalls) * 100).toFixed(1)) : 0;

    return {
      totalCalls,
      answeredCalls,
      missedCalls,
      busyCalls,
      failedCalls,
      completedCalls,
      callSuccessRate,
    };
  }

  async getStats() {
    const [normalStats, testStats] = await Promise.all([
      this._computeGroupStats({ isTestCall: { $ne: true } }),
      this._computeGroupStats({ isTestCall: true }),
    ]);

    return {
      isMock: true,
      provider: this.voiceProvider.getProviderName(),
      testModeAllowed: isVoiceTestModeAllowed(),
      // Normal (non-test) mock-call KPIs — never mixed with dev test calls
      ...normalStats,
      // Dedicated dev test-call KPIs
      testCalls: testStats.totalCalls,
      testStats,
    };
  }
}

export const defaultVoiceCallService = new VoiceCallService();
