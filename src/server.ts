import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { BrandPolicies } from './brands.ts';
import { Tms, TmsError } from './tms.ts';
import { Store } from './store.ts';
import { Rescue, runAutomation } from './rescue.ts';
import { groqInference, policyTopic } from './intent.ts';

type Settings = { pilotKey?: string; opsPassword?: string; evalEnabled: boolean };
class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const staticFiles = new Map([
  ['/assets/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/assets/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/assets/chat.js', ['chat.js', 'text/javascript; charset=utf-8']]
]);
const publicFile = (name: string) => readFileSync(new URL('../public/' + name, import.meta.url));
const json = (res: ServerResponse, data: unknown, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};
const html = (res: ServerResponse, name: string) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(publicFile(name));
};
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!String(req.headers['content-type']).toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Send a JSON request.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new HttpError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch { throw new HttpError(400, 'Invalid JSON object.'); }
}
const requiredText = (value: unknown, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, 'Invalid or missing text field.');
  return value.trim();
};
function authorized(req: IncomingMessage, password?: string) {
  if (!password) return false;
  const [scheme, value] = (req.headers.authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !value) return false;
  const input = Buffer.from(value, 'base64');
  const expected = Buffer.from('ops:' + password);
  return input.length === expected.length && timingSafeEqual(input, expected);
}
const responseMessages = (messages: string[]) => ({ messages: messages.map(text => ({ text })) });

export function createApp(rescue: Rescue, settings: Settings) {
  const { store, tms } = rescue;
  const tenant = settings.pilotKey ? store.register(settings.pilotKey) : undefined;
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const method = req.method;
      if (method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path)!;
        res.writeHead(200, { 'Content-Type': type }); res.end(publicFile(file)); return;
      }
      if (method === 'GET' && path === '/healthz') return json(res, { ok: true, automation_configured: Boolean(tenant) });
      if (method === 'GET' && path === '/') return html(res, 'index.html');

      const [, area, resource, id, action, extra] = path.split('/');
      if (path === '/ops' || path.startsWith('/api/ops/')) {
        if (!settings.opsPassword || !tenant) throw new HttpError(503, 'Operations is waiting for pilot configuration.');
        if (!authorized(req, settings.opsPassword)) {
          res.setHeader('WWW-Authenticate', 'Basic realm="Dellivery operations"');
          throw new HttpError(401, 'Operations sign-in required.');
        }
        if (method === 'GET' && path === '/ops') return html(res, 'ops.html');
        if (method === 'GET' && path === '/api/ops/metrics') return json(res, store.metrics(tenant));
        if (method === 'GET' && path === '/api/ops/cases') {
          const page = Math.min(10000, Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1)));
          const filter = (key: string) => (url.searchParams.get(key) ?? '').slice(0, 100);
          return json(res, { cases: store.list(tenant, filter('status'), filter('reason'), filter('language'), filter('q'), page) });
        }
        const match = path.match(/^\/api\/ops\/cases\/([\da-f-]+)(?:\/(takeover|messages))?$/i);
        const row = match && uuid.test(match[1]) ? store.get(match[1]) : undefined;
        if (row?.tenant !== tenant || row?.lane !== 'pilot') throw new HttpError(404, 'Case not found.');
        if (method === 'GET' && !match![2]) {
          const { awb, brand, reason, language, status, outcome, created_at } = row;
          return json(res, { case: { id: row.id, awb, brand, reason, language, status, outcome, created_at }, messages: store.messages(row.id), timeline: store.shipmentTimeline(row) });
        }
        if (method === 'POST' && match![2] === 'takeover') {
          if (!await rescue.takeover(row.id)) throw new HttpError(409, 'This case is closed or has a pending TMS update.');
          return json(res, { ok: true });
        }
        if (method === 'POST' && match![2] === 'messages') {
          const text = requiredText((await body(req)).text, 2000);
          if (policyTopic(text)) throw new HttpError(422, 'Use a delivery-only message without a refund, discount or free delivery offer.');
          if (!await rescue.operatorMessage(row.id, text)) throw new HttpError(409, 'Take over an active, opted-in case before replying.');
          return json(res, { ok: true });
        }
      }
      if (area === 'chat' && method === 'GET' && uuid.test(resource ?? '') && !id && store.get(resource)?.lane === 'pilot') return html(res, 'chat.html');
      if (area === 'api' && resource === 'chat' && uuid.test(id ?? '') && !extra) {
        const row = store.get(id);
        if (row?.lane !== 'pilot') throw new HttpError(404, 'Chat not found.');
        if (!action && method === 'GET') return json(res, { messages: store.messages(id), status: row.status });
        if (action === 'messages' && method === 'POST') return json(res, responseMessages(await rescue.turn(id, requiredText((await body(req)).text, 2000))));
      }
      if (path.startsWith('/api/eval/')) {
        if (!settings.evalEnabled) throw new HttpError(404, 'Not found.');
        if (method === 'POST' && path === '/api/eval/conversations') {
          const input = await body(req);
          const awb = requiredText(input.awb, 200);
          const key = requiredText(input.tms_api_key, 512);
          const event = await tms.find(key, awb);
          if (!event) throw new HttpError(404, 'No open NDR for that AWB.');
          const conversation = rescue.start(event, key, 'eval');
          const opening = store.messages(conversation.id).find(message => message.role === 'agent');
          return json(res, { conversation_id: conversation.id, ...responseMessages(opening ? [opening.text] : []) });
        }
        const match = path.match(/^\/api\/eval\/conversations\/([\da-f-]+)\/messages$/i);
        if (method === 'POST' && match && uuid.test(match[1]) && store.get(match[1])?.lane === 'eval') {
          return json(res, responseMessages(await rescue.turn(match[1], requiredText((await body(req)).text, 2000))));
        }
      }
      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (res.headersSent) { res.end(); return; }
      if (error instanceof HttpError) return json(res, { error: error.message }, error.status);
      if (error instanceof TmsError) return json(res, { error: 'TMS request failed. Check the sandbox credential or try again.' }, error.status === 401 || error.status === 403 ? 422 : 502);
      return json(res, { error: 'The service could not complete this request.' }, 500);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env;
  const deployed = env.NODE_ENV === 'production';
  if (deployed && (!env.STORE_SECRET || env.STORE_SECRET.length < 32 || !env.OPS_PASSWORD || !env.TMS_API_KEY || !env.DB_PATH)) {
    throw new Error('Production needs STORE_SECRET, OPS_PASSWORD, TMS_API_KEY and a persistent DB_PATH.');
  }
  const path = env.DB_PATH ?? 'data/rescue.sqlite';
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const store = new Store(path, env.STORE_SECRET ?? 'development-only-store-secret');
  const tms = new Tms({ baseUrl: env.TMS_BASE_URL ?? 'https://d2fx6o52qv8n2b.cloudfront.net' });
  const rescue = new Rescue(store, tms, {
    infer: groqInference(env.GROQ_API_KEY, env.GROQ_MODEL),
    brands: new BrandPolicies(env.BRAND_POLICIES_JSON),
    remindIn: Math.max(5000, Number(env.REMINDER_MS) || 900000),
    handoffIn: Math.max(5000, Number(env.HANDOFF_MS) || 900000)
  });
  const server = createApp(rescue, { pilotKey: env.TMS_API_KEY, opsPassword: env.OPS_PASSWORD, evalEnabled: env.EVAL_ENABLED === 'true' });
  const stop = env.TMS_API_KEY ? runAutomation(rescue, env.TMS_API_KEY, 30000, 5000, task => {
    console.error('Background task failed: ' + task);
  }) : undefined;
  server.listen(Number(env.PORT) || 3000, '0.0.0.0', () => console.log('Dellivery NDR Rescue listening'));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
    stop?.();
    server.close(() => process.exit(0));
  });
}
