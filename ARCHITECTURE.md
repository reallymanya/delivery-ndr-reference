# Architecture

## Runtime flow

```mermaid
flowchart LR
    TMS["Dellivery TMS"] -->|"Open NDRs"| Worker["Scheduler and rescue engine"]
    Worker -->|"Opening and reminders"| Chat["Customer web chat"]
    Chat -->|"Customer replies"| Worker
    Worker -->|"Confirmed action"| TMS
    Worker <-->|"Cases, deadlines and writes"| DB["Durable SQLite"]
    Worker <-->|"Queue and takeover"| Ops["Ops console"]
```

Cloudflare's cron wakes a SQLite Durable Object. Its alarm processes paginated TMS events and due jobs. The same application logic runs under Node with local SQLite. The grader endpoints use a separate conversation lane and the grader's sandbox key. Customer and ops routes show pilot records.

## Data model

| Table | Purpose |
| --- | --- |
| `tenant_keys` | Tenant identifier and encrypted TMS credential. |
| `conversations` | Tenant, NDR ID, AWB, language, lane, status, drafts and reminder deadlines. Uniqueness on tenant, NDR ID and lane deduplicates ingestion. |
| `messages`, `timeline` | Ordered conversation messages and shipment audit events. |
| `operations` | Confirmed action, persistent idempotency key, write status and next retry time. |
| `opt_outs`, `model_usage` | Hashed-contact preferences scoped to a tenant, plus input and output token counts. |
| `cloud_runtime` | Cloudflare poll checkpoint, pilot tenant reference and per-key rate-limit timestamps. |

## Trade-offs

| Choice | Benefit and limit |
| --- | --- |
| Scheduled polling | Requires no incoming webhook setup and lets the app resume from a stored page. Outreach latency depends on polling cadence and the upstream rate limit. |
| Rules and approved replies with optional model classification | The model can suggest intent from restricted text. The application validates the action and asks for confirmation. Unexpected phrasing can still need clarification. |
| Persistent write queue and idempotency keys | An interrupted write can retry with the same body and key. The app only reports success after an acknowledged TMS response. |
| Single SQLite Durable Object | Keeps the pilot state and rate limits together. Sustained ops refreshes and polling share Cloudflare's account-level free-tier database quota. |
| Web chat and authenticated ops console | Demonstrates real automatic outreach and takeover with sandbox shipments. External WhatsApp delivery and voice calls are outside the pilot. |
