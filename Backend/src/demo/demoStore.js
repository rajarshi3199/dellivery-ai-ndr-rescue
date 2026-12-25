import { buildIdempotencyKey, buildLogicalActionKey } from '../utils/idempotency.js';
import { maskString } from '../utils/piiMask.js';
import { normalizeBrandKey, isValidBrandKey } from '../utils/brandKey.js';
import { formatDateInIST } from '../utils/scheduling.js';

/**
 * Per-session isolated in-memory Hackathon Demo Mode sandbox store.
 *
 * SECURITY GUARANTEES:
 * - Zero shared global mutable demo state (every browser tab has its own isolated Map entry).
 * - Zero fallback to any global store when X-Demo-Session-Id is missing, malformed, or expired.
 * - Zero MongoDB / Mongoose imports (cannot read or mutate production collections).
 * - Zero TMS client imports (never sends requests to production or sandbox TMS).
 * - Zero LLM client imports (never consumes external LLM API keys or quota).
 * - 100% synthetic records with zero real customer PII, phones, or emails.
 * - 60-minute inactivity TTL + 100 concurrent session cap + per-session collection caps.
 */

export const DEMO_SESSION_ID_REGEX = /^[a-f0-9]{32,64}$/i;
export const DEMO_SESSION_TTL_MS = 60 * 60 * 1000; // 60 minutes inactivity TTL
export const DEMO_MAX_SESSIONS = 100;
const EXPIRED_TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_EXPIRED_TOMBSTONES = 1000;

export const DEMO_LIMITS = {
  maxShipments: 40,
  maxConversations: 60,
  maxVoiceCalls: 100,
  maxEvents: 500,
  maxMessagesPerConversation: 100,
  maxMessageLength: 1000,
  maxBrands: 20,
  maxActions: 200,
};

const UNSERVICEABLE_PINCODES = new Set(['000000', '999999', '111111', '888888', '123456']);

const PINCODE_DIRECTORY = {
  '560001': { serviceable: true, city: 'Bengaluru', state: 'Karnataka' },
  '560034': { serviceable: true, city: 'Bengaluru', state: 'Karnataka' },
  '560102': { serviceable: true, city: 'Bengaluru', state: 'Karnataka' },
  '110001': { serviceable: true, city: 'New Delhi', state: 'Delhi' },
  '122001': { serviceable: true, city: 'Gurugram', state: 'Haryana' },
  '201301': { serviceable: true, city: 'Noida', state: 'Uttar Pradesh' },
  '226001': { serviceable: true, city: 'Lucknow', state: 'Uttar Pradesh' },
  '400001': { serviceable: true, city: 'Mumbai', state: 'Maharashtra' },
  '411001': { serviceable: true, city: 'Pune', state: 'Maharashtra' },
  '600001': { serviceable: true, city: 'Chennai', state: 'Tamil Nadu' },
  '600028': { serviceable: true, city: 'Chennai', state: 'Tamil Nadu' },
  '500001': { serviceable: true, city: 'Hyderabad', state: 'Telangana' },
  '302001': { serviceable: true, city: 'Jaipur', state: 'Rajasthan' },
  '380001': { serviceable: true, city: 'Ahmedabad', state: 'Gujarat' },
  '700001': { serviceable: true, city: 'Kolkata', state: 'West Bengal' },
  '800001': { serviceable: true, city: 'Patna', state: 'Bihar' },
};

// Map<normalizedSessionId, { state, createdAtMs, lastAccessedAtMs }>
const sessions = new Map();
// Map<normalizedSessionId, expiredAtMs> — ensures expired IDs return 410 instead of silently recreating
const expiredTombstones = new Map();

function normalizeSessionId(rawId) {
  if (typeof rawId !== 'string') return '';
  return rawId.trim().toLowerCase();
}

export function isValidDemoSessionId(rawId) {
  const id = normalizeSessionId(rawId);
  return DEMO_SESSION_ID_REGEX.test(id);
}

function recordExpiredTombstone(id, nowMs) {
  expiredTombstones.set(id, nowMs);
  if (expiredTombstones.size > MAX_EXPIRED_TOMBSTONES) {
    const oldestKey = expiredTombstones.keys().next().value;
    if (oldestKey) expiredTombstones.delete(oldestKey);
  }
}

export function cleanupExpiredDemoSessions(nowMs = Date.now()) {
  let removed = 0;
  for (const [id, entry] of sessions.entries()) {
    if (nowMs - entry.lastAccessedAtMs >= DEMO_SESSION_TTL_MS) {
      sessions.delete(id);
      recordExpiredTombstone(id, nowMs);
      removed += 1;
    }
  }
  for (const [id, expiredAtMs] of expiredTombstones.entries()) {
    if (nowMs - expiredAtMs >= EXPIRED_TOMBSTONE_TTL_MS) {
      expiredTombstones.delete(id);
    }
  }
  return removed;
}

export function makeDemoId(state, prefix) {
  state.seqCounter += 1;
  return `demo-${prefix}-${state.seqCounter}`;
}

function isoHoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

export function nextNonSundayDate(daysAhead = 1) {
  const dt = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const str = formatDateInIST(dt);
  const [y, m, d] = str.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (utc.getUTCDay() === 0) {
    utc.setUTCDate(utc.getUTCDate() + 1);
  }
  return utc.toISOString().slice(0, 10);
}

function createInitialState() {
  const state = {
    seqCounter: 100,
    shipments: [],
    remotePendingNdrs: [],
    conversations: [],
    voiceCalls: [],
    events: [],
    actions: [],
    brands: [],
    syncProgress: null,
    createdAt: new Date().toISOString(),
  };

  const safeTomorrow = nextNonSundayDate(1);

  state.brands = [
    {
      _id: 'demo-brand-1',
      brandKey: 'urbanthread',
      brandName: 'UrbanThread (Demo)',
      defaultLanguage: 'hinglish',
      reminderDelayMinutes: 30,
      escalationDelayMinutes: 60,
      allowPrepaidSwitch: true,
      allowRtoConfirmation: true,
      noPromiseGuardrailEnabled: true,
      supportContact: 'demo-support@example.invalid',
      updatedBy: 'demo-seed',
      updatedAt: isoHoursAgo(12),
    },
    {
      _id: 'demo-brand-2',
      brandKey: 'kitchenkraft',
      brandName: 'KitchenKraft (Demo)',
      defaultLanguage: 'hi',
      reminderDelayMinutes: 25,
      escalationDelayMinutes: 55,
      allowPrepaidSwitch: true,
      allowRtoConfirmation: true,
      noPromiseGuardrailEnabled: true,
      supportContact: 'demo-care@example.invalid',
      updatedBy: 'demo-seed',
      updatedAt: isoHoursAgo(10),
    },
    {
      _id: 'demo-brand-3',
      brandKey: 'techpulse',
      brandName: 'TechPulse (Demo)',
      defaultLanguage: 'en',
      reminderDelayMinutes: 20,
      escalationDelayMinutes: 45,
      allowPrepaidSwitch: true,
      allowRtoConfirmation: true,
      noPromiseGuardrailEnabled: true,
      supportContact: 'demo-help@example.invalid',
      updatedBy: 'demo-seed',
      updatedAt: isoHoursAgo(8),
    },
  ];

  const rawShipments = [
    { awb: 'DEMO-AWB-1001', brand: 'UrbanThread (Demo)', brandKey: 'urbanthread', customerName: 'Aarav Demo', failureReason: 'CUSTOMER_NOT_REACHABLE', city: 'Bengaluru', pincode: '560001', line1: 'Synthetic Plot 12, Demo Layout', landmark: 'Near Central Park', language: 'en', paymentMode: 'COD', codAmount: 1499, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 5 },
    { awb: 'DEMO-AWB-1002', brand: 'KitchenKraft (Demo)', brandKey: 'kitchenkraft', customerName: 'Priya Demo', failureReason: 'ADDRESS_ISSUE', city: 'Lucknow', pincode: '226001', line1: 'Synthetic House 44, Demo Colony', landmark: 'Opposite Metro Gate', language: 'hi', paymentMode: 'COD', codAmount: 2150, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 4.5 },
    { awb: 'DEMO-AWB-1003', brand: 'UrbanThread (Demo)', brandKey: 'urbanthread', customerName: 'Rohan Demo', failureReason: 'FUTURE_DELIVERY_REQUESTED', city: 'Gurugram', pincode: '122001', line1: 'Synthetic Tower B, Demo Cyber City', landmark: 'Sector 29', language: 'hinglish', paymentMode: 'COD', codAmount: 1299, status: 'REATTEMPT_SCHEDULED', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 4 },
    { awb: 'DEMO-AWB-1004', brand: 'TechPulse (Demo)', brandKey: 'techpulse', customerName: 'Karthik Demo', failureReason: 'CUSTOMER_NOT_REACHABLE', city: 'Chennai', pincode: '600001', line1: 'Synthetic Flat 9, Demo Nagar', landmark: 'Near Bus Depot', language: 'ta', paymentMode: 'COD', codAmount: 3499, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 3.5 },
    { awb: 'DEMO-AWB-1005', brand: 'TechPulse (Demo)', brandKey: 'techpulse', customerName: 'Meera Demo', failureReason: 'COD_NOT_READY', city: 'Mumbai', pincode: '400001', line1: 'Synthetic Apt 302, Demo Road', landmark: 'Near Station', language: 'en', paymentMode: 'COD', codAmount: 2799, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 3 },
    { awb: 'DEMO-AWB-1006', brand: 'KitchenKraft (Demo)', brandKey: 'kitchenkraft', customerName: 'Vikram Demo', failureReason: 'CUSTOMER_REFUSED', city: 'Jaipur', pincode: '302001', line1: 'Synthetic Villa 7, Demo Enclave', landmark: 'Near Square', language: 'hi', paymentMode: 'COD', codAmount: 899, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 2, hoursAgo: 2.5 },
    { awb: 'DEMO-AWB-1007', brand: 'UrbanThread (Demo)', brandKey: 'urbanthread', customerName: 'Neha Demo', failureReason: 'ADDRESS_ISSUE', city: 'Noida', pincode: '201301', line1: 'Synthetic Block C, Demo Park', landmark: 'Sector 18', language: 'hinglish', paymentMode: 'COD', codAmount: 1850, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 2 },
    { awb: 'DEMO-AWB-1008', brand: 'TechPulse (Demo)', brandKey: 'techpulse', customerName: 'Ananya Demo', failureReason: 'CUSTOMER_NOT_REACHABLE', city: 'Chennai', pincode: '600028', line1: 'Synthetic Street 14, Demo Colony', landmark: 'Near Temple', language: 'ta', paymentMode: 'COD', codAmount: 1650, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 1.5 },
    { awb: 'DEMO-AWB-1009', brand: 'KitchenKraft (Demo)', brandKey: 'kitchenkraft', customerName: 'Siddharth Demo', failureReason: 'COD_NOT_READY', city: 'Pune', pincode: '411001', line1: 'Synthetic Row 5, Demo Hills', landmark: 'Near Mall', language: 'en', paymentMode: 'prepaid', codAmount: 2450, status: 'REATTEMPT_SCHEDULED', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 6 },
    { awb: 'DEMO-AWB-1010', brand: 'UrbanThread (Demo)', brandKey: 'urbanthread', customerName: 'Kavya Demo', failureReason: 'CUSTOMER_REFUSED', city: 'Hyderabad', pincode: '500001', line1: 'Synthetic Lane 21, Demo Heights', landmark: 'Near Library', language: 'en', paymentMode: 'COD', codAmount: 999, status: 'RTO', ndrStatus: 'closed', optedOut: false, attemptNo: 2, hoursAgo: 8 },
  ];

  state.remotePendingNdrs = [
    { awb: 'DEMO-AWB-1011', brand: 'UrbanThread (Demo)', brandKey: 'urbanthread', customerName: 'Arjun Demo', failureReason: 'CUSTOMER_NOT_REACHABLE', city: 'New Delhi', pincode: '110001', line1: 'Synthetic Block A, Demo Vihar', landmark: 'Near Circle', language: 'hi', paymentMode: 'COD', codAmount: 1799, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 0.5 },
    { awb: 'DEMO-AWB-1012', brand: 'TechPulse (Demo)', brandKey: 'techpulse', customerName: 'Divya Demo', failureReason: 'ADDRESS_ISSUE', city: 'Bengaluru', pincode: '560034', line1: 'Synthetic 8th Cross, Demo Layout', landmark: 'Koramangala', language: 'ta', paymentMode: 'COD', codAmount: 2999, status: 'open', ndrStatus: 'open', optedOut: false, attemptNo: 1, hoursAgo: 0.25 },
  ];

  state.shipments = rawShipments.map((s, idx) => ({
    _id: `demo-ship-${idx + 1}`,
    awb: s.awb,
    brand: s.brand,
    brandKey: s.brandKey,
    customerNameMasked: maskString(s.customerName),
    failureReason: s.failureReason,
    city: s.city,
    pincode: s.pincode,
    line1: s.line1,
    landmark: s.landmark,
    preferredLanguage: s.language,
    paymentMode: s.paymentMode,
    codAmount: s.codAmount,
    status: s.status,
    ndrStatus: s.ndrStatus,
    optedOut: s.optedOut,
    attemptNo: s.attemptNo,
    lastSyncedAt: isoHoursAgo(s.hoursAgo),
    createdAt: isoHoursAgo(s.hoursAgo + 1),
    updatedAt: isoHoursAgo(s.hoursAgo),
    isDemo: true,
  }));

  for (const s of state.shipments) {
    state.events.push({
      _id: makeDemoId(state, 'evt'),
      awb: s.awb,
      eventType: 'ndr_event_received',
      actor: 'tms',
      source: 'tms',
      status: 'recorded',
      occurredAt: s.createdAt,
      details: {
        reasonCode: s.failureReason,
        paymentMode: s.paymentMode,
        city: s.city,
        pincode: s.pincode,
        language: s.preferredLanguage,
        provider: 'mock-tms-sandbox',
      },
    });
  }

  const reattemptLogicalKey = buildLogicalActionKey({
    actionType: 'reattempt',
    awb: 'DEMO-AWB-1003',
    payload: { date: safeTomorrow, slot: 'evening' },
  });
  const prepaidLogicalKey = buildLogicalActionKey({
    actionType: 'prepaid',
    awb: 'DEMO-AWB-1009',
    payload: { mode: 'prepaid' },
  });
  const rtoLogicalKey = buildLogicalActionKey({
    actionType: 'rto',
    awb: 'DEMO-AWB-1010',
    payload: { reason: 'Customer refused parcel' },
  });

  state.actions = [
    {
      _id: 'demo-act-1',
      awb: 'DEMO-AWB-1003',
      actionType: 'reattempt',
      logicalKey: reattemptLogicalKey,
      idempotencyKey: buildIdempotencyKey(reattemptLogicalKey),
      status: 'succeeded',
      attemptCount: 1,
      payload: { date: safeTomorrow, slot: 'evening', note: 'Demo rescheduled' },
      response: { mock: true, scheduled_date: safeTomorrow, slot: 'evening' },
      createdAt: isoHoursAgo(3.6),
      updatedAt: isoHoursAgo(3.6),
    },
    {
      _id: 'demo-act-2',
      awb: 'DEMO-AWB-1009',
      actionType: 'prepaid',
      logicalKey: prepaidLogicalKey,
      idempotencyKey: buildIdempotencyKey(prepaidLogicalKey),
      status: 'succeeded',
      attemptCount: 1,
      payload: { mode: 'prepaid' },
      response: { mock: true, mode: 'prepaid', payment_link: 'https://pay.mock.dellivery.example/demo/DEMO-AWB-1009' },
      createdAt: isoHoursAgo(5.2),
      updatedAt: isoHoursAgo(5.2),
    },
    {
      _id: 'demo-act-3',
      awb: 'DEMO-AWB-1010',
      actionType: 'rto',
      logicalKey: rtoLogicalKey,
      idempotencyKey: buildIdempotencyKey(rtoLogicalKey),
      status: 'succeeded',
      attemptCount: 1,
      payload: { reason: 'Customer refused parcel' },
      response: { mock: true, rto_confirmed: true },
      createdAt: isoHoursAgo(7.1),
      updatedAt: isoHoursAgo(7.1),
    },
  ];

  state.conversations = [
    {
      _id: 'demo-conv-1',
      awb: 'DEMO-AWB-1001',
      brand: 'UrbanThread (Demo)',
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      language: 'en',
      status: 'active',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 0,
      lastOutboundAt: isoHoursAgo(4.2),
      lastIntent: 'greeting_sent',
      pendingAction: null,
      extractedData: {},
      outcome: { action: null, status: 'pending', tmsConfirmed: false, completedAt: null },
      isEval: false,
      isDemo: true,
      createdAt: isoHoursAgo(4.2),
      updatedAt: isoHoursAgo(4.2),
      messages: [
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'Hello! We could not reach you for your UrbanThread (Demo) COD shipment DEMO-AWB-1001 (₹1,499). Reply to reschedule (today to +3 days, excluding Sundays), update your address, switch to prepaid, or return the order. Reply STOP to opt out.',
          language: 'en',
          kind: 'outbound',
          createdAt: isoHoursAgo(4.2),
        },
      ],
    },
    {
      _id: 'demo-conv-2',
      awb: 'DEMO-AWB-1002',
      brand: 'KitchenKraft (Demo)',
      reasonCode: 'ADDRESS_ISSUE',
      language: 'hi',
      status: 'awaiting_confirmation',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 0,
      lastOutboundAt: isoHoursAgo(3.8),
      lastIntent: 'address_correction',
      pendingAction: {
        type: 'address_update',
        data: { line1: 'मकान 44, डेमो कॉलोनी', landmark: 'मेट्रो गेट के पास', city: 'Lucknow', pincode: '226001' },
      },
      extractedData: { pincode: '226001', city: 'Lucknow' },
      outcome: { action: 'address_update', status: 'awaiting_confirmation', tmsConfirmed: false, completedAt: null },
      isEval: false,
      isDemo: true,
      createdAt: isoHoursAgo(4.0),
      updatedAt: isoHoursAgo(3.8),
      messages: [
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'नमस्ते! आपके KitchenKraft (Demo) COD शिपमेंट DEMO-AWB-1002 की डिलीवरी पते की समस्या के कारण पूरी नहीं हो सकी। कृपया सही पता और 6 अंकों का पिनकोड भेजें। बंद करने के लिए STOP लिखें।',
          language: 'hi',
          kind: 'outbound',
          createdAt: isoHoursAgo(4.0),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'customer',
          role: 'customer',
          text: 'मेरा सही पता मकान 44, डेमो कॉलोनी, मेट्रो गेट के पास, पिनकोड 226001 है।',
          language: 'hi',
          kind: 'inbound',
          createdAt: isoHoursAgo(3.9),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'पिनकोड 226001 सेवा योग्य है। कृपया पुष्टि करें: क्या मैं आपका पता "मकान 44, डेमो कॉलोनी, मेट्रो गेट के पास, Lucknow, 226001" पर अपडेट कर दूँ?',
          language: 'hi',
          kind: 'outbound',
          createdAt: isoHoursAgo(3.8),
        },
      ],
    },
    {
      _id: 'demo-conv-3',
      awb: 'DEMO-AWB-1003',
      brand: 'UrbanThread (Demo)',
      reasonCode: 'FUTURE_DELIVERY_REQUESTED',
      language: 'hinglish',
      status: 'resolved',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 0,
      lastOutboundAt: isoHoursAgo(3.6),
      lastIntent: 'reattempt_confirmed',
      pendingAction: null,
      extractedData: { date: safeTomorrow, slot: 'evening' },
      outcome: { action: 'reattempt', status: 'confirmed', tmsConfirmed: true, completedAt: isoHoursAgo(3.5) },
      isEval: false,
      isDemo: true,
      createdAt: isoHoursAgo(3.9),
      updatedAt: isoHoursAgo(3.5),
      messages: [
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'Namaste! Aapka UrbanThread (Demo) COD parcel DEMO-AWB-1003 deliver nahi ho paaya. Kya aap reschedule karna chahte hain?',
          language: 'hinglish',
          kind: 'outbound',
          createdAt: isoHoursAgo(3.9),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'customer',
          role: 'customer',
          text: `Kal evening slot mein deliver kar dijiye (${safeTomorrow}).`,
          language: 'hinglish',
          kind: 'inbound',
          createdAt: isoHoursAgo(3.7),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: `Confirm ho gaya! Aapki delivery ${safeTomorrow} (evening) ke liye reschedule kar di gayi hai.`,
          language: 'hinglish',
          kind: 'outbound',
          createdAt: isoHoursAgo(3.5),
        },
      ],
    },
    {
      _id: 'demo-conv-4',
      awb: 'DEMO-AWB-1004',
      brand: 'TechPulse (Demo)',
      reasonCode: 'CUSTOMER_NOT_REACHABLE',
      language: 'ta',
      status: 'escalated_to_ops',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 1,
      lastOutboundAt: isoHoursAgo(2.0),
      lastIntent: 'no_response_escalated',
      pendingAction: null,
      extractedData: {},
      outcome: { action: null, status: 'escalated', tmsConfirmed: false, completedAt: null },
      isEval: false,
      isDemo: true,
      createdAt: isoHoursAgo(3.2),
      updatedAt: isoHoursAgo(2.0),
      messages: [
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'வணக்கம்! உங்களது TechPulse (Demo) COD பார்சல் DEMO-AWB-1004 டெலிவரி செய்ய முடியவில்லை. மீண்டும் திட்டமிட அல்லது முகவரியை மாற்ற பதிலளிக்கவும். நிறுத்த STOP என அனுப்பவும்.',
          language: 'ta',
          kind: 'outbound',
          createdAt: isoHoursAgo(3.2),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'நினைவூட்டல்: உங்கள் DEMO-AWB-1004 பார்சலுக்கு எப்போது டெலிவரி செய்யலாம் எனத் தெரிவிக்கவும்.',
          language: 'ta',
          kind: 'reminder',
          createdAt: isoHoursAgo(2.0),
        },
      ],
    },
    {
      _id: 'demo-conv-5',
      awb: 'DEMO-AWB-1009',
      brand: 'KitchenKraft (Demo)',
      reasonCode: 'COD_NOT_READY',
      language: 'en',
      status: 'resolved',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 0,
      lastOutboundAt: isoHoursAgo(5.2),
      lastIntent: 'prepaid_confirmed',
      pendingAction: null,
      extractedData: { mode: 'prepaid' },
      outcome: { action: 'prepaid', status: 'confirmed', tmsConfirmed: true, completedAt: isoHoursAgo(5.1) },
      isEval: false,
      isDemo: true,
      createdAt: isoHoursAgo(5.8),
      updatedAt: isoHoursAgo(5.1),
      messages: [
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'Hello! Cash was not ready for your KitchenKraft (Demo) parcel DEMO-AWB-1009. Would you like to switch to Prepaid?',
          language: 'en',
          kind: 'outbound',
          createdAt: isoHoursAgo(5.8),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'customer',
          role: 'customer',
          text: 'Yes, please switch to prepaid and send the link.',
          language: 'en',
          kind: 'inbound',
          createdAt: isoHoursAgo(5.5),
        },
        {
          _id: makeDemoId(state, 'msg'),
          sender: 'agent',
          role: 'agent',
          text: 'Confirmed! Your shipment has been switched to Prepaid. Payment link: https://pay.mock.dellivery.example/demo/DEMO-AWB-1009',
          language: 'en',
          kind: 'outbound',
          createdAt: isoHoursAgo(5.1),
        },
      ],
    },
  ];

  state.voiceCalls = [
    {
      _id: 'demo-vc-1',
      awb: 'DEMO-AWB-1004',
      conversationId: 'demo-conv-4',
      provider: 'mock',
      isMock: true,
      isTestCall: false,
      language: 'ta',
      scenario: 'no_answer',
      status: 'no_answer',
      outcome: 'no_answer_escalated',
      attemptNumber: 1,
      durationSeconds: 0,
      transcript: [],
      stateHistory: [
        { status: 'initiated', at: isoHoursAgo(1.8), note: 'Mock outbound call initiated (no real telephony call placed).' },
        { status: 'ringing', at: isoHoursAgo(1.8), note: 'Simulated ringing state.' },
        { status: 'no_answer', at: isoHoursAgo(1.8), note: 'Simulated customer did not answer.' },
      ],
      initiatedAt: isoHoursAgo(1.8),
      endedAt: isoHoursAgo(1.8),
      createdAt: isoHoursAgo(1.8),
    },
    {
      _id: 'demo-vc-2',
      awb: 'DEMO-AWB-1003',
      conversationId: 'demo-conv-3',
      provider: 'mock',
      isMock: true,
      isTestCall: false,
      language: 'hinglish',
      scenario: 'confirm_delivery',
      status: 'completed',
      outcome: 'delivery_confirmed',
      attemptNumber: 1,
      durationSeconds: 28,
      transcript: [
        { speaker: 'agent', text: 'Namaste, yeh Dellivery ki taraf se ek mock automated call hai. Aapka UrbanThread (Demo) COD parcel deliver nahi ho paaya tha.', timestamp: isoHoursAgo(3.8) },
        { speaker: 'customer', text: 'Haan, mujhe yeh delivery chahiye. Please dubara bhej dijiye.', timestamp: isoHoursAgo(3.8) },
        { speaker: 'agent', text: 'Thank you. Maine aapki confirmation note kar li hai. Schedule karne se pehle date aur slot confirm karenge.', timestamp: isoHoursAgo(3.8) },
      ],
      stateHistory: [
        { status: 'initiated', at: isoHoursAgo(3.8), note: 'Mock outbound call initiated.' },
        { status: 'answered', at: isoHoursAgo(3.8), note: 'Simulated customer answered.' },
        { status: 'completed', at: isoHoursAgo(3.8), note: 'Call completed (delivery_confirmed).' },
      ],
      initiatedAt: isoHoursAgo(3.8),
      endedAt: isoHoursAgo(3.8),
      createdAt: isoHoursAgo(3.8),
    },
  ];

  state.events.push(
    {
      _id: makeDemoId(state, 'evt'),
      awb: 'DEMO-AWB-1003',
      eventType: 'tms_writeback_succeeded',
      actor: 'tms',
      source: 'tms',
      status: 'succeeded',
      tmsActionId: 'demo-act-1',
      occurredAt: isoHoursAgo(3.6),
      details: { actionType: 'reattempt', date: safeTomorrow, slot: 'evening', provider: 'mock-tms-sandbox' },
    },
    {
      _id: makeDemoId(state, 'evt'),
      awb: 'DEMO-AWB-1009',
      eventType: 'prepaid_conversion_requested',
      actor: 'ai_agent',
      source: 'ai_agent',
      status: 'succeeded',
      tmsActionId: 'demo-act-2',
      occurredAt: isoHoursAgo(5.2),
      details: { mode: 'prepaid', provider: 'mock-tms-sandbox' },
    },
    {
      _id: makeDemoId(state, 'evt'),
      awb: 'DEMO-AWB-1010',
      eventType: 'rto_confirmation_requested',
      actor: 'tms',
      source: 'tms',
      status: 'succeeded',
      tmsActionId: 'demo-act-3',
      occurredAt: isoHoursAgo(7.1),
      details: { reason: 'Customer refused parcel', provider: 'mock-tms-sandbox' },
    }
  );

  state.syncProgress = {
    status: 'idle',
    running: false,
    currentPage: 0,
    totalPages: 1,
    totalRemote: state.shipments.length + state.remotePendingNdrs.length,
    fetched: 0,
    inserted: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    remaining: state.remotePendingNdrs.length,
    percentComplete: 0,
    lastCompletedAt: null,
    lastError: null,
  };

  return state;
}

/**
 * Resolves (or initializes) an isolated demo session state by validated session ID.
 * Never falls back to any shared global store.
 */
export function resolveDemoSession(rawId, nowMs = Date.now()) {
  cleanupExpiredDemoSessions(nowMs);
  const id = normalizeSessionId(rawId);

  if (!DEMO_SESSION_ID_REGEX.test(id)) {
    return { ok: false, status: 400, code: 'INVALID_DEMO_SESSION', message: 'Valid X-Demo-Session-Id header (32-64 hex chars) is required.' };
  }

  if (expiredTombstones.has(id)) {
    return { ok: false, status: 410, code: 'DEMO_SESSION_EXPIRED', message: 'Demo session expired after 60 minutes of inactivity. Start a fresh demo session.' };
  }

  const existing = sessions.get(id);
  if (existing) {
    existing.lastAccessedAtMs = nowMs;
    return { ok: true, id, state: existing.state, created: false };
  }

  if (sessions.size >= DEMO_MAX_SESSIONS) {
    return { ok: false, status: 429, code: 'DEMO_SESSION_LIMIT_REACHED', message: 'Maximum concurrent demo sessions (100) reached. Please try again later.' };
  }

  const state = createInitialState();
  sessions.set(id, { state, createdAtMs: nowMs, lastAccessedAtMs: nowMs });
  return { ok: true, id, state, created: true };
}

export function resetDemoSession(rawId, nowMs = Date.now()) {
  cleanupExpiredDemoSessions(nowMs);
  const id = normalizeSessionId(rawId);

  if (!DEMO_SESSION_ID_REGEX.test(id)) {
    return { ok: false, status: 400, code: 'INVALID_DEMO_SESSION', message: 'Valid X-Demo-Session-Id header (32-64 hex chars) is required.' };
  }

  if (expiredTombstones.has(id)) {
    return { ok: false, status: 410, code: 'DEMO_SESSION_EXPIRED', message: 'Demo session expired after 60 minutes of inactivity. Start a fresh demo session.' };
  }

  if (!sessions.has(id) && sessions.size >= DEMO_MAX_SESSIONS) {
    return { ok: false, status: 429, code: 'DEMO_SESSION_LIMIT_REACHED', message: 'Maximum concurrent demo sessions (100) reached. Please try again later.' };
  }

  const fresh = createInitialState();
  sessions.set(id, { state: fresh, createdAtMs: nowMs, lastAccessedAtMs: nowMs });
  return { ok: true, resetAt: new Date(nowMs).toISOString(), shipments: fresh.shipments.length };
}

export function getActiveDemoSessionCount() {
  cleanupExpiredDemoSessions();
  return sessions.size;
}

/** Test-only helper to clear all sessions between isolated test runs. */
export function __clearAllDemoSessionsForTest() {
  sessions.clear();
  expiredTombstones.clear();
}

/** Test-only helper to simulate inactivity expiration without waiting 60 minutes. */
export function __expireDemoSessionForTest(rawId) {
  const id = normalizeSessionId(rawId);
  const entry = sessions.get(id);
  if (entry) {
    entry.lastAccessedAtMs = Date.now() - DEMO_SESSION_TTL_MS - 1000;
  }
}

export function validateDemoPincode(pincode) {
  const clean = String(pincode || '').trim();
  if (!/^\d{6}$/.test(clean)) {
    return { validFormat: false, serviceable: false, city: null, state: null };
  }
  if (UNSERVICEABLE_PINCODES.has(clean)) {
    return { validFormat: true, serviceable: false, city: null, state: null };
  }
  if (PINCODE_DIRECTORY[clean]) {
    return { validFormat: true, ...PINCODE_DIRECTORY[clean] };
  }
  const serviceable = /^[1-8]\d{5}$/.test(clean);
  return {
    validFormat: true,
    serviceable,
    city: serviceable ? 'Demo Serviceable City' : null,
    state: serviceable ? 'India (Mock)' : null,
  };
}

export function appendDemoEvent(
  state,
  { awb, eventType, actor = 'ai_agent', status = 'recorded', details = {}, conversationId = null, tmsActionId = null }
) {
  const ev = {
    _id: makeDemoId(state, 'evt'),
    awb,
    eventType,
    actor,
    source: actor,
    status,
    conversationId,
    tmsActionId,
    occurredAt: new Date().toISOString(),
    details,
  };
  state.events.push(ev);
  if (state.events.length > DEMO_LIMITS.maxEvents) {
    state.events.splice(0, state.events.length - DEMO_LIMITS.maxEvents);
  }
  return ev;
}

export function recordDemoTmsAction(state, { awb, actionType, payload = {}, response = {}, status = 'succeeded' }) {
  const logicalKey = buildLogicalActionKey({ actionType, awb, payload });
  const existing = state.actions.find((a) => a.logicalKey === logicalKey && a.status === 'succeeded');
  if (existing) {
    return { action: existing, deduplicated: true };
  }
  const now = new Date().toISOString();
  const action = {
    _id: makeDemoId(state, 'act'),
    awb,
    actionType,
    logicalKey,
    idempotencyKey: buildIdempotencyKey(logicalKey),
    status,
    attemptCount: 1,
    payload,
    response: { mock: true, ...response },
    createdAt: now,
    updatedAt: now,
  };
  state.actions.push(action);
  if (state.actions.length > DEMO_LIMITS.maxActions) {
    state.actions.splice(0, state.actions.length - DEMO_LIMITS.maxActions);
  }
  return { action, deduplicated: false };
}

export function findDemoShipment(state, awb) {
  return state.shipments.find((s) => s.awb.toUpperCase() === String(awb || '').trim().toUpperCase()) || null;
}

export function findDemoConversation(state, id) {
  return state.conversations.find((c) => String(c._id) === String(id)) || null;
}

export function findDemoBrand(state, brandKey) {
  const key = normalizeBrandKey(brandKey || '');
  return state.brands.find((b) => b.brandKey === key) || null;
}

export function runDemoTmsSync(state) {
  const startedAt = new Date().toISOString();
  let inserted = 0;
  let skipped = 0;
  const fetched = state.shipments.length + state.remotePendingNdrs.length;

  while (state.remotePendingNdrs.length > 0 && state.shipments.length < DEMO_LIMITS.maxShipments) {
    const raw = state.remotePendingNdrs.shift();
    if (findDemoShipment(state, raw.awb)) {
      skipped += 1;
      continue;
    }
    const ship = {
      _id: makeDemoId(state, 'ship'),
      awb: raw.awb,
      brand: raw.brand,
      brandKey: raw.brandKey,
      customerNameMasked: maskString(raw.customerName),
      failureReason: raw.failureReason,
      city: raw.city,
      pincode: raw.pincode,
      line1: raw.line1,
      landmark: raw.landmark,
      preferredLanguage: raw.language,
      paymentMode: raw.paymentMode,
      codAmount: raw.codAmount,
      status: raw.status,
      ndrStatus: raw.ndrStatus,
      optedOut: raw.optedOut,
      attemptNo: raw.attemptNo,
      lastSyncedAt: startedAt,
      createdAt: startedAt,
      updatedAt: startedAt,
      isDemo: true,
    };
    state.shipments.unshift(ship);
    appendDemoEvent(state, {
      awb: ship.awb,
      eventType: 'ndr_event_received',
      actor: 'tms',
      status: 'recorded',
      details: {
        reasonCode: ship.failureReason,
        paymentMode: ship.paymentMode,
        city: ship.city,
        pincode: ship.pincode,
        language: ship.preferredLanguage,
        provider: 'mock-tms-sandbox',
      },
    });
    inserted += 1;
  }

  skipped += state.shipments.length - inserted;
  state.syncProgress = {
    status: 'completed',
    running: false,
    currentPage: 1,
    totalPages: 1,
    totalRemote: state.shipments.length,
    fetched,
    inserted,
    updated: 0,
    skipped,
    failed: 0,
    remaining: state.remotePendingNdrs.length,
    percentComplete: 100,
    lastCompletedAt: new Date().toISOString(),
    lastError: null,
  };

  return state.syncProgress;
}

export function createDemoBrandRecord(state, { brandKey, brandName, ...fields }, actor = 'demo-evaluator') {
  const key = normalizeBrandKey(brandKey || brandName);
  if (!isValidBrandKey(key)) {
    return { error: 'INVALID_KEY' };
  }
  if (state.brands.some((b) => b.brandKey === key)) {
    return { error: 'EXISTS' };
  }
  if (state.brands.length >= DEMO_LIMITS.maxBrands) {
    return { error: 'LIMIT_REACHED' };
  }
  const rec = {
    _id: makeDemoId(state, 'brand'),
    brandKey: key,
    brandName,
    ...fields,
    noPromiseGuardrailEnabled: true,
    updatedBy: actor,
    updatedAt: new Date().toISOString(),
  };
  state.brands.push(rec);
  return { data: rec };
}
