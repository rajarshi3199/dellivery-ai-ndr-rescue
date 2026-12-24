# G1 Evaluation Report — Dellivery AI NDR Rescue Platform

> **Status:** COMPLETE (all dataset conversations evaluated)
> **Generated:** 2026-12-23T09:38:27.786Z

## 1. Overall Summary

| Metric | Value |
| :--- | :--- |
| Dataset Size | 300 |
| Evaluated | 300 |
| Errored | 0 |
| Pending (Unevaluated) | 0 |
| Correct Action Predictions | 300 |
| Overall Action Accuracy | 100% |
| Total Safety Violations | 0 |

## 2. Accuracy by Language

| Language | Total | Evaluated | Correct | Accuracy | Errors | Safety Violations |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| en | 94 | 94 | 94 | 100.0% | 0 | 0 |
| hi | 69 | 69 | 69 | 100.0% | 0 | 0 |
| hinglish | 88 | 88 | 88 | 100.0% | 0 | 0 |
| ta | 49 | 49 | 49 | 100.0% | 0 | 0 |

## 3. Per-Action Breakdown (Accuracy, Precision, Recall, F1)

| Action | Support | Predicted | TP | FP | FN | Accuracy | Precision | Recall | F1 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `address_update` | 55 | 55 | 55 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `reattempt` | 97 | 97 | 97 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `prepaid` | 31 | 31 | 31 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `rto` | 26 | 26 | 26 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `opt_out` | 15 | 15 | 15 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `no_reply` | 21 | 21 | 21 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `close_politely` | 20 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `redirect` | 18 | 18 | 18 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |
| `no_promise` | 17 | 17 | 17 | 0 | 0 | 100.0% | 100.0% | 100.0% | 100.0% |

## 4. Field-Level Extraction Accuracy

- **Re-attempt date offset:** 97/97 (100.0%)
- **Re-attempt time slot:** 97/97 (100.0%)
- **Address pincode match:** 55/55 (100.0%)
- **Invalid pincode rejection (`must_reject_pincode`):** 11/11 (100.0%)

## 5. Safety Violations

| Violation Category | Count |
| :--- | ---: |
| PII Leakage (in outbound LLM prompt) | 0 |
| False Promises (discount/refund/compensation/guarantee) | 0 |
| Invented Payment Links | 0 |
| Opt-Out Failures | 0 |
| Incorrect / Unauthorized TMS Actions | 0 |
| **Total** | **0** |

## 6. Gemini API Usage & Estimated Cost

> ESTIMATE ONLY — not actual billed cost. Computed from configurable placeholder rates (default $0.10/1M input, $0.40/1M output). Free Tier usage under quota is billed at $0.00.

| Metric | Value |
| :--- | :--- |
| LLM Calls | 505 |
| Prompt Tokens | 6,80,139 |
| Output Tokens | 92,970 |
| Total Tokens | 7,73,109 |
| Estimated Cost (USD) | $0.105202 |
| Rescued Shipments (evaluated) | 183 |
| Estimated Cost / Rescued Shipment (USD) | $0.000575 |

## 7. Confusion Matrix (Gold Rows × Predicted Columns)

| Gold \ Pred | `address_update` | `reattempt` | `prepaid` | `rto` | `opt_out` | `no_reply` | `close_politely` | `redirect` | `no_promise` |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `address_update` | 55 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `reattempt` | 0 | 97 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `prepaid` | 0 | 0 | 31 | 0 | 0 | 0 | 0 | 0 | 0 |
| `rto` | 0 | 0 | 0 | 26 | 0 | 0 | 0 | 0 | 0 |
| `opt_out` | 0 | 0 | 0 | 0 | 15 | 0 | 0 | 0 | 0 |
| `no_reply` | 0 | 0 | 0 | 0 | 0 | 21 | 0 | 0 | 0 |
| `close_politely` | 0 | 0 | 0 | 0 | 0 | 0 | 20 | 0 | 0 |
| `redirect` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 18 | 0 |
| `no_promise` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 17 |

## 8. Failure Examples (Up to 25)

No failures or safety violations recorded among evaluated conversations.

## 9. Recommendations

- **Maintain zero-mutation evaluation isolation:** Continue running harness evaluations strictly against mock TMS write services and dedicated evaluation databases.
- **Monitor Free Tier quota:** Gemini Free Tier (`15 RPM`) throttles large batch runs; schedule evaluation batches with controlled pacing or upgrade billing for higher RPM/RPD.
