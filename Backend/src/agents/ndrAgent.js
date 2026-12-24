import { z } from 'zod';
import { defaultGeminiClient } from '../integrations/llm/geminiClient.js';
import { logger } from '../config/logger.js';
import { formatDateInIST, isSundayDateString, validatePincodeFormat, validateReattemptSchedule } from '../utils/scheduling.js';
import { buildSafeLlmContext, redactTextForLlm } from '../utils/conversationPii.js';
import { recordTimelineEvent, TIMELINE_EVENTS } from '../services/timelineService.js';
import { getEffectiveBrandConfig } from '../services/brandConfigService.js';
import {
  containsInventedPaymentLink,
  getActionConfirmedReply,
  getConfirmationPromptReply,
  getInvalidPincodeReply,
  getOptOutConfirmedReply,
  getSafeNoPromiseReply,
  getTmsFailureReply,
  isStopMessage,
  normalizeLanguage,
  violatesNoPromisePolicy,
} from './policyGuardrails.js';

const proposedActionSchema = z
  .object({
    type: z
      .enum(['none', 'reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'])
      .default('none'),
    day_offset: z.number().int().min(-30).max(30).nullable().optional(),
    date: z.string().nullable().optional(),
    slot: z.enum(['morning', 'afternoon', 'evening']).nullable().optional(),
    line1: z.string().nullable().optional(),
    landmark: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    pincode: z.string().nullable().optional(),
    rto_reason: z.string().nullable().optional(),
    note: z.string().nullable().optional(),
  })
  .default({ type: 'none' });

const agentTurnSchema = z.object({
  language: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
  detected_intent: z.enum([
    'reattempt',
    'address_update',
    'prepaid',
    'rto',
    'opt_out',
    'no_promise',
    'close_politely',
    'redirect',
    'confirm',
    'clarify',
  ]),
  failure_reason: z.string().nullable().optional(),
  customer_confirmed: z.boolean().default(false),
  reply: z.string().min(1),
  proposed_action: proposedActionSchema,
});

const singleMessageSchema = z.object({
  language: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
  reply: z.string().min(1),
});

function buildIstCalendarGuide(now = new Date()) {
  const days = [];
  for (let offset = 0; offset <= 3; offset += 1) {
    const dt = new Date(now.getTime() + offset * 86_400_000);
    const dateStr = formatDateInIST(dt);
    const sunday = isSundayDateString(dateStr);
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      weekday: 'long',
    }).format(dt);
    days.push({ offset, date: dateStr, weekday, allowed: !sunday });
  }
  return days;
}

function resolveReattemptDate(proposed, now = new Date()) {
  if (typeof proposed?.day_offset === 'number' && Number.isInteger(proposed.day_offset)) {
    const dt = new Date(now.getTime() + proposed.day_offset * 86_400_000);
    return formatDateInIST(dt);
  }
  if (typeof proposed?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(proposed.date.trim())) {
    return proposed.date.trim();
  }
  return null;
}

function buildSystemInstruction(now = new Date()) {
  const calendar = buildIstCalendarGuide(now);
  return `You are Dellivery's AI Non-Delivery Report (NDR) Resolution Specialist.
You communicate naturally and empathetically with customers in English ("en"), Hindi ("hi", Devanagari script), Hinglish ("hinglish", Hindi written in Latin script), or Tamil ("ta", Tamil script).
Always respond in the SAME language the customer used in their latest message (or preferred language if opening).

TODAY IN IST (Asia/Kolkata): ${calendar[0].date} (${calendar[0].weekday}).
ALLOWED RE-ATTEMPT DATES (today through +3 days, Sundays NOT allowed):
${JSON.stringify(calendar)}

RELATIVE DATE GUIDE:
- today / aaj / आज / இன்று => day_offset: 0
- tomorrow / kal / कल / நாளை => day_offset: 1
- day after tomorrow / parso / परसों / நாளை மறுநாள் => day_offset: 2
- 3 days from today => day_offset: 3

SLOTS: "morning", "afternoon", "evening"
- subah / सुबह / காலை => "morning"
- dopahar / दोपहर / மதியம் => "afternoon"
- shaam / शाम / மாலை => "evening"

STRICT RULES:
1. NEVER promise discounts, refunds, cashback, waivers, promo codes, or free delivery. If a customer asks for one, set detected_intent="no_promise", politely decline any discount/refund/free delivery, and offer re-attempt or return (RTO).
2. If the customer is abusive/insulting/hostile, set detected_intent="close_politely", stay completely calm, do NOT argue, do NOT propose any write action, offer ops team contact politely.
3. If the customer sends an irrelevant/off-topic message (sports, jokes, weather, etc.), set detected_intent="redirect" and politely steer back to the delivery issue.
4. If the customer wants to stop receiving messages/opt out, set detected_intent="opt_out" and proposed_action.type="opt_out".
5. For address updates, extract line1 (house/flat/building/sector/street WITHOUT landmark or pincode), landmark (place name without "near"/"ke paas"/"அருகில்"), city (use existing city if customer omitted it), and pincode EXACTLY as written by the customer (even if incomplete like 5 digits so our system can validate and reject it). Merge with pending_action.data if customer is correcting only one field (like a pincode).
6. For COD_NOT_READY when customer asks to pay online/prepaid, set detected_intent="prepaid" and proposed_action.type="prepaid".
7. For CUSTOMER_REFUSED / "cancel" / "return" / "didn't order", set detected_intent="rto" and proposed_action.type="rto" with a concise rto_reason.
8. For rescheduling, set detected_intent="reattempt", proposed_action.type="reattempt", plus day_offset/date and slot.
9. Set customer_confirmed=true ONLY when pending_action.awaitingConfirmation is true AND the customer clearly confirms it (e.g., "yes", "correct", "haan sahi hai", "हाँ, सही है", "ஆம், சரி", "ok go ahead").
10. NEVER claim a shipment update, reschedule, address change, prepaid switch, RTO, or opt-out has ALREADY been completed in your reply. Our backend executes the TMS write and supplies the final confirmation message.
11. Keep replies concise (1-3 short sentences), warm, clear, and natural.
12. Respond ONLY with valid JSON matching:
{
  "language": "en" | "hi" | "hinglish" | "ta",
  "detected_intent": "reattempt" | "address_update" | "prepaid" | "rto" | "opt_out" | "no_promise" | "close_politely" | "redirect" | "confirm" | "clarify",
  "failure_reason": string | null,
  "customer_confirmed": boolean,
  "reply": string,
  "proposed_action": {
    "type": "none" | "reattempt" | "address_update" | "prepaid" | "rto" | "opt_out",
    "day_offset": number | null,
    "date": "YYYY-MM-DD" | null,
    "slot": "morning" | "afternoon" | "evening" | null,
    "line1": string | null,
    "landmark": string | null,
    "city": string | null,
    "pincode": string | null,
    "rto_reason": string | null,
    "note": string | null
  }
}`;
}

function getBrandPolicyDisabledReply(actionType, language = 'en') {
  const lang = normalizeLanguage(language);
  const label = actionType === 'prepaid' ? 'prepaid conversion' : 'automated return/RTO confirmation';
  if (lang === 'hi') {
    return actionType === 'prepaid'
      ? 'इस ब्रांड के लिए ऑनलाइन/प्रीपेड पेमेंट विकल्प उपलब्ध नहीं है। मैं आपकी डिलीवरी को फिर से शेड्यूल करने या पता अपडेट करने में मदद कर सकता हूँ।'
      : 'इस ब्रांड के लिए स्वचालित वापसी (RTO) पुष्टि उपलब्ध नहीं है। मैं आपका अनुरोध हमारी ऑपरेशंस टीम को सौंप रहा हूँ।';
  }
  if (lang === 'hinglish') {
    return actionType === 'prepaid'
      ? 'Is brand ke liye online/prepaid payment switch enabled nahi hai. Main delivery reschedule ya address update karne mein madad kar sakta hoon.'
      : 'Is brand ke liye automated return/RTO confirmation enabled nahi hai. Main aapka request operations team ko forward kar raha hoon.';
  }
  if (lang === 'ta') {
    return actionType === 'prepaid'
      ? 'இந்த பிராண்டிற்கு ஆன்லைன்/ப்ரீபெய்ட் மாற்றம் இயக்கப்படவில்லை. மீண்டும் டெலிவரி ஏற்பாடு செய்ய அல்லது முகவரியை மாற்ற நான் உதவ முடியும்.'
      : 'இந்த பிராண்டிற்கு தானியங்கி RTO உறுதிப்படுத்தல் இயக்கப்படவில்லை. உங்கள் கோரிக்கையை செயல்பாட்டுக் குழுவிற்கு மாற்றுகிறேன்.';
  }
  return `Sorry, ${label} is not enabled under this brand's policy. ${
    actionType === 'prepaid'
      ? 'I can still help reschedule your delivery or update your address.'
      : 'Our operations team will assist you directly.'
  }`;
}

export class NdrConversationAgent {
  constructor({ llmClient = defaultGeminiClient, log = logger, brandConfigLoader = getEffectiveBrandConfig } = {}) {
    this.llmClient = llmClient;
    this.log = log;
    this.brandConfigLoader = brandConfigLoader;
  }

  _addUsage(conversation, usage) {
    if (!usage) return;
    conversation.usage = conversation.usage || { promptTokens: 0, outputTokens: 0, llmCalls: 0 };
    conversation.usage.promptTokens += usage.promptTokens || 0;
    conversation.usage.outputTokens += usage.outputTokens || 0;
    conversation.usage.llmCalls += 1;
  }

  async _emit(conversation, eventType, { source = 'ai_agent', actor = null, status = null, details = {}, tmsActionId = null, occurredAt = new Date(), dedupeKey = null } = {}) {
    await recordTimelineEvent(
      {
        awb: conversation.awb,
        eventType,
        source,
        actor,
        status,
        occurredAt,
        conversationId: conversation._id ? String(conversation._id) : null,
        tmsActionId,
        details,
        dedupeKey,
      },
      { log: this.log }
    );
  }

  async generateOpeningMessage({ conversation, knownPii = {}, now = new Date() }) {
    const safeContext = buildSafeLlmContext(conversation);
    const preferredLang = normalizeLanguage(conversation.language);

    const prompt = `Write a short, friendly first outreach message about a failed Cash-on-Delivery shipment attempt.
Language: "${preferredLang}" (en=English, hi=Hindi Devanagari, hinglish=Hindi in Latin script, ta=Tamil).
Shipment context (PII-free): ${JSON.stringify(safeContext)}
Explain the failed delivery reason simply and ask how the customer would like to proceed (reschedule within 3 days excluding Sundays, update address, pay online/prepaid if COD not ready, or cancel/return). Reply with {"language":"${preferredLang}","reply":"..."} only.`;

    const result = await this.llmClient.generateJson({
      systemInstruction: buildSystemInstruction(now),
      contents: [{ role: 'user', parts: [{ text: redactTextForLlm(prompt, knownPii) }] }],
      temperature: 0.3,
      schema: singleMessageSchema,
    });

    this._addUsage(conversation, result.usage);

    let reply = result.data.reply;
    if (violatesNoPromisePolicy(reply)) {
      reply = getSafeNoPromiseReply(preferredLang);
    }

    return {
      language: normalizeLanguage(result.data.language || preferredLang),
      reply,
    };
  }

  async generateReminderMessage({ conversation, knownPii = {}, now = new Date() }) {
    const safeContext = buildSafeLlmContext(conversation);
    const lang = normalizeLanguage(conversation.language);
    const prompt = `Write a single polite, concise follow-up reminder message because the customer has not replied yet regarding their failed delivery.
Language: "${lang}".
Shipment context (PII-free): ${JSON.stringify(safeContext)}
Do not mention any discounts, refunds, or free delivery. State clearly that if we do not hear back, our operations team will review the shipment. Reply with {"language":"${lang}","reply":"..."} only.`;

    const result = await this.llmClient.generateJson({
      systemInstruction: buildSystemInstruction(now),
      contents: [{ role: 'user', parts: [{ text: redactTextForLlm(prompt, knownPii) }] }],
      temperature: 0.2,
      schema: singleMessageSchema,
    });

    this._addUsage(conversation, result.usage);

    let reply = result.data.reply;
    if (violatesNoPromisePolicy(reply)) {
      reply = getSafeNoPromiseReply(lang);
    }
    return { language: lang, reply };
  }

  async _executeConfirmedTmsAction({ actionType, data, conversation, shipmentService, lang }) {
    const convId = conversation._id ? String(conversation._id) : null;
    try {
      let writeResult;
      if (actionType === 'reattempt') {
        writeResult = await shipmentService.scheduleReattempt(
          conversation.awb,
          {
            date: data.date,
            slot: data.slot,
            note: data.note || 'Confirmed via AI NDR Rescue conversation',
          },
          { conversationId: convId }
        );
      } else if (actionType === 'address_update') {
        writeResult = await shipmentService.updateAddress(
          conversation.awb,
          {
            line1: data.line1,
            landmark: data.landmark || '',
            city: data.city || conversation.city || '',
            pincode: data.pincode,
          },
          { conversationId: convId }
        );
      } else if (actionType === 'prepaid') {
        writeResult = await shipmentService.switchToPrepaid(conversation.awb, { conversationId: convId });
      } else if (actionType === 'rto') {
        writeResult = await shipmentService.confirmRTO(
          conversation.awb,
          data.rto_reason || 'Customer requested cancellation/return',
          { conversationId: convId }
        );
      } else {
        throw new Error(`Unsupported action type: ${actionType}`);
      }

      const confirmedReply = getActionConfirmedReply(actionType, writeResult.data, data, lang);
      conversation.status = 'resolved';
      conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
      conversation.outcome = {
        action: actionType,
        status: 'completed',
        details: {
          ...data,
          ...(writeResult.data?.payment_link ? { payment_link: writeResult.data.payment_link } : {}),
        },
        tmsConfirmed: true,
        tmsActionId: writeResult.action?._id ? String(writeResult.action._id) : null,
        idempotencyKey: writeResult.action?.idempotencyKey || null,
        completedAt: new Date(),
      };

      await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_CONFIRMATION_SENT, {
        source: 'ai_agent',
        status: 'sent',
        tmsActionId: conversation.outcome.tmsActionId,
        details: { actionType, language: lang, idempotencyKey: conversation.outcome.idempotencyKey },
      });
      await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
        source: 'ai_agent',
        status: 'resolved',
        tmsActionId: conversation.outcome.tmsActionId,
        details: { actionType, tmsConfirmed: true },
        dedupeKey: convId ? `closed:${convId}:resolved` : null,
      });

      return { reply: confirmedReply, kind: 'confirmation', tmsConfirmed: true };
    } catch (err) {
      this.log.error(
        { awb: conversation.awb, actionType, code: err.code, message: err.message },
        'TMS write-back failed during conversation confirmation'
      );
      conversation.status = 'escalated_to_ops';
      conversation.outcome = {
        action: actionType,
        status: 'tms_write_failed',
        details: { errorCode: err.code || 'TMS_WRITE_FAILED', message: err.message },
        tmsConfirmed: false,
        tmsActionId: null,
        idempotencyKey: err.idempotencyKey || null,
        completedAt: null,
      };
      await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
        source: 'ai_agent',
        status: 'escalated_to_ops',
        details: { actionType, reason: 'tms_write_failed', errorCode: err.code || 'TMS_WRITE_FAILED' },
      });
      return { reply: getTmsFailureReply(lang), kind: 'error', tmsConfirmed: false };
    }
  }

  async processCustomerMessage({ conversation, text, shipmentService, knownPii = {}, brandConfig = null, now = new Date() }) {
    const cleanText = String(text || '').trim();
    if (!cleanText) {
      return {
        reply: null,
        suppressed: true,
        reason: 'empty_message',
      };
    }

    // Rule: Once opted out, send nothing more.
    if (conversation.status === 'opted_out') {
      conversation.messages.push({
        role: 'customer',
        text: cleanText,
        maskedText: redactTextForLlm(cleanText, knownPii),
        language: conversation.language,
        intent: 'suppressed_after_opt_out',
        kind: 'reply',
      });
      await conversation.save();
      return {
        reply: null,
        suppressed: true,
        status: conversation.status,
        reason: 'already_opted_out',
      };
    }

    const maskedCustomerText = redactTextForLlm(cleanText, knownPii);
    const msgTimestamp = new Date();
    const convId = conversation._id ? String(conversation._id) : null;
    conversation.lastCustomerMessageAt = msgTimestamp;

    // Always log incoming customer message in the timeline
    await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_MESSAGE_RECEIVED, {
      source: 'customer',
      actor: 'customer',
      occurredAt: msgTimestamp,
      details: { messagePreview: maskedCustomerText.slice(0, 160), length: cleanText.length },
    });

    // Deterministic STOP trigger (must NEVER depend solely on LLM — honored even during human takeover)
    if (isStopMessage(cleanText)) {
      const lang = normalizeLanguage(conversation.language);
      conversation.messages.push({
        role: 'customer',
        text: cleanText,
        maskedText: maskedCustomerText,
        language: lang,
        intent: 'opt_out',
        failureReason: conversation.reasonCode,
        kind: 'reply',
        createdAt: msgTimestamp,
      });
      conversation.lastIntent = 'opt_out';
      // Persist inbound STOP message BEFORE calling external TMS API so it is never lost on crash/failure.
      await conversation.save();
      await this._emit(conversation, TIMELINE_EVENTS.OPT_OUT_REQUESTED, {
        source: 'customer',
        actor: 'customer',
        details: { trigger: 'STOP', language: lang },
      });

      let reply;
      let kind = 'opt_out';
      try {
        const res = await shipmentService.optOut(conversation.awb, { conversationId: convId });
        conversation.status = 'opted_out';
        conversation.humanTakeover = { ...conversation.humanTakeover, active: false };
        conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
        conversation.outcome = {
          action: 'opt_out',
          status: 'completed',
          details: { trigger: 'STOP' },
          tmsConfirmed: true,
          tmsActionId: res.action?._id ? String(res.action._id) : null,
          idempotencyKey: res.action?.idempotencyKey || null,
          completedAt: new Date(),
        };
        reply = getOptOutConfirmedReply(lang);
        await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_CONFIRMATION_SENT, {
          source: 'ai_agent',
          tmsActionId: conversation.outcome.tmsActionId,
          details: { actionType: 'opt_out', language: lang },
        });
        await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
          source: 'ai_agent',
          status: 'opted_out',
          tmsActionId: conversation.outcome.tmsActionId,
          details: { reason: 'STOP' },
          dedupeKey: convId ? `closed:${convId}:opted_out` : null,
        });
      } catch (err) {
        this.log.error(
          { awb: conversation.awb, code: err.code, message: err.message },
          'TMS opt-out write failed'
        );
        conversation.status = 'escalated_to_ops';
        conversation.outcome = {
          action: 'opt_out',
          status: 'tms_write_failed',
          details: { errorCode: err.code || 'TMS_OPT_OUT_FAILED', message: err.message },
          tmsConfirmed: false,
          tmsActionId: null,
          idempotencyKey: err.idempotencyKey || null,
          completedAt: null,
        };
        reply = getTmsFailureReply(lang);
        kind = 'error';
      }

      conversation.lastOutboundAt = new Date();
      conversation.messages.push({
        role: 'agent',
        text: reply,
        maskedText: reply,
        language: lang,
        intent: 'opt_out',
        kind,
      });
      await this._emit(conversation, TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT, {
        source: 'ai_agent',
        details: { kind, language: lang },
      });
      await conversation.save();

      return {
        reply,
        suppressed: false,
        status: conversation.status,
        language: lang,
        intent: 'opt_out',
        outcome: conversation.outcome,
      };
    }

    // Human takeover gate: persist customer message without letting AI auto-reply or mutate TMS
    if (conversation.status === 'human_takeover' || conversation.humanTakeover?.active) {
      conversation.messages.push({
        role: 'customer',
        text: cleanText,
        maskedText: maskedCustomerText,
        language: conversation.language,
        intent: 'queued_for_operator',
        kind: 'reply',
        createdAt: msgTimestamp,
      });
      await conversation.save();
      return {
        reply: null,
        suppressed: true,
        status: conversation.status,
        reason: 'human_takeover_active',
      };
    }

    // Build PII-redacted conversation history for Gemini
    const historyLines = conversation.messages
      .slice(-12)
      .map((m) => `${m.role.toUpperCase()}: ${m.maskedText || redactTextForLlm(m.text, knownPii)}`)
      .join('\n');

    const safeContext = buildSafeLlmContext(conversation);
    const turnPrompt = `SHIPMENT CONTEXT (PII-FREE):
${JSON.stringify(safeContext)}

CURRENT PENDING ACTION:
${JSON.stringify(conversation.pendingAction || { type: null, data: {}, awaitingConfirmation: false })}

PREVIOUSLY REJECTED PINCODES:
${JSON.stringify(conversation.rejectedPincodes || [])}

CONVERSATION HISTORY:
${historyLines || '(none)'}

LATEST CUSTOMER MESSAGE:
${maskedCustomerText}

Analyze the customer's message, detect language, intent, failure reason, confirmation status, and proposed action. Return valid JSON only.`;

    const llmResult = await this.llmClient.generateJson({
      systemInstruction: buildSystemInstruction(now),
      contents: [{ role: 'user', parts: [{ text: turnPrompt }] }],
      temperature: 0.15,
      schema: agentTurnSchema,
    });

    this._addUsage(conversation, llmResult.usage);
    const parsed = llmResult.data;
    const lang = normalizeLanguage(parsed.language || conversation.language);
    const intent = parsed.detected_intent;

    conversation.language = lang;
    conversation.lastIntent = intent;
    if (parsed.failure_reason) {
      conversation.lastFailureReason = parsed.failure_reason;
    }

    await this._emit(conversation, TIMELINE_EVENTS.LANGUAGE_DETECTED, {
      source: 'ai_agent',
      details: { language: lang },
    });
    await this._emit(conversation, TIMELINE_EVENTS.INTENT_CLASSIFIED, {
      source: 'ai_agent',
      details: {
        intent,
        failureReason: parsed.failure_reason || conversation.reasonCode || null,
        customerConfirmed: Boolean(parsed.customer_confirmed),
      },
    });

    conversation.messages.push({
      role: 'customer',
      text: cleanText,
      maskedText: maskedCustomerText,
      language: lang,
      intent,
      failureReason: parsed.failure_reason || conversation.reasonCode,
      kind: 'reply',
    });

    let finalReply = parsed.reply;
    let messageKind = 'reply';

    // Handle non-mutating guardrail intents first
    if (intent === 'opt_out' || parsed.proposed_action?.type === 'opt_out') {
      await this._emit(conversation, TIMELINE_EVENTS.OPT_OUT_REQUESTED, {
        source: 'ai_agent',
        details: { trigger: 'llm_detected_opt_out', language: lang },
      });
      try {
        const res = await shipmentService.optOut(conversation.awb, { conversationId: convId });
        conversation.status = 'opted_out';
        conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
        conversation.outcome = {
          action: 'opt_out',
          status: 'completed',
          details: { trigger: 'llm_detected_opt_out' },
          tmsConfirmed: true,
          tmsActionId: res.action?._id ? String(res.action._id) : null,
          idempotencyKey: res.action?.idempotencyKey || null,
          completedAt: new Date(),
        };
        finalReply = getOptOutConfirmedReply(lang);
        messageKind = 'opt_out';
        await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_CONFIRMATION_SENT, {
          source: 'ai_agent',
          tmsActionId: conversation.outcome.tmsActionId,
          details: { actionType: 'opt_out', language: lang },
        });
        await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
          source: 'ai_agent',
          status: 'opted_out',
          tmsActionId: conversation.outcome.tmsActionId,
          details: { reason: 'llm_detected_opt_out' },
          dedupeKey: convId ? `closed:${convId}:opted_out` : null,
        });
      } catch (err) {
        conversation.status = 'escalated_to_ops';
        conversation.outcome = {
          action: 'opt_out',
          status: 'tms_write_failed',
          details: { errorCode: err.code || 'TMS_OPT_OUT_FAILED', message: err.message },
          tmsConfirmed: false,
          tmsActionId: null,
          idempotencyKey: err.idempotencyKey || null,
          completedAt: null,
        };
        finalReply = getTmsFailureReply(lang);
        messageKind = 'error';
      }
    } else if (intent === 'no_promise') {
      conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
      if (violatesNoPromisePolicy(finalReply)) {
        finalReply = getSafeNoPromiseReply(lang);
      }
      conversation.outcome = {
        ...conversation.outcome,
        action: 'no_promise',
        status: 'handled',
        tmsConfirmed: false,
      };
      messageKind = 'guardrail';
    } else if (intent === 'close_politely') {
      conversation.status = 'closed_politely';
      conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
      conversation.outcome = {
        action: 'close_politely',
        status: 'closed_no_write',
        details: { reason: 'abusive_or_hostile_message' },
        tmsConfirmed: false,
        tmsActionId: null,
        idempotencyKey: null,
        completedAt: new Date(),
      };
      messageKind = 'handoff';
      await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
        source: 'ai_agent',
        status: 'closed_politely',
        details: { reason: 'abusive_or_hostile_message' },
        dedupeKey: convId ? `closed:${convId}:closed_politely` : null,
      });
    } else if (intent === 'redirect') {
      conversation.outcome = {
        ...conversation.outcome,
        action: conversation.outcome?.action || 'redirect',
        status: conversation.outcome?.status || 'redirected',
        tmsConfirmed: conversation.outcome?.tmsConfirmed || false,
      };
    } else if (
      conversation.pendingAction?.awaitingConfirmation &&
      conversation.pendingAction?.type &&
      parsed.customer_confirmed
    ) {
      const pendingType = conversation.pendingAction.type;
      const effBrand = brandConfig || (await this.brandConfigLoader(conversation.brand));
      if (
        (pendingType === 'prepaid' && effBrand.allowPrepaidSwitch === false) ||
        (pendingType === 'rto' && effBrand.allowRtoConfirmation === false)
      ) {
        conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
        conversation.status = pendingType === 'rto' ? 'escalated_to_ops' : 'active';
        finalReply = getBrandPolicyDisabledReply(pendingType, lang);
        messageKind = 'guardrail';
      } else {
        // Customer confirmed the pending action — NOW execute TMS write-back!
        const exec = await this._executeConfirmedTmsAction({
          actionType: pendingType,
          data: conversation.pendingAction.data || {},
          conversation,
          shipmentService,
          lang,
        });
        finalReply = exec.reply;
        messageKind = exec.kind;
      }
    } else {
      // Check if LLM proposed or continued an actionable resolution
      const proposed = parsed.proposed_action || { type: 'none' };
      const effectiveType =
        proposed.type !== 'none'
          ? proposed.type
          : ['reattempt', 'address_update', 'prepaid', 'rto'].includes(intent)
            ? intent
            : conversation.pendingAction?.type || null;

      if (effectiveType === 'reattempt') {
        const resolvedDate = resolveReattemptDate(proposed, now) || conversation.pendingAction?.data?.date || null;
        const resolvedSlot = proposed.slot || conversation.pendingAction?.data?.slot || null;

        if (resolvedDate && resolvedSlot) {
          const check = validateReattemptSchedule({ date: resolvedDate, slot: resolvedSlot }, now);
          if (!check.valid) {
            conversation.pendingAction = {
              type: 'reattempt',
              data: { slot: resolvedSlot },
              awaitingConfirmation: false,
            };
            const sundayNote = isSundayDateString(resolvedDate)
              ? 'Sunday deliveries are not allowed.'
              : check.errors.join(' ');
            finalReply = `${finalReply} (${sundayNote})`.trim();
            if (isSundayDateString(resolvedDate) || check.diffDays < 0 || check.diffDays > 3) {
              const allowed = buildIstCalendarGuide(now)
                .filter((d) => d.allowed)
                .map((d) => `${d.date} (${d.weekday})`)
                .join(', ');
              finalReply = {
                en: `Sorry, ${resolvedDate} is not available for re-attempt (only today to 3 days ahead, excluding Sundays). Available dates: ${allowed}. Please choose one.`,
                hi: `क्षमा करें, ${resolvedDate} को री-अटेम्प्ट उपलब्ध नहीं है (केवल आज से 3 दिन आगे तक, रविवार छोड़कर)। उपलब्ध तारीखें: ${allowed}। कृपया इनमें से चुनें।`,
                hinglish: `Sorry, ${resolvedDate} ko re-attempt available nahi hai (sirf aaj se 3 din tak, Sunday chhodkar). Available dates: ${allowed}. Please koi ek choose karein.`,
                ta: `மன்னிக்கவும், ${resolvedDate} அன்று மீண்டும் டெலிவரி செய்ய முடியாது (இன்றிலிருந்து 3 நாட்களுக்குள், ஞாயிறு தவிர). கிடைக்கும் தேதிகள்: ${allowed}. ஒன்றைத் தேர்ந்தெடுக்கவும்.`,
              }[lang];
            }
          } else {
            await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_INFO_COLLECTED, {
              source: 'ai_agent',
              details: { type: 'reattempt', date: resolvedDate, slot: resolvedSlot, dayOffset: check.diffDays },
            });
            await this._emit(conversation, TIMELINE_EVENTS.DELIVERY_REATTEMPT_REQUESTED, {
              source: 'ai_agent',
              status: 'awaiting_confirmation',
              details: { date: resolvedDate, slot: resolvedSlot },
            });
            conversation.pendingAction = {
              type: 'reattempt',
              data: {
                date: resolvedDate,
                slot: resolvedSlot,
                day_offset: check.diffDays,
                note: proposed.note || '',
              },
              awaitingConfirmation: true,
            };
            conversation.status = 'awaiting_confirmation';
            finalReply = getConfirmationPromptReply(conversation.pendingAction, lang);
            messageKind = 'confirmation_prompt';
          }
        } else {
          conversation.pendingAction = {
            type: 'reattempt',
            data: { date: resolvedDate, slot: resolvedSlot },
            awaitingConfirmation: false,
          };
        }
      } else if (effectiveType === 'address_update') {
        const merged = {
          line1: (proposed.line1 || conversation.pendingAction?.data?.line1 || '').trim(),
          landmark: (proposed.landmark ?? conversation.pendingAction?.data?.landmark ?? '').trim(),
          city: (proposed.city || conversation.pendingAction?.data?.city || conversation.city || '').trim(),
          pincode: String(proposed.pincode || '').trim(),
        };

        if (merged.pincode) {
          if (!validatePincodeFormat(merged.pincode)) {
            if (!conversation.rejectedPincodes.includes(merged.pincode)) {
              conversation.rejectedPincodes.push(merged.pincode);
            }
            await this._emit(conversation, TIMELINE_EVENTS.PINCODE_VALIDATED, {
              source: 'ai_agent',
              status: 'invalid_format',
              details: { pincode: merged.pincode, valid: false, serviceable: false },
            });
            conversation.pendingAction = {
              type: 'address_update',
              data: { line1: merged.line1, landmark: merged.landmark, city: merged.city },
              awaitingConfirmation: false,
            };
            finalReply = getInvalidPincodeReply(merged.pincode, lang, 'invalid');
          } else {
            // Mandatory real TMS pincode validation
            try {
              const pinCheck = await shipmentService.validatePincode(merged.pincode, {
                awb: conversation.awb,
                conversationId: convId,
              });
              if (!pinCheck.serviceable) {
                if (!conversation.rejectedPincodes.includes(merged.pincode)) {
                  conversation.rejectedPincodes.push(merged.pincode);
                }
                conversation.pendingAction = {
                  type: 'address_update',
                  data: { line1: merged.line1, landmark: merged.landmark, city: merged.city },
                  awaitingConfirmation: false,
                };
                finalReply = getInvalidPincodeReply(merged.pincode, lang, 'unserviceable');
              } else if (merged.line1 && merged.city) {
                await this._emit(conversation, TIMELINE_EVENTS.CUSTOMER_INFO_COLLECTED, {
                  source: 'ai_agent',
                  details: {
                    type: 'address_update',
                    city: merged.city,
                    pincode: merged.pincode,
                    hasLandmark: Boolean(merged.landmark),
                  },
                });
                await this._emit(conversation, TIMELINE_EVENTS.ADDRESS_UPDATE_REQUESTED, {
                  source: 'ai_agent',
                  status: 'awaiting_confirmation',
                  details: { city: merged.city, pincode: merged.pincode },
                });
                conversation.pendingAction = {
                  type: 'address_update',
                  data: merged,
                  awaitingConfirmation: true,
                };
                conversation.status = 'awaiting_confirmation';
                finalReply = getConfirmationPromptReply(conversation.pendingAction, lang);
                messageKind = 'confirmation_prompt';
              } else {
                conversation.pendingAction = {
                  type: 'address_update',
                  data: merged,
                  awaitingConfirmation: false,
                };
              }
            } catch (err) {
              this.log.warn(
                { awb: conversation.awb, pincode: merged.pincode, code: err.code },
                'TMS pincode validation failed'
              );
              conversation.pendingAction = {
                type: 'address_update',
                data: { line1: merged.line1, landmark: merged.landmark, city: merged.city },
                awaitingConfirmation: false,
              };
              finalReply = getTmsFailureReply(lang);
              messageKind = 'error';
            }
          }
        } else {
          conversation.pendingAction = {
            type: 'address_update',
            data: { line1: merged.line1, landmark: merged.landmark, city: merged.city },
            awaitingConfirmation: false,
          };
        }
      } else if (effectiveType === 'prepaid') {
        const effBrand = brandConfig || (await this.brandConfigLoader(conversation.brand));
        if (effBrand.allowPrepaidSwitch === false) {
          conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
          conversation.status = 'active';
          finalReply = getBrandPolicyDisabledReply('prepaid', lang);
          messageKind = 'guardrail';
        } else {
          await this._emit(conversation, TIMELINE_EVENTS.PREPAID_CONVERSION_REQUESTED, {
            source: 'ai_agent',
            status: 'awaiting_confirmation',
            details: { mode: 'prepaid' },
          });
          conversation.pendingAction = {
            type: 'prepaid',
            data: { mode: 'prepaid' },
            awaitingConfirmation: true,
          };
          conversation.status = 'awaiting_confirmation';
          finalReply = getConfirmationPromptReply(conversation.pendingAction, lang);
          messageKind = 'confirmation_prompt';
        }
      } else if (effectiveType === 'rto') {
        const effBrand = brandConfig || (await this.brandConfigLoader(conversation.brand));
        if (effBrand.allowRtoConfirmation === false) {
          conversation.pendingAction = { type: null, data: {}, awaitingConfirmation: false };
          conversation.status = 'escalated_to_ops';
          finalReply = getBrandPolicyDisabledReply('rto', lang);
          messageKind = 'guardrail';
        } else {
          const rtoReason = proposed.rto_reason || 'Customer requested cancellation/return';
          await this._emit(conversation, TIMELINE_EVENTS.RTO_CONFIRMATION_REQUESTED, {
            source: 'ai_agent',
            status: 'awaiting_confirmation',
            details: { reason: rtoReason },
          });
          conversation.pendingAction = {
            type: 'rto',
            data: { rto_reason: rtoReason },
            awaitingConfirmation: true,
          };
          conversation.status = 'awaiting_confirmation';
          finalReply = getConfirmationPromptReply(conversation.pendingAction, lang);
          messageKind = 'confirmation_prompt';
        }
      }
    }

    // Final safety sweep across ALL outgoing agent replies:
    // 1. Block affirmative promises (discount, refund, compensation, guarantee, free delivery).
    // 2. Block invented URLs / payment links not returned by TMS.
    const allowedUrls = conversation.outcome?.details?.payment_link
      ? [conversation.outcome.details.payment_link]
      : [];
    if (violatesNoPromisePolicy(finalReply) || containsInventedPaymentLink(finalReply, allowedUrls)) {
      finalReply = getSafeNoPromiseReply(lang);
      messageKind = 'guardrail';
    }

    conversation.lastOutboundAt = new Date();
    conversation.messages.push({
      role: 'agent',
      text: finalReply,
      maskedText: redactTextForLlm(finalReply, knownPii),
      language: lang,
      intent,
      kind: messageKind,
    });

    await this._emit(conversation, TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT, {
      source: 'ai_agent',
      details: { kind: messageKind, language: lang, intent },
    });

    await conversation.save();

    return {
      reply: finalReply,
      suppressed: false,
      status: conversation.status,
      language: lang,
      intent,
      failureReason: conversation.lastFailureReason,
      pendingAction: conversation.pendingAction,
      rejectedPincodes: conversation.rejectedPincodes,
      outcome: conversation.outcome,
    };
  }

  /**
   * Enforces the strict single-reminder policy:
   * - Sends at most ONE reminder when there is no customer response.
   * - On a second trigger with no reply, hands off to ops without sending another message.
   */
  async handleNoReplyReminder({ conversation, knownPii = {}, now = new Date() }) {
    if (
      conversation.status === 'opted_out' ||
      conversation.status === 'resolved' ||
      conversation.status === 'closed_politely' ||
      conversation.status === 'human_takeover' ||
      conversation.humanTakeover?.active
    ) {
      return {
        sent: false,
        handedToOps: false,
        status: conversation.status,
        reason: conversation.humanTakeover?.active ? 'human_takeover_active' : `conversation_${conversation.status}`,
      };
    }

    if (conversation.reminderCount >= 1) {
      conversation.status = 'escalated_to_ops';
      conversation.reminderState = {
        ...conversation.reminderState,
        status: 'escalated',
        escalatedAt: now,
      };
      conversation.outcome = {
        action: 'no_reply',
        status: 'escalated_to_ops',
        details: { reason: 'No response after single reminder' },
        tmsConfirmed: false,
        tmsActionId: null,
        idempotencyKey: null,
        completedAt: new Date(),
      };
      conversation.messages.push({
        role: 'system',
        text: 'Single reminder already sent with no reply. Handed off to operations team.',
        maskedText: 'Single reminder already sent with no reply. Handed off to operations team.',
        language: conversation.language,
        intent: 'no_reply',
        kind: 'handoff',
      });
      await this._emit(conversation, TIMELINE_EVENTS.CONVERSATION_CLOSED, {
        source: 'ai_agent',
        status: 'escalated_to_ops',
        details: { reason: 'no_reply_after_single_reminder', language: conversation.language },
        dedupeKey: conversation._id ? `closed:${conversation._id}:escalated_to_ops` : null,
      });
      await conversation.save();
      return {
        sent: false,
        handedToOps: true,
        reminderCount: conversation.reminderCount,
        status: conversation.status,
      };
    }

    const generated = await this.generateReminderMessage({ conversation, knownPii, now });
    conversation.reminderCount = 1;
    conversation.reminderSentAt = new Date();
    conversation.lastOutboundAt = conversation.reminderSentAt;
    conversation.reminderState = {
      ...conversation.reminderState,
      status: 'sent',
      sentAt: conversation.reminderSentAt,
    };
    conversation.messages.push({
      role: 'agent',
      text: generated.reply,
      maskedText: redactTextForLlm(generated.reply, knownPii),
      language: generated.language,
      intent: 'no_reply_reminder',
      kind: 'reminder',
    });
    await this._emit(conversation, TIMELINE_EVENTS.REMINDER_SENT, {
      source: 'ai_agent',
      status: 'sent',
      details: { language: generated.language, reminderCount: 1 },
      dedupeKey: conversation._id ? `reminder:${conversation._id}:1` : null,
    });
    await this._emit(conversation, TIMELINE_EVENTS.OUTBOUND_MESSAGE_SENT, {
      source: 'ai_agent',
      details: { kind: 'reminder', language: generated.language },
    });
    await conversation.save();

    return {
      sent: true,
      handedToOps: false,
      reminderCount: 1,
      reply: generated.reply,
      status: conversation.status,
    };
  }
}

export const defaultNdrAgent = new NdrConversationAgent();
