import type { Action, Ndr } from './domain.ts';

type Options = {
  baseUrl?: string;
  fetcher?: typeof fetch;
  spacingMs?: number;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  rateState?: { available(key: string): number; reserve(key: string, until: number): void };
};
export class TmsError extends Error {
  status: number;
  constructor(status: number) {
    super(status ? 'TMS responded with HTTP ' + status : 'TMS response unavailable');
    this.status = status;
  }
}

export class Tms {
  private options: Required<Options>;
  private available = new Map<string, number>();
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(options: Options = {}) {
    this.options = {
      baseUrl: 'https://d2fx6o52qv8n2b.cloudfront.net',
      fetcher: fetch, spacingMs: 2050, attempts: 4,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), now: Date.now,
      rateState: { available: key => this.available.get(key) ?? 0, reserve: (key, until) => { this.available.set(key, until); } },
      ...options
    };
  }

  private call(key: string, path: string, body?: Action['body'], operationId?: string): Promise<unknown> {
    const previous = this.inFlight.get(key) ?? Promise.resolve();
    const request = previous.catch(() => {}).then(() => this.send(key, path, body, operationId));
    this.inFlight.set(key, request);
    return request.finally(() => { if (this.inFlight.get(key) === request) this.inFlight.delete(key); });
  }

  private async send(key: string, path: string, body?: Action['body'], operationId?: string): Promise<unknown> {
    const { baseUrl, fetcher, now, sleep, spacingMs, attempts, rateState } = this.options;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const due = Math.max(now(), rateState.available(key));
      rateState.reserve(key, due + spacingMs);
      if (due > now()) await sleep(due - now());
      let response: Response | undefined;
      try {
        response = await fetcher(baseUrl + path, {
          method: body ? 'POST' : 'GET',
          headers: {
            Authorization: 'Bearer ' + key,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(operationId ? { 'Idempotency-Key': operationId } : {})
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(7000)
        });
      } catch {
        // The server may already have committed a write. The next attempt uses the same key.
      }
      if (response?.ok) {
        try {
          const raw = await response.text();
          if (!raw || (body && !response.headers.get('content-type')?.includes('json'))) return null;
          return JSON.parse(raw);
        } catch {
          // An interrupted response body is also ambiguous.
        }
      }
      const status = response?.ok ? 0 : response?.status ?? 0;
      if (status && status < 500 && status !== 429 && status !== 408) throw new TmsError(status);
      if (attempt === attempts - 1) throw new TmsError(status);
      const header = response?.headers.get('Retry-After');
      const wait = header ? (Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - now()) : 0;
      const delay = Math.max(250 * 2 ** attempt + Math.random() * 100, wait || 0);
      if (status === 429) rateState.reserve(key, Math.max(rateState.available(key), now() + delay));
      if (delay > 15000) throw new TmsError(status);
      await sleep(delay);
    }
    throw new TmsError(0);
  }

  async page(key: string, page = 1, awb?: string): Promise<{ events: Ndr[]; next: number | null }> {
    const query = new URLSearchParams({ status: 'open', page: String(page), per_page: '50' });
    if (awb) query.set('awb', awb);
    const data = await this.call(key, '/v1/ndr?' + query) as Record<string, unknown> | null;
    const events = Array.isArray(data) ? data : data?.events ?? data?.data ?? data?.items ?? data?.ndrs ?? data?.ndr ?? data?.ndr_events ?? data?.results;
    const nested = events as Record<string, unknown> | undefined;
    const items = Array.isArray(events) ? events : nested?.events ?? nested?.items ?? nested?.ndrs;
    if (!Array.isArray(items) || items.some(item => typeof item?.awb !== 'string' || typeof item?.ndr_id !== 'string' || typeof item?.reason_code !== 'string')) throw new Error('Unexpected TMS NDR feed format');
    const next = Number(data?.next_page ?? nested?.next_page ?? (data?.pagination as Record<string, unknown> | undefined)?.next_page);
    return { events: items as Ndr[], next: Number.isInteger(next) && next > page ? next : null };
  }

  async find(key: string, awb: string): Promise<Ndr | undefined> {
    return (await this.page(key, 1, awb)).events.find(event => event.awb === awb);
  }

  async shipment(key: string, awb: string) {
    return this.call(key, '/v1/shipments/' + encodeURIComponent(awb));
  }

  async serviceable(key: string, pincode: string): Promise<boolean> {
    if (!/^[1-9]\d{5}$/.test(pincode)) return false;
    try {
      const data = await this.call(key, '/v1/pincodes/' + pincode) as Record<string, unknown> | null;
      const value = data?.serviceable ?? data?.is_serviceable ?? data?.isServiceable;
      if (typeof value !== 'boolean') throw new Error('Unexpected TMS pincode response format');
      return value;
    } catch (error) {
      if (error instanceof TmsError && error.status === 404) return false;
      throw error;
    }
  }

  async write(key: string, awb: string, action: Action, operationId: string) {
    return this.call(key, '/v1/shipments/' + encodeURIComponent(awb) + '/' + action.kind, action.body, operationId);
  }
}
