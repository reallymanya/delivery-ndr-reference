import test from 'node:test';
import assert from 'node:assert/strict';
import { Tms } from '../src/tms.ts';

test('a committed write with a lost response retries with identical key and payload', async () => {
  const committed = new Map<string, string>();
  let calls = 0;
  const tms = new Tms({ spacingMs: 0, sleep: async () => {}, fetcher: async (_url, opts) => {
    const key = new Headers(opts?.headers).get('Idempotency-Key')!;
    assert.equal(key, 'operation-1');
    calls++;
    if (calls === 1) {
      committed.set(key, String(opts?.body));
      throw new TypeError('connection reset');
    }
    assert.equal(committed.get(key), opts?.body);
    return Response.json({ ok: true });
  } });
  await tms.write('key', 'awb', { kind: 'reattempt', body: { date: '2027-01-04', slot: 'evening', note: 'Confirmed' } }, 'operation-1');
  assert.equal(calls, 2);
  assert.equal(committed.size, 1);
});

test('uses pagination, honors Retry-After and spaces calls per key', async () => {
  let clock = 0;
  const calls: { time: number; page: string | null }[] = [];
  const tms = new Tms({
    now: () => clock, sleep: async ms => { clock += ms; },
    fetcher: async url => {
      const page = new URL(String(url)).searchParams.get('page');
      calls.push({ time: clock, page });
      if (calls.length === 1) return new Response('', { status: 429, headers: { 'Retry-After': '5' } });
      return Response.json({ events: [], next_page: page === '1' ? 2 : null });
    }
  });
  const first = await tms.page('key');
  const second = await tms.page('key', first.next!);
  assert.equal(second.next, null);
  assert.deepEqual(calls, [{ time: 0, page: '1' }, { time: 5000, page: '1' }, { time: 7050, page: '2' }]);
});
