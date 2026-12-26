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
