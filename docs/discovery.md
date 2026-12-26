# Dellivery NDR Rescue · Pilot discovery

## Who uses it and what happens today

**Ritu Malhotra, Head of Last-Mile Operations**, owns the return rate and pilot economics. **Fatima and the 40-person NDR desk** need a shared queue, a way to take over a chat, and a clear record of what happened. **Customers** need to fix the delivery in a language they use. **Couriers** need a single, correct instruction in the transport management system (TMS) for their next run. **Brands** bear ₹150–₹200 in two-way freight for each return.

About 18% of cash-on-delivery shipments fail their first attempt and produce a non-delivery report (NDR). The ops desk calls from a spreadsheet and reaches about 35% of customers, often after the courier has already marked the shipment for return. A slow response and a wrong or duplicate update can both turn a recoverable delivery into avoidable work.

## Pilot scope

- Poll the TMS for open NDRs and start one WhatsApp-style web chat per case. Use the preferred language to open and follow the customer's replies in English, Hinglish, Hindi or Tamil.
- Offer a re-attempt, capture an address correction with a landmark and serviceable pincode, or switch a willing COD customer to prepaid. Confirm the proposed change with the customer, then write it to the TMS. The TMS owns the payment link.
- Confirm return-to-origin (RTO) for a clear, confirmed refusal. Close abuse politely. Persist STOP immediately, write the opt-out to the TMS, and suppress future contact. Send one reminder for silence and queue the case for ops if silence continues.
- Show the shipment timeline, pending writes, human takeover and cohort metrics in the ops console. The pilot uses the hosted TMS sandbox and web chat. Live WhatsApp, production routing changes and payment processing are outside pilot scope.

## Success measures

| Measure | Definition and pilot target |
| --- | --- |
| Outreach within 30 minutes | NDRs with first outreach within 30 minutes of the recorded failed attempt ÷ eligible NDRs. Aim for all eligible cases. Track customer reply rate separately. |
| RTO rate | Returned shipments ÷ eligible NDR shipments in a matured pilot cohort. Client reference is 31%, with a four-week goal below 24%. Confirm the baseline denominator with ops. |
| Re-attempt success | Delivered shipments after re-attempt ÷ shipments with a completed re-attempt. Four-week goal above 70%. |
| Time to resolve | Median time from NDR to confirmed TMS resolution. Four-week goal under two hours. Report the age of open cases separately. |
| Rescue and cost | Report TMS-accepted recovery actions as a leading indicator. Count confirmed rescues when recovered shipments are delivered. Divide pilot costs by confirmed rescues, with ₹10 as the finance threshold. If delivery outcomes are unavailable, label the cost per accepted recovery action as an estimate. |

## Main risks and controls

| Risk | Control |
| --- | --- |
| A TMS write succeeds but the response is lost | Persist the action and its idempotency key before sending. Retry the same payload with the same key. Reconcile ambiguous results against the shipment timeline and show pending status until verified. |
| Polling misses or duplicates cases | Follow pagination, respect the per-key rate limit across processes, and deduplicate by tenant and NDR ID. Count ingestion lag and duplicate suppression. |
| Wrong dates, addresses or customer intent | Validate today through three days ahead in IST, exclude Sundays and check pincode serviceability. Ask for clarification or hand over uncertain cases. |
| Personal data or unsupported promises leave the system | Keep names, phones and addresses out of model inputs and logs. Use approved reply templates, protect customer and ops views, and audit opt-outs and takeover. |

In week one, compare pilot cases with a matched manual-call cohort by brand, failure reason and attempt number. Check response time, accepted recovery actions, wrong or duplicate updates, opt-outs, unresolved cases and pincode rejections daily. Compare delivery and RTO outcomes once both cohorts have had time to settle.

*Sources: Dellivery pilot pack v1.1 client brief and kick-off transcript, plus the hosted TMS sandbox documentation.*
