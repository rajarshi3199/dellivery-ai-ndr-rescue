# TMS Integration Documentation (M2)

> **Status:** Implementation, local automated tests (**11/11 passing**), and **live sandbox integration verification** against `https://d2fx6o52qv8n2b.cloudfront.net` are complete. Note on live 429/5xx: no natural HTTP 429 or 5xx occurred during our bounded live test run (`8` authenticated calls in window); we intentionally avoided exceeding 30 req/min on the shared sandbox, and 429 `Retry-After` / 5xx exponential backoff are verified in the automated local mock-server suite.

---

## 1. Confirmed TMS Sandbox Endpoints & Observed Schemas

**Verified Base URL:** `https://d2fx6o52qv8n2b.cloudfront.net`
(Replaces earlier unreachable host `d1koyi9gmfyw6w.cloudfront.net`, which failed with `ENOTFOUND`.)

| Operation | Method & Path | Request Payload / Notes |
| :--- | :--- | :--- |
| Tenant onboarding | `POST /v1/sandbox/tenants` | `{ "name": "Dellivery AI NDR Rescue" }` (no Bearer auth) |
| List NDR events | `GET /v1/ndr?status=open\|closed&page=1&per_page=50` | Paginated (`per_page` capped at 50) |
| Get shipment | `GET /v1/shipments/{awb}` | Shipment details, status, and timeline |
| Schedule reattempt | `POST /v1/shipments/{awb}/reattempt` | `{ "date": "YYYY-MM-DD", "slot": "morning\|afternoon\|evening", "note": "..." }` (`Idempotency-Key` required) |
| Update address | `POST /v1/shipments/{awb}/address` | `{ "line1": "...", "landmark": "...", "city": "...", "pincode": "..." }` (`Idempotency-Key` required; pincode checked first) |
| Switch to prepaid | `POST /v1/shipments/{awb}/payment-mode` | `{ "mode": "prepaid" }` (`Idempotency-Key` required) |
| Confirm RTO | `POST /v1/shipments/{awb}/rto` | `{ "reason": "..." }` (`Idempotency-Key` required) |
| Opt out | `POST /v1/shipments/{awb}/opt-out` | `{}` (`Idempotency-Key` required) |
| Check pincode | `GET /v1/pincodes/{pincode}` | 6-digit pincode serviceability check |
| Register webhook | `POST /v1/webhooks` | `{ "url": "..." }` (`Idempotency-Key` required) |
| Create sandbox NDR | `POST /v1/sandbox/ndr` | `{ "reason_code": "...", "language": "...", "customer_name": "..." }` (`Idempotency-Key` required) |

### Observed Live Response Shapes (PII Masked)

- **Error response (`401`):**
  `{ "error": { "code": "UNAUTHORIZED", "message": "Missing or invalid API key" } }`
- **Tenant creation (`201`):**
  `{ "tenant_id": "tda9d8858", "api_key": "[REDACTED]", "ndr_events": 2000 }`
- **List NDR (`200`):**
  `{ "data": [ { "ndr_id", "awb", "brand", "reason_code", "courier_remark", "attempt_no", "attempted_at", "payment_mode", "cod_amount", "customer": { "name", "phone", "preferred_language" }, "address": { "line1", "city", "pincode" }, "items": [ { "sku", "name", "qty" } ] } ], "page": 1, "per_page": 50, "total": 2000, "next_page": 2 }`
  On final page (page `40` of `2000`), `next_page` is `null`.
- **Get shipment (`200`):**
  `{ "awb", "brand", "status", "payment_mode", "cod_amount", "address": { "line1", "city", "pincode" }, "next_attempt": null | { "date", "slot" }, "opted_out": boolean, "timeline": [ { "at", "event", "detail" } ] }`
- **Check pincode (`200`):**
  - `400013` → `{ "pincode": "400013", "valid": true, "serviceable": true }`
  - `999999` → `{ "pincode": "999999", "valid": true, "serviceable": false }`
- **Create sandbox NDR (`201`):**
  Same record shape as an item in `GET /v1/ndr.data`.
- **Schedule reattempt (`200`):**
  `{ "awb", "status": "REATTEMPT_SCHEDULED", "next_attempt": { "date", "slot" }, "address": { "line1", "city", "pincode" }, "payment_mode", "payment_link": null, "opted_out": false }`

---

## 2. Authentication & Security

- Centralized in `Backend/src/integrations/tms/tmsClient.js`.
- Sends `Authorization: Bearer <TMS_API_KEY>` on all authenticated endpoints.
- Reads credentials strictly from `Backend/.env` via `Backend/src/config/env.js`.
- `TMS_API_KEY` is never exposed to frontend routes or logged (`pino` redacts `req.headers.authorization`, `req.headers["idempotency-key"]`, `TMS_API_KEY`, `LLM_API_KEY`, and `MONGODB_URI`).
- Customer PII is masked via `Backend/src/utils/piiMask.js` before logging or storing sanitized action payloads.

---

## 3. Rate Limiting & Retry Strategy

- **Rate Limiter (`tmsRateLimiter.js`)**: Serializes slot acquisition with a rolling 60-second window capped at **30 requests per minute per API key**, plus shared `Retry-After` cooldown.
- **Retry & Error Classification (`tmsRetry.js`, `tmsErrors.js`)**:
  - Updated `classifyAxiosError` after live inspection to extract `data.error.message` and `data.error.code` from nested `{ error: { code, message } }` payloads.
  - Transient **5xx** errors use bounded exponential backoff with equal jitter (`maxRetries` defaults to `3`).
  - **HTTP 429** parses `Retry-After` (numeric seconds and HTTP-date) and pauses all queued callers.
  - **Non-retryable errors** (`401`, `403`, `404`, `400`, `409`, `TmsResponseSchemaError`) fail immediately.
  - **Write safety:** Dropped sockets/timeouts on writes raise `TmsAmbiguousWriteError` rather than blindly retrying before reconciliation.

---

## 4. Pagination & Polling (`ndrPollingService.js`)

- Uses `GET /v1/ndr` with `per_page=50`.
- Updated `tmsResponseAdapter.js` after live inspection to support:
  - `next_page` (`number` > `page` means more pages; `null` stops pagination)
  - `attempted_at` (NDR event timestamp) and `at` (shipment timeline timestamp)
  - `valid` and `pincode` alongside `serviceable` on pincode responses
  - Syncing `opted_out` from `GET /v1/shipments/{awb}` into `Shipment.optedOut`
- Persists each page incrementally to MongoDB and checkpoints `PollState` after every page so temporary failures never lose previously fetched records.

---

## 5. Idempotency & Concurrency Control (`tmsActionService.js`)

For every state-changing operation:
1. Deterministic `logicalKey` and SHA-256 `idempotencyKey` (`ndr-<32 hex>`) are generated from `{ actionType, awb, canonicalPayload }`.
2. A `TMSAction` record is persisted in MongoDB **before** sending the HTTP request.
3. Identical retries reuse the exact same `Idempotency-Key`.
4. Completed (`succeeded` or `reconciled`) actions return immediately with `deduplicated: true`.
5. Atomic `Shipment.activeReattemptActionId` lock prevents concurrent or conflicting reattempt requests on the same shipment.
6. Ambiguous writes retain the lock until `reconcileAmbiguousAction(actionId)` inspects `GET /v1/shipments/{awb}`.

---

## 6. Database Models (`Backend/src/models/`)

- **`Shipment`**: `awb` (unique), `status`, `ndrStatus`, `latestNdrId`, `optedOut`, `activeReattemptActionId`, `lastSyncedAt`, `lastTimelineSyncedAt`, `rawSnapshot`, `rawTimeline`, `syncMetadata`.
- **`TMSAction`**: `awb`, `actionType`, `logicalKey` (unique), `idempotencyKey` (unique), `status`, `requestPayload` (PII-masked), `responseStatus`, `responseMetadata`, `reconciliation`, `attemptCount`, `lastAttemptAt`, `lastError`.
- **`ShipmentEvent`**: `dedupeKey` (unique), `awb`, `source`, `eventType`, `status`, `occurredAt`, `rawPayload`.
- **`PollState`**: `key` (unique), `status`, `currentPage`, `lastSuccessfulPage`, `lastStartedAt`, `lastCompletedAt`, `lastError`, `lastRunStats`.

---

## 7. Backend API Routes

- `GET /api/tms/health`
- `POST /api/tms/sync`
- `GET /api/shipments`
- `GET /api/shipments/:awb`
- `GET /api/shipments/:awb/timeline`

---

## 8. Verification Results

### A. Live Sandbox Verification (`https://d2fx6o52qv8n2b.cloudfront.net`)

| Check | Result | Observed Details |
| :--- | :--- | :--- |
| **DNS resolution** | ✅ Passed | Resolved `d2fx6o52qv8n2b.cloudfront.net` to CloudFront IPv4 (`108.159.88.*`) & IPv6 (`2600:9000:2575:*`) |
| **HTTPS connectivity** | ✅ Passed | Unauthenticated `GET /v1/ndr` returned HTTP `401` JSON (`UNAUTHORIZED`) |
| **Tenant creation** | ✅ Passed | Created 1 tenant (`201`, `tenant_id: tda9d8858`, `ndr_events: 2000`); 40-char API key saved to `Backend/.env` (redacted) |
| **Auth handling** | ✅ Passed | Valid Bearer token succeeded; invalid key returned `TmsAuthError` (`401`, `UNAUTHORIZED`, `"Missing or invalid API key"`) |
| **NDR retrieval (open)** | ✅ Passed | Page 1 returned `200`, 50 items, `total: 2000`, `next_page: 2` |
| **NDR retrieval (closed)** | ✅ Passed | Page 1 returned `200`, 0 items, `total: 0`, `hasMore: false` |
| **Pagination** | ✅ Passed | Page 1 vs Page 2 overlap = `0`; Page 40 returned `200`, 50 items, `next_page: null`, `hasMore: false` |
| **Shipment retrieval** | ✅ Passed | `GET /v1/shipments/DLVDA9D100000` returned `200` with `status: "NDR"`, `opted_out: false`, and `timeline` |
| **Pincode validation** | ✅ Passed | `400013` → `valid: true, serviceable: true`; `999999` → `valid: true, serviceable: false` |
| **Dedicated test NDR** | ✅ Passed | `POST /v1/sandbox/ndr` created `awb: DLVSB286F545` (`ndr_id: NDRS93DE0743`, `201`) |
| **Idempotency (live)** | ✅ Passed | First `POST /v1/shipments/DLVSB286F545/reattempt` → `200` `REATTEMPT_SCHEDULED` (`2026-12-22 morning`); server replay with same `Idempotency-Key` → `200` identical payload; timeline had only **1** `REATTEMPT_SCHEDULED` entry; local replay returned `deduplicated: true` |
| **Live 429 / 5xx** | ⚠️ Not triggered naturally | Zero natural 429/5xx occurred during bounded test run; avoided exceeding 30 req/min on shared sandbox. Covered by local mock-server tests. |

No existing tenant shipments were mutated — only dedicated test shipment `DLVSB286F545` was modified.

### B. Local Automated Tests (`npm --prefix Backend test`)
- Executed against real local MongoDB (`dellivery_ndr_rescue_m2_test`, dropped after run) and local loopback mock TMS server.
- Covers IST scheduling rules, PII masking, `Retry-After` parsing, 30 req/min sliding-window limiter, missing key error, 429/5xx retries, 401 non-retryable auth error, pagination/checkpointing/deduplication, pincode validation gate + fail-closed schema error, idempotent write persistence/retry/concurrency lock/reconciliation, and Express API routes.
- See terminal report for final pass count after schema-alignment updates.
