# Discovery Document — Dellivery AI NDR Rescue Platform

## 1. Business Context & Problem Statement

Cash-on-Delivery (COD) shipments represent a high-risk segment for last-mile logistics. At Dellivery, **approximately 18% of COD shipments fail on the first delivery attempt**, generating Non-Delivery Reports (NDRs). The existing manual NDR desk achieves only **~35% customer reach**, leaving the majority of failed deliveries uncontacted in time and contributing to a **31% pilot Return-to-Origin (RTO) rate**.

The goal of the **Dellivery AI NDR Rescue Platform** is to automate timely, multilingual customer outreach after failed deliveries, diagnose failure reasons, apply policy-compliant resolutions, update the Transport Management System (TMS) safely, and equip operations teams with live visibility and exception handling.

---

## 2. Users & Stakeholders

| Role | Interest / Responsibility |
| :--- | :--- |
| **End Customers (COD Recipients)** | Receive clear, timely outreach in their preferred language; reschedule delivery, confirm availability, correct address details, or opt out/cancel cleanly. |
| **NDR Operations Specialists** | Monitor exception queues, handle escalated or complex conversations, override automated decisions when needed, and verify TMS sync health. |
| **Hub / Last-Mile Dispatch Leads** | Receive validated re-attempt schedules, updated addresses, and cleaner manifest lists to maximize next-day delivery success. |
| **Operations / Pilot Managers** | Track SLA compliance, reach rates, re-attempt conversion, RTO reduction, and median resolution time. |
| **Engineering / Platform Team** | Maintain reliable TMS sandbox/production integration, guardrails, observability, idempotency, and evaluation harness compatibility. |
| **Compliance / Legal Stakeholders** | Ensure messaging opt-out enforcement, customer privacy, and strict adherence to no-unauthorized-promise guardrails. |

---

## 3. Existing NDR Workflow

1. Delivery executive marks a COD shipment as failed in the field app / TMS with a failure reason code.
2. NDR records accumulate in the TMS and are exported or reviewed manually in batches by the NDR desk.
3. Operations agents manually attempt phone calls or follow-ups, typically well after the 30-minute window.
4. Approximately 35% of customers are reached; unreached shipments linger until max attempts expire.
5. Agents manually interpret responses (often across regional languages) and key updates back into the TMS without standardized validation or automated idempotency.
6. Unresolved shipments convert to RTO, incurring reverse logistics cost and lost revenue.

---

## 4. Problems in the Current Workflow

- **Low reach & slow response**: Manual queues reach only ~35% of customers and routinely miss the optimal contact window right after a failed attempt.
- **Language friction**: Regional language preferences slow down resolution and increase miscommunication during manual calls.
- **High RTO & rework**: Unconfirmed deliveries, incorrect addresses/pincodes, and Sunday scheduling errors waste dispatch attempts and drive pilot RTO to 31%.
- **Fragile TMS updates**: Manual or unguarded writes risk duplicate updates, unvalidated pincodes, and dropped actions during transient TMS errors.
- **Limited operational visibility**: Managers lack a unified real-time view of NDR SLA breaches, outreach status, opt-outs, escalations, and failure root causes.

---

## 5. Success Metrics (Pilot Targets)

| Metric | Baseline | Target |
| :--- | :--- | :--- |
| **First-attempt COD failure rate** | ~18% | Context metric (trigger volume for NDR rescue) |
| **Customer contact SLA** | Manual / delayed | **Within 30 minutes** of NDR creation |
| **Customer reach rate** | ~35% | Track improvement above baseline |
| **Pilot RTO rate** | 31% | **Below 24%** |
| **Re-attempt success rate** | Baseline tracked in pilot | **Above 70%** |
| **Median resolution time** | Manual / multi-hour | **Below 2 hours** |

---

## 6. Project Scope (In Scope)

- **NDR Ingestion & Sync**: Paginated syncing of NDR records from the TMS with rate-limit compliance, retries, and resilient error handling.
- **Automated Multilingual Outreach**: Initial customer contact within 30 minutes, structured conversation tracking, and enforcement of a strict single-reminder policy.
- **Resolution & Policy Engine**: Capture customer intent (reschedule, address update, confirm COD readiness, cancel, opt out, escalate), validate pincodes before address updates, and enforce re-attempt scheduling rules.
- **Safe TMS Write-Back**: Update delivery actions using `Idempotency-Key` headers and robust retry/backoff handling for transient HTTP 500 errors.
- **Operations Dashboard**: React web UI for monitoring NDR cases, SLA timers, conversation transcripts, escalations, opt-outs, and live pilot metrics.
- **Evaluation Compatibility**: Conditional evaluation hooks gated by `ENABLE_EVAL_ENDPOINTS` to support automated assignment evaluation without polluting production behavior.

---

## 7. Non-Scope (Out of Scope for Initial Pilot)

- Replacing the core TMS, courier dispatch routing engine, or field rider mobile application.
- Issuing automated refunds, shipping discounts, promo credits, or free-delivery waivers.
- Full payment gateway processing or prepaid-to-COD order conversion workflows.
- Unbounded marketing campaigns, cross-selling, or multi-reminder follow-up sequences.
- Fabricated/static AI simulations or hardcoded demo KPIs presented as live operational data.

---

## 8. Actual TMS & Operational Constraints

| Constraint | Requirement |
| :--- | :--- |
| **API Rate Limit** | Maximum **30 requests per minute per API key**. Requires request queuing/throttling and backoff. |
| **Pagination** | **50 records per page** for listing/sync endpoints. |
| **Reliability** | **Random HTTP 500 errors** occur from the TMS. Implement bounded retries with exponential backoff and jitter, plus dead-letter/retry tracking. |
| **Idempotency** | All write operations must include an **`Idempotency-Key`** header to prevent duplicate updates on retry. |
| **Address Updates** | **Pincode validation** is mandatory before submitting any address update to the TMS. |
| **Reminder Limit** | **One reminder only** per NDR case; do not send repeated follow-ups. |
| **Opt-Out Handling** | Receiving **`STOP`** must immediately trigger customer opt-out and suppress further outreach. |
| **Commercial Guardrail** | **Never promise discounts, refunds, or free delivery** under any circumstance. |
| **Re-attempt Window** | Re-attempt scheduling is allowed only from **today to 3 days ahead, excluding Sundays**. |

---

## 9. Technical Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| **TMS throttling (30 req/min) during NDR spikes** | Centralize TMS calls behind a rate-limited integration client with token-bucket throttling and prioritization (writes/urgent SLAs ahead of bulk reads). |
| **Transient HTTP 500 failures causing lost or duplicate updates** | Use deterministic `Idempotency-Key` headers per logical action, exponential backoff retries, and persistent pending-sync status in MongoDB. |
| **AI hallucination or unauthorized promises** | Enforce deterministic policy validation after LLM intent extraction; block discount/refund/free-delivery language via guardrails; route uncertain cases to human review. |
| **Invalid address or Sunday reschedule writes** | Run server-side schema, pincode serviceability, and date-window validation (today through +3 days, excluding Sundays) before calling TMS write APIs. |
| **Duplicate outreach or post-opt-out messaging** | Persist canonical opt-out and reminder-sent state atomically in MongoDB and check immediately before dispatching any outbound message. |
| **MongoDB or LLM provider downtime** | Isolate external dependencies behind service adapters, log structured errors with `pino`, surface degraded status via health checks, and support safe retry queues. |

---

## 10. Privacy & Safety Constraints

- **Data Minimization & Secrets Hygiene**: Store only fields necessary for NDR resolution and auditability; keep all API keys, DB URIs, and secrets strictly in environment variables (never in source code).
- **Opt-Out Compliance**: Immediately honor `STOP` messages across all active workflows and prevent re-engagement during the active cycle.
- **Consumer Protection & Policy Guardrails**: Prohibit false commitments regarding discounts, refunds, compensation, or free delivery; disclose clearly when a case requires human review.
- **Auditability**: Maintain tamper-evident, structured logs of outbound contacts, customer replies, AI/policy decisions, and TMS write attempts (including idempotency keys and outcomes) without leaking sensitive credentials or excessive PII.
- **Access & Evaluation Safety**: Gate evaluation endpoints strictly behind `ENABLE_EVAL_ENDPOINTS`, apply rate limiting and security headers (`helmet`), and validate all external payloads with `zod`.
