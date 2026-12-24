import crypto from 'node:crypto';
import { Conversation } from '../models/Conversation.js';
import { BrandConfig } from '../models/BrandConfig.js';
import { defaultNdrAgent } from '../agents/ndrAgent.js';
import { redactTextForLlm } from '../utils/conversationPii.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from './timelineService.js';
import { defaultVoiceCallService } from './voiceCallService.js';
import { loadBrandConfigMap } from './brandConfigService.js';
import { normalizeBrandKey } from '../utils/brandKey.js';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';

/**
 * Persistent background worker that enforces the strict single-reminder rule:
 * - Finds conversations awaiting customer response past REMINDER_DELAY_MS.
 * - Atomically claims reminderState.status: 'none' -> 'claimed' BEFORE generating/sending,
 *   guaranteeing zero duplicate reminders across concurrent workers or restarts.
 * - Never sends reminders after STOP/opt-out, resolution, closure, or human takeover.
 * - Attempts at most ONE mock outbound voice call after the reminder expires (when enabled)
 *   before escalating unanswered conversations to operations.
 */
export class ReminderWorker {
  constructor({
    conversationModel = Conversation,
    brandConfigModel = BrandConfig,
    ndrAgent = defaultNdrAgent,
    voiceCallService = defaultVoiceCallService,
    enableMockVoiceFollowup = env.ENABLE_MOCK_VOICE_FOLLOWUP,
    reminderDelayMs = env.REMINDER_DELAY_MS,
    escalationDelayMs = env.ESCALATION_DELAY_MS,
    intervalMs = env.REMINDER_WORKER_INTERVAL_MS,
    workerId = `worker-${crypto.randomBytes(4).toString('hex')}`,
    log = logger,
  } = {}) {
    this.conversationModel = conversationModel;
    this.brandConfigModel = brandConfigModel;
    this.ndrAgent = ndrAgent;
    this.voiceCallService = voiceCallService;
    this.enableMockVoiceFollowup = enableMockVoiceFollowup;
    this.reminderDelayMs = reminderDelayMs;
    this.escalationDelayMs = escalationDelayMs;
    this.intervalMs = intervalMs;
    this.workerId = workerId;
    this.log = log;
    this.timer = null;
    this.running = false;
  }

  _getBrandDelayMs(brandName, brandMap, kind) {
    const key = normalizeBrandKey(brandName || '');
    const cfg = key ? brandMap.get(key) : null;
    if (cfg) {
      return kind === 'escalation' ? cfg.escalationDelayMs : cfg.reminderDelayMs;
    }
    return kind === 'escalation' ? this.escalationDelayMs : this.reminderDelayMs;
  }

  async _processSingleReminder(now, brandMap = new Map()) {
    const stats = { remindersSent: 0, remindersSkipped: 0, reminderErrors: 0 };

    // Load eligible awaiting-reply candidates and evaluate each using its own brand's reminderDelayMs
    // (or the global default when no BrandConfig exists).
    const candidates = await this.conversationModel
      .find({
        status: { $in: ['active', 'awaiting_confirmation'] },
        'humanTakeover.active': { $ne: true },
        reminderCount: 0,
        'reminderState.status': 'none',
        lastOutboundAt: { $ne: null },
        $or: [
          { lastCustomerMessageAt: null },
          { $expr: { $lt: ['$lastCustomerMessageAt', '$lastOutboundAt'] } },
        ],
      })
      .select('_id brand lastOutboundAt')
      .sort({ lastOutboundAt: 1 })
      .lean();

    for (const row of candidates) {
      const delayMs = this._getBrandDelayMs(row.brand, brandMap, 'reminder');
      if (now.getTime() - new Date(row.lastOutboundAt).getTime() < delayMs) {
        continue;
      }

      // Atomic claim prevents duplicate reminders across restarts or parallel workers
      const claimed = await this.conversationModel.findOneAndUpdate(
        {
          _id: row._id,
          status: { $in: ['active', 'awaiting_confirmation'] },
          'humanTakeover.active': { $ne: true },
          reminderCount: 0,
          'reminderState.status': 'none',
          lastOutboundAt: { $lte: new Date(now.getTime() - delayMs) },
          $or: [
            { lastCustomerMessageAt: null },
            { $expr: { $lt: ['$lastCustomerMessageAt', '$lastOutboundAt'] } },
          ],
        },
        {
          $set: {
            'reminderState.status': 'claimed',
            'reminderState.claimedAt': now,
            'reminderState.workerId': this.workerId,
          },
        },
        { returnDocument: 'after' }
      );

      if (!claimed) continue;

      try {
        const generated = await this.ndrAgent.generateReminderMessage({
          conversation: claimed,
          now,
        });

        // Re-check right before saving in case STOP / takeover / reply raced during LLM call
        const finalized = await this.conversationModel.findOneAndUpdate(
          {
            _id: claimed._id,
            status: { $in: ['active', 'awaiting_confirmation'] },
            'humanTakeover.active': { $ne: true },
            reminderCount: 0,
            'reminderState.status': 'claimed',
            $or: [
              { lastCustomerMessageAt: null },
              { $expr: { $lt: ['$lastCustomerMessageAt', '$lastOutboundAt'] } },
            ],
          },
          {
            $set: {
              reminderCount: 1,
              reminderSentAt: now,
              lastOutboundAt: now,
              'reminderState.status': 'sent',
              'reminderState.sentAt': now,
              'reminderState.lastError': null,
            },
            $push: {
              messages: {
                role: 'agent',
                text: generated.reply,
                maskedText: redactTextForLlm(generated.reply),
                language: generated.language,
                intent: 'no_reply_reminder',
                kind: 'reminder',
                createdAt: now,
              },
            },
          },
          { returnDocument: 'after' }
        );

        if (!finalized) {
          await this.conversationModel.updateOne(
            { _id: claimed._id, 'reminderState.status': 'claimed' },
            { $set: { 'reminderState.status': 'skipped' } }
          );
          stats.remindersSkipped += 1;
          continue;
        }

        await recordTimelineEvent({
          dedupeKey: `reminder:${finalized._id}:1`,
          awb: finalized.awb,
          source: 'ai_agent',
          actor: 'ai_agent',
          eventType: TIMELINE_EVENTS.REMINDER_SENT,
          status: 'sent',
          occurredAt: now,
          conversationId: String(finalized._id),
          details: { language: generated.language, reminderCount: 1, workerId: this.workerId },
        });
        await recordTimelineEvent({
          dedupeKey: `outbound:${finalized._id}:reminder:1`,
          awb: finalized.awb,
          source: 'ai_agent',
          actor: 'ai_agent',
          eventType: TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT,
          status: 'sent',
          occurredAt: now,
          conversationId: String(finalized._id),
          details: { kind: 'reminder', language: generated.language },
        });

        stats.remindersSent += 1;
      } catch (err) {
        // Keep status as 'claimed' so a crash/failure cannot trigger duplicate reminder spam
        await this.conversationModel.updateOne(
          { _id: claimed._id },
          { $set: { 'reminderState.lastError': err.message } }
        );
        this.log.error(
          { conversationId: String(claimed._id), awb: claimed.awb, err: err.message },
          'Reminder worker failed while sending reminder'
        );
        stats.reminderErrors += 1;
      }
    }

    return stats;
  }

  async _processEscalations(now, brandMap = new Map()) {
    let escalated = 0;

    const candidates = await this.conversationModel
      .find({
        status: { $in: ['active', 'awaiting_confirmation'] },
        'humanTakeover.active': { $ne: true },
        reminderCount: 1,
        'reminderState.status': 'sent',
        reminderSentAt: { $ne: null },
        $or: [
          { lastCustomerMessageAt: null },
          { $expr: { $lt: ['$lastCustomerMessageAt', '$reminderSentAt'] } },
        ],
      })
      .select('_id brand reminderSentAt')
      .sort({ reminderSentAt: 1 })
      .lean();

    for (const row of candidates) {
      const delayMs = this._getBrandDelayMs(row.brand, brandMap, 'escalation');
      if (now.getTime() - new Date(row.reminderSentAt).getTime() < delayMs) {
        continue;
      }

      const candidate = await this.conversationModel.findOneAndUpdate(
        {
          _id: row._id,
          status: { $in: ['active', 'awaiting_confirmation'] },
          'humanTakeover.active': { $ne: true },
          reminderCount: 1,
          'reminderState.status': 'sent',
          reminderSentAt: { $lte: new Date(now.getTime() - delayMs) },
          $or: [
            { lastCustomerMessageAt: null },
            { $expr: { $lt: ['$lastCustomerMessageAt', '$reminderSentAt'] } },
          ],
        },
        {
          $set: {
            'reminderState.status': 'escalated',
            'reminderState.escalatedAt': now,
          },
        },
        { returnDocument: 'after' }
      );

      if (!candidate) continue;

      let voiceHandledEscalation = false;
      if (this.enableMockVoiceFollowup && this.voiceCallService) {
        // Never escalate if a completed non-test voice call already recorded a successful outcome.
        const existingCall = this.voiceCallService.getLatestNonTestCallForConversation
          ? await this.voiceCallService.getLatestNonTestCallForConversation(candidate._id)
          : null;
        if (existingCall) {
          const hasSuccessfulOutcome =
            existingCall.status === 'completed' &&
            [
              'delivery_confirmed',
              'slot_requested',
              'address_correction_requested',
              'rto_requested',
            ].includes(existingCall.outcome);
          if (hasSuccessfulOutcome) {
            await this.conversationModel.updateOne(
              { _id: candidate._id },
              { $set: { 'reminderState.status': 'skipped', 'reminderState.lastError': null } }
            );
            this.log.info(
              {
                conversationId: String(candidate._id),
                awb: candidate.awb,
                outcome: existingCall.outcome,
              },
              'Skipping escalation because a completed voice call already recorded a successful outcome'
            );
            continue;
          }
        }

        try {
          const call = await this.voiceCallService.initiateMockCall({
            conversationId: candidate._id,
            scenario: 'no_answer',
            triggerSource: 'reminder_worker',
            reminderCycle: 1,
            now,
          });
          if (call.status === 'no_answer' || call.status === 'busy' || call.status === 'failed') {
            voiceHandledEscalation = true;
          } else {
            // Customer answered on mock voice call — do not overwrite active follow-up state!
            escalated += 1;
            continue;
          }
        } catch (err) {
          if (err?.code === 'VOICE_CALL_DUPLICATE') {
            await this.conversationModel.updateOne(
              { _id: candidate._id },
              { $set: { 'reminderState.status': 'skipped', 'reminderState.lastError': null } }
            );
            this.log.info(
              { conversationId: String(candidate._id), awb: candidate.awb, code: err.code },
              'Skipping escalation without modifying conversation status due to existing voice call'
            );
            continue;
          }
          this.log.warn(
            { conversationId: String(candidate._id), code: err.code, message: err.message },
            'Mock voice follow-up skipped or failed during escalation'
          );
        }
      }

      if (!voiceHandledEscalation) {
        await this.conversationModel.findByIdAndUpdate(candidate._id, {
          $set: {
            status: 'escalated_to_ops',
            outcome: {
              action: 'no_reply',
              status: 'escalated_to_ops',
              details: { reason: 'No response after single reminder' },
              tmsConfirmed: false,
              tmsActionId: null,
              idempotencyKey: null,
              completedAt: now,
            },
          },
          $push: {
            messages: {
              role: 'system',
              text: 'No customer reply after single reminder. Escalated to operations team.',
              maskedText: 'No customer reply after single reminder. Escalated to operations team.',
              language: 'en',
              intent: 'no_reply',
              kind: 'handoff',
              createdAt: now,
            },
          },
        });

        await recordTimelineEvent({
          dedupeKey: `closed:${candidate._id}:escalated_to_ops`,
          awb: candidate.awb,
          source: 'ai_agent',
          actor: 'ai_agent',
          eventType: TIMELINE_EVENTS.CONVERSATION_CLOSED,
          status: 'escalated_to_ops',
          occurredAt: now,
          conversationId: String(candidate._id),
          details: { reason: 'no_reply_after_single_reminder', language: candidate.language },
        });
      }

      escalated += 1;
    }

    return escalated;
  }

  async runOnce({ now = new Date() } = {}) {
    if (this.running) {
      return { skipped: true };
    }
    this.running = true;
    try {
      const brandMap = await loadBrandConfigMap({ brandConfigModel: this.brandConfigModel });
      const remStats = await this._processSingleReminder(now, brandMap);
      const escalated = await this._processEscalations(now, brandMap);
      return { skipped: false, ...remStats, escalated };
    } finally {
      this.running = false;
    }
  }

  start() {
    if (this.timer) return;
    this.log.info(
      {
        workerId: this.workerId,
        reminderDelayMs: this.reminderDelayMs,
        escalationDelayMs: this.escalationDelayMs,
        intervalMs: this.intervalMs,
      },
      'Starting automatic reminder worker'
    );
    this.timer = setInterval(() => {
      this.runOnce().catch((err) => {
        this.log.error({ err: err.message }, 'Reminder worker cycle failed');
      });
    }, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.log.info({ workerId: this.workerId }, 'Stopped automatic reminder worker');
    }
  }
}

export const defaultReminderWorker = new ReminderWorker();
