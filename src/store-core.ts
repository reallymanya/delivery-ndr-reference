import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Action, Language, Ndr } from './domain.ts';

export type State = 'active' | 'human' | 'resolved' | 'closed' | 'opted_out';
export type Conversation = {
  id: string; tenant: string; contact: string; lane: 'pilot' | 'eval'; awb: string; ndr_id: string;
  brand: string; reason: Ndr['reason_code']; language: Language; city: string; status: State;
  created_at: number; attempted_at: number; contacted_at: number;
  reminder_at: number; reminded_at: number | null; customer_at: number | null;
  resolved_at: number | null; outcome: string | null; delivered_at: number | null; delivery_check_at: number | null; draft: string | null;
  draft_address: string | null; draft_slot: string | null;
};
type Operation = { id: string; conversation_id: string; action: string; state: 'pending' | 'applied' | 'rejected'; next_at: number };
export type Message = { role: 'agent' | 'customer' | 'operator'; text: string; at: number };
export type Audit = { event: string; detail: string; at: number };
export type SqlValue = string | number | null;
type Row = Record<string, unknown>;
type Statement = { get(...args: SqlValue[]): Row | undefined; all(...args: SqlValue[]): Row[]; run(...args: SqlValue[]): unknown };
export type Database = { prepare(sql: string): Statement; exec(sql: string): void; close(): void; atomic<T>(fn: () => T): T };

export class RescueStore {
  private db: Database;
  private secret: Buffer;
  constructor(db: Database, secret: string) {
    this.db = db;
    this.secret = createHash('sha256').update(secret).digest();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenant_keys (tenant TEXT PRIMARY KEY, credential TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS opt_outs (tenant TEXT NOT NULL, contact TEXT NOT NULL, PRIMARY KEY (tenant,contact));
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, tenant TEXT NOT NULL, contact TEXT NOT NULL, lane TEXT NOT NULL,
        awb TEXT NOT NULL, ndr_id TEXT NOT NULL, brand TEXT NOT NULL, reason TEXT NOT NULL,
        language TEXT NOT NULL, city TEXT NOT NULL, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, attempted_at INTEGER NOT NULL, contacted_at INTEGER NOT NULL,
        reminder_at INTEGER NOT NULL, reminded_at INTEGER, customer_at INTEGER, resolved_at INTEGER,
        outcome TEXT, delivered_at INTEGER, delivery_check_at INTEGER, draft TEXT, draft_address TEXT, draft_slot TEXT,
        UNIQUE (tenant, ndr_id, lane)
      );
      CREATE INDEX IF NOT EXISTS case_due ON conversations(lane,status,reminder_at);
      CREATE INDEX IF NOT EXISTS pilot_queue_order ON conversations(tenant,created_at DESC,id DESC) WHERE lane='pilot';
      CREATE INDEX IF NOT EXISTS shipment_cases ON conversations(tenant,lane,awb);
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_messages ON messages(conversation_id,seq);
      CREATE TABLE IF NOT EXISTS timeline (
        seq INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        event TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_events ON timeline(conversation_id,seq);
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
        action TEXT NOT NULL, state TEXT NOT NULL, next_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_action ON operations(conversation_id) WHERE state='pending';
      CREATE TABLE IF NOT EXISTS model_usage (
        conversation_id TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL
      );
    `);
    const columns = this.db.prepare('PRAGMA table_info(conversations)').all().map(column => column.name);
    for (const column of ['delivered_at', 'delivery_check_at']) {
      if (!columns.includes(column)) this.db.exec('ALTER TABLE conversations ADD COLUMN ' + column + ' INTEGER');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS delivery_check_due ON conversations(lane, delivery_check_at)');
  }
  close() { this.db.close(); }
  atomic<T>(fn: () => T): T { return this.db.atomic(fn); }
  register(key: string): string {
    const tenant = createHash('sha256').update(key).digest('hex');
    if (this.db.prepare('SELECT 1 FROM tenant_keys WHERE tenant=?').get(tenant)) return tenant;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.secret, iv);
    const body = Buffer.concat([cipher.update(Buffer.from(key, 'utf8')), cipher.final()]);
    const credential = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    this.db.prepare('INSERT OR IGNORE INTO tenant_keys VALUES (?,?)').run(tenant, credential);
    return tenant;
  }
  key(tenant: string): string {
    const row = this.db.prepare('SELECT credential FROM tenant_keys WHERE tenant=?').get(tenant);
    if (!row) throw new Error('TMS credential missing');
    const bytes = Buffer.from(String(row.credential), 'base64');
    const cipher = createDecipheriv('aes-256-gcm', this.secret, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  }
  start(event: Ndr, key: string, lane: Conversation['lane'], language: Language, opening: string, now: number, reminderIn: number) {
    const tenant = this.register(key);
    const phone = event.customer?.phone?.replace(/\D/g, '').slice(-10);
    const contact = createHash('sha256').update(this.secret).update(tenant).update(phone || event.awb).digest('hex');
    return this.atomic(() => {
      const existing = this.db.prepare('SELECT id FROM conversations WHERE tenant=? AND ndr_id=? AND lane=?').get(tenant, event.ndr_id, lane);
      if (existing) return { id: String(existing.id), created: false };
      const id = randomUUID();
      const suppressed = this.suppressed(tenant, contact);
      this.db.prepare(`INSERT INTO conversations
        (id, tenant, contact, lane, awb, ndr_id, brand, reason, language, city, status, created_at, attempted_at, contacted_at, reminder_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, tenant, contact, lane, event.awb, event.ndr_id, event.brand ?? 'Unknown brand',
        event.reason_code, language, event.address?.city ?? '', suppressed ? 'opted_out' : 'active', now,
        Number.isFinite(Date.parse(event.attempted_at)) ? Date.parse(event.attempted_at) : now,
        suppressed ? 0 : now, now + reminderIn
      );
      this.audit(id, 'ndr_received', event.reason_code, now);
      if (suppressed) this.audit(id, 'contact_suppressed', 'Existing opt-out', now);
      else {
        this.message(id, 'agent', opening, now);
        this.audit(id, 'outreach_sent', 'Customer web chat', now);
      }
      return { id, created: true };
    });
  }
  get(id: string): Conversation | undefined {
    return this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id) as Conversation | undefined;
  }
  update(id: string, values: Partial<Pick<Conversation, 'status' | 'language' | 'customer_at' | 'reminded_at' | 'reminder_at' | 'resolved_at' | 'outcome' | 'delivered_at' | 'delivery_check_at' | 'draft' | 'draft_address' | 'draft_slot'>>) {
    const pairs = Object.entries(values) as [string, SqlValue][];
    this.db.prepare('UPDATE conversations SET ' + pairs.map(([key]) => key + '=?').join(',') + ' WHERE id=?')
      .run(...pairs.map(([, value]) => value), id);
  }
  message(id: string, role: Message['role'], text: string, at: number) {
    this.db.prepare('INSERT INTO messages(conversation_id,role,text,at) VALUES (?,?,?,?)').run(id, role, text, at);
  }
  audit(id: string, event: string, detail: string, at: number) {
    this.db.prepare('INSERT INTO timeline(conversation_id,event,detail,at) VALUES (?,?,?,?)').run(id, event, detail, at);
  }
  messages(id: string) {
    return this.db.prepare('SELECT role,text,at FROM messages WHERE conversation_id=? ORDER BY seq').all(id) as Message[];
  }
  timeline(id: string) {
    return this.db.prepare('SELECT event,detail,at FROM timeline WHERE conversation_id=? ORDER BY seq').all(id) as Audit[];
  }
  shipmentTimeline(row: Conversation) {
    return this.db.prepare(`SELECT timeline.event,timeline.detail,timeline.at FROM timeline
      JOIN conversations ON conversations.id=timeline.conversation_id
      WHERE conversations.tenant=? AND conversations.awb=? AND conversations.lane=? ORDER BY timeline.seq`)
      .all(row.tenant, row.awb, row.lane) as Audit[];
  }
  suppressed(tenant: string, contact: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM opt_outs WHERE tenant=? AND contact=?').get(tenant, contact));
  }
  suppress(row: Conversation) {
    this.db.prepare('INSERT OR IGNORE INTO opt_outs VALUES (?,?)').run(row.tenant, row.contact);
    this.db.prepare("UPDATE conversations SET status='opted_out', outcome='opt_out', draft=NULL, draft_address=NULL, draft_slot=NULL WHERE tenant=? AND contact=? AND status IN ('active','human')").run(row.tenant, row.contact);
  }
  queue(id: string, action: Action, now: number): Operation {
    const op = { id: randomUUID(), conversation_id: id, action: JSON.stringify(action), state: 'pending' as const, next_at: now };
    this.db.prepare('INSERT INTO operations VALUES (?,?,?,?,?)').run(op.id, id, op.action, op.state, now);
    this.audit(id, 'write_queued', action.kind, now);
    return op;
  }
  pending(id: string) {
    return this.db.prepare("SELECT * FROM operations WHERE conversation_id=? AND state='pending'").get(id) as Operation | undefined;
  }
  finish(id: string, state: Operation['state'], nextAt: number) {
    this.db.prepare('UPDATE operations SET state=?,next_at=? WHERE id=?').run(state, nextAt, id);
  }
  pendingDue(now: number) {
    return this.db.prepare("SELECT conversation_id AS id FROM operations WHERE state='pending' AND next_at<=? ORDER BY next_at LIMIT 20").all(now) as { id: string }[];
  }
  reminderDue(now: number, lane: Conversation['lane']) {
    return this.db.prepare("SELECT id FROM conversations WHERE lane=? AND status='active' AND customer_at IS NULL AND reminder_at<=? ORDER BY reminder_at LIMIT 100").all(lane, now) as { id: string }[];
  }
  deliveryChecksDue(now: number) {
    return this.db.prepare("SELECT id FROM conversations WHERE lane='pilot' AND delivery_check_at<=? AND delivered_at IS NULL ORDER BY delivery_check_at LIMIT 3").all(now) as { id: string }[];
  }
  list(tenant: string, status: string, reason: string, language: string, query: string, page = 1) {
    return this.db.prepare(`SELECT id,awb,brand,reason,language,status,outcome,created_at FROM conversations
      WHERE tenant=? AND lane='pilot' AND (?='' OR status=?) AND (?='' OR reason=?)
      AND (?='' OR language=?) AND (?='' OR instr(lower(awb||' '||brand),lower(?))>0)
      ORDER BY created_at DESC, id DESC LIMIT 50 OFFSET ?`).all(tenant, status, status, reason, reason, language, language, query, query, (page - 1) * 50);
  }
  metrics(tenant: string) {
    const row = this.db.prepare(`SELECT count(*) AS total,
      count(CASE WHEN contacted_at>0 THEN 1 END) AS contacted,
      count(CASE WHEN resolved_at IS NOT NULL THEN 1 END) AS resolved,
      count(CASE WHEN delivered_at IS NOT NULL THEN 1 END) AS rescued,
      count(CASE WHEN outcome IN ('reattempt','address','payment-mode') THEN 1 END) AS recovery_actions,
      count(CASE WHEN contacted_at>0 AND contacted_at-attempted_at BETWEEN 0 AND 1800000 THEN 1 END) AS contacted_in_30m
      FROM conversations WHERE tenant=? AND lane='pilot'`).get(tenant)!;
    const times = this.db.prepare("SELECT max(0,resolved_at-attempted_at) AS elapsed FROM conversations WHERE tenant=? AND lane='pilot' AND resolved_at IS NOT NULL ORDER BY elapsed").all(tenant).map(x => Number(x.elapsed));
    const middle = Math.floor(times.length / 2);
    const median_ms = !times.length ? null : times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    const usage = this.db.prepare(`SELECT coalesce(sum(input_tokens),0) AS input_tokens, coalesce(sum(output_tokens),0) AS output_tokens
      FROM model_usage JOIN conversations ON conversations.id=model_usage.conversation_id WHERE tenant=? AND lane='pilot'`).get(tenant);
    return {
      total: Number(row.total), contacted: Number(row.contacted), resolved: Number(row.resolved),
      rescued: Number(row.rescued), recovery_actions: Number(row.recovery_actions),
      contacted_in_30m: Number(row.contacted_in_30m), median_ms,
      input_tokens: Number(usage?.input_tokens ?? 0), output_tokens: Number(usage?.output_tokens ?? 0)
    };
  }
  usage(id: string, input: number, output: number) {
    this.db.prepare('INSERT INTO model_usage VALUES (?,?,?)').run(id, input, output);
  }
}
