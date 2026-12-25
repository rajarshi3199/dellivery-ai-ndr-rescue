import { z } from 'zod';
import { Conversation } from '../models/Conversation.js';
import { Shipment } from '../models/Shipment.js';
import { ShipmentEvent } from '../models/ShipmentEvent.js';
import { defaultShipmentService } from '../services/shipmentService.js';
import { defaultNdrAgent } from '../agents/ndrAgent.js';
import { parseExplicitLanguage } from '../agents/policyGuardrails.js';
import { getEffectiveBrandConfig } from '../services/brandConfigService.js';
import { redactTextForLlm } from '../utils/conversationPii.js';
import { TmsValidationError } from '../integrations/tms/tmsErrors.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from '../services/timelineService.js';

const createConversationSchema = z.object({
  awb: z.string().min(1),
});

const postMessageSchema = z.object({
  text: z.string().min(1),
});

export async function startConversationWithService({
  awb,
  shipmentService,
  ndrAgent = defaultNdrAgent,
  isEval = false,
  tmsApiKeyRef = null,
}) {
  // Capture prior Shipment snapshot & latest NDR event BEFORE fetching GET /v1/shipments/{awb}
  const [priorShipment, latestNdrEvent] = await Promise.all([
    Shipment.findOne({ awb }).lean(),
    ShipmentEvent.findOne({ awb, eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED })
      .sort({ occurredAt: -1, createdAt: -1 })
      .lean(),
  ]);

  const fetched = await shipmentService.getShipment(awb);
  const raw = fetched.raw || {};
  const refreshedSnapshot = fetched.shipment?.rawSnapshot || {};
  const priorRaw = priorShipment?.rawSnapshot || {};
  const ndrEventRaw = latestNdrEvent?.rawPayload || {};

  // Prefer live/merged snapshot, fall back to prior NDR snapshot & NDR event rawPayload
  const ndrRaw = {
    ...ndrEventRaw,
    ...priorRaw,
    ...refreshedSnapshot,
    customer: {
      ...(ndrEventRaw?.customer || {}),
      ...(priorRaw?.customer || {}),
      ...(refreshedSnapshot?.customer || {}),
      ...(raw?.customer || {}),
    },
  };

  const knownPii = {
    name: ndrRaw?.customer?.name || null,
    phone: ndrRaw?.customer?.phone || null,
    email: ndrRaw?.customer?.email || null,
  };

  const brandName = raw?.brand || ndrRaw?.brand || null;
  const brandConfig = await getEffectiveBrandConfig(brandName);

  const explicitLangCandidates = [
    { source: 'tms_shipment', value: parseExplicitLanguage(raw?.customer?.preferred_language) },
    { source: 'shipment_field', value: parseExplicitLanguage(priorShipment?.preferredLanguage) },
    { source: 'shipment_snapshot', value: parseExplicitLanguage(priorRaw?.customer?.preferred_language) },
    { source: 'ndr_event', value: parseExplicitLanguage(ndrEventRaw?.customer?.preferred_language) },
  ];
  const matchedLang = explicitLangCandidates.find((c) => c.value !== null) || null;
  const brandDefaultLang = !matchedLang ? parseExplicitLanguage(brandConfig.defaultLanguage) : null;
  const preferredLang = matchedLang ? matchedLang.value : brandDefaultLang || 'en';
  const languageSource = matchedLang
    ? matchedLang.source
    : brandDefaultLang
      ? 'brand_default'
      : 'fallback_default';

  const failureDetail =
    ndrRaw?.reason_code ||
    (Array.isArray(raw?.timeline) && raw.timeline[0]?.detail) ||
    'DELIVERY_FAILED';

  const conversation = new Conversation({
    awb,
    ndrId: ndrRaw?.ndr_id || null,
    brand: brandName,
    reasonCode: failureDetail,
    city: raw?.address?.city || ndrRaw?.address?.city || null,
    existingPincode: raw?.address?.pincode || ndrRaw?.address?.pincode || null,
    codAmount: typeof raw?.cod_amount === 'number' ? raw.cod_amount : ndrRaw?.cod_amount ?? null,
    paymentMode: raw?.payment_mode || ndrRaw?.payment_mode || null,
    attemptNo: typeof ndrRaw?.attempt_no === 'number' ? ndrRaw.attempt_no : null,
    language: preferredLang,
    status: raw?.opted_out ? 'opted_out' : 'active',
    lastFailureReason: failureDetail,
    isEval,
    tmsApiKeyRef,
  });

  if (raw?.opted_out) {
    conversation.outcome = {
      action: 'opt_out',
      status: 'preexisting_opt_out',
      tmsConfirmed: true,
    };
    await conversation.save();
    await recordTimelineEvent({
      dedupeKey: `conv_created:${conversation._id}`,
      awb,
      source: 'ai_agent',
      actor: 'ai_agent',
      eventType: TIMELINE_EVENTS.CONVERSATION_CREATED,
      status: 'opted_out',
      conversationId: String(conversation._id),
      details: { language: preferredLang, languageSource, reasonCode: failureDetail, preexistingOptOut: true, isEval },
    });
    return { conversation, openingReply: null, knownPii };
  }

  const opening = await ndrAgent.generateOpeningMessage({ conversation, knownPii });
  const now = new Date();
  // Preserve explicit customer or configured brand language instead of letting the LLM override it
  const finalOpeningLang =
    matchedLang || brandDefaultLang ? preferredLang : opening.language || preferredLang;
  conversation.language = finalOpeningLang;
  conversation.lastOutboundAt = now;
  conversation.messages.push({
    role: 'agent',
    text: opening.reply,
    maskedText: redactTextForLlm(opening.reply, knownPii),
    language: finalOpeningLang,
    intent: 'outreach',
    failureReason: failureDetail,
    kind: 'outreach',
    createdAt: now,
  });
  await conversation.save();

  await recordTimelineEvent({
    dedupeKey: `conv_created:${conversation._id}`,
    awb,
    source: 'ai_agent',
    actor: 'ai_agent',
    eventType: TIMELINE_EVENTS.CONVERSATION_CREATED,
    status: conversation.status,
    occurredAt: now,
    conversationId: String(conversation._id),
    details: { language: finalOpeningLang, languageSource, reasonCode: failureDetail, isEval },
  });
  await recordTimelineEvent({
    dedupeKey: `outbound:${conversation._id}:opening`,
    awb,
    source: 'ai_agent',
    actor: 'ai_agent',
    eventType: TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT,
    status: 'sent',
    occurredAt: now,
    conversationId: String(conversation._id),
    details: { kind: 'outreach', language: finalOpeningLang },
  });

  return { conversation, openingReply: opening.reply, knownPii };
}

export async function createConversation(req, res, next) {
  try {
    const parsed = createConversationSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid request body. Required: { awb }.');
    }

    const { conversation, openingReply } = await startConversationWithService({
      awb: parsed.data.awb.trim(),
      shipmentService: defaultShipmentService,
      isEval: false,
    });

    res.status(201).json({
      status: 'ok',
      id: String(conversation._id),
      awb: conversation.awb,
      language: conversation.language,
      conversationStatus: conversation.status,
      reply: openingReply,
    });
  } catch (err) {
    next(err);
  }
}

export async function listConversations(req, res, next) {
  try {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.language) filter.language = String(req.query.language);
    if (req.query.awb) filter.awb = { $regex: String(req.query.awb).trim(), $options: 'i' };
    if (req.query.includeEval !== 'true') filter.isEval = { $ne: true };
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 200);
    const items = await Conversation.find(filter)
      .select('-tmsApiKeyRef')
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean();
    const safeItems = items.map((c) => ({
      ...c,
      messages: (c.messages || []).map((m) => ({
        ...m,
        text: m.maskedText || redactTextForLlm(m.text),
      })),
    }));
    res.status(200).json({ status: 'ok', data: safeItems });
  } catch (err) {
    next(err);
  }
}

export async function getConversation(req, res, next) {
  try {
    const conv = await Conversation.findById(req.params.id).select('-tmsApiKeyRef').lean();
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }
    const maskForRole = req.operator?.role === 'viewer';
    res.status(200).json({
      status: 'ok',
      data: maskForRole
        ? {
            ...conv,
            messages: (conv.messages || []).map((m) => ({
              ...m,
              text: m.maskedText || redactTextForLlm(m.text),
            })),
          }
        : conv,
    });
  } catch (err) {
    next(err);
  }
}

export async function loadKnownCustomerPii(awb) {
  const cleanAwb = String(awb || '').trim();
  if (!cleanAwb) {
    return { name: null, phone: null, email: null };
  }
  const [shipment, latestNdrEvent] = await Promise.all([
    Shipment.findOne({ awb: cleanAwb }).select('rawSnapshot.customer').lean(),
    ShipmentEvent.findOne({ awb: cleanAwb, eventType: TIMELINE_EVENTS.NDR_EVENT_RECEIVED })
      .sort({ occurredAt: -1, createdAt: -1 })
      .select('rawPayload.customer')
      .lean(),
  ]);
  const eventCustomer = latestNdrEvent?.rawPayload?.customer || {};
  const shipCustomer = shipment?.rawSnapshot?.customer || {};
  return {
    name: shipCustomer.name || eventCustomer.name || null,
    phone: shipCustomer.phone || eventCustomer.phone || null,
    email: shipCustomer.email || eventCustomer.email || null,
  };
}

export async function sendConversationMessage(req, res, next) {
  try {
    const parsed = postMessageSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid request body. Required: { text }.');
    }

    const conv = await Conversation.findById(req.params.id);
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    const knownPii = await loadKnownCustomerPii(conv.awb);
    const result = await defaultNdrAgent.processCustomerMessage({
      conversation: conv,
      text: parsed.data.text,
      shipmentService: defaultShipmentService,
      knownPii,
    });

    res.status(200).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

export async function triggerReminder(req, res, next) {
  try {
    const conv = await Conversation.findById(req.params.id);
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    const result = await defaultNdrAgent.handleNoReplyReminder({ conversation: conv });
    res.status(200).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      ...result,
    });
  } catch (err) {
    next(err);
  }
}

export async function getConversationMessages(req, res, next) {
  try {
    const conv = await Conversation.findById(req.params.id)
      .select('awb language status humanTakeover messages reminderCount reminderState outcome')
      .lean();
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }
    const maskForRole = req.operator?.role === 'viewer';
    const messages = maskForRole
      ? (conv.messages || []).map((m) => ({
          ...m,
          text: m.maskedText || redactTextForLlm(m.text),
        }))
      : conv.messages || [];
    res.status(200).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      language: conv.language,
      conversationStatus: conv.status,
      humanTakeover: conv.humanTakeover || { active: false },
      messages,
    });
  } catch (err) {
    next(err);
  }
}

const takeoverSchema = z.object({
  reason: z.string().max(300).optional(),
});

export async function takeoverConversation(req, res, next) {
  try {
    const parsed = takeoverSchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Invalid takeover payload.');
    }

    const conv = await Conversation.findById(req.params.id);
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    if (conv.status === 'opted_out') {
      return res.status(409).json({
        status: 'error',
        code: 'CONVERSATION_OPTED_OUT',
        message: 'Cannot take over an opted-out conversation.',
      });
    }

    const now = new Date();
    const operatorId = req.operator?.id || 'operator';
    const reason = parsed.data.reason || 'Operator manual takeover';

    conv.status = 'human_takeover';
    conv.humanTakeover = {
      active: true,
      operatorId,
      reason,
      takenOverAt: now,
      resumedAt: null,
    };
    conv.messages.push({
      role: 'system',
      text: `Conversation taken over by operator ${operatorId}.`,
      maskedText: `Conversation taken over by operator ${operatorId}.`,
      language: conv.language,
      intent: 'human_takeover',
      kind: 'handoff',
      createdAt: now,
    });
    await conv.save();

    await recordTimelineEvent({
      awb: conv.awb,
      source: 'operator',
      actor: 'operator',
      eventType: TIMELINE_EVENTS.HUMAN_TAKEOVER,
      status: 'active',
      occurredAt: now,
      conversationId: String(conv._id),
      details: { operatorId, reason },
    });

    res.status(200).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      conversationStatus: conv.status,
      humanTakeover: conv.humanTakeover,
    });
  } catch (err) {
    next(err);
  }
}

const operatorReplySchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

export async function postOperatorReply(req, res, next) {
  try {
    const parsed = operatorReplySchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw new TmsValidationError('Operator reply text is required (1-2000 characters).');
    }

    const conv = await Conversation.findById(req.params.id);
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    const shipmentRecord = await Shipment.findOne({ awb: conv.awb }).select('optedOut').lean();
    if (conv.status === 'opted_out' || shipmentRecord?.optedOut) {
      return res.status(409).json({
        status: 'error',
        code: 'CONVERSATION_OPTED_OUT',
        message: 'Cannot send operator reply to an opted-out shipment/conversation.',
      });
    }

    if (conv.status !== 'human_takeover' || !conv.humanTakeover?.active) {
      return res.status(409).json({
        status: 'error',
        code: 'TAKEOVER_REQUIRED',
        message: 'Take over the conversation before sending an operator reply.',
      });
    }

    const now = new Date();
    const operatorId = req.operator?.id || 'operator';
    const text = parsed.data.text;
    const maskedText = redactTextForLlm(text);

    const msg = {
      role: 'operator',
      operatorId,
      text,
      maskedText,
      language: conv.language,
      intent: 'operator_reply',
      kind: 'operator_reply',
      createdAt: now,
    };

    conv.messages.push(msg);
    conv.lastOutboundAt = now;
    await conv.save();

    await recordTimelineEvent({
      awb: conv.awb,
      source: 'operator',
      actor: 'operator',
      eventType: TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT,
      status: 'sent',
      occurredAt: now,
      conversationId: String(conv._id),
      details: {
        kind: 'operator_reply',
        operatorId,
        language: conv.language,
        length: text.length,
      },
    });

    res.status(201).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      message: msg,
    });
  } catch (err) {
    next(err);
  }
}

export async function resumeConversation(req, res, next) {
  try {
    const conv = await Conversation.findById(req.params.id);
    if (!conv) {
      return res.status(404).json({ status: 'error', message: 'Conversation not found' });
    }

    if (conv.status === 'opted_out') {
      return res.status(409).json({
        status: 'error',
        code: 'CONVERSATION_OPTED_OUT',
        message: 'Cannot resume an opted-out conversation.',
      });
    }

    const now = new Date();
    const operatorId = req.operator?.id || 'operator';
    const nextStatus = conv.pendingAction?.awaitingConfirmation ? 'awaiting_confirmation' : 'active';

    conv.status = nextStatus;
    conv.humanTakeover = {
      ...(conv.humanTakeover || {}),
      active: false,
      resumedAt: now,
    };
    conv.messages.push({
      role: 'system',
      text: `Conversation resumed for AI agent by operator ${operatorId}.`,
      maskedText: `Conversation resumed for AI agent by operator ${operatorId}.`,
      language: conv.language,
      intent: 'conversation_resumed',
      kind: 'handoff',
      createdAt: now,
    });
    await conv.save();

    await recordTimelineEvent({
      awb: conv.awb,
      source: 'operator',
      actor: 'operator',
      eventType: TIMELINE_EVENTS.CONVERSATION_RESUMED,
      status: nextStatus,
      occurredAt: now,
      conversationId: String(conv._id),
      details: { operatorId, nextStatus },
    });

    res.status(200).json({
      status: 'ok',
      id: String(conv._id),
      awb: conv.awb,
      conversationStatus: conv.status,
      humanTakeover: conv.humanTakeover,
    });
  } catch (err) {
    next(err);
  }
}
