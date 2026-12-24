# Dellivery AI NDR Rescue Platform

An AI-powered Non-Delivery Report (NDR) resolution platform built for **Dellivery**. The platform contacts customers promptly after failed Cash-on-Delivery (COD) delivery attempts, resolves issues through multilingual conversations, enforces strict operational and policy guardrails, updates the Transport Management System (TMS) safely, and gives operations teams a live monitoring dashboard.

> **Current Phase:** Project Initialization & Discovery Documentation. Business features, TMS sandbox integration, and AI agent workflows will be implemented incrementally in subsequent phases.

## Architecture Overview

```text
Dellivery AI NDR Rescue Platform/
├── Frontend/          # React + Vite + Tailwind CSS operations dashboard
├── Backend/           # Node.js + Express + MongoDB REST API & integrations
├── Docs/              # Discovery documentation & specifications
├── Evaluation/        # Reserved for assignment evaluation artifacts/scripts
├── .gitignore
└── README.md
```

- **Frontend (`Frontend/`)**: React 19 + Vite + JavaScript + Tailwind CSS + React Router + Axios + Lucide Icons. Organized into `components/`, `pages/`, `layouts/`, `services/`, `hooks/`, `context/`, `assets/`, and `utils/`.
- **Backend (`Backend/`)**: Node.js + Express.js + JavaScript + MongoDB/Mongoose + Zod + Pino logging + Helmet + Rate Limiting. Organized into `config/`, `controllers/`, `routes/`, `services/`, `integrations/`, `agents/`, `models/`, `middleware/`, and `utils/`.
- **Docs (`Docs/`)**: Houses [discovery.md](Docs/discovery.md) capturing business requirements, success metrics, TMS constraints, risks, and privacy/safety rules.
- **Evaluation (`Evaluation/`)**: Reserved directory for evaluation scripts and harness compatibility.

## Prerequisites

- **Node.js** (v20+ recommended; initialized on v26.15.0)
- **npm** (v10+ recommended; initialized on 11.21.3)
- **MongoDB** (local instance or MongoDB Atlas connection URI)
- **TMS Sandbox credentials** (for upcoming TMS integration phase)
- **LLM API key** (for upcoming multilingual conversation agent phase)

## Installation

Install dependencies independently for Frontend and Backend:

```bash
# Backend dependencies
cd Backend
npm install

# Frontend dependencies
cd ../Frontend
npm install
```

## Environment Configuration

Copy the example environment file in `Backend/` and fill in your local values (never commit `.env` files):

```bash
cd Backend
cp .env.example .env
```

Required variables defined in `Backend/.env.example`:

- `PORT` — HTTP port for the Express server (default: `5000`)
- `MONGODB_URI` — MongoDB connection string
- `TMS_BASE_URL` — Base URL of the actual TMS API/sandbox
- `TMS_API_KEY` — API key for TMS authentication
- `LLM_API_KEY` — API key for the LLM provider
- `ENABLE_EVAL_ENDPOINTS` — Boolean flag (`false` by default) to gate assignment evaluation endpoints

## Running Locally

Run both services in separate terminals:

### Backend

```bash
cd Backend
npm run dev      # Watch mode (Node --watch)
# or
npm start        # Production mode
```

Verify the backend health endpoint:

```bash
curl http://localhost:5000/api/health
```

### Frontend

```bash
cd Frontend
npm run dev      # Starts Vite dev server (default: http://localhost:5173)
```

Build the frontend for production:

```bash
cd Frontend
npm run build
```

## Key Operational & TMS Constraints

See [Docs/discovery.md](Docs/discovery.md) for full details. Core constraints include:

- 30 requests/minute per TMS API key; 50 records per page pagination
- Random HTTP 500 handling and mandatory `Idempotency-Key` headers for writes
- Pincode validation required before address updates
- One reminder only; `STOP` immediately triggers opt-out
- Never promise discounts, refunds, or free delivery
- Re-attempt scheduling restricted to today through 3 days ahead (excluding Sundays)

## Mock Outbound Voice Calls (Simulated — No Real Telephony)

A provider-independent **mock outbound voice calling** layer (`MockVoiceProvider`) is included for testing post-reminder escalation workflows **without** Exotel/Twilio credentials, paid services, or real phone calls.

- **Trigger:** Automatically runs at most once after an unanswered single chat reminder (when `ENABLE_MOCK_VOICE_FOLLOWUP=true`), or manually from the **Voice Calls** page in the Operations Console (`/voice-calls`).
- **Safety:** Respects `STOP` opt-outs, active human takeover, resolved/closed cases, and unique per-cycle duplicate-call protection. Never triggers unconfirmed TMS writes.
- **Languages:** English (`en`), Hindi (`hi` Devanagari), Hinglish (`hinglish`), and Tamil (`ta` Tamil script).
- **API Endpoints:**
  - `GET /api/voice-calls/stats`
  - `GET /api/voice-calls`
  - `GET /api/voice-calls/:id`
  - `POST /api/voice-calls/mock` (`{ conversationId | awb, scenario }`)
- **Automated Tests:**
  ```powershell
  npm --prefix Backend test
  ```

## Development Principles

- Frontend and Backend run independently.
- No hardcoded fake business metrics, invented TMS endpoints, or fake AI responses.
- Keep secrets strictly out of source control.
- Preserve compatibility with assignment evaluation endpoints via `ENABLE_EVAL_ENDPOINTS`.
