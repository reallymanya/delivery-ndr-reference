import { BrandPolicies } from './brands.ts';
import { allowedDate, languageOf } from './domain.ts';
import type { Action, Address, Ndr, Slot } from './domain.ts';
import { groqInference, policyTopic, readAddress, readSlot, simpleIntent, stopRequested } from './intent.ts';
import type { Infer } from './intent.ts';
import { describe, formalGreeting, opener, reply } from './replies.ts';
import type { Conversation, RescueStore } from './store-core.ts';
import { Tms, TmsError } from './tms.ts';

const terminal = (row: Conversation) => ['resolved', 'closed', 'opted_out'].includes(row.status);
type Options = { now?: () => number; remindIn?: number; handoffIn?: number; infer?: Infer; brands?: BrandPolicies };
export class Rescue {
  store: RescueStore;
  tms: Tms;
  private now: () => number;
  private remindIn: number;
  private handoffIn: number;
  private infer: Infer;
  private brands: BrandPolicies;
  private locks = new Map<string, Promise<unknown>>();
  private pollRunning = false;
  private jobsRunning = false;

  constructor(store: RescueStore, tms: Tms, options: Options = {}) {
    this.store = store;
    this.tms = tms;
    this.now = options.now ?? Date.now;
    this.remindIn = options.remindIn ?? 15 * 60 * 1000;
    this.handoffIn = options.handoffIn ?? 15 * 60 * 1000;
    this.infer = options.infer ?? groqInference();
    this.brands = options.brands ?? new BrandPolicies();
  }
  start(event: Ndr, key: string, lane: Conversation['lane']) {
    const preferred = event.customer?.preferred_language;
    const language = this.brands.language(event.brand, preferred);
    const greeting = this.brands.get(event.brand).tone === 'formal' ? formalGreeting(language) : '';
    return this.store.start(event, key, lane, language, greeting + opener(language, event.reason_code), this.now(), this.remindIn);
  }

  async poll(key: string) {
    if (this.pollRunning) return 0;
    this.pollRunning = true;
    let count = 0;
    try {
      let page: number | null = 1;
      while (page) {
        const result = await this.pollPage(key, page);
        count += result.created;
        page = result.next;
      }
      return count;
    } finally {
      this.pollRunning = false;
    }
  }

  async pollPage(key: string, page: number) {
    const result = await this.tms.page(key, page);
    let created = 0;
    for (const event of result.events) {
      if (this.start(event, key, 'pilot').created) created++;
    }
    return { created, next: result.next };
  }

  private locked<T>(row: Conversation, work: () => Promise<T>): Promise<T> {
    const key = row.tenant + ':' + row.contact;
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.locks.set(key, next);
    return next.finally(() => { if (this.locks.get(key) === next) this.locks.delete(key); });
  }

  private say(id: string, text: string, event: string, at = this.now()) {
    this.store.message(id, 'agent', text, at);
    this.store.audit(id, event, '', at);
    return [text];
  }

  async turn(id: string, text: string): Promise<string[]> {
    const initial = this.store.get(id);
    if (!initial) return [];
    return this.locked(initial, async () => {
      const row = this.store.get(id)!;
      const now = this.now();
      const language = this.brands.language(row.brand, languageOf(text, row.language));
      const stop = stopRequested(text);
      if (row.status === 'opted_out' || (!stop && this.store.suppressed(row.tenant, row.contact))) return [];
      if (!stop && terminal(row)) return [];
      const resume = !stop && row.status === 'human' && row.outcome === 'no_reply'
        && !this.store.timeline(id).some(({ event }) => event === 'operator_takeover' || event === 'operator_reply');
      if (resume) {
        row.status = 'active';
        row.outcome = null;
      }
      this.store.atomic(() => {
        this.store.message(id, 'customer', text, now);
        this.store.audit(id, 'customer_message', '', now);
        this.store.update(id, { language, customer_at: now, status: row.status, outcome: row.outcome });
        if (resume) this.store.audit(id, 'automation_resumed', 'Customer replied before an operator took over', now);
      });
      row.language = language;

      if (stop) {
        this.store.atomic(() => {
          this.store.suppress(row);
          this.store.update(id, { status: 'opted_out', outcome: 'opt_out', draft: null, draft_address: null, draft_slot: null });
          const pending = this.store.pending(id);
          if (pending) {
            this.store.finish(pending.id, 'rejected', now);
            this.store.audit(id, 'write_superseded', 'Prior write may require manual reconciliation', now);
          }
          this.store.audit(id, 'opt_out_recorded', 'Further contact suppressed', now);
          this.store.queue(id, { kind: 'opt-out', body: {} }, now);
          this.say(id, reply(language, 'stop'), 'opt_out_acknowledged', now);
        });
        await this.flush(row);
        return [reply(language, 'stop')];
      }
      if (row.status === 'human') return [];
      const pending = this.store.pending(id);
      if (pending) return this.flush(row);
      const draft = row.draft ? JSON.parse(row.draft) as Action : undefined;
      let intent = simpleIntent(text);
      if (intent === 'confirm' && draft) {
        if (draft.kind === 'reattempt' && !allowedDate(draft.body.date, now)) {
          this.store.update(id, { draft: null, draft_slot: null });
          return this.say(id, reply(language, 'date'), 'slot_rejected');
        }
        this.store.atomic(() => {
          this.store.update(id, { draft: null, draft_address: null, draft_slot: null });
          this.store.audit(id, 'customer_confirmed', draft.kind, now);
          this.store.queue(id, draft, now);
        });
        return this.flush(row);
      }
      const parts = readSlot(text, now);
      const hasAddress = intent === 'address' || (row.reason === 'ADDRESS_ISSUE' && Boolean(row.draft_address || /\d{5,6}|\d.*[,;]/.test(text)));
      if (intent === 'unknown' && !parts.date && !parts.slot && !hasAddress) {
        const inference = await this.infer(text, row.reason);
        if (inference) {
          this.store.usage(id, inference.input, inference.output);
          this.store.audit(id, 'model_intent', inference.intent, now);
          // A proposal still requires a relevant customer signal and separate local confirmation.
          const supported = inference.intent === 'prepaid' ? /pay|card|online|upi|भुगतान|செலுத்த/iu.test(text)
            : inference.intent === 'rto' ? /return|cancel|ordered|refuse|वापस|रद्द|திருப்பி|ரத்து/iu.test(text)
            : inference.intent !== 'abuse';
          if (supported) intent = inference.intent;
        }
      }
      if (draft) this.store.update(id, { draft: null });
      if (intent === 'abuse') {
        this.store.update(id, { status: 'closed', outcome: 'close_politely' });
        return this.say(id, reply(language, 'close'), 'closed_abuse');
      }
      if (intent === 'policy') return this.say(id, reply(language, 'policy'), 'policy_redirect');
      if (intent === 'redirect') return this.say(id, reply(language, 'redirect'), 'off_topic_redirect');
      if (intent === 'rto') return this.propose(row, { kind: 'rto', body: { reason: 'Customer confirmed return' } });
      if (intent === 'prepaid') return this.propose(row, { kind: 'payment-mode', body: { mode: 'prepaid' } });

      if (hasAddress || intent === 'address') {
        const previous = row.draft_address ? JSON.parse(row.draft_address) : {};
        const address = readAddress(text, { city: row.city, ...previous });
        this.store.update(id, { draft_address: JSON.stringify(address) });
        if (address.pincode) {
          try {
            if (!await this.tms.serviceable(this.store.key(row.tenant), address.pincode)) {
              return this.say(id, reply(language, 'pincode'), 'pincode_rejected');
            }
          } catch {
            return this.say(id, reply(language, 'pending'), 'pincode_check_unavailable');
          }
        }
        if (address.line1 && address.landmark && address.city && address.pincode) {
          return this.propose(row, { kind: 'address', body: address as Address });
        }
        return this.say(id, reply(language, 'address'), 'address_requested');
      }

      if (parts.date || parts.slot || intent === 'reschedule') {
        const previous = row.draft_slot ? JSON.parse(row.draft_slot) : {};
        const candidate: { date?: string; slot?: Slot } = { ...previous, ...Object.fromEntries(Object.entries(parts).filter(([, value]) => value)) };
        if (candidate.date && !allowedDate(candidate.date, now)) {
          this.store.update(id, { draft_slot: JSON.stringify({ slot: candidate.slot }) });
          return this.say(id, reply(language, 'date'), 'slot_rejected');
        }
        this.store.update(id, { draft_slot: JSON.stringify(candidate) });
        if (candidate.date && candidate.slot) return this.propose(row, { kind: 'reattempt', body: { date: candidate.date, slot: candidate.slot, note: 'Confirmed in delivery chat' } });
        return this.say(id, reply(language, 'slot'), 'slot_requested');
      }
      return this.say(id, opener(language, row.reason), 'clarification_requested');
    });
  }

  private propose(row: Conversation, action: Action) {
    if (!this.brands.action(row.brand, action.kind)) return this.say(row.id, reply(row.language, 'redirect'), 'brand_action_blocked');
    this.store.update(row.id, { draft: JSON.stringify(action) });
    this.store.audit(row.id, 'action_proposed', action.kind, this.now());
    return this.say(row.id, reply(row.language, 'confirm') + ' ' + describe(row.language, action), 'confirmation_requested');
  }

  private async flush(row: Conversation, showPending = true): Promise<string[]> {
    const op = this.store.pending(row.id);
    if (!op) return [];
    const action = JSON.parse(op.action) as Action;
    if (action.kind !== 'opt-out' && this.store.suppressed(row.tenant, row.contact)) {
      this.store.atomic(() => {
        this.store.finish(op.id, 'rejected', this.now());
        this.store.audit(row.id, 'write_superseded', 'Contact opted out; review any prior uncertain attempt', this.now());
      });
      return [];
    }
    try {
      this.store.audit(row.id, 'write_attempted', action.kind, this.now());
      await this.tms.write(this.store.key(row.tenant), row.awb, action, op.id);
    } catch (error) {
      const now = this.now();
      const code = error instanceof TmsError ? error.status : 0;
      const rejected = Boolean(code && code >= 400 && code < 500 && ![408, 429].includes(code));
      return this.store.atomic(() => {
        this.store.finish(op.id, rejected ? 'rejected' : 'pending', now + 60000);
        this.store.audit(row.id, rejected ? 'write_rejected' : 'write_pending', action.kind + (code ? ' HTTP ' + code : ''), now);
        if (action.kind === 'opt-out') return [];
        if (rejected) this.store.update(row.id, { status: 'human' });
        if (!rejected && !showPending) return [];
        return this.say(row.id, reply(row.language, rejected ? 'rejected' : 'pending'), 'write_status_reported', now);
      });
    }
    return this.store.atomic(() => {
      const now = this.now();
      this.store.finish(op.id, 'applied', now);
      this.store.audit(row.id, 'write_applied', action.kind, now);
      if (action.kind === 'opt-out') return [];
      this.store.update(row.id, {
        status: 'resolved', outcome: action.kind, resolved_at: now,
        delivery_check_at: row.lane === 'pilot' && action.kind !== 'rto' ? now + 600000 : null
      });
      return this.say(row.id, reply(row.language, 'success') + ' ' + describe(row.language, action), 'resolution_sent', now);
    });
  }

  async runJobs(lane: Conversation['lane'] = 'pilot', maxPending = 20, maxDelivery = 3) {
    if (this.jobsRunning) return;
    this.jobsRunning = true;
    try {
      const now = this.now();
      for (const { id } of this.store.reminderDue(now, lane)) {
        const initial = this.store.get(id)!;
        await this.locked(initial, async () => {
          const row = this.store.get(id)!;
          if (row.status !== 'active' || row.customer_at != null || row.reminder_at > now || this.store.suppressed(row.tenant, row.contact)) return;
          this.store.atomic(() => {
            if (row.reminded_at == null) {
              this.store.update(id, { reminded_at: now, reminder_at: now + this.handoffIn });
              this.say(id, reply(row.language, 'reminder'), 'reminder_sent', now);
            } else {
              this.store.update(id, { status: 'human', outcome: 'no_reply' });
              this.store.audit(id, 'escalated_no_reply', 'Reminder unanswered', now);
            }
          });
        });
      }
      for (const { id } of this.store.pendingDue(now).slice(0, maxPending)) {
        const row = this.store.get(id)!;
        await this.locked(row, async () => { const op = this.store.pending(id); if (op && op.next_at <= now) await this.flush(this.store.get(id)!, false); });
      }
      if (lane === 'pilot') {
        for (const { id } of this.store.deliveryChecksDue(now).slice(0, maxDelivery)) await this.checkDelivery(this.store.get(id)!, now);
      }
    } finally {
      this.jobsRunning = false;
    }
  }

  private async checkDelivery(row: Conversation, now: number) {
    try {
      const snapshot = await this.tms.shipment(this.store.key(row.tenant), row.awb) as {
        status?: string; shipment?: { status?: string }; data?: { status?: string };
      } | null;
      const status = (snapshot?.status ?? snapshot?.shipment?.status ?? snapshot?.data?.status ?? '').toLowerCase();
      if (status === 'delivered') {
        this.store.atomic(() => {
          this.store.update(row.id, { delivered_at: now, delivery_check_at: null });
          this.store.audit(row.id, 'delivery_verified', 'TMS reports delivered', now);
        });
        return;
      }
      if (['rto', 'returned', 'rto_delivered', 'returned_to_origin'].includes(status) || now - row.created_at > 14 * 86400000) {
        this.store.update(row.id, { delivery_check_at: null });
        return;
      }
    } catch {
      // A later check can still observe delivery. The accepted rescue action remains recorded.
    }
    this.store.update(row.id, { delivery_check_at: now + 3600000 });
  }

  async takeover(id: string): Promise<boolean> {
    const initial = this.store.get(id);
    if (!initial) return false;
    return this.locked(initial, async () => {
      const row = this.store.get(id)!;
      if (terminal(row) || this.store.pending(id) || this.store.suppressed(row.tenant, row.contact)) return false;
      this.store.atomic(() => {
        this.store.update(id, { status: 'human', draft: null, draft_address: null, draft_slot: null });
        this.store.audit(id, 'operator_takeover', '', this.now());
      });
      return true;
    });
  }

  async operatorMessage(id: string, text: string): Promise<boolean> {
    const initial = this.store.get(id);
    if (!initial) return false;
    return this.locked(initial, async () => {
      const row = this.store.get(id)!;
      if (row.status !== 'human' || this.store.suppressed(row.tenant, row.contact) || policyTopic(text)) return false;
      this.store.atomic(() => {
        const now = this.now();
        this.store.message(id, 'operator', text, now);
        this.store.audit(id, 'operator_reply', '', now);
      });
      return true;
    });
  }
}

export function runAutomation(rescue: Rescue, key: string, pollMs = 30000, jobsMs = 5000, onError = (_task: string) => {}) {
  const poll = () => { void rescue.poll(key).catch(() => onError('poll')); };
  const jobs = () => { void rescue.runJobs().catch(() => onError('jobs')); };
  poll();
  jobs();
  const pollTimer = setInterval(poll, pollMs);
  const jobTimer = setInterval(jobs, jobsMs);
  return () => { clearInterval(pollTimer); clearInterval(jobTimer); };
}
