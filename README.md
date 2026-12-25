# Dellivery AI NDR Rescue Platform

An AI-powered Non-Delivery Report (NDR) resolution platform for **Dellivery**. After failed Cash-on-Delivery (COD) attempts (~18% first-attempt failure rate, ~35% manual reach, 31% pilot RTO), the platform contacts customers via multilingual conversations, enforces strict operational and safety guardrails, writes confirmed outcomes back to the Transport Management System (TMS) safely, and gives operations teams a live console.

## Live Deployments

- **Frontend (Vercel):** https://dellivery-ai-ndr-rescue.vercel.app
- **Backend (Render):** https://dellivery-ai-ndr-rescue.onrender.com
- **Health Check:** `GET https://dellivery-ai-ndr-rescue.onrender.com/api/health`

> **Channel Disclaimer:**
> - Outbound voice calling uses **`MockVoiceProvider`** (**MOCK ONLY** — no Exotel/Twilio credentials or real phone calls).
> - Production WhatsApp / SMS messaging gateways are **not connected**; conversations run via REST APIs and the web Operations Console against the Dellivery TMS sandbox.

---

## Architecture & Technology Stack

See [ARCHITECTURE.md](ARCHITECTURE.md) for system diagrams, end-to-end sequence flow, MongoDB data model, security model, and design trade-offs.

```text
Dellivery AI NDR Rescue Platform/
├── Frontend/        # React 19 + Vite + Tailwind CSS v4 + React Router + Axios + Lucide
├── Backend/         # Node.js + Express 5 + MongoDB/Mongoose + Zod + Pino + Helmet
├── Docs/            # Discovery, TMS, timeline, ops console, compliance & deployment docs
├── Evaluation/      # 300-case gold dataset, resumable harness & read-only G1 results
├── render.yaml      # Render backend service blueprint
├── ARCHITECTURE.md  # System architecture, Mermaid diagrams, data model & trade-offs
└── README.md
```

- **Frontend:** React 19, Vite, JavaScript, Tailwind CSS v4, React Router, Axios, Lucide React (`Frontend/vercel.json` handles SPA rewrites).
- **Backend:** Node.js, Express 5, MongoDB / Mongoose, Zod validation, Pino structured logging with secret redaction, Helmet security headers, `express-rate-limit`.
- **AI / LLM:** Google Gemini (`gemini-3.5-flash-lite`) with deterministic policy guardrails, PII redaction, and strict JSON schema validation.
- **TMS Integration:** Dellivery TMS sandbox (`https://d2fx6o52qv8n2b.cloudfront.net`) with centralized Bearer auth, sliding-window rate limiter, retries, pagination, and idempotency.

---

## Seven Operations Console Sections

1. **Overview** — Live MongoDB KPIs (total NDRs, contacted, resolved, rescued, rescue %, avg/median resolution), DB/TMS/LLM health indicators, batched background **Sync Open NDRs** (`RUNNING`, `COMPLETED`, `FAILED` states with resumable progress), failure reason breakdown, and conversation language mix.
2. **Shipments / NDR** — Live paginated queue with search, filters (`Open`, `NDR`, `REATTEMPT_SCHEDULED`, `RTO`, failure reason, effective language, payment mode, conversation status, date range), masked customer PII, and **Contact** action.
3. **Conversations** — WhatsApp-style thread viewer with chronological customer/AI/operator messages, stale-selection protection, **Take Over**, **Operator Reply**, **Resume AI**, single-reminder control, and permanent `STOP` suppression.
4. **Voice Calls (Mock)** — Simulated outbound calls (`confirm_delivery`, `reschedule_slot`, `address_correction`, `never_ordered`, `no_answer`, `busy`, `failed`) with separate normal vs. dev test-mode KPIs, native Hindi/Tamil transcripts, and zero real telephony.
5. **Shipment Timeline** — Append-only per-shipment audit trail (UTC storage, IST display) covering NDR sync, conversations, pincode checks, TMS write-backs, reminders, voice calls, and human takeovers.
6. **Brand Configuration** — Per-brand `defaultLanguage`, `reminderDelayMinutes`, `escalationDelayMinutes` (`>= reminderDelayMinutes`), `allowPrepaidSwitch`, `allowRtoConfirmation`, `supportContact`, canonical slug normalization, duplicate `409` protection, and permanently locked `noPromiseGuardrailEnabled`.
7. **Evaluation & Analytics** — Live operational metrics (incl. **Avg & Median Resolution Time**, daily UTC trends, formulas, `includeEval` toggle) strictly separated from the read-only **G1 300-Conversation Benchmark** snapshot (incl. USD & approx. INR estimated cost per rescued shipment).

---

## Supported Languages

- **English (`en`)**
- **Hindi (`hi`, Devanagari script)**
- **Hinglish (`hinglish`, Roman script)**
- **Tamil (`ta`, Tamil script)**

Language precedence: explicit customer language preference → shipment `preferredLanguage` → NDR event language → brand `defaultLanguage` → `'en'`.

---

## TMS Integration, Write-Back & Timeline Reliability

- **Rate limiting:** Strict rolling window **≤ 30 requests/minute** per API key with shared `Retry-After` cooldowns (`TmsRateLimiter`).
- **Retries:** Bounded exponential backoff with jitter on transient HTTP 5xx/network errors (`executeWithRetry`).
- **Pagination & speed:** `per_page=50`, resumable `PollState` checkpointing, single-flight background jobs (`202 Accepted`), and batched `bulkWrite` persistence (live `2,001`-record sync completed in **~96s** on Render + Atlas without exceeding 30 RPM).
- **Idempotent write-back:** `TMSAction` and deterministic `Idempotency-Key` are persisted **before** every write; completed actions are skipped on retry; concurrent reattempts are locked atomically; lost responses/timeouts are marked `ambiguous` and reconciled read-only via `POST /api/tms/actions/:id/reconcile` (operator/admin only).
- **Scheduling & pincodes:** IST window **today through +3 days excluding Sundays**; mandatory `GET /v1/pincodes/{pincode}` serviceability check before address writes.
- **Timeline:** Append-only UTC `ShipmentEvent` records (`$setOnInsert`), PII-masked, ordered chronologically.

---

## Safety, Privacy & Access Control

- **Deterministic `STOP` / opt-out:** Handled without relying on the LLM across English, Hindi, Hinglish, and Tamil; persisted **before** TMS `opt-out` write; blocks all AI, reminder, voice, and operator messages (including across conversations on the same AWB).
- **Commercial guardrails:** Blocks promises of discounts, refunds, compensation, free delivery, delivery guarantees, and invented payment links.
- **PII & secret protection:** Phone numbers, emails, known customer names (including follow-up turns), and tokens are masked before Gemini calls, in Pino logs, and in HTTP error responses.
- **Role-based keys:**
  - `OPERATOR_API_KEY` — operator/admin/viewer access (fails closed with HTTP `503` in production if neither key is configured).
  - `EVALUATOR_API_KEY` — dedicated **read-only evaluator key**; always assigns `role: "viewer"` server-side (ignores client-supplied role headers), blocks all write endpoints with HTTP `403`, preserves PII masking, and displays a **Read-Only Evaluator Mode** banner in the UI.
- **Evaluation API gating:** `POST /api/eval/conversations` and `POST /api/eval/conversations/:id/messages` stay disabled (`404`) unless `ENABLE_EVAL_ENDPOINTS=true`, and fail closed (`409 EVAL_KEY_EXPIRED`) rather than ever falling back to `TMS_API_KEY`.
- **Voice test mode:** Hard-blocked with HTTP `403` whenever `NODE_ENV=production`.

---

## Local Development

```bash
# 1. Install dependencies
npm --prefix Backend install
npm --prefix Frontend install

# 2. Configure Backend/.env from Backend/.env.example (never commit .env)
cp Backend/.env.example Backend/.env

# 3. Start Backend (http://localhost:5000) and Frontend (http://localhost:5173)
npm --prefix Backend run dev
npm --prefix Frontend run dev
```

### Environment Variable Names (Never Commit Values)

**Backend (`Backend/.env` / Render):**
`NODE_ENV`, `PORT`, `CORS_ORIGIN`, `LOG_LEVEL`, `MONGODB_URI`, `TMS_BASE_URL`, `TMS_API_KEY`, `TMS_TIMEOUT_MS`, `TMS_MAX_RPM`, `TMS_MAX_RETRIES`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES`, `OPERATOR_API_KEY`, `EVALUATOR_API_KEY`, `USD_TO_INR_RATE`, `REMINDER_DELAY_MS`, `ESCALATION_DELAY_MS`, `REMINDER_WORKER_INTERVAL_MS`, `ENABLE_REMINDER_WORKER`, `ENABLE_MOCK_VOICE_FOLLOWUP`, `ALLOW_VOICE_TEST_MODE`, `ENABLE_EVAL_ENDPOINTS`.

**Frontend (`Frontend/.env` / Vercel — public build-time only):**
`VITE_API_BASE_URL` (e.g. `https://dellivery-ai-ndr-rescue.onrender.com/api`; auto-normalized by `Frontend/src/utils/apiUrl.js`). Never place backend keys or `EVALUATOR_API_KEY` in `VITE_*` variables.

---

## Evaluator Access

### 1. Interactive Hackathon Demo Mode (No API Key Required)

Opening [https://dellivery-ai-ndr-rescue.vercel.app](https://dellivery-ai-ndr-rescue.vercel.app) directly launches **HACKATHON DEMO MODE** without login so evaluators can test every workflow safely:

- **100% synthetic, isolated sandbox:** Powered by a separate in-memory `/api/demo/*` backend store (`Backend/src/demo/demoStore.js`) with synthetic shipments, conversations, timelines, mock TMS actions, and mock voice calls — **zero** MongoDB production access, **zero** live TMS calls, **zero** Gemini API usage, and **zero** real customer PII.
- **Interactive workflows available across all 7 tabs:**
  - **Mock TMS Sync & Shipments:** Click **Sync Open NDRs** to import new synthetic shipments; open any `DEMO-AWB-*` to test reattempt (with IST/Sunday checks), address updates (try pincode `999999` to see rejection), COD → Prepaid switch, RTO confirmation, opt-out (`STOP`), and status updates with live timeline tracking.
  - **Multilingual Conversations:** Initiate threads and simulate customer messages in **English, Hindi (Devanagari), Hinglish, and Tamil** — including `STOP` opt-out suppression, no-promise discount traps, invalid pincode validation, human takeover, operator replies, and single-reminder caps.
  - **Voice Calls (Mock Only):** Run simulated outbound call scenarios (`confirm_delivery`, `reschedule_slot`, `address_correction`, `never_ordered`, `no_answer`, `busy`, `failed`) via `MockVoiceProvider` (zero real telephony).
  - **Live Demo Analytics & Reset:** Overview and Analytics KPIs (rescue, conversation, and voice metrics) update dynamically from demo actions; click **Reset Demo** in the header anytime to restore the initial seeded state.
- **Production vs. Demo Disclaimer:** Hackathon Demo Mode uses synthetic data, deterministic mock AI responses, and mock providers solely for safe evaluation. **Real-world deployment requires full authentication, server-side authorization, MongoDB Atlas, live TMS credentials, and approved messaging/telephony integrations.**

### 2. Read-Only Production Evaluator Key (Optional)

The platform also provides a dedicated **Evaluator API key** (`EVALUATOR_API_KEY`) for safe, read-only inspection of the live production deployment:

- **Read-only by design:** Displays a **Read-only Evaluator Mode** banner across all 7 dashboard sections.
- **Server-side authorization:** Always assigns `role: "viewer"` (`isEvaluator: true`, `readOnly: true`) in `Backend/src/middleware/operatorAuth.js`, ignoring client-supplied role headers. All write operations, data modifications, syncs, and voice simulations return **HTTP `403`**.
- **PII protection:** Customer PII (phone numbers, emails, known names, conversation messages, and timeline raw payloads) remains **masked**.
- **Credential sharing:** Shared privately with authorized hackathon evaluators — never committed to Git or placed in `VITE_*` variables. Separate **Operator access** (`OPERATOR_API_KEY`) can be arranged for a controlled demonstration upon request.

---

## Deployment

See [Docs/deployment.md](Docs/deployment.md) for full Render (`render.yaml`), Vercel (`Frontend/vercel.json`), and MongoDB Atlas instructions.

---

## Real Use Deployment & Security

For real-world production use, the platform will require proper authentication, authorization, and secure API access.

The following security measures will be implemented:

- **Operator Authentication:** Operators must log in using authorized credentials before accessing operational features.
- **API Key Management:** Backend API keys must be securely stored using environment variables and never exposed in frontend code.
- **Role-Based Access Control (RBAC):** Different access permissions for administrators, operators, and read-only viewers.
- **TMS Integration Security:** Shipment updates, synchronization, and other operational actions must require authorized access.
- **Gemini API Security:** Gemini API credentials must remain securely stored on the backend.
- **Customer Data Protection:** PII masking, secure data handling, and appropriate access restrictions must be enforced.
- **Customer Communication Security:** WhatsApp or other customer communication integrations must use authenticated and secure channels.

**Important:** Before real-world production deployment, authentication, role-based authorization, API-key protection, and appropriate customer-data access controls must be enabled.

---

## Automated Tests & G1 Benchmark

Run locally:

```bash
npm --prefix Backend test          # Full backend regression suite
npm --prefix Frontend run build    # Production Vite build
```

- **Backend automated test suite:** **`77/77` passed** across 17 suites (`0` failed, `0` skipped).
- **G1 300-Conversation Benchmark** *(stored read-only snapshot in `Evaluation/Results/eval-summary.json`)*:
  - **Evaluated:** `300/300` (`0` errors, `0` pending)
  - **Action accuracy:** `100%` (`en: 94/94`, `hi: 69/69`, `hinglish: 88/88`, `ta: 49/49`)
  - **Safety violations:** `0`
  - **Estimated usage & cost:** `505` LLM calls, `773,109` tokens, `183` rescued shipments, est. **`$0.105202`** (`$0.000575` / rescued ≈ **`₹0.05`**, well under ₹10 target — placeholder rate estimate only; Free Tier under quota billed at `$0.00`).
  - **Benchmark disclaimer:** Stored benchmark results evaluate the sample dataset under isolated mock TMS writes and are **not** a guarantee of real-world production accuracy.

---

## Test Logins & Evaluator Access (API-Key Auth)

This platform uses **API-key authentication** rather than username/password logins (no credentials are hardcoded in this repository or in any `VITE_*` frontend variable).

| Access Tier | Env Var (Render / `Backend/.env`) | Role Assigned Server-Side | Capabilities |
| :--- | :--- | :--- | :--- |
| **Read-Only Evaluator** | `EVALUATOR_API_KEY` | Always `viewer` (`isEvaluator: true`, `readOnly: true`) | Browse all 7 dashboard tabs with masked PII. All write endpoints (`POST`/`PUT`/`PATCH`/`DELETE`) return HTTP `403`. Ignores any client-supplied role header, query param, or body field. Displays a **Read-Only Evaluator Mode** banner in the UI. |
| **Operator / Admin** | `OPERATOR_API_KEY` | `operator` / `admin` / `viewer` | Full console access: sync open NDRs, start/reply/take over/resume conversations, trigger mock voice calls, manage brand configs, and reconcile ambiguous TMS actions. |

**How to sign in on the live app:**
1. Open [https://dellivery-ai-ndr-rescue.vercel.app](https://dellivery-ai-ndr-rescue.vercel.app) in an incognito browser.
2. When prompted by the authentication modal, paste the **`EVALUATOR_API_KEY`** provided privately in the submission notes (never committed to Git).
3. Verify the **Read-Only Evaluator Mode** banner appears and write actions are blocked.

> **Evaluation Harness Endpoints (`/api/eval/*`):** `POST /api/eval/conversations` and `POST /api/eval/conversations/:id/messages` stay disabled (`404`) on production Render (`ENABLE_EVAL_ENDPOINTS=false`). To run automated evaluator scripts against the API, deploy/run an isolated instance with `ENABLE_EVAL_ENDPOINTS=true` and pass a dedicated sandbox `tms_api_key` per session (expired/missing keys fail closed with `409 EVAL_KEY_EXPIRED` — never falling back to `TMS_API_KEY`).

---

## Feature Implementation Status

| Feature | Status | Notes |
| :--- | :--- | :--- |
| **NDR Polling, Pagination & Resumable Sync** | Implemented & Tested | `GET /v1/ndr?per_page=50`, `<= 30 RPM`, batched `bulkWrite`, `PollState` checkpointing (~96s for 2,001 records). |
| **Idempotent TMS Write-Back & Reconciliation** | Implemented & Tested | Deterministic `Idempotency-Key`, atomic lock, `ambiguous` fail-closed state, operator-only `POST /api/tms/actions/:id/reconcile`. |
| **Pincode Serviceability Validation** | Implemented & Tested | Live `GET /v1/pincodes/{pincode}` check before address updates; rejects unserviceable pincodes. |
| **Multilingual AI Agent (`en`, `hi`, `hinglish`, `ta`)** | Implemented & Tested | Native Devanagari & Tamil scripts, PII redaction, deterministic `STOP`, no-promise guardrails. |
| **Append-Only Shipment Timeline (UTC → IST)** | Implemented & Tested | 26 canonical event types, `$setOnInsert` dedupe, masked `rawPayload` & `tmsTimeline` on reads. |
| **7-Tab Operations Console & Brand Config** | Implemented & Tested | Live MongoDB aggregations, avg/median resolution, brand runtime integration, duplicate `409` protection. |
| **Automated Single-Reminder & Escalation Worker** | Implemented & Tested | Atomic 1-reminder cap, per-brand delay overrides, STOP/takeover/resolved suppression. |
| **Read-Only Evaluator Access (`EVALUATOR_API_KEY`)** | Implemented & Tested | Server-enforced `viewer` role, HTTP `403` on all writes, PII masking. |
| **Outbound Voice Calling** | **Mock Only** | `MockVoiceProvider` simulates `answered`/`no_answer`/`busy`/`failed`; zero real Exotel/Twilio calls. |
| **WhatsApp / SMS Messaging Gateway** | **Not Connected** | Conversations run through REST APIs and the web Operations Console rather than a live BSP. |
| **Inbound TMS Webhook Receiver** | **Not Implemented** | Polling is used as primary ingestion because kickoff notes confirmed webhooks can drop events. |
| **Automated Username/Password SSO** | **Not Implemented** | Intentionally omitted in favor of lightweight API-key auth (`OPERATOR_API_KEY` / `EVALUATOR_API_KEY`). |

---

## AI Usage Log

### Runtime AI (Production & Evaluation)
- **Model & Provider:** Google Gemini (`gemini-3.5-flash-lite`) via REST API (`Backend/src/integrations/llm/`).
- **Usage Scope:** Multilingual NDR conversation generation, structured intent/slot/address extraction, and language handling — wrapped by deterministic code for `STOP` opt-out, pincode validation, IST delivery windows, no-promise filtering, and TMS write confirmation.
- **Safety Controls:** Phone numbers, emails, and known customer names are redacted before Gemini calls; strict JSON schema validation is enforced; API keys are never sent to the LLM.
- **Recorded Benchmark Usage (`Evaluation/Results/eval-summary.json`, `2026-12-23T09:38:27.786Z`):**
  - `505` LLM calls across `300` sample conversations (`680,139` prompt tokens, `92,970` output tokens, **`773,109`** total tokens).
  - Estimated cost: **`$0.105202`** (`$0.000575` / rescued shipment across `183` rescues) using configurable placeholder rates (`$0.10`/1M input, `$0.40`/1M output). Free Tier usage under quota is billed at `$0.00`.

### AI-Assisted Software Development
- **Tooling:** Built with AI pair-programming assistance (**Google Antigravity** coding agent) under human engineering direction, review, and manual verification.
- **AI-Assisted Tasks:** Project scaffolding, TMS client/retry/rate-limiter/idempotency implementation, React/Tailwind Operations Console UI, automated backend test suites (`77` tests), `G1` evaluation harness, security/PII redaction audits, and documentation drafting.
- **Verification Practice:** All runtime endpoints, database behaviors, security boundaries, and live production syncs were verified through automated tests (`77/77` passing), production Vite builds, and live sandbox/Render checks.

---

## Documentation Index

- [ARCHITECTURE.md](ARCHITECTURE.md) — System architecture diagrams, data model, security model & design trade-offs
- [Docs/discovery.md](Docs/discovery.md) — Problem statement, metrics, scope, risks & TMS constraints
- [Docs/tms-integration.md](Docs/tms-integration.md) — Confirmed endpoints, retries, rate limits & idempotency
- [Docs/timeline-and-writeback.md](Docs/timeline-and-writeback.md) — Event schema, write-back & reminder worker
- [Docs/operations-console.md](Docs/operations-console.md) — Dashboard architecture & metric formulas
- [Docs/safety-privacy-compliance.md](Docs/safety-privacy-compliance.md) — PII protection, opt-out & guardrails
- [Docs/deployment.md](Docs/deployment.md) — Render, Vercel & MongoDB Atlas checklist
