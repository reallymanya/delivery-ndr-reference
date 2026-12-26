import assert from 'node:assert/strict';
import { allowedDate, istDate } from '../src/domain.ts';

const app = process.env.APP_URL;
const key = process.env.TMS_API_KEY;
const tms = process.env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net';
if (!app || !key) throw new Error('Set APP_URL and TMS_API_KEY for a dedicated sandbox tenant.');
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function send(base: string, path: string, options: RequestInit = {}, retry = true) {
  let status = 0;
  for (let attempt = 0; attempt < (retry ? 4 : 1); attempt++) {
    const response = await fetch(new URL(path, base), { ...options, signal: AbortSignal.timeout(35000) });
    status = response.status;
    if (response.ok) return response.json();
    if (status < 500 && status !== 429) break;
    await pause(Math.max(2200, 1000 * (Number(response.headers.get('Retry-After')) || 0)));
  }
  throw new Error(path + ' failed with HTTP ' + status);
}
const post = (data: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
});
const auth = { Authorization: 'Bearer ' + key };
const health = await send(app, '/healthz');
assert.equal(health.ok, true);
assert.equal(health.automation_configured, true);
const fresh = await send(tms, '/v1/sandbox/ndr', post({
  reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Sandbox Smoke Test'
}, auth), false);
const awb = fresh.awb ?? fresh.ndr?.awb ?? fresh.event?.awb ?? fresh.data?.awb ?? fresh.data?.ndr?.awb;
assert.ok(typeof awb === 'string', 'Sandbox create-NDR response lacked an AWB');
await pause(2200);

const password = process.env.OPS_PASSWORD;
if (password) {
  const ops = { Authorization: 'Basic ' + Buffer.from('ops:' + password).toString('base64') };
  let ingested = false;
  for (let count = 0; count < 85 && !ingested; count++) {
    const result = await send(app, '/api/ops/cases?q=' + encodeURIComponent(awb), { headers: ops });
    const row = result.cases.find((item: { awb: string }) => item.awb === awb);
    if (row) {
      const view = await send(app, '/api/ops/cases/' + row.id, { headers: ops });
      ingested = view.timeline.some((event: { event: string }) => event.event === 'outreach_sent');
    }
    if (!ingested) await pause(2000);
  }
  assert.ok(ingested, 'Background poll did not create outreach before calling the grader API');
  console.log('Automatic poll and opening message verified on the deployed pilot queue.');
}
const init = await send(app, '/api/eval/conversations', post({ awb, tms_api_key: key }));
assert.equal(typeof init.conversation_id, 'string');
assert.equal(typeof init.messages[0]?.text, 'string');

const endpoint = '/api/eval/conversations/' + init.conversation_id + '/messages';
const now = Date.now();
const date = [1, 2, 3].map(offset => istDate(now, offset)).find(candidate => allowedDate(candidate, now));
assert.ok(date);
const proposed = await send(app, endpoint, post({ text: 'Please deliver on ' + date + ' in the afternoon.' }), false);
assert.match(proposed.messages[0]?.text, /confirm/i);
const receipt = await send(app, endpoint, post({ text: 'Yes, correct' }), false);
assert.match(receipt.messages[0]?.text, /accepted/i);
const shipment = await send(tms, '/v1/shipments/' + encodeURIComponent(awb), { headers: auth });
assert.ok(JSON.stringify(shipment).includes(date), 'TMS shipment does not show the scheduled date');
console.log('Grader contract and TMS write-back verified against the deployed app.');
