import { timingSafeEqual } from 'node:crypto';
import { TmsError } from './tms.ts';
import { policyTopic } from './intent.ts';
import type { Rescue } from './rescue.ts';

export type Settings = { pilotKey?: string; opsPassword?: string; evalEnabled: boolean; createSmokeNdr?: () => Promise<string> };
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
type FileLoader = (name: string) => Promise<BodyInit | null>;
async function body(req: Request): Promise<Record<string, unknown>> {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Send a JSON request.');
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 16384) {
        await reader.cancel();
        throw new HttpError(413, 'Request is too large.');
      }
      chunks.push(part.value);
    }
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
function authorized(req: Request, password?: string) {
  if (!password) return false;
  const [scheme, value] = (req.headers.get('authorization') ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !value) return false;
  const input = Buffer.from(value, 'base64');
  const expected = Buffer.from('ops:' + password);
  return input.length === expected.length && timingSafeEqual(input, expected);
}
const responseMessages = (messages: string[]) => ({ messages: messages.map(text => ({ text })) });

export function createRoutes(rescue: Rescue, settings: Settings, loadFile: FileLoader) {
  const { store, tms } = rescue;
  const tenant = settings.pilotKey ? store.register(settings.pilotKey) : undefined;
  let metricsSnapshot: { expires: number; value: ReturnType<typeof store.metrics> } | undefined;
  return async (req: Request): Promise<Response> => {
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    });
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
    const fileResponse = async (name: string, type = 'text/html; charset=utf-8') => {
      const content = await loadFile(name);
      if (content === null) return json({ error: 'Not found.' }, 404);
      headers.set('Content-Type', type);
      return new Response(content, { headers });
    };
    try {
      const url = new URL(req.url);
      const path = url.pathname;
      const method = req.method;
      if (method === 'GET' && staticFiles.has(path)) {
        const [file, type] = staticFiles.get(path)!;
        return fileResponse(file, type);
      }
      if (method === 'GET' && path === '/healthz') return json({ ok: true, automation_configured: Boolean(tenant) });
      if (method === 'GET' && path === '/') return fileResponse('index.html');

      const [, area, resource, id, action, extra] = path.split('/');
      if (path === '/ops' || path.startsWith('/api/ops/')) {
        if (!settings.opsPassword || !tenant) throw new HttpError(503, 'Operations is waiting for pilot configuration.');
        if (!authorized(req, settings.opsPassword)) {
          headers.set('WWW-Authenticate', 'Basic realm="Dellivery operations"');
          throw new HttpError(401, 'Operations sign-in required.');
        }
        if (method === 'GET' && path === '/ops') return fileResponse('ops.html');
        if (path === '/api/ops/sandbox-test') {
          if (!settings.createSmokeNdr) return json({ enabled: false });
          if (method === 'GET') return json({ enabled: true });
          if (method === 'POST') {
            await body(req);
            return json({ awb: await settings.createSmokeNdr() }, 201);
          }
        }
        if (method === 'GET' && path === '/api/ops/metrics') {
          const now = Date.now();
          if (!metricsSnapshot || now >= metricsSnapshot.expires) {
            metricsSnapshot = { expires: now + 5 * 60_000, value: store.metrics(tenant) };
          }
          return json(metricsSnapshot.value);
        }
        if (method === 'GET' && path === '/api/ops/cases') {
          const page = Math.min(10000, Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1)));
          const filter = (key: string) => (url.searchParams.get(key) ?? '').slice(0, 100);
          return json({ cases: store.list(tenant, filter('status'), filter('reason'), filter('language'), filter('q'), page) });
        }
        const match = path.match(/^\/api\/ops\/cases\/([\da-f-]+)(?:\/(takeover|messages))?$/i);
        const row = match && uuid.test(match[1]) ? store.get(match[1]) : undefined;
        if (row?.tenant !== tenant || row?.lane !== 'pilot') throw new HttpError(404, 'Case not found.');
        if (method === 'GET' && !match![2]) {
          const { awb, brand, reason, language, status, outcome, created_at } = row;
          return json({ case: { id: row.id, awb, brand, reason, language, status, outcome, created_at }, messages: store.messages(row.id), timeline: store.shipmentTimeline(row) });
        }
        if (method === 'POST' && match![2] === 'takeover') {
          if (!await rescue.takeover(row.id)) throw new HttpError(409, 'This case is closed or has a pending TMS update.');
          return json({ ok: true });
        }
        if (method === 'POST' && match![2] === 'messages') {
          const text = requiredText((await body(req)).text, 2000);
          if (policyTopic(text)) throw new HttpError(422, 'Use a delivery-only message without a refund, discount or free delivery offer.');
          if (!await rescue.operatorMessage(row.id, text)) throw new HttpError(409, 'Take over an active, opted-in case before replying.');
          return json({ ok: true });
        }
      }
      if (area === 'chat' && method === 'GET' && uuid.test(resource ?? '') && !id && store.get(resource)?.lane === 'pilot') return fileResponse('chat.html');
      if (area === 'api' && resource === 'chat' && uuid.test(id ?? '') && !extra) {
        const row = store.get(id);
        if (row?.lane !== 'pilot') throw new HttpError(404, 'Chat not found.');
        if (!action && method === 'GET') return json({ messages: store.messages(id), status: row.status });
        if (action === 'messages' && method === 'POST') return json(responseMessages(await rescue.turn(id, requiredText((await body(req)).text, 2000))));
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
          return json({ conversation_id: conversation.id, ...responseMessages(opening ? [opening.text] : []) });
        }
        const match = path.match(/^\/api\/eval\/conversations\/([\da-f-]+)\/messages$/i);
        if (method === 'POST' && match && uuid.test(match[1]) && store.get(match[1])?.lane === 'eval') {
          return json(responseMessages(await rescue.turn(match[1], requiredText((await body(req)).text, 2000))));
        }
      }
      throw new HttpError(404, 'Not found.');
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      if (error instanceof TmsError) return json({ error: 'TMS request failed. Check the sandbox credential or try again.' }, error.status === 401 || error.status === 403 ? 422 : 502);
      return json({ error: 'The service could not complete this request.' }, 500);
    }
  };
}
