# Dellivery NDR Rescue

An operations pilot for failed cash-on-delivery shipments. The service polls the TMS automatically, opens a customer chat, confirms a recovery action and writes it back to the TMS. A customer who stays silent receives one reminder, then appears in the ops queue. The grader routes exercise the same conversation engine separately from pilot records.

## Run

Use Node 22.13 or newer. This app has no runtime packages to install.

```sh
cp .env.example .env
npm test
npm start
```

Set `TMS_API_KEY` for automatic polling and `OPS_PASSWORD` for the console. Sign in at `/ops` with username `ops` and that password. Use a sandbox tenant for the pilot. The TMS docs publish the tenant creation endpoint at [the sandbox root](https://d2fx6o52qv8n2b.cloudfront.net/). Turn on `EVAL_ENABLED=true` for grading. Use `GROQ_API_KEY` for optional intent classification on a restricted vocabulary. Validated rules and localized templates also work independently of Groq.

**Automatic path**
Process starts → poll all open NDR pages → create one chat per tenant and NDR → send the opening into the customer chat → watch for customer replies → send one reminder if silent → hand off to ops if still silent. On confirmation, the app persists the action and its write key before calling TMS. An unresolved write stays queued for the worker to retry with the original key.

The pilot channel is WhatsApp-style web chat. Its opening messages appear in the customer conversation automatically. Operators can open the private chat link from the console. Invitations through external messaging providers and outbound calls are outside this build.

## Run the pilot pack evaluation

Keep the original dataset private. Place `sample_conversations.jsonl` in `data/` or provide its path.

```sh
npm run eval -- data/sample_conversations.jsonl
npm run eval -- data/sample_conversations.jsonl --groq
```

The harness simulates TMS responses and advances an IST clock for reminders. It measures the nine gold outcomes, exact reschedule and address fields, writes on unsafe turns, and results by language. With Groq enabled and token prices configured in INR, it calculates model-only cost per simulated recovery action. The ops console measures confirmed rescues from the TMS delivered status, separately from accepted recovery actions. A production per-rescue cost includes channel and hosting costs.

## Deploy and prove it

Deploy the Dockerfile on a host that supports an always-running service and a persistent volume. Use **one replica and one Node process**. SQLite, the per-key TMS limiter, and per-contact locks are designed for that topology. Mount a volume and set `DB_PATH` to a file on it. Configure `STORE_SECRET` (at least 32 characters), `OPS_PASSWORD`, `TMS_API_KEY`, and `EVAL_ENABLED=true` in the host’s environment. Keep the same store secret across restarts. Use the host’s HTTPS public URL. Share ops test credentials through the submission’s private channel.

```sh
APP_URL=https://your-deployment.example npm run smoke
```

Provide the deployment’s dedicated sandbox key through `.env` or the environment. With `OPS_PASSWORD` set, the smoke test first waits for automatic outreach **without calling the eval routes**. It then runs the exact grader API and independently checks the sandbox shipment. A sandbox test shipment is created and rescheduled. Run the rest of [the acceptance checks](docs/acceptance.md) before submission.

[Discovery note](docs/discovery.md) · [Acceptance checklist](docs/acceptance.md) · [AI walkthrough](docs/walkthrough.md)

## Cloudflare Workers Free

The Worker uses the same routes and rescue logic as the Docker build. A SQLite Durable Object stores the case data, TMS rate-limit timestamps and the poll checkpoint. The cron trigger arms the object's recurring alarm. The alarm polls a bounded batch of pages, sends due reminders and retries pending writes. It runs without a visitor or an evaluation request.

1. Create a Worker on the **Workers Free** plan. Connect this repo or deploy with `npx wrangler deploy`. Use the root `wrangler.jsonc`; it declares the SQLite migration and cron trigger.
2. Add `STORE_SECRET` (generate a fresh value of at least 32 characters) and `OPS_PASSWORD` as Worker secrets. Add `GROQ_API_KEY` as a secret if you want Groq fallback. Set `TMS_API_KEY` as a secret to use an existing sandbox tenant. The default configuration creates and saves a dedicated sandbox tenant if none is supplied.
3. Deploy and wait for the scheduled trigger. Check `/healthz` for `automation_configured: true`. Use the public `workers.dev` URL.
4. For a live automation check, temporarily set `PILOT_SMOKE_ENABLED=true`, deploy, and open `/ops`. Press **Create sandbox NDR**. It creates an NDR at Dellivery only. The case must appear in the queue later through scheduled polling. Open it and check the **Outreach sent** timeline event and the customer chat's opening message before calling either grader route. Turn off the smoke button when done.
