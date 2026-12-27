import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutomation, Rescue } from '../src/rescue.ts';
import { Store } from '../src/store.ts';
import { Tms } from '../src/tms.ts';
import { projectText } from '../src/intent.ts';
import type { Ndr } from '../src/domain.ts';

export const event: Ndr = {
  ndr_id: 'ndr1', awb: 'awb1', brand: 'Demo', reason_code: 'CUSTOMER_NOT_REACHABLE',
  attempted_at: '2027-01-04T10:00:00+05:30', customer: { preferred_language: 'en', phone: '9876543210' }, address: { city: 'Chennai' }
};
function fixture() {
  let now = Date.parse('2027-01-04T10:00:00+05:30');
  const store = new Store(':memory:', 'testing');
  const writes: { path: string; key: string | null; body: string }[] = [];
  const tms = new Tms({ spacingMs: 0, fetcher: async (url, options) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/ndr') return Response.json({ events: [event], next_page: null });
    if (path.includes('/pincodes/')) return Response.json({ serviceable: path.endsWith('600001') });
    writes.push({ path, key: new Headers(options?.headers).get('Idempotency-Key'), body: String(options?.body) });
    return Response.json({ ok: true });
  } });
  const rescue = new Rescue(store, tms, { now: () => now, remindIn: 10, handoffIn: 10 });
  return { store, rescue, writes, step: () => { now += 20; } };
}

test('background automation starts a customer chat, sends one reminder and routes silence to ops', async () => {
  const { store, rescue, step, writes } = fixture();
  const stop = runAutomation(rescue, 'demo-key', 5, 5);
  try {
    const tenant = store.register('demo-key');
    const until = async (condition: () => unknown) => {
      for (let i = 0; i < 80; i++) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.fail('Background job did not reach the expected condition');
    };
    await until(() => store.list(tenant, '', '', '', '').length);
    const id = String(store.list(tenant, '', '', '', '')[0].id);
    assert.equal(store.messages(id).length, 1);
    step();
    await until(() => store.messages(id).length === 2);
    step();
    await until(() => store.get(id)?.status === 'human');
    assert.equal(store.timeline(id).filter(x => x.event === 'reminder_sent').length, 1);
    assert.equal(writes.length, 0);
    assert.equal(await rescue.operatorMessage(id, 'Ops can help with your delivery.'), true);
  } finally { stop(); }
});

test('a changed slot gets a new confirmation and concurrent confirmations write once', async () => {
  const { store, rescue, writes } = fixture();
  const { id } = rescue.start(event, 'key', 'eval');
  assert.match((await rescue.turn(id, 'நாளை காலை வாருங்கள்'))[0], /உறுதிப்படுத்துங்கள்/);
  assert.match((await rescue.turn(id, 'நாளை மாலை வாருங்கள்'))[0], /மாலை/);
  assert.equal(writes.length, 0);
  await Promise.all([rescue.turn(id, 'ஆம், சரி'), rescue.turn(id, 'ஆம், சரி')]);
  assert.equal(writes.length, 1);
  assert.match(writes[0].body, /"slot":"evening"/);
  assert.equal(store.get(id)?.status, 'resolved');
});

test('a late reply resumes an unclaimed case and leaves a claimed case with operations', async () => {
  const { store, rescue, step, writes } = fixture();
  const { id } = rescue.start({ ...event, reason_code: 'FUTURE_DELIVERY_REQUESTED' }, 'key', 'pilot');
  const claimed = rescue.start({ ...event, ndr_id: 'claimed', reason_code: 'FUTURE_DELIVERY_REQUESTED' }, 'key', 'pilot').id;
  step();
  await rescue.runJobs();
  step();
  await rescue.runJobs();
  assert.equal(store.get(id)?.status, 'human');
  assert.equal(await rescue.takeover(claimed), true);
  assert.match((await rescue.turn(id, 'kal'))[0], /subah/);
  assert.match((await rescue.turn(id, 'subah'))[0], /confirm kijiye/i);
  assert.deepEqual(await rescue.turn(claimed, 'kal subah'), []);
  assert.equal(store.get(claimed)?.status, 'human');
  assert.equal(store.get(id)?.status, 'active');
  assert.equal(store.timeline(id).filter(({ event }) => event === 'automation_resumed').length, 1);
  assert.equal(writes.length, 0);
});

test('common Hinglish refusal and confirmation replies produce one TMS return', async () => {
  const { store, rescue, writes } = fixture();
  for (const [index, request] of ['nahi chahiye', 'wapis bhejo'].entries()) {
    const { id } = rescue.start({ ...event, ndr_id: `refusal-${index}`, reason_code: 'CUSTOMER_REFUSED' }, 'key', 'eval');
    assert.match((await rescue.turn(id, request))[0], /confirm kijiye/i);
    assert.equal(writes.length, index);
    await rescue.turn(id, 'haa');
    await rescue.turn(id, 'haa');
    assert.equal(writes.length, index + 1);
    assert.equal(writes[index].path, '/v1/shipments/awb1/rto');
    assert.equal(store.get(id)?.outcome, 'rto');
  }
});

test('checks pincode before proposing address changes and requires a fresh confirmation', async () => {
  const { rescue, writes } = fixture();
  const { id } = rescue.start({ ...event, reason_code: 'ADDRESS_ISSUE' }, 'key', 'eval');
  assert.match((await rescue.turn(id, 'Flat 24, West Street, near the library, pincode 600000'))[0], /can’t deliver/);
  assert.match((await rescue.turn(id, 'Sorry, 600001'))[0], /confirm/);
  assert.equal(writes.length, 0);
  await rescue.turn(id, 'Yes, correct');
  assert.deepEqual(JSON.parse(writes[0].body), { city: 'Chennai', line1: 'Flat 24, West Street', landmark: 'the library', pincode: '600001' });
});

test('STOP calls the TMS and suppresses new outreach for the same contact', async () => {
  const { store, rescue, writes } = fixture();
  const { id } = rescue.start(event, 'key', 'pilot');
  await rescue.turn(id, 'STOP');
  assert.equal(writes[0].path, '/v1/shipments/awb1/opt-out');
  const second = rescue.start({ ...event, awb: 'awb2', ndr_id: 'ndr2' }, 'key', 'pilot');
  assert.equal(store.messages(second.id).length, 0);
  assert.equal(store.get(second.id)?.status, 'opted_out');
  assert.equal(await rescue.operatorMessage(id, 'hello'), false);
  assert.deepEqual(await rescue.turn(id, 'STOP'), []);
});

test('PII projection keeps names, phone numbers and unrecognized address words out of the model input', () => {
  const projected = projectText('I want delivery to Manya at 24 Shanti Apartments near SBI ATM. Phone 9876543210');
  assert.match(projected, /want delivery/);
  assert.doesNotMatch(projected, /Manya|Shanti|Apartments|SBI|9876543210|24/iu);
});

test('brand policy can restrict prepaid and change tone, while STOP remains available', async () => {
  const { store, writes, rescue: original } = fixture();
  const { BrandPolicies } = await import('../src/brands.ts');
  const rescue = new Rescue(store, original.tms, { brands: new BrandPolicies('{"Demo":{"tone":"formal","languages":["en"],"actions":["reattempt"]}}') });
  const { id } = rescue.start({ ...event, reason_code: 'COD_NOT_READY', customer: { preferred_language: 'ta' } }, 'key', 'pilot');
  assert.match(store.messages(id)[0].text, /^Hello/);
  await rescue.turn(id, 'Send me a UPI link');
  assert.equal(store.timeline(id).at(-1)?.event, 'brand_action_blocked');
  assert.equal(writes.length, 0);
  await rescue.turn(id, 'STOP');
  assert.equal(writes.length, 1);
});

test('a queued write survives a service restart and recovers using the stored key', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'rescue-restart-'));
  const state = join(dir, 'state.sqlite');
  const operations = new Set<string>();
  const requests: string[] = [];
  let now = Date.parse('2027-01-04T04:00:00Z');
  let loseResponse = true;
  let store = new Store(state, 'stable secret');
  const tms = new Tms({ spacingMs: 0, attempts: 1, fetcher: async (url, options) => {
    if (options?.method === 'GET') return Response.json({ status: 'delivered' });
    const key = new Headers(options?.headers).get('Idempotency-Key')!;
    requests.push(key);
    operations.add(key);
    if (loseResponse) throw new TypeError('response lost after commit');
    return Response.json({ ok: true });
  } });
  try {
    let rescue = new Rescue(store, tms, { now: () => now });
    const { id } = rescue.start(event, 'stable-tms-key', 'pilot');
    await rescue.turn(id, 'Tomorrow in the morning');
    const pending = await rescue.turn(id, 'Yes, correct');
    assert.match(pending[0], /still checking/);
    assert.ok(store.pending(id));
    store.close();
    store = new Store(state, 'stable secret');
    rescue = new Rescue(store, tms, { now: () => now });
    loseResponse = false;
    now += 60001;
    await rescue.runJobs();
    assert.equal(store.get(id)?.status, 'resolved');
    assert.equal(operations.size, 1);
    assert.deepEqual(requests, [requests[0], requests[0]]);
    now += 600001;
    await rescue.runJobs();
    assert.equal(store.metrics(store.register('stable-tms-key')).rescued, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true });
  }
});

test('AI-assisted intent proposes an action but cannot skip customer confirmation', async () => {
  const { store, writes, rescue: original } = fixture();
  const rescue = new Rescue(store, original.tms, { infer: async () => ({ intent: 'prepaid', input: 30, output: 10 }) });
  const { id } = rescue.start({ ...event, reason_code: 'COD_NOT_READY' }, 'key', 'pilot');
  assert.match((await rescue.turn(id, 'Could I use my debit card instead?'))[0], /confirm.*prepaid/i);
  assert.equal(writes.length, 0);
  await rescue.turn(id, 'Yes, correct');
  assert.equal(writes[0].path, '/v1/shipments/awb1/payment-mode');
  assert.equal(store.metrics(store.register('key')).input_tokens, 30);
});

test('a Sunday proposal cannot be confirmed and a later valid slot can', async () => {
  const { store, writes, rescue: original } = fixture();
  const rescue = new Rescue(store, original.tms, { now: () => Date.parse('2027-01-02T04:00:00Z') });
  const { id } = rescue.start(event, 'key', 'eval');
  assert.match((await rescue.turn(id, 'Tomorrow morning'))[0], /Sunday/);
  await rescue.turn(id, 'Yes, correct');
  assert.equal(writes.length, 0);
  await rescue.turn(id, 'Day after tomorrow evening');
  await rescue.turn(id, 'Yes, correct');
  assert.equal(JSON.parse(writes[0].body).date, '2027-01-04');
});
