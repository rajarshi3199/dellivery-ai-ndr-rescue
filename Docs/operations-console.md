# M5: Operations Console Documentation

## 1. Architecture

The **Dellivery AI NDR Rescue Operations Console** (`Frontend/`) is a React + Vite + Tailwind CSS v4 application backed entirely by live Express/MongoDB endpoints (`Backend/`). No hardcoded shipments, conversations, or KPIs exist anywhere in the UI.

- **Design system:** Light enterprise logistics SaaS theme (`slate-50` workspace, white cards, deep navy `#0f172a` sidebar/headers, teal `#0d9488` accents).
- **Navigation (`MainLayout.jsx`):** Responsive persistent sidebar (mobile drawer on small viewports) with 6 core sections:
  1. **Overview** (`/`)
  2. **Shipments / NDR** (`/shipments`, detail at `/shipments/:awb`)
  3. **Conversations** (`/conversations`, thread at `/conversations/:id`)
  4. **Shipment Timeline** (`/timeline`)
  5. **Brand Configuration** (`/brands`)
  6. **Evaluation & Analytics** (`/analytics`)
- **Real-time updates (`usePolling.js`):** Controlled interval polling (`10s` on Conversations, `15s` on Timeline, `20s` on Overview/Shipments) that skips overlapping requests and pauses automatically when the browser tab is hidden.
- **Security:** `TMS_API_KEY`, `LLM_API_KEY`, and `OPERATOR_API_KEY` are never bundled into the frontend. Operators enter credentials via the **Operator Session** modal stored in `sessionStorage` only and sent via `Authorization: Bearer <token>`, `x-operator-id`, and `x-operator-role`. Customer names are masked in table/detail payloads and PII is masked in timeline event details.

---

## 2. Backend Endpoints Added / Enhanced

### Metrics & Analytics (`/api/metrics/*`)
- `GET /api/metrics/overview?includeEval=false`
- `GET /api/metrics/failure-reasons?includeEval=false`
- `GET /api/metrics/languages?includeEval=false`
- `GET /api/metrics/daily-trends?days=14&includeEval=false`

### Shipments (`/api/shipments/*`)
- `GET /api/shipments?search=&failureReason=&shipmentStatus=&language=&paymentMode=&conversationStatus=&from=&to=&page=1&limit=25`
  - Masks `customerNameMasked`, omits raw phone/email, joins latest conversation summary.
- `GET /api/shipments/:awb?refresh=true|false`
  - Masks PII in `rawSnapshot` HTTP response.
- `GET /api/shipments/:awb/timeline?order=asc|desc`

### Conversations & Takeover (`/api/conversations/*`)
- `GET /api/conversations?awb=&status=&language=&includeEval=false`
- `GET /api/conversations/:id`
- `GET /api/conversations/:id/messages`
- `POST /api/conversations/:id/takeover` (operator/admin only)
- `POST /api/conversations/:id/operator-reply` (operator/admin only; requires active takeover; rejects `opted_out` with `409`; persists message + `outbound_message_sent` timeline event)
- `POST /api/conversations/:id/resume` (operator/admin only)
- `POST /api/conversations/:id/reminder` (operator/admin only)

### Brand Configuration (`/api/brands/*`)
- `GET /api/brands`
- `PUT /api/brands/:brandKey` (operator/admin only; `noPromiseGuardrailEnabled` is immutable `true`)

---

## 3. Metrics Formulas (Production Excludes Eval/Test Records)

By default `includeEval=false` excludes conversations with `isEval: true` and shipments/actions/events with AWBs matching `/^(EVAL-|TEST-|DLVSB)/i`.

| Metric | Calculation Formula |
| :--- | :--- |
| `totalNdrShipments` | Count of non-test `Shipment` documents in MongoDB |
| `customersContacted` | Distinct AWBs in `Conversation` where `lastOutboundAt != null` |
| `conversationsResolved` | Count of `Conversation` where `status = "resolved"` |
| `reattemptsScheduled` | Distinct AWBs with `TMSAction` (`actionType: "reattempt"`, `status ∈ ["succeeded", "reconciled"]`) |
| `rescuedShipments` | Distinct AWBs with `Conversation` where `outcome.tmsConfirmed = true` and `outcome.action ∈ ["reattempt", "address_update", "prepaid"]` |
| `rescuePercentage` | `(rescuedShipments / totalNdrShipments) * 100` (rounded to 1 decimal; `0` when denominator is `0`) |
| `contactedRescuePercentage` | `(rescuedShipments / customersContacted) * 100` |
| `avgResolutionTimeMinutes` | Mean `(outcome.completedAt - createdAt)` in minutes across resolved conversations |
| `pendingConversations` | Count of `Conversation` in `["active", "awaiting_confirmation", "human_takeover"]` |
| `escalatedConversations` | Count of `Conversation` in `["escalated_to_ops", "closed_politely"]` |
| `optOuts` | Count of `Conversation` where `status = "opted_out"` |

---

## 4. Testing Results

- **Backend Regression Suite (`npm --prefix Backend test`):** Verified all M2, M3, M4, and M5 tests (metrics accuracy, eval exclusion, shipment search/filters/PII masking, operator auth `401`/`403`, takeover → `operator-reply` → resume, opt-out reply lock, brand config CRUD with locked guardrail).
- **Frontend Production Build (`npm --prefix Frontend run build`):** Verified clean Vite + Tailwind CSS v4 bundle compilation.
- **Live Browser Verification:** Verified navigation across all 6 console routes, responsive layout, API error/empty/loaded states, and live backend connectivity.
