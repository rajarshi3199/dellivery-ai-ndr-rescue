import apiClient from './apiClient.js';

export async function getSystemHealth() {
  const [health, tms] = await Promise.all([
    apiClient.get('/health'),
    apiClient.get('/tms/health'),
  ]);
  return { health: health.data, tms: tms.data };
}

export async function triggerTmsSync(payload = { status: 'open', resume: true, background: true }) {
  // Generous timeout handles Render free-tier cold starts; sync itself runs in the background (202).
  const res = await apiClient.post('/tms/sync', payload, { timeout: 45000 });
  return res.data;
}

export async function getTmsSyncStatus(status = 'open') {
  const res = await apiClient.get('/tms/sync/status', { params: { status }, timeout: 45000 });
  return res.data;
}

export async function getTmsActions(params = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v !== null && v !== undefined) clean[k] = v;
  }
  const res = await apiClient.get('/tms/actions', { params: clean });
  return res.data;
}

export async function reconcileTmsAction(id, payload = {}) {
  const res = await apiClient.post(`/tms/actions/${encodeURIComponent(id)}/reconcile`, payload);
  return res.data;
}

export async function getOverviewMetrics({ includeEval = false } = {}) {
  const res = await apiClient.get('/metrics/overview', { params: { includeEval } });
  return res.data;
}

export async function getFailureReasonMetrics({ includeEval = false } = {}) {
  const res = await apiClient.get('/metrics/failure-reasons', { params: { includeEval } });
  return res.data;
}

export async function getLanguageMetrics({ includeEval = false } = {}) {
  const res = await apiClient.get('/metrics/languages', { params: { includeEval } });
  return res.data;
}

export async function getDailyTrendsMetrics({ days = 14, includeEval = false } = {}) {
  const res = await apiClient.get('/metrics/daily-trends', { params: { days, includeEval } });
  return res.data;
}

export async function getEvaluationSummary() {
  const res = await apiClient.get('/metrics/evaluation-summary');
  return res.data;
}

export async function getShipments(params = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v !== null && v !== undefined) clean[k] = v;
  }
  const res = await apiClient.get('/shipments', { params: clean });
  return res.data;
}

export async function getShipmentDetail(awb, { refresh = false } = {}) {
  const res = await apiClient.get(`/shipments/${encodeURIComponent(awb)}`, {
    params: refresh ? { refresh: 'true' } : undefined,
  });
  return res.data;
}

export async function getShipmentTimeline(awb, { order = 'asc', refresh = false } = {}) {
  const res = await apiClient.get(`/shipments/${encodeURIComponent(awb)}/timeline`, {
    params: { order, ...(refresh ? { refresh: 'true' } : {}) },
  });
  return res.data;
}

export async function getConversations(params = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v !== null && v !== undefined) clean[k] = v;
  }
  const res = await apiClient.get('/conversations', { params: clean });
  return res.data;
}

export async function getConversationDetail(id) {
  const res = await apiClient.get(`/conversations/${encodeURIComponent(id)}`);
  return res.data;
}

export async function getConversationMessages(id) {
  const res = await apiClient.get(`/conversations/${encodeURIComponent(id)}/messages`);
  return res.data;
}

export async function startConversation(awb) {
  const res = await apiClient.post('/conversations', { awb });
  return res.data;
}

export async function takeoverConversation(id, reason = 'Operator manual takeover') {
  const res = await apiClient.post(`/conversations/${encodeURIComponent(id)}/takeover`, { reason });
  return res.data;
}

export async function sendOperatorReply(id, text) {
  const res = await apiClient.post(`/conversations/${encodeURIComponent(id)}/operator-reply`, { text });
  return res.data;
}

export async function resumeConversation(id) {
  const res = await apiClient.post(`/conversations/${encodeURIComponent(id)}/resume`);
  return res.data;
}

export async function triggerConversationReminder(id) {
  const res = await apiClient.post(`/conversations/${encodeURIComponent(id)}/reminder`);
  return res.data;
}

export async function getBrands() {
  const res = await apiClient.get('/brands');
  return res.data;
}

export async function createBrandConfig(payload) {
  const res = await apiClient.post('/brands', payload);
  return res.data;
}

export async function saveBrandConfig(brandKey, payload) {
  const res = await apiClient.put(`/brands/${encodeURIComponent(brandKey)}`, payload);
  return res.data;
}

export async function getVoiceCallStats() {
  const res = await apiClient.get('/voice-calls/stats');
  return res.data;
}

export async function getVoiceCalls(params = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v !== null && v !== undefined) clean[k] = v;
  }
  const res = await apiClient.get('/voice-calls', { params: clean });
  return res.data;
}

export async function getCalledConversationIds() {
  const res = await apiClient.get('/voice-calls/called-conversations');
  return res.data;
}

export async function getVoiceCallDetail(id) {
  const res = await apiClient.get(`/voice-calls/${encodeURIComponent(id)}`);
  return res.data;
}

export async function initiateMockVoiceCall(payload) {
  const res = await apiClient.post('/voice-calls/mock', payload);
  return res.data;
}

// Explicitly scoped to /demo/* so demo workflows can never hit production write endpoints.
export async function executeDemoShipmentAction(awb, actionType, payload = {}) {
  const res = await apiClient.post(
    `/demo/shipments/${encodeURIComponent(awb)}/action`,
    { actionType, payload },
    { _skipDemoPrefix: true }
  );
  return res.data;
}

export async function sendDemoCustomerMessage(conversationId, text) {
  const res = await apiClient.post(
    `/demo/conversations/${encodeURIComponent(conversationId)}/messages`,
    { text },
    { _skipDemoPrefix: true }
  );
  return res.data;
}
