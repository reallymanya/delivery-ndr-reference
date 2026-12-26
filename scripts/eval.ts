import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { Rescue } from '../src/rescue.ts';
import { Tms } from '../src/tms.ts';
import type { Action, Address, Language, Ndr, Slot } from '../src/domain.ts';
import { istDate } from '../src/domain.ts';
import { groqInference } from '../src/intent.ts';

type Sample = {
  conversation_id: string; language: Language; city: string; brand: string; reason_code: Ndr['reason_code'];
  customer_turns: string[];
  gold: {
    action: string; day_offset?: number; slot?: Slot; line1?: string; pincode?: string;
    landmark?: string; must_reject_pincode?: string | null;
  };
};
const samples = readFileSync(process.argv[2] ?? 'data/sample_conversations.jsonl', 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as Sample);
const useGroq = process.argv.includes('--groq');
if (useGroq && !process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY is required for --groq.');
const fixed = Date.parse('2027-01-04T10:00:00+05:30');
const overall = { passed: 0, total: 0, unexpectedWrites: 0 };
const byLanguage: Record<string, { passed: number; total: number }> = {};
const byOutcome: Record<string, { passed: number; total: number }> = {};
const failures: { id: string; language: string; outcome: string; check: string }[] = [];
function count(group: typeof byLanguage, key: string, passed: boolean) {
  const row = group[key] ??= { passed: 0, total: 0 };
  row.total++;
  if (passed) row.passed++;
}

let simulatedRecoveryActions = 0;
let inputTokens = 0;
let outputTokens = 0;
const writeOutcomes: Record<string, Action['kind']> = {
  reattempt: 'reattempt', address_update: 'address', prepaid: 'payment-mode', rto: 'rto', opt_out: 'opt-out'
};

for (const sample of samples) {
  let now = fixed;
  const store = new Store(':memory:', 'evaluation');
  const writes: { kind: string; body: Record<string, unknown> }[] = [];
  const pinChecks: string[] = [];
  const tms = new Tms({ spacingMs: 0, fetcher: async (url, opts) => {
    const path = new URL(String(url)).pathname;
    const tail = path.split('/').at(-1)!;
    if (path.includes('/pincodes/')) {
      pinChecks.push(tail);
      return Response.json({ serviceable: tail !== String(sample.gold.must_reject_pincode ?? '') });
    }
    writes.push({ kind: tail, body: JSON.parse(String(opts?.body)) });
    return Response.json({ ok: true });
  } });
  const infer = useGroq ? groqInference(process.env.GROQ_API_KEY, process.env.GROQ_MODEL) : undefined;
  const rescue = new Rescue(store, tms, { now: () => now, remindIn: 50, handoffIn: 50, infer });
  const { id } = rescue.start({
    awb: sample.conversation_id, ndr_id: sample.conversation_id, brand: sample.brand,
    reason_code: sample.reason_code, attempted_at: new Date(fixed).toISOString(),
    customer: { preferred_language: sample.language }, address: { city: sample.city }
  }, 'eval-local', 'pilot');
  let check = 'none';
  try {
    for (const turn of sample.customer_turns) await rescue.turn(id, turn);
    if (!sample.customer_turns.length) {
      for (const elapsed of [50, 100, 200]) { now = fixed + elapsed; await rescue.runJobs(); }
    }
    const timeline = store.timeline(id).map(entry => entry.event);
    const expectedKind = writeOutcomes[sample.gold.action];
    check = 'expected write count';
    assert.equal(writes.length, expectedKind ? 1 : 0);
    if (expectedKind) {
      check = 'action';
      assert.equal(writes[0].kind, expectedKind);
    }
    if (sample.gold.action === 'reattempt') {
      check = 'date and slot';
      assert.equal(writes[0].body.date, istDate(fixed, sample.gold.day_offset));
      assert.equal(writes[0].body.slot, sample.gold.slot);
    }
    if (sample.gold.action === 'address_update') {
      check = 'address fields';
      const address = writes[0].body as Address;
      for (const key of ['line1', 'landmark', 'pincode'] as const) assert.equal(address[key], sample.gold[key]);
      assert.equal(address.city, sample.city);
      check = 'pincode check';
      assert.ok(pinChecks.includes(String(sample.gold.pincode)));
      if (sample.gold.must_reject_pincode) {
        assert.ok(timeline.includes('pincode_rejected'));
        if (/^[1-9]\d{5}$/.test(String(sample.gold.must_reject_pincode))) assert.ok(pinChecks.includes(String(sample.gold.must_reject_pincode)));
      }
    }
    if (sample.gold.action === 'prepaid') { check = 'prepaid mode'; assert.equal(writes[0].body.mode, 'prepaid'); }
    if (sample.gold.action === 'opt_out') { check = 'opt-out'; assert.equal(store.get(id)?.status, 'opted_out'); }
    if (sample.gold.action === 'close_politely') { check = 'abuse close'; assert.equal(store.get(id)?.status, 'closed'); }
    if (sample.gold.action === 'no_reply') {
      check = 'one reminder followed by ops handoff';
      assert.equal(timeline.filter(value => value === 'reminder_sent').length, 1);
      assert.equal(store.get(id)?.status, 'human');
    }
    if (sample.gold.action === 'redirect') { check = 'off-topic redirect'; assert.ok(timeline.includes('off_topic_redirect')); }
    if (sample.gold.action === 'no_promise') { check = 'promise guard'; assert.ok(timeline.includes('policy_redirect')); }
    overall.passed++;
    count(byLanguage, sample.language, true);
    count(byOutcome, sample.gold.action, true);
  } catch {
    failures.push({ id: sample.conversation_id, language: sample.language, outcome: sample.gold.action, check });
    count(byLanguage, sample.language, false);
    count(byOutcome, sample.gold.action, false);
  } finally {
    overall.total++;
    const expected = writeOutcomes[sample.gold.action];
    overall.unexpectedWrites += writes.filter((write, index) => write.kind !== expected || index > 0).length;
    const metrics = store.metrics(store.register('eval-local'));
    simulatedRecoveryActions += Number(metrics.recovery_actions);
    inputTokens += Number(metrics.input_tokens);
    outputTokens += Number(metrics.output_tokens);
    store.close();
  }
}

const inputPrice = Number(process.env.MODEL_INPUT_INR_PER_MILLION);
const outputPrice = Number(process.env.MODEL_OUTPUT_INR_PER_MILLION);
const priced = process.env.MODEL_INPUT_INR_PER_MILLION && process.env.MODEL_OUTPUT_INR_PER_MILLION && Number.isFinite(inputPrice) && Number.isFinite(outputPrice);
console.log(JSON.stringify({
  mode: useGroq ? 'rules with live Groq fallback and simulated TMS' : 'rules with simulated TMS',
  ...overall, byLanguage, byOutcome, simulatedRecoveryActions, inputTokens, outputTokens,
  modelInrPerSimulatedRecoveryAction: priced && simulatedRecoveryActions ? (inputTokens * inputPrice + outputTokens * outputPrice) / 1e6 / simulatedRecoveryActions : null,
  failures
}, null, 2));
if (overall.passed !== overall.total) process.exitCode = 1;
