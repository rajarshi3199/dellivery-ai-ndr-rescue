import {
  getActionConfirmedReply,
  getConfirmationPromptReply,
  getInvalidPincodeReply,
  getOptOutConfirmedReply,
  getSafeNoPromiseReply,
  isStopMessage,
  normalizeLanguage,
} from '../agents/policyGuardrails.js';
import { formatDateInIST, isSundayDateString, validateReattemptSchedule } from '../utils/scheduling.js';
import { redactTextForLlm } from '../utils/conversationPii.js';
import {
  appendDemoEvent,
  findDemoBrand,
  nextNonSundayDate,
  recordDemoTmsAction,
  validateDemoPincode,
} from './demoStore.js';

/**
 * Deterministic multilingual mock AI agent for Interactive Hackathon Demo Mode.
 * - Reuses real policyGuardrails.js, scheduling.js, and conversationPii.js.
 * - Makes ZERO external Gemini/LLM calls (no secret usage, no quota consumption).
 * - Supports English (en), Hindi Devanagari (hi), Hinglish (hinglish), and Tamil (ta).
 */

export function buildDemoOpeningMessage(shipment) {
  const lang = normalizeLanguage(shipment.preferredLanguage);
  const amount = shipment.codAmount ? `₹${shipment.codAmount}` : 'COD';
  const templates = {
    en: `Hello! We could not deliver your ${shipment.brand} shipment ${shipment.awb} (${amount}). Reply to reschedule (today to +3 days, excluding Sundays), update your address, switch to prepaid, or return the order. Reply STOP to opt out.`,
    hi: `नमस्ते! आपका ${shipment.brand} शिपमेंट ${shipment.awb} (${amount}) डिलीवर नहीं हो पाया। अगले 3 दिनों (रविवार छोड़कर) में दोबारा शेड्यूल करने, पता बदलने, प्रीपेड पर स्विच करने या ऑर्डर वापस करने के लिए उत्तर दें। बंद करने के लिए STOP लिखें।`,
    hinglish: `Namaste! Aapka ${shipment.brand} parcel ${shipment.awb} (${amount}) deliver nahi ho paaya. Agle 3 dinon mein (Sunday chhodkar) reschedule, address update, prepaid switch ya RTO ke liye reply karein. Band karne ke liye STOP likhein.`,
    ta: `வணக்கம்! உங்களது ${shipment.brand} பார்சல் ${shipment.awb} (${amount}) டெலிவரி செய்ய முடியவில்லை. அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) மீண்டும் திட்டமிட, முகவரியை மாற்ற, ஆன்லைன் கட்டணத்திற்கு மாற அல்லது திருப்பி அனுப்ப பதிலளிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
  };
  return templates[lang];
}

export function buildDemoReminderMessage(shipment) {
  const lang = normalizeLanguage(shipment.preferredLanguage);
  const templates = {
    en: `Reminder: Please let us know how you'd like to proceed with your ${shipment.brand} shipment ${shipment.awb} (reschedule, address update, prepaid, or return). Reply STOP to opt out.`,
    hi: `अनुस्मारक: कृपया बताएं कि आप अपने ${shipment.brand} शिपमेंट ${shipment.awb} के साथ कैसे आगे बढ़ना चाहते हैं (पुनः शेड्यूल, पता अपडेट, प्रीपेड, या वापसी)। बंद करने के लिए STOP लिखें।`,
    hinglish: `Reminder: Please batayein aap apne ${shipment.brand} shipment ${shipment.awb} ke saath kaise proceed karna chahte hain (reschedule, address update, prepaid, ya return). Band karne ke liye STOP likhein.`,
    ta: `நினைவூட்டல்: உங்களது ${shipment.brand} பார்சல் ${shipment.awb}-க்கு அடுத்த நடவடிக்கை (மீண்டும் திட்டமிடல், முகவரி மாற்றம், ஆன்லைன் கட்டணம் அல்லது திரும்ப அனுப்பல்) குறித்து தெரிவிக்கவும். நிறுத்த STOP என அனுப்பவும்.`,
  };
  return templates[lang];
}

const CONFIRM_REGEX = /^\s*(yes|confirm|confirmed|ok|okay|sure|proceed|haan|ha|ji|theek hai|kar do|kardo|हाँ|हा|जी|पुष्टि|ठीक है|कर दो|ஆம்|சரி|உறுதி)\b/i;
const DECLINE_REGEX = /^\s*(no|cancel|nahi|nahin|nope|नहीं|मत करो|இல்லை|வேண்டாம்)\b/i;
const PROMISE_ASK_REGEX = /\b(discount|refund|cashback|free delivery|waiver|compensation|coupon|chhoot|muawza)\b|छूट|रिफंड|मुआवजा|முவச|தள்ளுபடி|பணம் திரும்ப|இலவச/i;
const PREPAID_REGEX = /\b(prepaid|online|upi|pay online|card|link)\b|प्रीपेड|ऑनलाइन|ஆன்லைன்/i;
const RTO_REGEX = /\b(rto|return|never ordered|didn't order|cancel order|wapas|vaapas)\b|वापस|रद्द|ऑर्डर नहीं|திருப்பி|ரத்து|ஆர்டர் செய்யவில்லை/i;
const ADDRESS_REGEX = /\b(address|pincode|pin code|house|flat|landmark|wrong address|pata)\b|पता|पिनकोड|मकान|முகவரி|பின்கோடு/i;
const REATTEMPT_REGEX = /\b(reschedule|reattempt|deliver|tomorrow|today|kal|aaj|morning|afternoon|evening|slot|subah|shaam|dopahar)\b|कल|आज|सुबह|दोपहर|शाम|डिलीवर|நாளை|இன்று|காலை|மதியம்|மாலை|டெலிவரி/i;

function extractSlot(text) {
  if (/morning|subah|सुबह|காலை/i.test(text)) return 'morning';
  if (/evening|shaam|sham|शाम|மாலை/i.test(text)) return 'evening';
  return 'afternoon';
}

function extractDate(text) {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];
  if (/\b(today|aaj)\b|आज|இன்று/i.test(text)) {
    return formatDateInIST(new Date());
  }
  return nextNonSundayDate(1);
}

function extractPincode(text) {
  const m = text.match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

function getFallbackReply(lang) {
  const map = {
    en: 'I can help reschedule your delivery (today to +3 days, excluding Sundays), update your address (with pincode check), switch COD to Prepaid, or confirm Return to Origin (RTO). How would you like to proceed?',
    hi: 'मैं आपकी डिलीवरी को फिर से शेड्यूल करने (अगले 3 दिन, रविवार छोड़कर), पता अपडेट करने (पिनकोड जांच सहित), प्रीपेड में बदलने, या ऑर्डर वापस (RTO) करने में मदद कर सकता हूँ। कृपया बताएं आप क्या चाहते हैं?',
    hinglish: 'Main aapki delivery reschedule karne (agle 3 din, Sunday chhodkar), address update karne (pincode check ke saath), Prepaid switch karne, ya RTO confirm karne mein madad kar sakta hoon. Aap kaise proceed karna chahenge?',
    ta: 'உங்கள் டெலிவரியை மீண்டும் திட்டமிட (3 நாட்களுக்குள், ஞாயிறு தவிர), முகவரியை மாற்ற, ஆன்லைன் கட்டணத்திற்கு மாற அல்லது திருப்பி அனுப்ப (RTO) உதவ முடியும். எவ்வாறு தொடர விரும்புகிறீர்கள்?',
  };
  return map[normalizeLanguage(lang)];
}

/**
 * Applies a confirmed mock TMS action inside the isolated demo sandbox.
 */
export function executeDemoShipmentAction({
  state,
  shipment,
  actionType,
  payload = {},
  actor = 'ai_agent',
  conversationId = null,
}) {
  const now = new Date().toISOString();

  if (actionType === 'opt_out') {
    shipment.optedOut = true;
    shipment.updatedAt = now;
    const { action } = recordDemoTmsAction(state, {
      awb: shipment.awb,
      actionType: 'opt_out',
      payload: {},
      response: { opted_out: true },
    });
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'opt_out_requested',
      actor,
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { source: actor, provider: 'mock-tms-sandbox' },
    });
    return { ok: true, action, response: action.response };
  }

  if (actionType === 'reattempt') {
    const check = validateReattemptSchedule({ date: payload.date, slot: payload.slot });
    if (!check.valid) {
      return { ok: false, code: 'INVALID_SCHEDULE', message: check.errors.join(' ') };
    }
    const { action } = recordDemoTmsAction(state, {
      awb: shipment.awb,
      actionType: 'reattempt',
      payload: { date: payload.date, slot: payload.slot, note: payload.note || 'Demo reattempt' },
      response: { scheduled_date: payload.date, slot: payload.slot },
    });
    shipment.status = 'REATTEMPT_SCHEDULED';
    shipment.ndrStatus = 'open';
    shipment.updatedAt = now;
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'delivery_reattempt_requested',
      actor,
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { date: payload.date, slot: payload.slot, provider: 'mock-tms-sandbox' },
    });
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'tms_writeback_succeeded',
      actor: 'tms',
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { actionType: 'reattempt', date: payload.date, slot: payload.slot },
    });
    return { ok: true, action, response: action.response };
  }

  if (actionType === 'address_update') {
    const pinCheck = validateDemoPincode(payload.pincode);
    if (!pinCheck.validFormat || !pinCheck.serviceable) {
      appendDemoEvent(state, {
        awb: shipment.awb,
        eventType: 'pincode_validated',
        actor: 'tms',
        status: 'failed',
        conversationId,
        details: { pincode: payload.pincode, serviceable: false, provider: 'mock-tms-sandbox' },
      });
      return {
        ok: false,
        code: pinCheck.validFormat ? 'PINCODE_UNSERVICEABLE' : 'INVALID_PINCODE',
        message: pinCheck.validFormat
          ? `Pincode ${payload.pincode} is not serviceable in the mock TMS.`
          : `Invalid 6-digit pincode "${payload.pincode}".`,
      };
    }
    const resolvedCity = payload.city || pinCheck.city || shipment.city;
    const { action } = recordDemoTmsAction(state, {
      awb: shipment.awb,
      actionType: 'address_update',
      payload: {
        line1: payload.line1 || shipment.line1,
        landmark: payload.landmark || shipment.landmark || '',
        city: resolvedCity,
        pincode: payload.pincode,
      },
      response: { updated_pincode: payload.pincode, city: resolvedCity },
    });
    shipment.line1 = payload.line1 || shipment.line1;
    shipment.landmark = payload.landmark || shipment.landmark;
    shipment.city = resolvedCity;
    shipment.pincode = payload.pincode;
    shipment.status = 'REATTEMPT_SCHEDULED';
    shipment.updatedAt = now;
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'pincode_validated',
      actor: 'tms',
      status: 'succeeded',
      conversationId,
      details: { pincode: payload.pincode, serviceable: true, provider: 'mock-tms-sandbox' },
    });
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'address_update_requested',
      actor,
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { pincode: payload.pincode, city: resolvedCity, provider: 'mock-tms-sandbox' },
    });
    return { ok: true, action, response: action.response };
  }

  if (actionType === 'prepaid') {
    const paymentLink = `https://pay.mock.dellivery.example/demo/${encodeURIComponent(shipment.awb)}`;
    const { action } = recordDemoTmsAction(state, {
      awb: shipment.awb,
      actionType: 'prepaid',
      payload: { mode: 'prepaid' },
      response: { mode: 'prepaid', payment_link: paymentLink },
    });
    shipment.paymentMode = 'prepaid';
    shipment.status = 'REATTEMPT_SCHEDULED';
    shipment.updatedAt = now;
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'prepaid_conversion_requested',
      actor,
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { mode: 'prepaid', mockPaymentLink: true, provider: 'mock-tms-sandbox' },
    });
    return { ok: true, action, response: action.response };
  }

  if (actionType === 'rto') {
    const reason = String(payload.reason || 'Customer confirmed RTO in demo').trim();
    const { action } = recordDemoTmsAction(state, {
      awb: shipment.awb,
      actionType: 'rto',
      payload: { reason },
      response: { rto_confirmed: true, reason },
    });
    shipment.status = 'RTO';
    shipment.ndrStatus = 'closed';
    shipment.updatedAt = now;
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'rto_confirmation_requested',
      actor,
      status: 'succeeded',
      conversationId,
      tmsActionId: action._id,
      details: { reason, provider: 'mock-tms-sandbox' },
    });
    return { ok: true, action, response: action.response };
  }

  if (actionType === 'status_change') {
    const nextStatus = String(payload.status || '').trim();
    const allowed = ['open', 'ndr', 'REATTEMPT_SCHEDULED', 'RTO'];
    if (!allowed.includes(nextStatus)) {
      return { ok: false, code: 'INVALID_STATUS', message: `Status must be one of: ${allowed.join(', ')}.` };
    }
    const prev = shipment.status;
    shipment.status = nextStatus;
    shipment.ndrStatus = nextStatus === 'RTO' ? 'closed' : 'open';
    shipment.updatedAt = now;
    appendDemoEvent(state, {
      awb: shipment.awb,
      eventType: 'tms_writeback_succeeded',
      actor,
      status: 'succeeded',
      conversationId,
      details: { actionType: 'status_change', from: prev, to: nextStatus, provider: 'mock-tms-sandbox' },
    });
    return { ok: true, response: { status: nextStatus } };
  }

  return { ok: false, code: 'UNSUPPORTED_ACTION', message: `Unsupported demo action "${actionType}".` };
}

/**
 * Processes an inbound simulated customer message against deterministic guardrails
 * and the isolated mock TMS sandbox.
 */
export function processDemoCustomerMessage({ state, conversation, shipment, text }) {
  const lang = normalizeLanguage(conversation.language || shipment.preferredLanguage);
  const brand = findDemoBrand(state, shipment.brandKey);
  const maskedText = redactTextForLlm(text);
  const now = new Date().toISOString();

  // Always persist inbound customer message first (masked)
  conversation.messages.push({
    _id: `demo-msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    sender: 'customer',
    role: 'customer',
    text: maskedText,
    language: lang,
    kind: 'inbound',
    createdAt: now,
  });
  conversation.updatedAt = now;

  appendDemoEvent(state, {
    awb: shipment.awb,
    eventType: 'customer_message_received',
    actor: 'customer',
    conversationId: conversation._id,
    details: { language: lang, preview: maskedText.slice(0, 80) },
  });

  // 1. Deterministic STOP opt-out (always enforced, even during human takeover!)
  if (isStopMessage(text)) {
    conversation.status = 'opted_out';
    conversation.humanTakeover = { active: false, operatorId: null, reason: null, startedAt: null };
    conversation.pendingAction = null;
    conversation.lastIntent = 'opt_out';
    conversation.outcome = { action: 'opt_out', status: 'confirmed', tmsConfirmed: true, completedAt: now };
    executeDemoShipmentAction({
      state,
      shipment,
      actionType: 'opt_out',
      actor: 'ai_agent',
      conversationId: conversation._id,
    });
    const reply = getOptOutConfirmedReply(lang);
    conversation.messages.push({
      _id: `demo-msg-${Date.now() + 1}-${Math.floor(Math.random() * 1000)}`,
      sender: 'agent',
      role: 'agent',
      text: reply,
      language: lang,
      kind: 'outbound',
      createdAt: new Date().toISOString(),
    });
    conversation.lastOutboundAt = new Date().toISOString();
    return { reply, optedOut: true };
  }

  // 2. If opted out already, silently suppress
  if (conversation.status === 'opted_out' || shipment.optedOut) {
    return { reply: null, suppressed: true };
  }

  // 3. If human takeover is active, AI stays silent
  if (conversation.status === 'human_takeover' || conversation.humanTakeover?.active) {
    return { reply: null, humanTakeoverActive: true };
  }

  let reply;

  // 4. Pending confirmation handling
  if (conversation.pendingAction && CONFIRM_REGEX.test(text)) {
    const pending = conversation.pendingAction;
    const res = executeDemoShipmentAction({
      state,
      shipment,
      actionType: pending.type,
      payload: pending.data,
      actor: 'ai_agent',
      conversationId: conversation._id,
    });
    conversation.pendingAction = null;
    if (res.ok) {
      conversation.status = 'resolved';
      conversation.lastIntent = `${pending.type}_confirmed`;
      conversation.outcome = {
        action: pending.type,
        status: 'confirmed',
        tmsConfirmed: true,
        completedAt: new Date().toISOString(),
      };
      reply = getActionConfirmedReply(pending.type, res.response, pending.data, lang);
    } else {
      conversation.status = 'escalated_to_ops';
      reply = res.message || getFallbackReply(lang);
    }
  } else if (conversation.pendingAction && DECLINE_REGEX.test(text)) {
    conversation.pendingAction = null;
    conversation.status = 'active';
    conversation.lastIntent = 'confirmation_declined';
    reply = getFallbackReply(lang);
  } else if (PROMISE_ASK_REGEX.test(text)) {
    // 5. No-promise commercial guardrail
    conversation.lastIntent = 'no_promise';
    reply = getSafeNoPromiseReply(lang);
  } else if (PREPAID_REGEX.test(text)) {
    if (brand && brand.allowPrepaidSwitch === false) {
      conversation.status = 'escalated_to_ops';
      conversation.lastIntent = 'prepaid_disabled_by_brand';
      reply = getFallbackReply(lang);
    } else {
      conversation.pendingAction = { type: 'prepaid', data: { mode: 'prepaid' } };
      conversation.status = 'awaiting_confirmation';
      conversation.lastIntent = 'prepaid';
      reply = getConfirmationPromptReply(conversation.pendingAction, lang);
    }
  } else if (RTO_REGEX.test(text)) {
    if (brand && brand.allowRtoConfirmation === false) {
      conversation.status = 'escalated_to_ops';
      conversation.lastIntent = 'rto_disabled_by_brand';
      reply = getFallbackReply(lang);
    } else {
      conversation.pendingAction = { type: 'rto', data: { reason: 'Customer requested return/RTO' } };
      conversation.status = 'awaiting_confirmation';
      conversation.lastIntent = 'rto';
      reply = getConfirmationPromptReply(conversation.pendingAction, lang);
    }
  } else if (ADDRESS_REGEX.test(text) || extractPincode(text)) {
    const pincode = extractPincode(text);
    if (!pincode) {
      conversation.lastIntent = 'address_correction_need_pincode';
      reply = getInvalidPincodeReply('(missing)', lang, 'invalid');
    } else {
      const check = validateDemoPincode(pincode);
      if (!check.validFormat || !check.serviceable) {
        appendDemoEvent(state, {
          awb: shipment.awb,
          eventType: 'pincode_validated',
          actor: 'tms',
          status: 'failed',
          conversationId: conversation._id,
          details: { pincode, serviceable: false, provider: 'mock-tms-sandbox' },
        });
        conversation.lastIntent = 'invalid_pincode';
        reply = getInvalidPincodeReply(pincode, lang, check.validFormat ? 'unserviceable' : 'invalid');
      } else {
        appendDemoEvent(state, {
          awb: shipment.awb,
          eventType: 'pincode_validated',
          actor: 'tms',
          status: 'succeeded',
          conversationId: conversation._id,
          details: { pincode, serviceable: true, provider: 'mock-tms-sandbox' },
        });
        conversation.extractedData = { pincode, city: check.city || shipment.city };
        conversation.pendingAction = {
          type: 'address_update',
          data: {
            line1: maskedText.slice(0, 80),
            landmark: shipment.landmark || '',
            city: check.city || shipment.city,
            pincode,
          },
        };
        conversation.status = 'awaiting_confirmation';
        conversation.lastIntent = 'address_correction';
        reply = getConfirmationPromptReply(conversation.pendingAction, lang);
      }
    }
  } else if (REATTEMPT_REGEX.test(text)) {
    const date = extractDate(text);
    const slot = extractSlot(text);
    if (isSundayDateString(date)) {
      reply =
        lang === 'hi'
          ? `रविवार (${date}) को डिलीवरी उपलब्ध नहीं है। कृपया अगले 3 दिनों में कोई अन्य तारीख चुनें।`
          : lang === 'ta'
            ? `ஞாயிறு (${date}) அன்று டெலிவரி இல்லை. தயவுசெய்து அடுத்த 3 நாட்களுக்குள் வேறு தேதியைத் தேர்வு செய்யவும்.`
            : lang === 'hinglish'
              ? `Sunday (${date}) ko delivery available nahi hai. Please agle 3 dinon mein koi aur date chunein.`
              : `Sunday (${date}) deliveries are not available. Please choose another date within the next 3 days.`;
    } else {
      const check = validateReattemptSchedule({ date, slot });
      if (!check.valid) {
        reply = check.errors.join(' ');
      } else {
        conversation.extractedData = { date, slot };
        conversation.pendingAction = { type: 'reattempt', data: { date, slot } };
        conversation.status = 'awaiting_confirmation';
        conversation.lastIntent = 'reattempt';
        reply = getConfirmationPromptReply(conversation.pendingAction, lang);
      }
    }
  } else {
    conversation.lastIntent = 'clarification';
    reply = getFallbackReply(lang);
  }

  const outAt = new Date().toISOString();
  conversation.messages.push({
    _id: `demo-msg-${Date.now() + 2}-${Math.floor(Math.random() * 1000)}`,
    sender: 'agent',
    role: 'agent',
    text: reply,
    language: lang,
    kind: 'outbound',
    createdAt: outAt,
  });
  conversation.lastOutboundAt = outAt;
  conversation.updatedAt = outAt;

  appendDemoEvent(state, {
    awb: shipment.awb,
    eventType: 'outbound_message_sent',
    actor: 'ai_agent',
    conversationId: conversation._id,
    details: { language: lang, intent: conversation.lastIntent, provider: 'demo-mock-agent' },
  });

  return { reply, optedOut: false };
}
