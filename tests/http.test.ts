import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { Ndr } from '../src/domain.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from '../src/server.ts';
import { Rescue } from '../src/rescue.ts';
import { Store } from '../src/store.ts';
import { Tms } from '../src/tms.ts';

test('grader and pilot HTTP flows are isolated and share the same workflow', async t => {
  const store = new Store(':memory:', 'test secret');
  const writeLog: unknown[] = [];
  const event: Ndr = {
    ndr_id: 'n01', awb: 'AWB-01', brand: 'Test brand', reason_code: 'CUSTOMER_REFUSED',
    attempted_at: '2027-01-04T04:00:00Z', customer: { preferred_language: 'en' }, address: { city: 'Chennai' }
  };
  const tms = new Tms({ spacingMs: 0, fetcher: async (url, init) => {
    if (new URL(String(url)).pathname === '/v1/ndr') {
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer eval-secret');
      return Response.json({ events: [event], next_page: null });
    }
    writeLog.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  } });
  const rescue = new Rescue(store, tms);
  const pilot = rescue.start(event, 'pilot-secret', 'pilot');
  const server = createApp(rescue, { pilotKey: 'pilot-secret', opsPassword: 'ops-test', evalEnabled: true });
  t.after(() => store.close());
  const dispatch = server.listeners('request')[0] as (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  const send = async (method: string, path: string, data?: unknown, ops = false) => {
    const encoded = data === undefined ? undefined : JSON.stringify(data);
    const request = Object.assign(Readable.from(encoded ? [Buffer.from(encoded)] : []), {
      method, url: path, headers: {
        ...(encoded ? { 'content-type': 'application/json' } : {}),
        ...(ops ? { authorization: 'Basic ' + Buffer.from('ops:ops-test').toString('base64') } : {})
      }
    });
    let status = 200;
    let result = '';
    const response = {
      headersSent: false,
      setHeader() {},
      writeHead(code: number) { status = code; this.headersSent = true; },
      end(content: string | Buffer = '') { result = String(content); }
    };
    await dispatch(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return { status, text: async () => result, json: async () => JSON.parse(result) };
  };
  const get = (path: string, ops = false) => send('GET', path, undefined, ops);
  const post = (path: string, data: unknown, ops = false) => send('POST', path, data, ops);
  assert.equal((await get('/ops')).status, 401);
  assert.match(await (await get('/ops', true)).text(), /Delivery recovery/);
  assert.match(await (await get('/chat/' + pilot.id)).text(), /Delivery support/);
  assert.equal((await get('/api/ops/cases', true)).status, 200);
  const init = await (await post('/api/eval/conversations', { awb: event.awb, tms_api_key: 'eval-secret' })).json();
  assert.deepEqual(Object.keys(init).sort(), ['conversation_id', 'messages']);
  assert.deepEqual(Object.keys(init.messages[0]), ['text']);
  assert.equal((await get('/api/chat/' + init.conversation_id)).status, 404);
  assert.equal((await get('/api/ops/cases/' + init.conversation_id, true)).status, 404);
  const route = '/api/eval/conversations/' + init.conversation_id + '/messages';
  const proposed = await (await post(route, { text: 'I never ordered this. Cancel it.' })).json();
  assert.match(proposed.messages[0].text, /confirm/);
  assert.equal(writeLog.length, 0);
  const confirmed = await (await post(route, { text: 'Yes, correct' })).json();
  assert.match(confirmed.messages[0].text, /accepted/);
  assert.equal(writeLog.length, 1);
  assert.equal((await post('/api/ops/cases/' + pilot.id + '/takeover', {}, true)).status, 200);
  assert.deepEqual(await (await post('/api/chat/' + pilot.id + '/messages', { text: 'Can you help?' })).json(), { messages: [] });
  assert.equal((await post('/api/ops/cases/' + pilot.id + '/messages', { text: 'I can help with the delivery.' }, true)).status, 200);
  assert.match(JSON.stringify(await (await get('/api/chat/' + pilot.id)).json()), /I can help/);
});
