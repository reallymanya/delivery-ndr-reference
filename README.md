# Dellivery NDR Rescue

A delivery recovery pilot for Dellivery's cash-on-delivery shipments. When a courier records a failed attempt, the service picks it up from the transport management system (TMS), opens a WhatsApp-style web chat in the customer's language, and writes the agreed outcome back to the TMS. The ops team can see the full case history and take over when needed.

[Live app](https://delivery-ndr-reference.manyatakkar-01.workers.dev/) · [Discovery and pilot scope](docs/discovery.md) · [Acceptance checklist](docs/acceptance.md) · [Walkthrough](docs/walkthrough.md)

## The problem

About 18% of cash-on-delivery orders fail on the first attempt. Today, operators work a spreadsheet and call customers manually. A reachable customer may still end up with a returned parcel if the desk misses them in time or records the wrong instruction. Each return costs the brand ₹150–₹200 in two-way freight.

The pilot aims to reduce returns by giving customers an easier way to fix the delivery and giving couriers a clear, confirmed instruction in the system they already use.

## How the solution works

1. **Pick up the failure automatically.** A Cloudflare cron trigger starts a recurring background job. It reads open NDRs from the paginated TMS API, respects the 30-request-per-minute limit per key, backs off on failures, and saves its progress. A tenant and NDR ID identify a case so a repeated event does not open another chat.
2. **Start with the actual reason.** The chat opener reflects the delivery failure, such as customer unreachable, address issue, refusal, requested later delivery, or cash unavailable. The agent supports English, Hinglish, Hindi and Tamil. It can collect a new delivery slot, a corrected address and landmark, or a request to switch to prepaid or return the parcel.
3. **Confirm before writing.** The agent repeats the proposed change and waits for explicit confirmation. It checks reschedule dates in IST and calls the TMS pincode serviceability endpoint for address corrections. The app stores the exact action and an idempotency key before attempting the write. If the response is lost, retries use the same payload and key. The chat reports success after TMS acknowledgement.
4. **Give ops a way to intervene.** The console shows the conversation, shipment timeline, filters, and a takeover control. A silent customer gets one reminder, followed by a handoff to ops if there is still no reply. The console tracks contacted and resolved cases, time to resolve, and rescues confirmed by a delivered status.

## Why this approach

| Choice | Reason |
| --- | --- |
| Scheduled polling | Works with the sandbox's paginated API and starts outreach without an open browser or a grader request. |
| Rules and localized replies with optional intent classification | Rules handle confirmations and validation consistently. Optional Groq classification receives a restricted message projection and can help identify an intent. The application owns the proposed action and confirmation before any write. |
| SQLite in a Cloudflare Durable Object | Persists conversations, audit events, poll progress, rate-limit timestamps and pending writes across Worker restarts. |
| Pilot and evaluation use the same engine | The grader uses its own sandbox key and conversation records. Operator metrics and the live customer queue reflect the pilot. |

A customer who sends **STOP** is opted out of further contact. The agent closes abusive conversations politely, keeps personal details out of model prompts and logs, and avoids promises about refunds or discounts. The pilot uses web chat. External WhatsApp delivery, voice calls and payment processing are outside its scope.

## What an evaluator can verify

- **Automatic outreach.** [Open the verified sandbox chat](https://delivery-ndr-reference.manyatakkar-01.workers.dev/chat/e46b7ddc-f4c1-4ee3-9af0-e9ac640d06d0). Its opening message was created by scheduled polling for shipment `DLVS7D6D8921` before either grader route was called. In the [ops console](https://delivery-ndr-reference.manyatakkar-01.workers.dev/ops), search that AWB to see the case and timeline. The operator signs in as `ops` with the deployment's private password.
- **Conversation and TMS write-back.** Create an open NDR in the [TMS sandbox](https://d2fx6o52qv8n2b.cloudfront.net/). Use the evaluator endpoints below, then read the shipment in the TMS to verify the recorded action. The [acceptance checklist](docs/acceptance.md) covers additional cases.
- **Local evaluation.** The included harness passed 300 pilot-pack conversations with a simulated TMS. It checks outcome and field accuracy, reports results by language, and flags unexpected writes. Optional model cost is reported per simulated recovery action. The live ops console counts delivered rescues separately from recovery actions accepted by the TMS.

| Endpoint | Request body | Response |
| --- | --- | --- |
| `POST /api/eval/conversations` | `{"awb","tms_api_key"}` | `{"conversation_id","messages":[{"text"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages":[{"text"}]}` |

## Run locally

Use Node.js 22.13 or newer. The app has no runtime package dependencies.

```sh
cp .env.example .env
npm test
npm run eval -- data/sample_conversations.jsonl
npm start
```

Set `TMS_API_KEY` for polling, `OPS_PASSWORD` for the console, and `EVAL_ENABLED=true` for the grader endpoints. The optional `GROQ_API_KEY` enables intent classification. For a persistent Node deployment, use one process with `DB_PATH` on a mounted volume and a stable `STORE_SECRET` of at least 32 characters. On Cloudflare, `wrangler.jsonc` defines the Worker, cron, and SQLite Durable Object. Keep secrets out of the repository and preserve the deployed `STORE_SECRET` across releases so the Worker can read the stored TMS credential. Check `/healthz` for `automation_configured: true` after a deployment.

## Submission status and test access

| Area | Status |
| --- | --- |
| Automatic outreach | Verified on the hosted sandbox for AWB `DLVS7D6D8921` before calling the grader API. |
| Conversation outcomes and safe retries | Covered by the local tests and a 300-conversation replay with a simulated TMS. The live late-reply regression test is pending. |
| Ops console and customer chat | Customer chat uses its shipment link. The ops username is `ops`. Set the password with `OPS_PASSWORD` using [.env.example](.env.example) locally, or share the hosted password privately if reviewers need it. |
| Hosted availability at submission | Cloudflare temporarily blocked the Worker after its daily free-tier database quota was reached. |
| Bonuses | TMS pincode serviceability and Hindi/Tamil script replies are implemented. Outbound voice calls are outside scope. |

## AI usage log

| Where AI helped | How it was checked |
| --- | --- |
| Codex helped draft and revise the integration, conversation logic, tests, and deployment configuration. | We checked the TMS contract, ran the regression tests and replay harness, and verified a fresh automatic outreach case against the real sandbox. |
| Codex helped diagnose live deployment and chat failures. | We compared actual chat responses, deployment versions, health results, and Cloudflare logs. A code or build result alone was insufficient evidence of live behavior. |
| Optional Groq classification can suggest a supported intent when rules cannot resolve the message. | The model receives restricted input. Typed validation, the customer's confirmation, the TMS outcome and idempotent writes are handled in application code. The reported 300-case replay ran with the rules and a simulated TMS. |

[Architecture, data model and trade-offs](ARCHITECTURE.md)
