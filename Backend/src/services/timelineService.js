import crypto from 'node:crypto';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { maskPii } from '../utils/piiMask.js';
import { logger } from '../config/logger.js';

export const TIMELINE_EVENTS = Object.freeze({
  NDR_EVENT_RECEIVED: 'ndr_event_received',
  CONVERSATION_CREATED: 'conversation_created',
  OUTBOUND_MESSAGE_SENT: 'outbound_message_sent',
  CUSTOMER_MESSAGE_RECEIVED: 'customer_message_received',
  LANGUAGE_DETECTED: 'language_detected',
  INTENT_CLASSIFIED: 'intent_classified',
  CUSTOMER_INFO_COLLECTED: 'customer_info_collected',
  PINCODE_VALIDATED: 'pincode_validated',
  ADDRESS_UPDATE_REQUESTED: 'address_update_requested',
  DELIVERY_REATTEMPT_REQUESTED: 'delivery_reattempt_requested',
  PREPAID_CONVERSION_REQUESTED: 'prepaid_conversion_requested',
  RTO_CONFIRMATION_REQUESTED: 'rto_confirmation_requested',
  OPT_OUT_REQUESTED: 'opt_out_requested',
  TMS_WRITEBACK_SUCCEEDED: 'tms_writeback_succeeded',
  TMS_WRITEBACK_FAILED: 'tms_writeback_failed',
  CUSTOMER_CONFIRMATION_SENT: 'customer_confirmation_sent',
  REMINDER_SENT: 'reminder_sent',
  HUMAN_TAKEOVER: 'human_takeover',
  CONVERSATION_RESUMED: 'conversation_resumed',
  CONVERSATION_CLOSED: 'conversation_closed',
  VOICE_CALL_INITIATED: 'voice_call_initiated',
  VOICE_CALL_ANSWERED: 'voice_call_answered',
  VOICE_CALL_NO_ANSWER: 'voice_call_no_answer',
  VOICE_CALL_BUSY: 'voice_call_busy',
  VOICE_CALL_FAILED: 'voice_call_failed',
  VOICE_CALL_COMPLETED: 'voice_call_completed',
});

const SOURCE_TO_ACTOR = {
  customer: 'customer',
  ai_agent: 'ai_agent',
  tms: 'tms',
  operator: 'operator',
  tms_ndr_poll: 'tms',
  tms_timeline: 'tms',
  tms_webhook: 'tms',
  local_action: 'tms',
};

function normalizeDedupeKey({ dedupeKey, awb, eventType, conversationId, tmsActionId, occurredAt, details }) {
  if (dedupeKey) return String(dedupeKey);
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        awb,
        eventType,
        conversationId: conversationId || null,
        tmsActionId: tmsActionId || null,
        occurredAt: occurredAt instanceof Date ? occurredAt.toISOString() : String(occurredAt || ''),
        details: details || {},
      })
    )
    .digest('hex')
    .slice(0, 24);
  return `tl:${awb}:${eventType}:${digest}`;
}

/**
 * Append-only, idempotent timeline writer.
 * - Never overwrites historical events ($setOnInsert only).
 * - Always masks PII in stored details (and in rawPayload unless preserveRaw=true).
 * - Guarantees UTC timestamps.
 */
export async function recordTimelineEvent(
  {
    awb,
    eventType,
    source = 'ai_agent',
    actor = null,
    status = null,
    occurredAt = new Date(),
    conversationId = null,
    tmsActionId = null,
    details = {},
    rawPayload = null,
    dedupeKey = null,
    preserveRaw = false,
  },
  { eventModel = ShipmentEvent, log = logger } = {}
) {
  const cleanAwb = String(awb || '').trim();
  if (!cleanAwb || !eventType) return null;

  const utcDate = occurredAt instanceof Date && !Number.isNaN(occurredAt.getTime())
    ? occurredAt
    : new Date();
  const maskedDetails = maskPii(details || {});
  const storedRaw = rawPayload === null ? null : preserveRaw ? rawPayload : maskPii(rawPayload);
  const key = normalizeDedupeKey({
    dedupeKey,
    awb: cleanAwb,
    eventType,
    conversationId,
    tmsActionId,
    occurredAt: utcDate,
    details: maskedDetails,
  });

  const resolvedActor = actor || SOURCE_TO_ACTOR[source] || 'tms';

  try {
    const res = await eventModel.updateOne(
      { dedupeKey: key },
      {
        $setOnInsert: {
          dedupeKey: key,
          awb: cleanAwb,
          source,
          actor: resolvedActor,
          eventType,
          status: status || null,
          occurredAt: utcDate,
          conversationId: conversationId ? String(conversationId) : null,
          tmsActionId: tmsActionId ? String(tmsActionId) : null,
          details: maskedDetails,
          rawPayload: storedRaw,
        },
      },
      { upsert: true }
    );
    return {
      dedupeKey: key,
      inserted: res.upsertedCount > 0,
    };
  } catch (err) {
    if (err?.code === 11000) {
      return { dedupeKey: key, inserted: false };
    }
    log.error(
      { awb: cleanAwb, eventType, err: err.message },
      'Failed to persist shipment timeline event'
    );
    throw err;
  }
}

export async function getShipmentTimelineEvents(awb, { order = 'asc', eventModel = ShipmentEvent } = {}) {
  const dir = order === 'desc' ? -1 : 1;
  return eventModel
    .find({ awb: String(awb).trim() })
    .sort({ occurredAt: dir, createdAt: dir, _id: dir })
    .lean();
}
