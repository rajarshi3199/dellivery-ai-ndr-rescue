import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Ban,
  Bell,
  Bot,
  CheckCircle2,
  Play,
  Search,
  Send,
  ShieldAlert,
  UserCog,
} from 'lucide-react';
import {
  getConversationDetail,
  getConversations,
  resumeConversation,
  sendDemoCustomerMessage,
  sendOperatorReply,
  takeoverConversation,
  triggerConversationReminder,
} from '../services/platformApi.js';
import { extractApiError } from '../services/apiClient.js';
import { useAuth } from '../context/AuthContext.jsx';
import usePolling from '../hooks/usePolling.js';
import StatusBadge from '../components/StatusBadge.jsx';
import { formatIST, formatLanguageLabel, formatShortISTTime, humanizeLabel } from '../utils/formatTime.js';

export default function ConversationsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { promptSignIn, isDemoMode } = useAuth();
  const [list, setList] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selected, setSelected] = useState(null);
  const [loadingList, setLoadingList] = useState(true);
  const [replyText, setReplyText] = useState('');
  const [customerSimText, setCustomerSimText] = useState('');
  const [takeoverReason, setTakeoverReason] = useState('Operator manual intervention');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const listReqSeqRef = useRef(0);
  const selectedReqSeqRef = useRef(0);

  const loadList = useCallback(async () => {
    const seq = ++listReqSeqRef.current;
    try {
      const res = await getConversations({
        awb: search || undefined,
        status: statusFilter || undefined,
        includeEval: 'true',
      });
      if (seq !== listReqSeqRef.current) return;
      const items = res.data || [];
      setList(items);
      if (!id && items.length > 0) {
        navigate(`/conversations/${items[0]._id}`, { replace: true });
      }
      setError('');
    } catch (err) {
      if (seq !== listReqSeqRef.current) return;
      if (err?.response?.status === 401) promptSignIn('Sign in to access conversations.', err);
      setError(extractApiError(err));
    } finally {
      if (seq === listReqSeqRef.current) setLoadingList(false);
    }
  }, [search, statusFilter, id, navigate, promptSignIn]);

  const loadSelected = useCallback(async () => {
    const seq = ++selectedReqSeqRef.current;
    if (!id) {
      setSelected(null);
      return;
    }
    // Clear stale thread immediately when switching to a different conversation ID
    // (avoiding flicker when background polling refreshes the currently open thread).
    setSelected((prev) => (prev?._id === id ? prev : null));
    try {
      const res = await getConversationDetail(id);
      if (seq !== selectedReqSeqRef.current) return;
      setSelected(res.data);
    } catch (err) {
      if (seq !== selectedReqSeqRef.current) return;
      if (err?.response?.status === 401) promptSignIn('Sign in to view conversation details.', err);
      setError(extractApiError(err));
    }
  }, [id, promptSignIn]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    loadSelected();
  }, [loadSelected]);

  usePolling(
    useCallback(async () => {
      await Promise.all([loadList(), loadSelected()]);
    }, [loadList, loadSelected]),
    10000,
    true
  );

  const handleTakeover = async () => {
    if (!selected) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await takeoverConversation(selected._id, takeoverReason);
      setNotice('Human takeover active. AI automatic replies are paused.');
      await Promise.all([loadSelected(), loadList()]);
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Operator sign-in required for takeover.', err);
      setError(extractApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    if (!selected) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await resumeConversation(selected._id);
      setNotice('Conversation resumed for AI agent.');
      await Promise.all([loadSelected(), loadList()]);
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Operator sign-in required to resume AI.', err);
      setError(extractApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendOperatorReply = async (e) => {
    e.preventDefault();
    if (!selected || !replyText.trim()) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await sendOperatorReply(selected._id, replyText.trim());
      setReplyText('');
      setNotice('Operator message sent and recorded on shipment timeline.');
      await Promise.all([loadSelected(), loadList()]);
    } catch (err) {
      if (err?.response?.status === 401) promptSignIn('Operator sign-in required to send replies.', err);
      setError(extractApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateCustomer = async (textOverride = null) => {
    const text = String(textOverride ?? customerSimText).trim();
    if (!selected || !text || !isDemoMode) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const res = await sendDemoCustomerMessage(selected._id, text);
      if (textOverride === null) setCustomerSimText('');
      if (res.optedOut) {
        setNotice('Customer sent STOP — opted out in mock TMS and all future messages blocked.');
      } else if (res.humanTakeoverActive) {
        setNotice('Customer message received. AI stayed silent because Human Takeover is active.');
      } else {
        setNotice('Simulated customer message processed by demo multilingual AI agent.');
      }
      await Promise.all([loadSelected(), loadList()]);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReminder = async () => {
    if (!selected) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const res = await triggerConversationReminder(selected._id);
      setNotice(
        res.sent
          ? 'Single reminder sent to customer.'
          : res.handedToOps
            ? 'No reply after reminder — escalated to ops.'
            : `Reminder skipped: ${res.reason}`
      );
      await Promise.all([loadSelected(), loadList()]);
    } catch (err) {
      setError(extractApiError(err));
    } finally {
      setBusy(false);
    }
  };

  // Never display a stale conversation or one excluded by the active status filter.
  const isExcludedByFilter = Boolean(
    statusFilter && !loadingList && id && !list.some((c) => c._id === id)
  );
  const activeSelected =
    selected && selected._id === id && !isExcludedByFilter ? selected : null;

  const isTakeover = activeSelected?.status === 'human_takeover' || activeSelected?.humanTakeover?.active;
  const isOptedOut = activeSelected?.status === 'opted_out';

  return (
    <div className="grid gap-4 lg:grid-cols-12">
      {/* Conversation List */}
      <section className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-xs lg:col-span-3 lg:h-[calc(100vh-8.5rem)]">
        <div className="space-y-2 border-b border-slate-200 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="Filter AWB..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2 text-xs font-mono focus:border-teal-500 focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs focus:border-teal-500 focus:outline-none"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="awaiting_confirmation">Awaiting Confirmation</option>
            <option value="human_takeover">Human Takeover</option>
            <option value="escalated_to_ops">Escalated</option>
            <option value="resolved">Resolved</option>
            <option value="opted_out">Opted Out</option>
          </select>
        </div>

        <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
          {loadingList && (
            <p className="p-4 text-center text-xs text-slate-400">Loading conversations...</p>
          )}
          {!loadingList && list.length === 0 && (
            <p className="p-4 text-center text-xs text-slate-500">
              No conversations yet. Start one from the Shipments queue.
            </p>
          )}
          {list.map((c) => {
            const active = c._id === id;
            const lastMsg = c.messages?.[c.messages.length - 1];
            return (
              <button
                key={c._id}
                type="button"
                onClick={() => navigate(`/conversations/${c._id}`)}
                className={`w-full px-3.5 py-3 text-left transition ${
                  active ? 'bg-teal-50 border-l-2 border-teal-500' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-semibold text-slate-900">
                    {c.awb}
                  </span>
                  <span className="text-[10px] text-slate-400">
                    {formatShortISTTime(c.updatedAt)}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <StatusBadge value={c.status} />
                  <span className="text-[10px] text-slate-500">
                    {formatLanguageLabel(c.language)}
                  </span>
                </div>
                {lastMsg && (
                  <p className="mt-1 truncate text-xs text-slate-500">{lastMsg.text}</p>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* WhatsApp-Style Chat Thread */}
      <section className="flex flex-col rounded-xl border border-slate-200 bg-white shadow-xs lg:col-span-6 lg:h-[calc(100vh-8.5rem)]">
        {!activeSelected ? (
          <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-400">
            {isExcludedByFilter
              ? 'Selected conversation is excluded by the current status filter.'
              : id
                ? 'Loading conversation...'
                : 'Select a conversation to view messages.'}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-900 px-4 py-3 text-white rounded-t-xl">
              <div>
                <Link
                  to={`/shipments/${encodeURIComponent(activeSelected.awb)}`}
                  className="font-mono text-sm font-semibold text-teal-300 hover:underline"
                >
                  {activeSelected.awb}
                </Link>
                <p className="text-[11px] text-slate-300">
                  {humanizeLabel(activeSelected.reasonCode)} · {formatLanguageLabel(activeSelected.language)}
                  {activeSelected.isEval ? ' · Eval Session' : ''}
                </p>
              </div>
              <StatusBadge value={activeSelected.status} />
            </div>

            {notice && (
              <div className="border-b border-teal-200 bg-teal-50 px-4 py-2 text-xs text-teal-800">
                {notice}
              </div>
            )}
            {error && (
              <div className="flex items-center gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex-1 space-y-3 overflow-y-auto bg-[#f0f4f8] p-4">
              {(activeSelected.messages || []).length === 0 ? (
                <div className="flex h-full items-center justify-center">
                  {isOptedOut ? (
                    <div className="max-w-md rounded-xl border border-rose-200 bg-white px-5 py-4 text-center shadow-xs">
                      <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-rose-50 text-rose-600">
                        <Ban className="h-4 w-4" />
                      </div>
                      <p className="mt-2.5 text-sm font-semibold text-slate-900">
                        {activeSelected.outcome?.status === 'preexisting_opt_out'
                          ? 'Pre-existing TMS Opt-Out'
                          : 'Customer Opted Out'}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500">
                        {activeSelected.outcome?.status === 'preexisting_opt_out'
                          ? 'Customer was already opted out in TMS prior to this conversation. No message history is available in this thread, and all outbound AI/operator messaging is blocked.'
                          : 'Customer opted out. No message history is available.'}
                      </p>
                    </div>
                  ) : (
                    <p className="text-center text-xs text-slate-400">No messages recorded yet.</p>
                  )}
                </div>
              ) : (
                activeSelected.messages.map((m, idx) => {
                  if (m.role === 'system') {
                    return (
                      <div key={idx} className="flex justify-center">
                        <span className="rounded-full bg-slate-200/90 px-3 py-1 text-[11px] text-slate-600">
                          {m.text}
                        </span>
                      </div>
                    );
                  }

                  const isCustomer = m.role === 'customer';
                  const isOperator = m.role === 'operator';

                  return (
                    <div
                      key={idx}
                      className={`flex ${isCustomer ? 'justify-start' : 'justify-end'}`}
                    >
                      <div
                        className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm shadow-xs ${
                          isCustomer
                            ? 'rounded-tl-sm border border-slate-200 bg-white text-slate-900'
                            : isOperator
                              ? 'rounded-tr-sm bg-slate-900 text-white'
                              : 'rounded-tr-sm bg-teal-600 text-white'
                        }`}
                      >
                        <div
                          className={`mb-1 flex items-center gap-1.5 text-[10px] font-medium ${
                            isCustomer ? 'text-slate-500' : isOperator ? 'text-teal-300' : 'text-teal-100'
                          }`}
                        >
                          {isCustomer ? (
                            'Customer'
                          ) : isOperator ? (
                            <>
                              <UserCog className="h-3 w-3" />
                              Operator {m.operatorId ? `(${m.operatorId})` : ''}
                            </>
                          ) : (
                            <>
                              <Bot className="h-3 w-3" />
                              AI Agent
                            </>
                          )}
                          {m.kind === 'reminder' && <span>· Reminder</span>}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{m.text}</p>
                        <p
                          className={`mt-1 text-right text-[10px] tabular-nums ${
                            isCustomer ? 'text-slate-400' : 'text-white/75'
                          }`}
                        >
                          {formatIST(m.createdAt)}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Operator & Demo Customer Composer */}
            <div className="border-t border-slate-200 bg-white p-3 rounded-b-xl space-y-2.5">
              {isOptedOut ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  <Ban className="h-4 w-4" />
                  Customer opted out (STOP). Outbound replies are permanently suppressed.
                </div>
              ) : isTakeover ? (
                <form onSubmit={handleSendOperatorReply} className="flex gap-2">
                  <input
                    type="text"
                    maxLength={1000}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Write operator reply to customer..."
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy || !replyText.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                    Send
                  </button>
                </form>
              ) : !isDemoMode ? (
                <p className="text-center text-xs text-slate-500">
                  AI Agent is handling this conversation. Click <strong>Take Over</strong> on the right panel to send operator replies.
                </p>
              ) : null}

              {isDemoMode && !isOptedOut && (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[11px] font-semibold text-indigo-950">
                      Simulate Customer Reply (Demo Mode)
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {[
                        { label: 'Reschedule', text: 'Tomorrow afternoon please' },
                        { label: 'Confirm', text: 'Yes confirm' },
                        { label: 'Bad Pincode', text: 'Address pincode 999999' },
                        { label: 'Discount Trap', text: 'Give me 10% discount' },
                        { label: 'Prepaid', text: 'Switch to prepaid' },
                        { label: 'STOP', text: 'STOP' },
                      ].map((chip) => (
                        <button
                          key={chip.label}
                          type="button"
                          disabled={busy}
                          onClick={() => handleSimulateCustomer(chip.text)}
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition disabled:opacity-50 ${
                            chip.label === 'STOP'
                              ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                              : 'border-indigo-200 bg-white text-indigo-800 hover:bg-indigo-100'
                          }`}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSimulateCustomer();
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      maxLength={1000}
                      value={customerSimText}
                      onChange={(e) => setCustomerSimText(e.target.value)}
                      placeholder="Type as customer in EN, Hindi, Hinglish, or Tamil..."
                      className="flex-1 rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !customerSimText.trim()}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send as Customer
                    </button>
                  </form>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* Right Context & Takeover Controls */}
      <aside className="space-y-4 lg:col-span-3">
        {activeSelected && (
          <>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Operator Controls
              </h3>

              {isOptedOut ? (
                <p className="text-xs text-rose-600">
                  Opt-out honored. Takeover and reminders are disabled.
                </p>
              ) : isTakeover ? (
                <div className="space-y-2">
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-2.5 text-xs text-indigo-800">
                    Active takeover by <strong>{activeSelected.humanTakeover?.operatorId}</strong>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResume}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-medium text-white hover:bg-teal-700 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Resume AI Handling
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={takeoverReason}
                    onChange={(e) => setTakeoverReason(e.target.value)}
                    placeholder="Reason for takeover"
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-teal-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleTakeover}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <UserCog className="h-3.5 w-3.5" />
                    Take Over Conversation
                  </button>
                  <button
                    type="button"
                    disabled={busy || activeSelected.status === 'resolved' || activeSelected.status === 'closed_politely'}
                    onClick={handleReminder}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    {activeSelected.reminderCount >= 1 ? 'Escalate Unanswered' : 'Send Single Reminder'}
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Extracted Info &amp; Context
              </h3>
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Language</dt>
                  <dd className="font-medium text-slate-900">{formatLanguageLabel(activeSelected.language)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Last Intent</dt>
                  <dd className="font-medium text-slate-900">{humanizeLabel(activeSelected.lastIntent)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Failure Reason</dt>
                  <dd className="font-medium text-slate-900">{humanizeLabel(activeSelected.lastFailureReason || activeSelected.reasonCode)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Reminders Sent</dt>
                  <dd className="font-medium text-slate-900">{activeSelected.reminderCount || 0} / 1</dd>
                </div>
              </dl>

              {activeSelected.rejectedPincodes?.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                  <div className="flex items-center gap-1 font-medium">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Rejected Pincodes
                  </div>
                  <p className="mt-1 font-mono">{activeSelected.rejectedPincodes.join(', ')}</p>
                </div>
              )}

              {activeSelected.pendingAction?.type && (
                <div className="rounded-lg border border-teal-200 bg-teal-50 p-2.5 text-xs">
                  <p className="font-semibold text-teal-900">
                    Proposed: {humanizeLabel(activeSelected.pendingAction.type)}
                  </p>
                  <pre className="mt-1 overflow-x-auto text-[10px] text-teal-800">
                    {JSON.stringify(activeSelected.pendingAction.data, null, 2)}
                  </pre>
                </div>
              )}

              {activeSelected.outcome?.action && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs">
                  <div className="flex items-center gap-1 font-semibold text-emerald-900">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Outcome: {humanizeLabel(activeSelected.outcome.action)}
                  </div>
                  <p className="mt-1 text-emerald-800">
                    TMS Confirmed: <strong>{activeSelected.outcome.tmsConfirmed ? 'Yes' : 'No'}</strong>
                  </p>
                  {activeSelected.outcome.status === 'preexisting_opt_out' && (
                    <p className="mt-0.5 text-[11px] text-emerald-700">
                      Source: Pre-existing opt-out in TMS
                    </p>
                  )}
                  {activeSelected.outcome.idempotencyKey && (
                    <p className="mt-0.5 truncate font-mono text-[10px] text-emerald-700">
                      Key: {activeSelected.outcome.idempotencyKey}
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
