# Architecture — Dellivery AI NDR Rescue Platform

## 1. System Overview

The **Dellivery AI NDR Rescue Platform** automates Cash-on-Delivery (COD) Non-Delivery Report (NDR) resolution across four languages (**English, Hindi Devanagari, Hinglish, Tamil**), enforcing strict operational safety guardrails, idempotent Transport Management System (TMS) write-backs, and real-time operations visibility.

```mermaid
flowchart LR
  subgraph Client["Frontend (Vercel — React 19 + Vite + Tailwind v4)"]
    UI["7-Tab Operations Console\n(Overview, Shipments, Conversations,\nVoice Calls, Timeline, Brands, Analytics)"]
  end

  subgraph Server["Backend (Render — Node.js + Express 5)"]
    API["REST API (/api/*)\nHelmet + CORS + Rate Limit (120/min)\nOperator / Read-Only Evaluator Auth"]
    Poll["NDR Polling Service\n(per_page=50, bulkWrite,\nPollState checkpointing)"]
    Agent["NDR Conversation Agent\n(PII Redaction + Policy Guardrails\n+ Deterministic STOP)"]
    Action["TMS Action Service\n(Idempotency-Key + Atomic Lock\n+ Ambiguous Reconciliation)"]
    Worker["Reminder Worker\n(Atomic 1-Reminder Limit\n+ Per-Brand Delays)"]
    Voice["MockVoiceProvider\n(Simulated Only — Zero Real Telephony)"]
    Eval["Gated Eval API (/api/eval/*)\nENABLE_EVAL_ENDPOINTS=false in prod\nFail-Closed 409 EVAL_KEY_EXPIRED"]
  end

  subgraph External["Data & External Services"]
    DB[("MongoDB Atlas\n(7 Collections)")]
    TMS["Dellivery TMS API\n(<= 30 req/min, Retry-After,\nExp. Backoff + Jitter)"]
    LLM["Google Gemini API\n(gemini-3.5-flash-lite,\nStrict JSON Schema)"]
  end

  UI -- "HTTPS + Bearer Key" --> API
  API --> Poll
  API --> Agent
  API --> Action
  API --> Voice
  API --> Eval
  API --> DB
  Poll --> TMS
  Poll --> DB
  Agent --> LLM
  Agent --> Action
  Agent --> DB
  Worker --> Agent
  Worker --> Voice
  Worker --> DB
  Action --> TMS
  Action --> DB
  Eval --> Agent
  Eval --> Action
```

---

## 2. End-to-End Resolution & Write-Back Flow

```mermaid
sequenceDiagram
  participant TMS as Dellivery TMS
  participant Poll as NDR Polling Service
  participant DB as MongoDB
  participant Agent as NDR Agent + Guardrails
  participant LLM as Gemini API
  participant Op as Operations Console

  Poll->>TMS: GET /v1/ndr?status=open&page=N&per_page=50 (<= 30 RPM)
  TMS-->>Poll: Paginated NDR events
  Poll->>DB: bulkWrite Shipment + append-only ShipmentEvent + PollState

  Op->>Agent: POST /api/conversations { awb }
  Agent->>DB: Resolve language (TMS -> Shipment -> NDR -> Brand -> en)
  Agent->>LLM: PII-redacted context prompt
  LLM-->>Agent: Opening message (EN / HI / Hinglish / TA)
  Agent->>DB: Save Conversation + ShipmentEvent

  Note over Agent,LLM: On customer reply: STOP checked deterministically BEFORE LLM
  Agent->>LLM: Masked conversation history + knownPii redacted
  LLM-->>Agent: Structured intent + proposed_action + reply
  Agent->>TMS: GET /v1/pincodes/{pincode} (if address_update)
  TMS-->>Agent: { serviceable: true | false }
  Agent-->>Op: Ask explicit customer confirmation (no write yet)

  Note over Agent,TMS: After customer confirmation:
  Agent->>DB: Persist TMSAction + deterministic Idempotency-Key + atomic lock
  Agent->>TMS: POST /v1/shipments/{awb}/{reattempt|address|payment-mode|rto|opt-out}
  TMS-->>Agent: 200 OK (or timeout -> marked ambiguous, lock retained)
  Agent->>DB: Update TMSAction + append ShipmentEvent + confirm to customer
```

---

## 3. Data Model (MongoDB / Mongoose)

All timestamps are persisted in **UTC** and displayed in **IST (`Asia/Kolkata`)** on the frontend.

| Collection (`Model`) | Purpose | Key Fields & Constraints |
| :--- | :--- | :--- |
| **`shipments`** (`Shipment`) | Canonical local mirror of NDR shipments | `awb` (unique), `status`, `ndrStatus` (`open`/`closed`), `latestNdrId`, `preferredLanguage` (`en`/`hi`/`hinglish`/`ta`), `optedOut`, `activeReattemptActionId` (atomic concurrency lock), `rawSnapshot`, `rawTimeline`, `lastSyncedAt` |
| **`shipmentevents`** (`ShipmentEvent`) | Append-only audit & shipment timeline (`$setOnInsert` only) | `dedupeKey` (unique), `awb`, `source`, `actor` (`customer`/`ai_agent`/`tms`/`operator`), `eventType` (26 canonical types), `status`, `occurredAt` (UTC), `conversationId`, `tmsActionId`, `details` (PII-masked), `rawPayload` (masked on read APIs) |
| **`tmsactions`** (`TMSAction`) | Idempotency ledger & reconciliation log for all TMS writes | `awb`, `actionType`, `logicalKey` (unique), `idempotencyKey` (unique), `status` (`pending`/`in_flight`/`succeeded`/`failed`/`ambiguous`/`reconciled`), `attemptCount`, `responseStatus`, `reconciliation` |
| **`conversations`** (`Conversation`) | Multilingual chat threads, state machine & token usage | `awb`, `brand`, `reasonCode`, `language`, `status` (`active`/`awaiting_confirmation`/`human_takeover`/`resolved`/`opted_out`/`closed_politely`/`escalated_to_ops`), `humanTakeover`, `reminderCount` (`max: 1`), `reminderState` (`none`/`claimed`/`sent`/`skipped`/`escalated`), `messages[]`, `pendingAction`, `outcome`, `isEval`, `tmsApiKeyRef` (SHA-256 fingerprint only — never raw key), `usage` |
| **`voicecalls`** (`VoiceCall`) | Simulated mock outbound voice call logs | `awb`, `conversationId`, `reminderCycleKey` (unique), `provider` (`mock`), `isMock`, `isTestCall`, `language`, `status` (`initiated`/`ringing`/`answered`/`no_answer`/`busy`/`failed`/`completed`), `attemptNumber`, `scenario`, `outcome`, `transcript[]`, `stateHistory[]` |
| **`brandconfigs`** (`BrandConfig`) | Per-brand runtime outreach policy | `brandKey` (unique, normalized slug), `brandName`, `defaultLanguage`, `reminderDelayMinutes` (`5–240`), `escalationDelayMinutes` (`10–480`, `>= reminderDelayMinutes`), `allowPrepaidSwitch`, `allowRtoConfirmation`, `noPromiseGuardrailEnabled` (`immutable: true`), `supportContact` |
| **`pollstates`** (`PollState`) | Resumable NDR polling checkpoints | `key` (unique, e.g. `ndr:open`), `status` (`idle`/`running`/`completed`/`failed`), `currentPage`, `lastSuccessfulPage`, `totalRemote`, `totalPages`, `lastRunStats` (`fetched`/`inserted`/`updated`/`skipped`/`failed`/`remaining`), `lastError` |

---

## 4. Security & Access Control Architecture

- **Two-tier server-enforced API keys** (`Backend/src/middleware/operatorAuth.js`, compared via `crypto.timingSafeEqual`):
  - **`OPERATOR_API_KEY`**: Grants `operator`, `admin`, or `viewer` access. Production fails closed (`503`) if neither key is configured.
  - **`EVALUATOR_API_KEY`**: Always assigns `role: "viewer"`, `isEvaluator: true`, `readOnly: true` server-side — ignoring client-supplied `x-operator-role`, query params, or bodies. All write routes require `['operator', 'admin']` and return **`403`**.
- **PII & Secret Hygiene**:
  - Phone numbers, emails, and known customer names (`loadKnownCustomerPii`) are redacted before Gemini requests, inside Pino logs (`Backend/src/config/logger.js`), inside error responses (`errorHandler.js`), and in viewer-accessible API responses (`GET /api/conversations*`, `GET /api/shipments/:awb/timeline`).
  - `POST /api/eval/*` routes are strictly gated behind `ENABLE_EVAL_ENDPOINTS=true`, never store raw `tms_api_key` in MongoDB, and fail closed with **`409 EVAL_KEY_EXPIRED`** rather than falling back to `TMS_API_KEY`.
- **Commercial & Opt-Out Safety**:
  - `STOP` / `UNSUBSCRIBE` / multilingual opt-out triggers are handled deterministically before the LLM and block all AI, reminder, voice, and operator replies across conversations on the same AWB.
  - `policyGuardrails.js` blocks discount/refund/compensation/free-delivery promises, delivery guarantees, and invented payment links.
  - `ALLOW_VOICE_TEST_MODE` is hard-blocked (`403`) whenever `NODE_ENV=production`.

---

## 5. Key Design Trade-Offs

| Decision | Trade-Off & Rationale |
| :--- | :--- |
| **Polling (`GET /v1/ndr`) as primary ingestion** | Kickoff confirmed TMS webhooks can drop events. Paginated polling with `bulkWrite` and `PollState` checkpointing ensures zero missed events while staying ≤30 req/min (~96s for 2,001 records on Render + Atlas). *Trade-off:* inbound webhook receiver is not implemented. |
| **Batched `bulkWrite` per page** | Cut MongoDB Atlas round-trips from ~6,150 to ~164 (~15× faster in production) with unordered writes so single bad records do not fail a whole page. *Trade-off:* slightly more complex deduplication accounting. |
| **LLM extraction + deterministic guardrails** | Gemini handles natural EN/HI/Hinglish/TA phrasing, while deterministic code enforces `STOP`, pincode serviceability, IST date window (no Sundays), no-promise policy, and explicit confirmation before writes. *Trade-off:* requires schema validation & retry pacing (`15 RPM` on Gemini Free Tier). |
| **Fail-closed `ambiguous` writes** | Network/timeout failures on writes keep the atomic `activeReattemptActionId` lock and mark the action `ambiguous` rather than retrying with a new key (preventing courier double-booking). Operators reconcile read-only via `POST /api/tms/actions/:id/reconcile`. |
| **API-key auth (no username/password)** | Lightweight, zero-DB-migration auth suited for a 5-day pilot & read-only evaluator review via `EVALUATOR_API_KEY`. *Trade-off:* no per-user SSO/JWT rotation or audit identity verification beyond `x-operator-id`. |
| **In-memory `evalKeyStore`, `activeJobs`, and rate limiter** | Zero external Redis dependency and zero raw eval keys persisted in MongoDB. *Trade-off:* single-instance only; a Render restart/sleep drops ephemeral eval sessions (safely returning `409 EVAL_KEY_EXPIRED`) and interrupts in-flight syncs (resumable from `PollState`). |
| **`MockVoiceProvider` abstraction** | Clean `BaseVoiceProvider` interface simulates all call states/scripts without Exotel/Twilio credentials or billing. *Trade-off:* no real phone calls or live WhatsApp/SMS delivery yet. |
| **Customer chat address extraction** | Street `line1` is omitted from `buildSafeLlmContext()`, while raw customer turns containing a newly typed address are sent to Gemini for structured extraction (standard NLU trade-off). |
