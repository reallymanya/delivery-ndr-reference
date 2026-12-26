import test from 'node:test';
import assert from 'node:assert/strict';
import { automationTick } from '../src/scheduler.ts';
import { Store } from '../src/store.ts';
import { Rescue } from '../src/rescue.ts';
import { Tms } from '../src/tms.ts';

test('scheduled ticks checkpoint pages and open a fresh chat without calling a request route', async t => {
  const key = 'sandbox-key';
  const store = new Store(':memory:', 'checkpoint-test');
  t.after(() => store.close());
  const visited: number[] = [];
  let cursor = 1;
  let fail = false;
  const tms = new Tms({
    spacingMs: 0,
    attempts: 1,
    fetcher: async url => {
      const page = Number(new URL(String(url)).searchParams.get('page'));
      visited.push(page);
      if (fail && page === 3) return new Response(null, { status: 500 });
      return Response.json({ events: page === 3 ? [{
        ndr_id: 'fresh-case', awb: 'fresh-awb', brand: 'Pilot', reason_code: 'CUSTOMER_NOT_REACHABLE',
        attempted_at: '2027-01-01T12:00:00Z', customer: { preferred_language: 'en' }, address: { city: 'Delhi' }
      }] : [], next_page: page < 3 ? page + 1 : null });
    }
  });
  const rescue = new Rescue(store, tms);
  const checkpoint = { read: () => cursor, write: (page: number) => { cursor = page; } };
  await automationTick(rescue, key, checkpoint, 2);
  assert.equal(cursor, 3);
  fail = true;
  await assert.rejects(automationTick(rescue, key, checkpoint), /500/);
  assert.equal(cursor, 3);
  fail = false;
  await automationTick(rescue, key, checkpoint);
  assert.deepEqual(visited, [1, 2, 3, 3]);
  assert.equal(cursor, 1);
  const cases = store.list(store.register(key), '', '', '', 'fresh-awb');
  assert.equal(cases.length, 1);
  const id = String(cases[0].id);
  assert.equal(store.timeline(id).at(-1)?.event, 'outreach_sent');
  assert.match(store.messages(id)[0].text, /try again/);
});
