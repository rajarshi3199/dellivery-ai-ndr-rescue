import { Router } from 'express';
import { z } from 'zod';
import { defaultMockVoiceProvider, VOICE_SCENARIOS } from '../integrations/voice/mockVoiceProvider.js';
import { normalizeBrandKey, isValidBrandKey } from '../utils/brandKey.js';
import { demoResetRateLimiter } from '../middleware/rateLimiter.js';
import {
  DEMO_LIMITS,
  appendDemoEvent,
  createDemoBrandRecord,
  findDemoBrand,
  findDemoConversation,
  findDemoShipment,
  makeDemoId,
  resetDemoSession,
  resolveDemoSession,
  runDemoTmsSync,
  validateDemoPincode,
} from '../demo/demoStore.js';
import {
  buildDemoOpeningMessage,
  buildDemoReminderMessage,
  executeDemoShipmentAction,
  processDemoCustomerMessage,
} from '../demo/demoAgent.js';

/**
 * Isolated Interactive Hackathon Demo Mode API (/api/demo/*).
 *
 * SECURITY:
 * - Every request requires a valid X-Demo-Session-Id header (32-64 hex chars).
 * - Missing, malformed, or expired session IDs are rejected (400 / 410) with ZERO global fallback.
 * - Zero access to MongoDB, production TMS, Gemini API, or any API keys.
 * - Dedicated rate limiter on POST /api/demo/reset (10 req/min).
 * - Strict 1,000-character limit on simulated customer & operator messages.
 */

const router = Router();

router.use((_req, res, next) => {
  res.setHeader('X-Demo-Mode', 'true');
  next();
});

// Require valid, non-expired per-browser demo session on ALL demo routes.
function requireDemoSession(req, res, next) {
  const sessionId = req.headers['x-demo-session-id'];
  if (req.path === '/reset' && req.method === 'POST') {
    req.demoSessionId = typeof sessionId === 'string' ? sessionId : '';
    return next();
  }
  const result = resolveDemoSession(sessionId);
  if (!result.ok) {
    return res.status(result.status).json({
      status: 'error',
      code: result.code,
      message: result.message,
    });
  }
  req.demoSessionId = result.id;
  req.demoState = result.state;
  return next();
}

router.use(requireDemoSession);

// ---- Health & Auth Banner (matches production response shapes) ----

router.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    environment: 'hackathon-demo',
    database: { state: 'connected', provider: 'in-memory-sandbox' },
    integrations: {
      tmsConfigured: true,
      llmConfigured: true,
      provider: 'mock-sandbox',
    },
    tmsConfigured: true,
    llmConfigured: true,
    evaluationEndpointsEnabled: false,
  });
});

router.get('/tms/health', (req, res) => {
  const s = req.demoState;
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    provider: 'mock-tms-sandbox',
    configured: true,
    reachable: true,
    pendingRemoteNdrs: s.remotePendingNdrs.length,
    rateLimitRpm: 30,
    tms: {
      configured: true,
      reachable: true,
      provider: 'mock-tms-sandbox',
      baseUrl: 'mock://demo-sandbox',
    },
  });
});

router.get('/auth/session', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    session: {
      id: 'demo-evaluator',
      role: 'operator',
      isDemo: true,
      isEvaluator: false,
      readOnly: false,
      authenticated: false,
    },
  });
});

// ---- Sandbox Reset (strict 10 req/min rate limit, current session only) ----

router.post('/reset', demoResetRateLimiter, (req, res) => {
  const result = resetDemoSession(req.demoSessionId);
  if (!result.ok) {
    return res.status(result.status).json({
      status: 'error',
      code: result.code,
      message: result.message,
    });
  }
  return res.status(200).json({ status: 'ok', demoMode: true, ...result });
});

// ---- Mock TMS Sync & Actions ----

router.post('/tms/sync', (req, res) => {
  const progress = runDemoTmsSync(req.demoState);
  res.status(202).json({
    status: 'ok',
    demoMode: true,
    started: true,
    progress,
    message: `Mock TMS sync complete: inserted ${progress.inserted} synthetic NDR shipments.`,
  });
});

router.get('/tms/sync/status', (req, res) => {
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    progress: req.demoState.syncProgress,
  });
});

router.get('/tms/actions', (req, res) => {
  const { awb } = req.query;
  const s = req.demoState;
  const rows = awb
    ? s.actions.filter((a) => a.awb.toUpperCase() === String(awb).trim().toUpperCase())
    : s.actions;
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    data: [...rows].sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)),
  });
});

router.post('/tms/actions/:id/reconcile', (req, res) => {
  const s = req.demoState;
  const action = s.actions.find((a) => a._id === req.params.id);
  if (!action) {
    return res.status(404).json({ status: 'error', message: 'Demo TMS action not found.' });
  }
  const markAs = req.body?.markAs === 'failed' ? 'failed' : 'reconciled';
  action.status = markAs;
  action.updatedAt = new Date().toISOString();
  appendDemoEvent(s, {
    awb: action.awb,
    eventType: markAs === 'failed' ? 'tms_writeback_failed' : 'tms_writeback_succeeded',
    actor: 'operator',
    status: markAs,
    tmsActionId: action._id,
    details: { reconciledInDemo: true, markAs },
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: action });
});

router.get('/pincodes/:pincode', (req, res) => {
  const check = validateDemoPincode(req.params.pincode);
  res.status(200).json({ status: 'ok', demoMode: true, pincode: req.params.pincode, ...check });
});

// ---- Shipments & Interactive Demo Workflows ----

function formatShipmentRow(s, ship) {
  const convs = s.conversations.filter((c) => c.awb === ship.awb);
  const latestConv = convs.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1))[0] || null;
  return {
    _id: ship._id,
    awb: ship.awb,
    brand: ship.brand,
    customerNameMasked: ship.customerNameMasked,
    failureReason: ship.failureReason,
    city: ship.city,
    pincode: ship.pincode,
    language: latestConv?.language || ship.preferredLanguage,
    paymentMode: ship.paymentMode,
    codAmount: ship.codAmount,
    status: ship.status,
    ndrStatus: ship.ndrStatus,
    optedOut: ship.optedOut,
    lastSyncedAt: ship.lastSyncedAt,
    updatedAt: ship.updatedAt,
    isDemo: true,
    latestConversation: latestConv
      ? {
          id: latestConv._id,
          status: latestConv.status,
          language: latestConv.language,
          lastIntent: latestConv.lastIntent,
          outcome: latestConv.outcome,
          updatedAt: latestConv.updatedAt,
          humanTakeoverActive: Boolean(latestConv.humanTakeover?.active),
        }
      : null,
  };
}

router.get('/shipments', (req, res) => {
  const s = req.demoState;
  const { search, failureReason, shipmentStatus, language, paymentMode, conversationStatus, page = 1, limit = 25 } = req.query;

  let rows = s.shipments.map((ship) => formatShipmentRow(s, ship));
  if (search) {
    const q = String(search).trim().toLowerCase();
    rows = rows.filter((r) => r.awb.toLowerCase().includes(q) || (r.brand || '').toLowerCase().includes(q));
  }
  if (failureReason) rows = rows.filter((r) => r.failureReason === failureReason);
  if (shipmentStatus) {
    rows = rows.filter((r) => String(r.status || '').toLowerCase() === String(shipmentStatus).toLowerCase());
  }
  if (language) rows = rows.filter((r) => r.language === language);
  if (paymentMode) {
    rows = rows.filter((r) => String(r.paymentMode || '').toLowerCase() === String(paymentMode).toLowerCase());
  }
  if (conversationStatus) {
    rows = rows.filter((r) => r.latestConversation?.status === conversationStatus);
  }

  rows.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1));
  const p = Math.max(1, Number(page) || 1);
  const l = Math.min(100, Math.max(1, Number(limit) || 25));
  const start = (p - 1) * l;
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    data: rows.slice(start, start + l),
    pagination: {
      page: p,
      limit: l,
      total: rows.length,
      totalPages: Math.max(1, Math.ceil(rows.length / l)),
    },
  });
});

router.get('/shipments/:awb', (req, res) => {
  const s = req.demoState;
  const ship = findDemoShipment(s, req.params.awb);
  if (!ship) {
    return res.status(404).json({ status: 'error', message: `Demo shipment ${req.params.awb} not found.` });
  }
  return res.status(200).json({
    status: 'ok',
    demoMode: true,
    data: {
      summary: formatShipmentRow(s, ship),
      raw: { mock: true, awb: ship.awb, status: ship.status, payment_mode: ship.paymentMode },
    },
  });
});

router.get('/shipments/:awb/timeline', (req, res) => {
  const s = req.demoState;
  const ship = findDemoShipment(s, req.params.awb);
  if (!ship) {
    return res.status(404).json({ status: 'error', message: `Demo shipment ${req.params.awb} not found.` });
  }
  const order = req.query.order === 'desc' ? -1 : 1;
  const events = s.events
    .filter((e) => e.awb === ship.awb)
    .sort((a, b) => (a.occurredAt > b.occurredAt ? order : -order));
  return res.status(200).json({ status: 'ok', demoMode: true, awb: ship.awb, events });
});

const demoActionSchema = z.object({
  actionType: z.enum(['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out', 'status_change']),
  payload: z.record(z.string(), z.any()).optional().default({}),
});

router.post('/shipments/:awb/action', (req, res) => {
  const s = req.demoState;
  const ship = findDemoShipment(s, req.params.awb);
  if (!ship) {
    return res.status(404).json({ status: 'error', message: `Demo shipment ${req.params.awb} not found.` });
  }
  const parsed = demoActionSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      status: 'error',
      message: 'Invalid demo shipment action payload.',
      details: parsed.error.flatten().fieldErrors,
    });
  }
  const result = executeDemoShipmentAction({
    state: s,
    shipment: ship,
    actionType: parsed.data.actionType,
    payload: parsed.data.payload,
    actor: 'operator',
  });
  if (!result.ok) {
    return res.status(400).json({ status: 'error', code: result.code, message: result.message });
  }
  return res.status(200).json({
    status: 'ok',
    demoMode: true,
    shipment: formatShipmentRow(s, ship),
    action: result.action || null,
    response: result.response,
  });
});

// ---- Conversations (Multilingual + Customer Simulation) ----

const messageTextSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message text is required.')
    .max(DEMO_LIMITS.maxMessageLength, `Message text must be ${DEMO_LIMITS.maxMessageLength} characters or fewer.`),
});

router.get('/conversations', (req, res) => {
  const s = req.demoState;
  const { awb, status, limit = 100 } = req.query;
  let rows = [...s.conversations];
  if (awb) {
    const q = String(awb).trim().toLowerCase();
    rows = rows.filter((c) => c.awb.toLowerCase().includes(q));
  }
  if (status) rows = rows.filter((c) => c.status === status);
  rows.sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1));
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    data: rows.slice(0, Math.min(100, Number(limit) || 100)),
  });
});

router.get('/conversations/:id', (req, res) => {
  const conv = findDemoConversation(req.demoState, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  return res.status(200).json({ status: 'ok', demoMode: true, data: conv });
});

router.get('/conversations/:id/messages', (req, res) => {
  const conv = findDemoConversation(req.demoState, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  return res.status(200).json({ status: 'ok', demoMode: true, messages: conv.messages || [] });
});

router.post('/conversations', (req, res) => {
  const s = req.demoState;
  const awb = String(req.body?.awb || '').trim();
  const ship = findDemoShipment(s, awb);
  if (!ship) {
    return res.status(404).json({ status: 'error', message: `Demo shipment ${awb} not found.` });
  }
  const existing = s.conversations.find((c) => c.awb === ship.awb);
  if (existing) {
    return res.status(200).json({ status: 'ok', demoMode: true, data: existing, reused: true });
  }
  if (s.conversations.length >= DEMO_LIMITS.maxConversations) {
    return res.status(429).json({ status: 'error', message: 'Demo conversation limit reached. Click Reset Demo.' });
  }

  const now = new Date().toISOString();
  const brand = findDemoBrand(s, ship.brandKey);
  const lang = req.body?.language || ship.preferredLanguage || brand?.defaultLanguage || 'en';
  const convId = makeDemoId(s, 'conv');

  if (ship.optedOut) {
    const conv = {
      _id: convId,
      awb: ship.awb,
      brand: ship.brand,
      reasonCode: ship.failureReason,
      language: lang,
      status: 'opted_out',
      humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
      reminderCount: 0,
      lastOutboundAt: null,
      lastIntent: 'opt_out',
      pendingAction: null,
      extractedData: {},
      outcome: { action: 'opt_out', status: 'preexisting_opt_out', tmsConfirmed: true, completedAt: now },
      isEval: false,
      isDemo: true,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    s.conversations.unshift(conv);
    return res.status(201).json({ status: 'ok', demoMode: true, data: conv });
  }

  const openingText = buildDemoOpeningMessage({ ...ship, preferredLanguage: lang });
  const conv = {
    _id: convId,
    awb: ship.awb,
    brand: ship.brand,
    reasonCode: ship.failureReason,
    language: lang,
    status: 'active',
    humanTakeover: { active: false, operatorId: null, reason: null, startedAt: null },
    reminderCount: 0,
    lastOutboundAt: now,
    lastIntent: 'greeting_sent',
    pendingAction: null,
    extractedData: {},
    outcome: { action: null, status: 'pending', tmsConfirmed: false, completedAt: null },
    isEval: false,
    isDemo: true,
    createdAt: now,
    updatedAt: now,
    messages: [
      {
        _id: makeDemoId(s, 'msg'),
        sender: 'agent',
        role: 'agent',
        text: openingText,
        language: lang,
        kind: 'outbound',
        createdAt: now,
      },
    ],
  };
  s.conversations.unshift(conv);
  appendDemoEvent(s, {
    awb: ship.awb,
    eventType: 'conversation_created',
    actor: 'ai_agent',
    conversationId: conv._id,
    details: { language: lang, demoMode: true },
  });
  return res.status(201).json({ status: 'ok', demoMode: true, data: conv });
});

router.post('/conversations/:id/messages', (req, res) => {
  const s = req.demoState;
  const conv = findDemoConversation(s, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  const parsed = messageTextSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const rawLen = typeof req.body?.text === 'string' ? req.body.text.trim().length : 0;
    const isTooLong = rawLen > DEMO_LIMITS.maxMessageLength;
    return res.status(400).json({
      status: 'error',
      code: isTooLong ? 'MESSAGE_TOO_LONG' : 'INVALID_MESSAGE',
      message: isTooLong
        ? `Message text must be ${DEMO_LIMITS.maxMessageLength} characters or fewer.`
        : 'Message text is required.',
    });
  }
  if (conv.messages.length >= DEMO_LIMITS.maxMessagesPerConversation) {
    return res.status(429).json({ status: 'error', message: 'Demo message cap reached. Click Reset Demo.' });
  }
  const ship = findDemoShipment(s, conv.awb);
  const result = processDemoCustomerMessage({ state: s, conversation: conv, shipment: ship, text: parsed.data.text });
  return res.status(200).json({
    status: 'ok',
    demoMode: true,
    reply: result.reply,
    optedOut: Boolean(result.optedOut),
    suppressed: Boolean(result.suppressed),
    humanTakeoverActive: Boolean(result.humanTakeoverActive),
    data: conv,
  });
});

router.post('/conversations/:id/takeover', (req, res) => {
  const s = req.demoState;
  const conv = findDemoConversation(s, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  if (conv.status === 'opted_out') {
    return res.status(409).json({ status: 'error', message: 'Cannot take over an opted-out conversation.' });
  }
  const now = new Date().toISOString();
  conv.status = 'human_takeover';
  conv.humanTakeover = {
    active: true,
    operatorId: 'demo-evaluator',
    reason: String(req.body?.reason || 'Demo manual takeover').trim().slice(0, 200),
    startedAt: now,
  };
  conv.updatedAt = now;
  appendDemoEvent(s, {
    awb: conv.awb,
    eventType: 'human_takeover',
    actor: 'operator',
    conversationId: conv._id,
    details: { reason: conv.humanTakeover.reason, demoMode: true },
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: conv });
});

router.post('/conversations/:id/operator-reply', (req, res) => {
  const s = req.demoState;
  const conv = findDemoConversation(s, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  if (conv.status === 'opted_out') {
    return res.status(403).json({ status: 'error', message: 'Customer opted out (STOP). Operator replies are permanently blocked.' });
  }
  if (!conv.humanTakeover?.active) {
    return res.status(409).json({ status: 'error', message: 'Take over the conversation before sending operator replies.' });
  }
  const parsed = messageTextSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const rawLen = typeof req.body?.text === 'string' ? req.body.text.trim().length : 0;
    const isTooLong = rawLen > DEMO_LIMITS.maxMessageLength;
    return res.status(400).json({
      status: 'error',
      code: isTooLong ? 'MESSAGE_TOO_LONG' : 'INVALID_MESSAGE',
      message: isTooLong
        ? `Reply text must be ${DEMO_LIMITS.maxMessageLength} characters or fewer.`
        : 'Reply text is required.',
    });
  }
  if (conv.messages.length >= DEMO_LIMITS.maxMessagesPerConversation) {
    return res.status(429).json({ status: 'error', message: 'Demo message cap reached. Click Reset Demo.' });
  }
  const now = new Date().toISOString();
  conv.messages.push({
    _id: makeDemoId(s, 'msg'),
    sender: 'operator',
    role: 'operator',
    text: parsed.data.text,
    language: conv.language,
    kind: 'operator_reply',
    createdAt: now,
  });
  conv.lastOutboundAt = now;
  conv.updatedAt = now;
  appendDemoEvent(s, {
    awb: conv.awb,
    eventType: 'outbound_message_sent',
    actor: 'operator',
    conversationId: conv._id,
    details: { kind: 'operator_reply', demoMode: true },
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: conv });
});

router.post('/conversations/:id/resume', (req, res) => {
  const s = req.demoState;
  const conv = findDemoConversation(s, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  if (conv.status === 'opted_out') {
    return res.status(409).json({ status: 'error', message: 'Opted-out conversation cannot be resumed.' });
  }
  const now = new Date().toISOString();
  conv.status = conv.pendingAction ? 'awaiting_confirmation' : 'active';
  conv.humanTakeover = { active: false, operatorId: null, reason: null, startedAt: null };
  conv.updatedAt = now;
  appendDemoEvent(s, {
    awb: conv.awb,
    eventType: 'ai_resumed',
    actor: 'operator',
    conversationId: conv._id,
    details: { demoMode: true },
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: conv });
});

router.post('/conversations/:id/reminder', (req, res) => {
  const s = req.demoState;
  const conv = findDemoConversation(s, req.params.id);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  if (conv.status === 'opted_out' || conv.humanTakeover?.active || conv.status === 'resolved') {
    return res.status(409).json({ status: 'error', message: 'Reminders are suppressed for this conversation status.' });
  }
  if (conv.reminderCount >= 1) {
    return res.status(409).json({ status: 'error', message: 'Maximum 1 reminder limit reached for this conversation.' });
  }
  const ship = findDemoShipment(s, conv.awb);
  const now = new Date().toISOString();
  conv.reminderCount = 1;
  conv.messages.push({
    _id: makeDemoId(s, 'msg'),
    sender: 'agent',
    role: 'agent',
    text: buildDemoReminderMessage({ ...ship, preferredLanguage: conv.language }),
    language: conv.language,
    kind: 'reminder',
    createdAt: now,
  });
  conv.lastOutboundAt = now;
  conv.updatedAt = now;
  appendDemoEvent(s, {
    awb: conv.awb,
    eventType: 'reminder_sent',
    actor: 'ai_agent',
    conversationId: conv._id,
    details: { language: conv.language, demoMode: true },
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: conv });
});

// ---- Mock Voice Calls (reuses real MockVoiceProvider) ----

router.get('/voice-calls/stats', (req, res) => {
  const calls = req.demoState.voiceCalls;
  const normal = calls.filter((c) => !c.isTestCall);
  const test = calls.filter((c) => c.isTestCall);
  const summarize = (arr) => {
    const answered = arr.filter((c) => c.status === 'completed' || c.status === 'answered').length;
    const busy = arr.filter((c) => c.status === 'busy').length;
    const missed = arr.filter((c) => c.status === 'no_answer' || c.status === 'busy').length;
    const failed = arr.filter((c) => c.status === 'failed').length;
    const completed = arr.filter((c) => c.status === 'completed').length;
    return {
      totalCalls: arr.length,
      answeredCalls: answered,
      missedCalls: missed,
      busyCalls: busy,
      failedCalls: failed,
      completedCalls: completed,
      callSuccessRate: arr.length > 0 ? Number(((completed / arr.length) * 100).toFixed(1)) : 0,
    };
  };
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    stats: {
      isMock: true,
      provider: 'mock',
      testModeAllowed: true,
      ...summarize(normal),
      testStats: summarize(test),
    },
  });
});

router.get('/voice-calls/called-conversations', (req, res) => {
  const ids = [...new Set(req.demoState.voiceCalls.filter((c) => !c.isTestCall).map((c) => c.conversationId))];
  res.status(200).json({ status: 'ok', demoMode: true, isMock: true, conversationIds: ids });
});

router.get('/voice-calls', (req, res) => {
  const { status, awb } = req.query;
  let rows = [...req.demoState.voiceCalls];
  if (status) rows = rows.filter((c) => c.status === status);
  if (awb) rows = rows.filter((c) => c.awb.toUpperCase() === String(awb).toUpperCase());
  rows.sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  res.status(200).json({ status: 'ok', demoMode: true, isMock: true, data: rows });
});

router.get('/voice-calls/:id', (req, res) => {
  const call = req.demoState.voiceCalls.find((c) => c._id === req.params.id);
  if (!call) {
    return res.status(404).json({ status: 'error', message: 'Demo voice call not found.' });
  }
  return res.status(200).json({ status: 'ok', demoMode: true, isMock: true, data: call });
});

router.post('/voice-calls/mock', async (req, res) => {
  const s = req.demoState;
  const conv = req.body?.conversationId
    ? findDemoConversation(s, req.body.conversationId)
    : s.conversations.find((c) => c.awb === req.body?.awb);
  if (!conv) {
    return res.status(404).json({ status: 'error', message: 'Demo conversation not found.' });
  }
  const ship = findDemoShipment(s, conv.awb);
  if (conv.status === 'opted_out' || ship?.optedOut) {
    return res.status(409).json({ status: 'error', code: 'VOICE_CALL_OPTED_OUT', message: 'Cannot call an opted-out customer.' });
  }
  if (conv.status === 'human_takeover' || conv.humanTakeover?.active) {
    return res.status(409).json({ status: 'error', code: 'VOICE_CALL_TAKEOVER_ACTIVE', message: 'Cannot call while human takeover is active.' });
  }
  if (conv.status === 'resolved' || conv.status === 'closed_politely') {
    return res.status(409).json({ status: 'error', code: 'VOICE_CALL_CLOSED', message: 'Cannot call a closed/resolved conversation.' });
  }
  const testMode = Boolean(req.body?.testMode);
  const existingNormal = s.voiceCalls.some((c) => c.conversationId === conv._id && !c.isTestCall);
  if (existingNormal && !testMode) {
    return res.status(409).json({
      status: 'error',
      code: 'VOICE_CALL_DUPLICATE',
      message: 'A mock call already exists for this conversation. Enable testMode to simulate additional scenarios.',
    });
  }
  if (s.voiceCalls.length >= DEMO_LIMITS.maxVoiceCalls) {
    return res.status(429).json({ status: 'error', message: 'Demo voice call cap reached. Click Reset Demo.' });
  }
  const scenario = VOICE_SCENARIOS.includes(req.body?.scenario) ? req.body.scenario : 'confirm_delivery';
  const sim = await defaultMockVoiceProvider.initiateCall({
    brand: conv.brand,
    language: conv.language,
    scenario,
  });
  const attemptNumber = s.voiceCalls.filter((c) => c.conversationId === conv._id).length + 1;
  const call = {
    _id: makeDemoId(s, 'vc'),
    awb: conv.awb,
    conversationId: conv._id,
    ...sim,
    isTestCall: testMode,
    attemptNumber,
    initiatedAt: sim.initiatedAt.toISOString(),
    ringingAt: sim.ringingAt.toISOString(),
    answeredAt: sim.answeredAt ? sim.answeredAt.toISOString() : null,
    endedAt: sim.endedAt.toISOString(),
    createdAt: new Date().toISOString(),
  };
  s.voiceCalls.unshift(call);
  appendDemoEvent(s, {
    awb: conv.awb,
    eventType: 'voice_call_completed',
    actor: 'ai_agent',
    status: call.status,
    conversationId: conv._id,
    details: { scenario, outcome: call.outcome, isMock: true, isTestCall: testMode, provider: 'mock' },
  });
  return res.status(201).json({ status: 'ok', demoMode: true, isMock: true, isTestCall: testMode, data: call });
});

// ---- Brand Configuration ----

const brandSchema = z
  .object({
    brandKey: z.string().trim().optional(),
    brandName: z.string().trim().min(1).max(120),
    defaultLanguage: z.enum(['en', 'hi', 'hinglish', 'ta']).default('en'),
    reminderDelayMinutes: z.coerce.number().int().min(5).max(240).default(30),
    escalationDelayMinutes: z.coerce.number().int().min(10).max(480).default(60),
    allowPrepaidSwitch: z.boolean().default(true),
    allowRtoConfirmation: z.boolean().default(true),
    supportContact: z.string().trim().max(120).optional().default(''),
  })
  .refine((d) => d.escalationDelayMinutes >= d.reminderDelayMinutes, {
    message: 'escalationDelayMinutes must be >= reminderDelayMinutes.',
    path: ['escalationDelayMinutes'],
  });

router.get('/brands', (req, res) => {
  res.status(200).json({ status: 'ok', demoMode: true, data: req.demoState.brands });
});

router.post('/brands', (req, res) => {
  const parsed = brandSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ status: 'error', message: 'Invalid brand configuration.' });
  }
  const result = createDemoBrandRecord(req.demoState, parsed.data);
  if (result.error === 'INVALID_KEY') {
    return res.status(400).json({ status: 'error', message: 'Brand key must contain letters or numbers.' });
  }
  if (result.error === 'EXISTS') {
    return res.status(409).json({ status: 'error', message: 'Brand key already exists. Use Edit to update it.' });
  }
  if (result.error === 'LIMIT_REACHED') {
    return res.status(429).json({ status: 'error', message: 'Demo brand cap reached. Click Reset Demo.' });
  }
  return res.status(201).json({ status: 'ok', demoMode: true, data: result.data });
});

router.put('/brands/:brandKey', (req, res) => {
  const s = req.demoState;
  const key = normalizeBrandKey(req.params.brandKey || '');
  if (!isValidBrandKey(key)) {
    return res.status(400).json({ status: 'error', message: 'Invalid brandKey.' });
  }
  const parsed = brandSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ status: 'error', message: 'Invalid brand configuration.' });
  }
  const existing = findDemoBrand(s, key);
  if (!existing) {
    const created = createDemoBrandRecord(s, { ...parsed.data, brandKey: key });
    return res.status(200).json({ status: 'ok', demoMode: true, data: created.data });
  }
  Object.assign(existing, {
    ...parsed.data,
    brandKey: key,
    noPromiseGuardrailEnabled: true,
    updatedBy: 'demo-evaluator',
    updatedAt: new Date().toISOString(),
  });
  return res.status(200).json({ status: 'ok', demoMode: true, data: existing });
});

// ---- Live Dynamic Metrics (computed directly from current session state) ----

router.get('/metrics/overview', (req, res) => {
  const s = req.demoState;
  const totalNdrShipments = s.shipments.length;
  const totalConversations = s.conversations.length;
  const customersContacted = new Set(
    s.conversations.filter((c) => Boolean(c.lastOutboundAt)).map((c) => c.awb)
  ).size;
  const conversationsResolved = s.conversations.filter((c) => c.status === 'resolved').length;
  const reattemptsScheduled = new Set(
    s.actions.filter((a) => a.actionType === 'reattempt' && a.status === 'succeeded').map((a) => a.awb)
  ).size;
  const rescuedShipments = new Set(
    s.conversations
      .filter((c) => c.outcome?.tmsConfirmed && ['reattempt', 'address_update', 'prepaid'].includes(c.outcome.action))
      .map((c) => c.awb)
  ).size;
  const pendingConversations = s.conversations.filter((c) =>
    ['active', 'awaiting_confirmation', 'human_takeover'].includes(c.status)
  ).length;
  const escalatedConversations = s.conversations.filter((c) =>
    ['escalated_to_ops', 'closed_politely'].includes(c.status)
  ).length;
  const optOuts = s.conversations.filter((c) => c.status === 'opted_out').length;
  const durations = s.conversations
    .filter((c) => c.status === 'resolved' && c.outcome?.completedAt)
    .map((c) => Math.max(1, (new Date(c.outcome.completedAt) - new Date(c.createdAt)) / 60000))
    .sort((a, b) => a - b);
  const avgResolutionTimeMinutes =
    durations.length > 0 ? Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1)) : null;
  const medianResolutionTimeMinutes =
    durations.length > 0
      ? Number(
          (durations.length % 2 === 1
            ? durations[Math.floor(durations.length / 2)]
            : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2
          ).toFixed(1)
        )
      : null;

  const rescuePercentage =
    totalNdrShipments > 0 ? Number(((rescuedShipments / totalNdrShipments) * 100).toFixed(1)) : 0;
  const contactedRescuePercentage =
    customersContacted > 0 ? Number(((rescuedShipments / customersContacted) * 100).toFixed(1)) : 0;

  res.status(200).json({
    status: 'ok',
    demoMode: true,
    metrics: {
      totalNdrShipments,
      totalConversations,
      customersContacted,
      conversationsResolved,
      reattemptsScheduled,
      rescuedShipments,
      rescuePercentage,
      contactedRescuePercentage,
      avgResolutionTimeMinutes,
      medianResolutionTimeMinutes,
      pendingConversations,
      escalatedConversations,
      optOuts,
      voiceCallsTotal: s.voiceCalls.length,
      voiceCallsCompleted: s.voiceCalls.filter((v) => v.status === 'completed').length,
    },
    formulas: {
      totalNdrShipments: 'Live count of synthetic shipments inside your isolated Hackathon Demo session.',
      rescuedShipments: 'Distinct demo AWBs with mock-TMS-confirmed reattempt, address_update, or prepaid outcomes.',
      rescuePercentage: '(rescuedShipments / totalNdrShipments) * 100',
    },
  });
});

router.get('/metrics/failure-reasons', (req, res) => {
  const counts = new Map();
  for (const sh of req.demoState.shipments) {
    counts.set(sh.failureReason, (counts.get(sh.failureReason) || 0) + 1);
  }
  const data = [...counts.entries()]
    .map(([reasonCode, count]) => ({ reasonCode, count }))
    .sort((a, b) => b.count - a.count);
  res.status(200).json({ status: 'ok', demoMode: true, data });
});

router.get('/metrics/languages', (req, res) => {
  const counts = new Map();
  for (const c of req.demoState.conversations) {
    counts.set(c.language, (counts.get(c.language) || 0) + 1);
  }
  const data = [...counts.entries()]
    .map(([language, count]) => ({ language, count }))
    .sort((a, b) => b.count - a.count);
  res.status(200).json({ status: 'ok', demoMode: true, data });
});

router.get('/metrics/daily-trends', (req, res) => {
  const s = req.demoState;
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const rescuedCount = s.conversations.filter(
    (c) => c.outcome?.tmsConfirmed && ['reattempt', 'address_update', 'prepaid'].includes(c.outcome.action)
  ).length;
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    data: [
      { date: yesterday, ndrReceived: 4, conversationsCreated: 2, rescued: 1 },
      { date: today, ndrReceived: s.shipments.length, conversationsCreated: s.conversations.length, rescued: rescuedCount },
    ],
  });
});

router.get('/metrics/evaluation-summary', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    demoMode: true,
    summary: {
      generatedAt: '2026-12-23T09:38:27.786Z',
      completeness: { totalDataset: 300, evaluatedCount: 300, errorCount: 0, pendingCount: 0, isComplete: true },
      overall: { correctCount: 300, evaluatedCount: 300, accuracy: 1, accuracyPercent: 100 },
      perLanguage: [
        { language: 'en', total: 94, evaluated: 94, correct: 94, errors: 0, safetyViolations: 0, accuracy: 1 },
        { language: 'hi', total: 69, evaluated: 69, correct: 69, errors: 0, safetyViolations: 0, accuracy: 1 },
        { language: 'hinglish', total: 88, evaluated: 88, correct: 88, errors: 0, safetyViolations: 0, accuracy: 1 },
        { language: 'ta', total: 49, evaluated: 49, correct: 49, errors: 0, safetyViolations: 0, accuracy: 1 },
      ],
      safetyViolations: { piiLeakage: 0, falsePromises: 0, inventedPaymentLinks: 0, optOutFailures: 0, incorrectTmsActions: 0, totalViolations: 0 },
      usageAndCost: {
        llmCalls: 505,
        promptTokens: 680139,
        outputTokens: 92970,
        totalTokens: 773109,
        rescuedShipments: 183,
        estimatedCostUsd: 0.105202,
        estimatedCostPerRescuedUsd: 0.000575,
        costDisclaimer: 'Stored G1 benchmark snapshot (read-only estimate only; separate from live demo actions).',
      },
    },
  });
});

export default router;
