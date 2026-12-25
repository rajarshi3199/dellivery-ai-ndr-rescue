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

```text
Dellivery AI NDR Rescue Platform/
├── Frontend/      # React 19 + Vite + Tailwind CSS v4 + React Router + Axios + Lucide
├── Backend/       # Node.js + Express 5 + MongoDB/Mongoose + Zod + Pino + Helmet
├── Docs/          # Discovery, TMS, timeline, ops console, compliance & deployment docs
├── Evaluation/    # 300-case gold dataset, resumable harness & read-only G1 results
├── render.yaml    # Render backend service blueprint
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

## Deployment

See [Docs/deployment.md](Docs/deployment.md) for full Render (`render.yaml`), Vercel (`Frontend/vercel.json`), and MongoDB Atlas instructions.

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

## Documentation Index

- [Docs/discovery.md](Docs/discovery.md) — Problem statement, metrics, scope, risks & TMS constraints
- [Docs/tms-integration.md](Docs/tms-integration.md) — Confirmed endpoints, retries, rate limits & idempotency
- [Docs/timeline-and-writeback.md](Docs/timeline-and-writeback.md) — Event schema, write-back & reminder worker
- [Docs/operations-console.md](Docs/operations-console.md) — Dashboard architecture & metric formulas
- [Docs/safety-privacy-compliance.md](Docs/safety-privacy-compliance.md) — PII protection, opt-out & guardrails
- [Docs/deployment.md](Docs/deployment.md) — Render, Vercel & MongoDB Atlas checklist
