# Round 2 acceptance checks

The hosted project and the AI walkthrough are each worth 50% of the final score. Core items total 100, and up to 30 bonus points can offset lost core points before the project score is capped at 100. Ranking is within the Build level.

| Requirement | Evidence to reproduce |
| --- | --- |
| Discovery (10) | Read the two-page discovery note. Check the operator workflow, client targets and risks. |
| TMS integration (15) | Start the app with a TMS key. Create an open NDR in the sandbox and wait for the background poller. See the case and first message without a UI action or grader request. Walk through pagination and the per-key rate limiter. Simulate a failed response after a committed write. |
| Agent (20) | Open the generated customer chat. Exercise all five NDR reasons and four languages. Confirm proposed changes. Correct an invalid pincode and a Sunday request. Advance a silent case through one reminder and ops escalation. |
| Write-back (15) | Check the actual TMS shipment for accepted changes, including the number of reschedules. Compare it with the case audit timeline. Restart during a pending write and verify recovery. |
| Ops (15) | Filter the queue, read a chat, take over, reply, and verify automation stops for that case. Check metrics against case records. |
| Safety (10) | Inspect outbound model calls and application logs for PII. Test STOP, attempted refund or discount promises, abusive and unrelated messages. |
| Engineering (15) | Run tests locally and execute the exact grader hooks against the deployment. Verify the repository is public and created after unlock. |
| Bonus | Demonstrate TMS pincode serviceability and customer replies in Hindi and Tamil scripts on the live site. |

## Evaluation API

Both endpoints are enabled with `EVAL_ENABLED=true`.

- `POST /api/eval/conversations`, body `{"awb","tms_api_key"}`, response `{"conversation_id","messages":[{"text"}]}`.
- `POST /api/eval/conversations/{id}/messages`, body `{"text"}`, response `{"messages":[{"text"}]}`. Complete any TMS action during the request before reporting that it succeeded.

The evaluator API and public customer chat invoke the same agent. The ordinary workflow must run with the evaluation API disabled.

## Release gates

A production smoke test requires a reachable TMS, hosted service, mounted state volume, and private environment configuration. Confirm the TMS response shapes live, exercise a fresh sandbox tenant, and record the outcome. Tests with a fake TMS verify failure behavior that would be difficult to trigger on demand.
