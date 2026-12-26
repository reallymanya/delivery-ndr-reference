import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrandPolicies } from './brands.ts';
import { Tms } from './tms.ts';
import { Store } from './store.ts';
import { Rescue, runAutomation } from './rescue.ts';
import { groqInference } from './intent.ts';
import { createRoutes } from './routes.ts';
import type { Settings } from './routes.ts';

export function createApp(rescue: Rescue, settings: Settings) {
  const routes = createRoutes(rescue, settings, async name => new Uint8Array(readFileSync(new URL('../public/' + name, import.meta.url))));
  return createServer(async (req, res) => {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      }
      const method = req.method ?? 'GET';
      const body = ['GET', 'HEAD'].includes(method) ? undefined : Readable.toWeb(req) as ReadableStream<Uint8Array>;
      const init: RequestInit & { duplex: 'half' } = { method, headers, body, duplex: 'half' };
      const request = new Request(new URL(req.url ?? '/', 'http://localhost'), init);
      const response = await routes(request);
      for (const [key, value] of response.headers) res.setHeader(key, value);
      res.writeHead(response.status);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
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
