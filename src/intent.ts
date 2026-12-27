import { istDate } from './domain.ts';
import type { Address, Slot } from './domain.ts';

export type Intent = 'prepaid' | 'rto' | 'abuse' | 'policy' | 'redirect' | 'reschedule' | 'address' | 'unknown' | 'confirm';
export const stopRequested = (text: string) => /^(?:stop|unsubscribe)(?:[.!\s]*$|\s+(?:bhejna\s+band\s+karo|messaging me|texting me)[.!\s]*$)/i.test(text.trim()) || /^(मैसेज बंद करो|செய்திகளை நிறுத்துங்கள்)[.!\s]*$/u.test(text.trim());

export const policyTopic = (text: string) => /discount|refund|free delivery|free shipping|छूट|रिफंड|முற்றிலும் இலவச|தள்ளுபடி|பணத்தைத் திருப்பி/iu.test(text);

export function simpleIntent(text: string): Intent {
  const value = text.trim().toLowerCase().replace(/[.!।]+$/u, '');
  if (/^(yes|yes[, ]+(correct|please|confirm|go ahead|that works|that is correct)|confirmed?|correct|go ahead|sure|ok(?:ay)?|haa(?:n)?(?:[, ]+(?:sahi hai|theek hai|kar do|kar dijiye))?|han|ह[ाँां]+(?:[, ]+(?:सही है|ठीक है|कर दीजिए))?|सही है|ஆம்(?:[, ]+சரி)?|சரி)$/iu.test(value)) return 'confirm';
  if (/\b(incorrect|not correct|wrong time|wrong day|do not confirm|don't confirm|no|actually|instead)\b|नहीं|இல்லை/u.test(value) &&
      /\b(confirm|correct)\b|पुष्टि|உறுதி/u.test(value)) return 'unknown';
  if (/idiots?|go to hell|useless|pagal|bekaar|dimaag mat khao|बेकार|परेशान मत करो|பயனற்ற|தொல்லை செய்யாத/u.test(value)) return 'abuse';
  if (policyTopic(value)) return 'policy';
  if (/^(?:parcel\s+)?wap[ai]s\s+bhejo(?:\s+please)?$/u.test(value)) return 'rto';
  if (/\b(never ordered|didn.t order|did not order|cancel (?:it|this|my order)|return (?:it|the parcel)|send it back|don.t want (?:it|this|the parcel)|do not want (?:it|this|the parcel)|order hi nahi kiya|nahi chahiye|wapas le jao|cancel karo)\b|नहीं चाहिए|वापस ले|ऑर्डर नहीं किया|रद्द कीजिए|வேண்டாம்|ஆர்டர் செய்யவில்லை|ரத்து செய்ய|திருப்பி அனுப்ப/u.test(value)) return 'rto';
  if (/\b(prepaid|pay online|online pay|upi link|payment link)\b|ऑनलाइन भुगतान|ஆன்லைனில் செலுத்த/u.test(value)) return 'prepaid';
  if (/\b(cricket|match kaun|phone batao|recommend a good phone|weather|football)\b|मैच कौन|மேட்ச் யார்/u.test(value)) return 'redirect';
  if (/\b(address|pincode|landmark|flat|house number)\b|पता|पिनकोड|முகவரி|பின்கோடு/u.test(value)) return 'address';
  if (/\b(deliver|delivery|come|reschedule|try again|tomorrow|today|kal|parso|bhej|subah|shaam|dopahar)\b|भेज|कल|परसों|நாளை|அனுப்ப/u.test(value)) return 'reschedule';
  return 'unknown';
}

export function readSlot(text: string, now: number) {
  const value = text.toLowerCase();
  const explicit = value.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const short = value.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b/);
  const offset = /day after tomorrow|\bparso[n]?\b|परसों|நாளை மறுநாள்/u.test(value) ? 2
    : /\b(tomorrow|kal)\b|कल|நாளை/u.test(value) ? 1
    : /\b(today|aaj)\b|आज|இன்று/u.test(value) ? 0 : undefined;
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const day = weekdays.findIndex(name => new RegExp('\\b' + name + '\\b').test(value));
  const today = new Date(istDate(now) + 'T00:00:00Z').getUTCDay();
  const date = explicit ?? (short ? (short[3] ?? istDate(now).slice(0, 4)) + '-' + short[2].padStart(2, '0') + '-' + short[1].padStart(2, '0') : undefined)
    ?? (offset !== undefined ? istDate(now, offset) : day >= 0 ? istDate(now, (day - today + 7) % 7) : undefined);
  const slot: Slot | undefined = /\b(morning|subah)\b|सुबह|காலை/u.test(value) ? 'morning'
    : /\b(afternoon|dopahar|dopehar)\b|दोपहर|மதியம்/u.test(value) ? 'afternoon'
    : /\b(evening|shaam|sham)\b|शाम|மாலை/u.test(value) ? 'evening' : undefined;
  return { date, slot };
}

export function readAddress(text: string, previous: Partial<Address> = {}): Partial<Address> {
  let value = text.trim();
  const pinMatch = value.match(/(?:pincode|pin(?: code)?|पिनकोड|பின்கோடு)\s*[:=-]?\s*(\d{3,9})|(?<!\d)(\d{5,6})(?!\d)/iu);
  const pincode = pinMatch?.[1] ?? pinMatch?.[2] ?? previous.pincode;
  if (pinMatch) value = value.slice(0, pinMatch.index).replace(/[\s,;]+$/u, '');
  value = value.replace(/^(?:[^.।]*(?:address|घर का नंबर|ghar ka number|पता|முகவரி)[^.।]*)[.।]\s+/iu, '').replace(/^.*?full address\s*:\s*/iu, '').replace(/^.*?(?:[.।]\s+)(?=(?:it is\s+)?(?:flat|plot|house|door|block|building|\d))/iu, '')
    .replace(/^(?:it is|address\s*:|new address\s*:)\s*/iu, '');
  const parts = value.match(/^(.*?),\s*(?:near|landmark\s*[:=-]?)\s+(.+)$/iu)
    ?? value.match(/^(.*),\s*([^,]+?)\s+(?:ke paas|के पास|அருகில்)\s*[.]?$/iu);
  const separate = value.match(/^(?:landmark\s*[:=-]?|near)\s+(.+)$/iu);
  const line1 = parts?.[1]?.trim() ?? (!separate && /\d/u.test(value) && /\p{L}/u.test(value) ? value : previous.line1);
  const landmark = parts?.[2]?.trim() ?? separate?.[1]?.trim() ?? previous.landmark;
  return { ...previous, line1, landmark, pincode };
}

// The model only receives words from a closed delivery vocabulary. Free text, numbers,
// identifiers, addresses, and names never pass through as arbitrary values.
const vocab = new Set(('please kindly i we my our the a to it this that want would can could should yes confirm confirmed accept agree correct right tomorrow today evening morning afternoon later another delivery deliver attempt reschedule retry return cancel order parcel payment prepaid cash online help update address landmark pincode not dont no wrong bad abusive discount refund free mad leave alone customer stop away unavailable come change send back what when how where book schedule need want yes okay tomorrow pls sure after day before again instead unable refuse refused receive doorstep time this slot make use switch pay card debit credit rather prefer want could hindi tamil english haan nahi theek kar do chahiye kal parso subah shaam dopahar wapas bhej band karo galat सही हाँ नहीं मदद पता समय कल सुबह शाम वापस भुगतान अभी बाद में डिलीवरी ஆம் சரி இல்லை நாளை காலை மதியம் மாலை முகவரி வேண்டாம் பணம் பிறகு மாற்ற வேண்டும் décaler retenter'.split(' ')));
export function projectText(raw: string): string {
  return (raw.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).slice(0, 120)
    .map(word => vocab.has(word) ? word : '[masked]').join(' ').replace(/(?:\[masked\] ){2,}/g, '[masked] ');
}

type Inference = { intent: Intent; language?: 'en' | 'hi' | 'hinglish' | 'ta'; input: number; output: number };
const intents: Intent[] = ['prepaid', 'rto', 'abuse', 'policy', 'redirect', 'reschedule', 'address', 'unknown'];
export type Infer = (text: string, reason: string) => Promise<Inference | undefined>;
export function groqInference(key?: string, model = 'qwen/qwen3.8-27b'): Infer {
  return async (text, reason) => {
    if (!key) return;
    const projected = projectText(text);
    if (!projected.replaceAll('[masked]', '').trim()) return;
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model, temperature: 0, max_completion_tokens: 180,
          messages: [
            { role: 'system', content: 'Classify a customer delivery reply. Masked words are unknown. Prefer unknown when uncertain. Return intent and language only. Never decide shipment actions.' },
            { role: 'user', content: JSON.stringify({ reason, projected }) }
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'delivery_intent', strict: true, schema: {
            type: 'object', additionalProperties: false,
            properties: { intent: { type: 'string', enum: intents }, language: { type: 'string', enum: ['en', 'hi', 'hinglish', 'ta'] } },
            required: ['intent', 'language']
          } } }
        })
      });
      if (!response.ok) return;
      const result = await response.json();
      const parsed = JSON.parse(result.choices[0].message.content);
      if (!intents.includes(parsed.intent)) return;
      return { intent: parsed.intent, language: parsed.language, input: Number(result.usage?.prompt_tokens) || 0, output: Number(result.usage?.completion_tokens) || 0 };
    } catch {
      return;
    }
  };
}
