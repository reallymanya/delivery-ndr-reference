import { createHash } from 'node:crypto';
import { BrandPolicies } from './brands.ts';
import { groqInference } from './intent.ts';
import { Rescue } from './rescue.ts';
import { createRoutes } from './routes.ts';
import { sqlDatabase } from './cloud-storage.ts';
import type { CloudStorage } from './cloud-storage.ts';
import { automationTick } from './scheduler.ts';
import { RescueStore } from './store-core.ts';
import { Tms } from './tms.ts';

type Binding = { fetch(request: Request): Promise<Response> };
type Env = {
  ASSETS: Binding;
  RESCUE: { getByName(name: string): Binding };
  STORE_SECRET?: string;
  OPS_PASSWORD?: string;
  TMS_API_KEY?: string;
  TMS_AUTO_TENANT?: string;
  PILOT_SMOKE_ENABLED?: string;
  EVAL_ENABLED?: string;
  GROQ_API_KEY?: string;
  GROQ_MODEL?: string;
  BRAND_POLICIES_JSON?: string;
};
const base = 'https://d2fx6o52qv8n2b.cloudfront.net';
const wake = 'https://rescue.internal/__wake';
const periodMs = 30_000;

export class DeliveryRescue {
  private storage: CloudStorage;
  private env: Env;
  private store?: RescueStore;
  private rescue?: Rescue;
  private provisioning?: Promise<string | undefined>;
  private running = false;
  private routes?: ReturnType<typeof createRoutes>;
  private routeKey?: string;

  constructor(state: { storage: CloudStorage }, env: Env) {
    this.storage = state.storage;
    this.env = env;
    const secret = env.STORE_SECRET;
    if (!secret || secret.length < 32 || !env.OPS_PASSWORD) return;
    const db = sqlDatabase(this.storage);
    this.store = new RescueStore(db, secret);
    db.exec('CREATE TABLE IF NOT EXISTS cloud_runtime (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const rateKey = (key: string) => 'rate:' + createHash('sha256').update(key).digest('hex');
    const tms = new Tms({ baseUrl: base, rateState: {
      available: key => Number(this.read(rateKey(key)) ?? 0),
      reserve: (key, until) => this.write(rateKey(key), String(until))
    } });
    this.rescue = new Rescue(this.store, tms, {
      infer: groqInference(env.GROQ_API_KEY, env.GROQ_MODEL),
      brands: new BrandPolicies(env.BRAND_POLICIES_JSON)
    });
  }

  private read(key: string): string | undefined {
    const row = Array.from(this.storage.sql.exec('SELECT value FROM cloud_runtime WHERE key=?', key))[0];
    return typeof row?.value === 'string' ? row.value : undefined;
  }
  private write(key: string, value: string) {
    Array.from(this.storage.sql.exec('INSERT INTO cloud_runtime VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value));
  }
  private pilotKey() {
    if (this.env.TMS_API_KEY) return this.env.TMS_API_KEY;
    const tenant = this.store && this.read('pilot_tenant');
    return tenant ? this.store!.key(tenant) : undefined;
  }
  private async sandbox(path: string, data: Record<string, string>, key?: string) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(7000)
    });
    if (!response.ok) throw new Error('Sandbox HTTP ' + response.status);
    return await response.json() as {
      api_key?: string; key?: string; token?: string; awb?: string;
      event?: { awb?: string }; ndr?: { awb?: string };
      data?: { api_key?: string; key?: string; awb?: string; ndr?: { awb?: string } };
    };
  }
  private async getOrCreatePilotKey(): Promise<string | undefined> {
    const existing = this.pilotKey();
    if (existing || !this.store || this.env.TMS_AUTO_TENANT !== 'true') return existing;
    if (this.provisioning) return this.provisioning;
    this.provisioning = (async () => {
      const result = await this.sandbox('/v1/sandbox/tenants', { name: 'Dellivery NDR Rescue Cloudflare pilot' });
      const key = result.api_key ?? result.key ?? result.token ?? result.data?.api_key ?? result.data?.key;
      if (!key || typeof key !== 'string') throw new Error('Sandbox tenant did not return a credential');
      this.write('pilot_tenant', this.store!.register(key));
      return key;
    })();
    try { return await this.provisioning; }
    finally { this.provisioning = undefined; }
  }

  async alarm() {
    if (!this.rescue || this.running) return;
    this.running = true;
    try {
      const key = await this.getOrCreatePilotKey();
      if (!key) return;
      // These jobs never depend on an inbound browser or eval request.
      try {
        await automationTick(this.rescue, key, {
          read: () => Number(this.read('next_page') ?? 1),
          write: page => this.write('next_page', String(page))
        });
      } catch { console.error('Background NDR polling failed'); }
      await this.rescue.runJobs('pilot', 2, 1);
    } finally {
      this.running = false;
      await this.storage.setAlarm(Date.now() + periodMs);
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.url === wake && request.method === 'POST') {
      if (this.rescue && !this.running && await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now() + 1);
      return new Response(null, { status: 204 });
    }
    if (!this.rescue) return Response.json({ error: 'Waiting for pilot secrets.' }, { status: 503 });
    const key = this.pilotKey();
    if (!this.routes || this.routeKey !== key) {
      this.routeKey = key;
      this.routes = createRoutes(this.rescue, {
        pilotKey: key, opsPassword: this.env.OPS_PASSWORD, evalEnabled: this.env.EVAL_ENABLED === 'true',
        createSmokeNdr: key && this.env.PILOT_SMOKE_ENABLED === 'true' ? async () => {
          const result = await this.sandbox('/v1/sandbox/ndr', {
            reason_code: 'CUSTOMER_NOT_REACHABLE', language: 'en', customer_name: 'Sandbox Smoke Test'
          }, key);
          const awb = result.awb ?? result.ndr?.awb ?? result.event?.awb ?? result.data?.awb ?? result.data?.ndr?.awb;
          if (!awb || typeof awb !== 'string') throw new Error('Sandbox response lacked an AWB');
          return awb;
        } : undefined
      }, async name => {
        const asset = await this.env.ASSETS.fetch(new Request(new URL('/' + name, request.url)));
        return asset.ok ? await asset.arrayBuffer() : null;
      });
    }
    return this.routes(request);
  }
}

export default {
  fetch(request: Request, env: Env) { return env.RESCUE.getByName('pilot').fetch(request); },
  async scheduled(_controller: unknown, env: Env) {
    await env.RESCUE.getByName('pilot').fetch(new Request(wake, { method: 'POST' }));
  }
};
