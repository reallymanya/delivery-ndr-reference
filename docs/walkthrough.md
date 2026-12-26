# AI walkthrough

## 20-minute route

| Time | Demonstration |
| --- | --- |
| 0–3 min | Explain failed COD delivery, the manual calling queue, and the targets in the discovery note. Create a sandbox NDR. On the deployed console, wait for automatic outreach from the worker without calling the grader. |
| 3–7 min | Open the customer chat. Ask in Hinglish or Tamil for a new slot. Reject a Sunday, show the exact replacement slot, and confirm. Show the same value on the TMS shipment and ops timeline. |
| 7–11 min | Run the lost-response and restart tests. Show which record stores the canonical payload and idempotency key, when it is saved, and why the worker can repeat the request safely. |
| 11–15 min | Demonstrate the reminder-to-ops handoff and operator reply. Show a STOP case and an invalid pincode. Point to the shared engine called by the live chat and grader routes. |
| 15–20 min | Explain the model boundary, compare the sample pack with the live smoke test, and describe the first week of measurement. |

For a wrong reschedule, tell the ops lead exactly what the customer confirmed, what the TMS accepted, and what the courier may see. Use the shipment timeline to isolate the discrepancy. If the case is still active, take it over to stop automated replies. For a completed or uncertain write, coordinate the correction with the authorized TMS operator and verify the corrected shipment before telling the customer it is fixed. Explain whether the bug was in interpretation, confirmation, or write-back.

Groq may interpret a masked delivery reply and propose a direction. The customer must explicitly confirm the concrete action before the service writes it. Explain how the closed vocabulary protects personal data and which useful details it discards. The pilot replay uses simulated TMS responses and fixtures already available during development. Use the live smoke check and fresh, unscripted turns as separate evidence.

In week one, compare a matured pilot cohort against manual handling by brand, reason, and attempt number. Track first outreach within 30 minutes, customer replies, wrong or duplicate writes, opt-outs, and time to resolve. Then measure delivery after re-attempt, RTO, and cost per confirmed rescue.
