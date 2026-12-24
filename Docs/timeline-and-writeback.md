# M4: TMS Write-Back, Shipment Timeline & Automatic Reminder Worker

## 1. Timeline Architecture

All shipment lifecycle events are written to the append-only MongoDB collection backing `ShipmentEvent` (`Backend/src/models/ShipmentEvent.js`) through the single helper `recordTimelineEvent()` (`Backend/src/services/timelineService.js`).

- **Append-only immutability:** Writes use `updateOne({ dedupeKey }, { $setOnInsert: ... }, { upsert: true })`. Historical events are never overwritten or mutated.
- **Duplicate prevention:** Every event computes a deterministic `dedupeKey` (unique index) so retries, re-polls, and repeated triggers safely no-op.
- **UTC ordering:** Every event persists a UTC `Date` in `occurredAt` alongside Mongoose `createdAt`. Queries sort deterministically by `{ occurredAt, createdAt, _id }` (`order=asc` default, `?order=desc` supported).
- **PII protection:** `maskPii()` sanitizes `details` (and `rawPayload` for non-poll events) before persisting to MongoDB or logging.
- **Attempted vs. succeeded distinction:** Request intents (`*_requested`), TMS successes (`tms_writeback_succeeded`), TMS failures/ambiguous outcomes (`tms_writeback_failed` with `status: "failed" | "ambiguous"`), and customer confirmations (`customer_confirmation_sent`) are distinct event types.

---

## 2. Event Schema (`ShipmentEvent`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `dedupeKey` | `String` (unique) | Idempotency key preventing duplicate event inserts |
| `awb` | `String` (indexed) | Shipment Air Waybill identifier |
| `eventType` | `String` (indexed) | One of the canonical `TIMELINE_EVENTS` values |
| `source` | `String` | Detailed emitter (`customer`, `ai_agent`, `tms`, `operator`, or preserved M2 poll/timeline/local sources) |
| `actor` | `String` | Normalized source: `customer \| ai_agent \| tms \| operator` |
| `status` | `String \| null` | Event-specific state (`sent`, `succeeded`, `failed`, `ambiguous`, `serviceable`, etc.) |
| `occurredAt` | `Date` (UTC) | Authoritative UTC event timestamp |
| `conversationId` | `String \| null` | Related `Conversation._id` where applicable |
| `tmsActionId` | `String \| null` | Related `TMSAction._id` where applicable |
| `details` | `Mixed` | PII-masked structured event metadata |
| `rawPayload` | `Mixed \| null` | Raw payload (preserved only for TMS NDR poll records; masked otherwise) |

### Canonical Event Types (`TIMELINE_EVENTS`)

1. `ndr_event_received` (`tms`)
2. `conversation_created` (`ai_agent`)
3. `outbound_message_sent` (`ai_agent` / `operator`)
4. `customer_message_received` (`customer`)
5. `language_detected` (`ai_agent`)
6. `intent_classified` (`ai_agent`)
7. `customer_info_collected` (`ai_agent`)
8. `pincode_validated` (`tms` / `ai_agent`)
9. `address_update_requested` (`ai_agent`)
10. `delivery_reattempt_requested` (`ai_agent`)
11. `prepaid_conversion_requested` (`ai_agent`)
12. `rto_confirmation_requested` (`ai_agent`)
13. `opt_out_requested` (`customer` / `ai_agent`)
14. `tms_writeback_succeeded` (`tms`)
15. `tms_writeback_failed` (`tms`, includes `ambiguous: true|false`)
16. `customer_confirmation_sent` (`ai_agent`)
17. `reminder_sent` (`ai_agent`)
18. `human_takeover` (`operator`)
19. `conversation_resumed` (`operator`)
20. `conversation_closed` (`ai_agent` / `operator`)

---

## 3. TMS Write-Back Verification

All 5 state-changing operations flow through `ShipmentService` → `TmsActionService.executeIdempotentWrite`:

- `scheduleReattempt` (`POST /v1/shipments/{awb}/reattempt`)
- `updateAddress` (`GET /v1/pincodes/{pincode}` check first → `POST /v1/shipments/{awb}/address`)
- `switchToPrepaid` (`POST /v1/shipments/{awb}/payment-mode`)
- `confirmRTO` (`POST /v1/shipments/{awb}/rto`)
- `optOut` (`POST /v1/shipments/{awb}/opt-out`)

Each action persists `TMSAction` and a deterministic `Idempotency-Key` before calling TMS, reuses the exact same key on retry, emits `tms_writeback_succeeded` or `tms_writeback_failed` linked by `tmsActionId` and `conversationId`, holds the reattempt lock on `ambiguous` network outcomes, and sends customer confirmation **only after** TMS write-back succeeds.

---

## 4. Operator API Endpoints & Auth (`operatorAuth.js`)

| Method & Route | Allowed Roles | Description |
| :--- | :--- | :--- |
| `GET /api/shipments` | `viewer`, `operator`, `admin` | Paginated shipment list |
| `GET /api/shipments/:awb` | `viewer`, `operator`, `admin` | Shipment details (`?refresh=true` syncs live) |
| `GET /api/shipments/:awb/timeline` | `viewer`, `operator`, `admin` | Full UTC timeline (`?order=asc\|desc`) |
| `GET /api/conversations/:id` | `viewer`, `operator`, `admin` | Conversation state & outcome |
| `GET /api/conversations/:id/messages` | `viewer`, `operator`, `admin` | Full message history & takeover status |
| `POST /api/conversations/:id/takeover` | `operator`, `admin` | Activates human takeover; suppresses AI auto-replies (still honors legal `STOP`) |
| `POST /api/conversations/:id/resume` | `operator`, `admin` | Returns conversation to AI agent |

- Auth checks `Authorization: Bearer <OPERATOR_API_KEY>` or `x-operator-key` using `crypto.timingSafeEqual`.
- Fails closed (`503`) in `production` if `OPERATOR_API_KEY` is missing.
- In dev/test without `OPERATOR_API_KEY`, allows local access while enforcing `x-operator-role` authorization checks.

---

## 5. Automatic Persistent Reminder Worker (`reminderWorker.js`)

Started in `Backend/src/server.js` when MongoDB is connected and `ENABLE_REMINDER_WORKER !== "false"`:

- **Env vars:** `REMINDER_DELAY_MS` (default `1800000` / 30 min), `ESCALATION_DELAY_MS` (default `3600000` / 60 min after reminder), `REMINDER_WORKER_INTERVAL_MS` (default `60000`), `ENABLE_REMINDER_WORKER` (default `true`).
- **Atomic claim-before-send:** Queries conversations with `status` in `["active", "awaiting_confirmation"]`, `humanTakeover.active !== true`, `reminderCount === 0`, `reminderState.status === "none"`, and `lastOutboundAt <= now - reminderDelayMs`, then atomically sets `reminderState.status = "claimed"` before calling Gemini.
- **Race / restart safety:** Re-validates status immediately before persisting the sent reminder; if `STOP`, closure, reply, or takeover happened mid-call, marks `reminderState.status = "skipped"`. On LLM error, leaves `reminderState.status = "claimed"` so crashes/restarts never spam duplicate reminders.
- **Escalation:** After `escalationDelayMs` with no reply following the single reminder, atomically transitions to `escalated_to_ops` and emits `conversation_closed`.

---

## 6. Testing Results

Command: `npm --prefix Backend test` (real local MongoDB + local mock TMS server):

- **Total:** **24/24 passed, 0 failed, 0 warnings** (`4.05s`)
  - **M2 Suite (11/11):** All TMS client, retry, rate-limiter, pagination, idempotency, and shipment API tests preserved.
  - **M3 Suite (8/8):** All PII masking, `STOP` opt-out, no-promise guardrail, pincode correction, single-reminder, and eval-gating tests preserved.
  - **M4 Suite (5/5):**
    - All 20 `TIMELINE_EVENTS` persisted with UTC ordering (`asc`/`desc`), PII masking, `conversationId`/`tmsActionId`, duplicate suppression, and immutability.
    - All 5 TMS write-back services verified with idempotent retry key reuse, `pincode_validated`, `tms_writeback_failed`, and `tms_writeback_succeeded` timeline entries.
    - NDR polling emits `ndr_event_received`.
    - Two concurrent `ReminderWorker` instances send **exactly 1** reminder in Hindi, suppress `opted_out` and `human_takeover` conversations, and escalate unanswered conversation after `escalationDelayMs` without sending a second reminder.
    - Operator auth (`401` missing key, `403` `viewer` on takeover), `GET /api/conversations/:id/messages`, `POST /takeover` (suppresses AI auto-reply), `POST /resume`, and ordered timeline verification.
