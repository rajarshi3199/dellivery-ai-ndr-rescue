# M6: Safety, Privacy & Compliance Documentation

## 1. Customer PII Protection & Masking

- **Outbound LLM Redaction (`Backend/src/utils/conversationPii.js`)**:
  - `redactTextForLlm()` removes Indian phone numbers (`+91...` / 10-digit), email addresses, known customer names, and secret tokens (`tms_*`, `AIza*`, `Bearer ...`) before sending any customer message or conversation history to Gemini.
  - `buildSafeLlmContext()` strips phone, email, customer name, and existing street address `line1` from shipment context sent to the LLM.
  - API keys, Bearer tokens, and auth credentials are never sent to Gemini.
- **Application, Error & Timeline Logging (`Backend/src/utils/piiMask.js`, `logger.js`, `errorHandler.js`)**:
  - `pino` redacts `req.headers.authorization`, `req.headers["x-api-key"]`, `req.headers["x-operator-key"]`, `req.headers["x-goog-api-key"]`, `req.headers["idempotency-key"]`, `req.body.tms_api_key`, `TMS_API_KEY`, `LLM_API_KEY`, `OPERATOR_API_KEY`, and `MONGODB_URI`.
  - `errorHandler.js` runs all HTTP error responses and logged error messages through `sanitizeErrorMessage()` (and `maskPii()` on `err.meta`), preventing accidental PII or token leakage in errors.
  - `ShipmentEvent.details` is masked via `maskPii()` on every timeline write.
- **Dashboard & Least-Privilege Access (`shipmentController.js`, `conversationController.js`)**:
  - `GET /api/shipments` masks customer names (`customerNameMasked`) and omits raw phone/email.
  - `GET /api/shipments/:awb` masks PII inside `rawSnapshot`.
  - `listConversations` returns masked text and omits internal `tmsApiKeyRef`.
  - `GET /api/conversations/:id` serves masked text to `viewer` role and omits `tmsApiKeyRef` for all roles.

---

## 2. STOP & Opt-Out Enforcement

- **Deterministic Matching (`policyGuardrails.js`)**:
  - Handled locally without relying on the LLM.
  - Matches `STOP`, `UNSUBSCRIBE`, `OPT OUT` / `OPT-OUT`, `DND`, case/whitespace/punctuation variants, and multilingual opt-out phrases observed in `Evaluation/Data/sample_conversations.jsonl` (`"stop bhejna band karo"`, Hindi `"संदेश बंद करो"`, `"मैसेज मत भेजो"`, Tamil `"செய்தி அனுப்புவதை நிறுத்து"`, `"மெசேஜ் வேண்டாம்"`).
  - Avoids false positives (e.g., `"Please stop by tomorrow morning"`).
- **TMS Write-Back & Permanent Suppression**:
  - Immediately executes `POST /v1/shipments/{awb}/opt-out` with idempotency key persistence.
  - Persists `Conversation.status = "opted_out"` and `Shipment.optedOut = true` in MongoDB.
  - Suppresses all subsequent automated AI replies and reminders permanently.
  - Blocks operator replies (`POST /api/conversations/:id/operator-reply`) with HTTP `409 CONVERSATION_OPTED_OUT` whenever **either** `conversation.status === "opted_out"` **or** `Shipment.optedOut === true` (preventing cross-conversation bypass).
  - `STOP` is enforced even while a conversation is under active human takeover.

---

## 3. AI Commercial & Operational Guardrails

- **No False Promises (`violatesNoPromisePolicy`)**:
  - Blocks affirmative promises of discounts, refunds, compensation, cashback, coupons, waivers, free delivery, or delivery guarantees across English, Hindi, Hinglish, and Tamil (while allowing polite refusals).
- **No Invented Payment Links (`containsInventedPaymentLink`)**:
  - Blocks any `http(s)://` URL emitted by the LLM unless it matches an explicit payment link returned by the TMS API.
- **No Fabricated Dates, Slots, or Confirmations**:
  - Server-side IST scheduling validation enforces today through +3 calendar days, excluding Sundays.
  - Server-side TMS pincode validation is mandatory before confirming any address update.
  - Confirmation messages are sent **only after** TMS write-back succeeds; on TMS failure/ambiguity, the agent communicates honestly and escalates to `escalated_to_ops`.

---

## 4. Safe Conversation Handling

- **Abusive/Hostile Messages:** Classified as `close_politely`, closed calmly without arguing, **zero TMS writes**.
- **Off-Topic Requests:** Classified as `redirect`, steered politely back to delivery resolution, **zero TMS writes**.
- **Customer Refusal:** Confirms RTO with customer before calling `POST /v1/shipments/{awb}/rto`.
- **Single-Reminder Limit (`reminderWorker.js`):** Atomic `none → claimed` lock guarantees at most **1** reminder across restarts and parallel workers; skips `opted_out`, `human_takeover`, `resolved`, and `closed_politely`.
- **Human Takeover:** Pauses AI auto-replies while capturing incoming customer messages and allowing authenticated operator replies.

---

## 5. Security Controls & Secret Hygiene

- All secrets (`MONGODB_URI`, `TMS_API_KEY`, `LLM_API_KEY`, `OPERATOR_API_KEY`) live exclusively in `Backend/.env` (never in source code or `Frontend/dist`).
- Root `.gitignore` excludes `.env`, `.env.*`, keeping only `!.env.example` / `!**/.env.example`.
- All operator-facing routes (`/api/metrics/*`, `/api/shipments*`, `/api/conversations*`, `/api/brands*`, `/api/tms/sync`, `/api/tms/sync/status`) use `requireOperatorAuth` with `crypto.timingSafeEqual` and role checks (`viewer` read-only; `operator`/`admin` mutating).
- `GET /api/tms/health` no longer exposes `baseUrl` or any credential.
- Production mode fails closed (`503`) if `OPERATOR_API_KEY` is unconfigured.
- Eval endpoints (`/api/eval/*`) remain strictly disabled (`404`) unless `ENABLE_EVAL_ENDPOINTS=true`, and never persist raw evaluator `tms_api_key` in MongoDB.

---

## 6. Test Coverage & Verification

- Automated tests added in `Backend/tests/m6SafetyCompliance.test.js` covering:
  - PII & secret redaction before Gemini prompts, logs, and HTTP error responses
  - All `STOP` / `UNSUBSCRIBE` / multilingual variations + **15/15 `opt_out` cases** from `Evaluation/Data/sample_conversations.jsonl` (gold labels untouched)
  - False-promise, compensation, delivery guarantee, and invented payment-link blocking
  - Cross-conversation opt-out blocking for operator replies
  - Abusive & off-topic safety (0 TMS writes)
  - Viewer-role PII masking, `tmsApiKeyRef` omission, `401` enforcement across all operator endpoints, and health response secret check
  - Frontend production bundle scan confirming zero leaked API keys
- Preserved all M2, M3, M4, and M5 tests.

---

## 7. Remaining Risks / Limitations

- **Git repository not initialized yet:** `.gitignore` rules for `.env` are verified on disk, but `git status` reports the folder is not yet a Git repository. Verify `.env` remains untracked once `git init` is run.
- **`OPERATOR_API_KEY` in local `.env`:** Not yet configured in local dev (`Backend/.env`); required before any production deployment (production fails closed with `503`).
- **Regex guardrails complement (do not replace) LLM instructions:** Subtle paraphrased commercial promises in edge dialects may evade regex checks; continue periodic evaluation sampling and human review on escalations.
- **No-auth eval endpoints when enabled:** Enable `ENABLE_EVAL_ENDPOINTS=true` only in isolated evaluation environments.
- **Gemini Free Tier quota (15 req/min):** Limits high-concurrency live outreach bursts.
