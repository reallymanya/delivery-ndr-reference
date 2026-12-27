export type Language = 'en' | 'hi' | 'hinglish' | 'ta';
export type Reason = 'CUSTOMER_NOT_REACHABLE' | 'ADDRESS_ISSUE' | 'FUTURE_DELIVERY_REQUESTED' | 'CUSTOMER_REFUSED' | 'COD_NOT_READY';
export type Slot = 'morning' | 'afternoon' | 'evening';
export type Address = { line1: string; landmark: string; city: string; pincode: string };
export type Action =
  | { kind: 'reattempt'; body: { date: string; slot: Slot; note: string } }
  | { kind: 'address'; body: Address }
  | { kind: 'payment-mode'; body: { mode: 'prepaid' } }
  | { kind: 'rto'; body: { reason: string } }
  | { kind: 'opt-out'; body: Record<string, never> };

export type Ndr = {
  ndr_id: string; awb: string; brand: string; reason_code: Reason; attempted_at: string;
  customer: { name?: string; phone?: string; preferred_language?: string };
  address: { city?: string; pincode?: string };
};

export function languageOf(text: string, fallback: Language): Language {
  const requested = text.match(/\b(?:reply|respond|speak|write)\s+in\s+(english|hindi|hinglish|tamil)\b/i)?.[1]?.toLowerCase();
  if (requested === 'english') return 'en';
  if (requested === 'hindi') return 'hi';
  if (requested === 'hinglish') return 'hinglish';
  if (requested === 'tamil') return 'ta';
  if (/[\u0B80-\u0BFF]/u.test(text)) return 'ta';
  if (/[\u0900-\u097F]/u.test(text)) return 'hi';
  if (/\b(haa|haan|han|wapas|wapis|nahi|nahin|kal|parso|subah|shaam|bhai|ghar|galat|chahiye|sahi|paas|karo|karna|theek|dopehar)\b/i.test(text)) return 'hinglish';
  if (/\b(?:please deliver|would like|can you|could you|my address|deliver tomorrow|the parcel|did not order)\b/i.test(text)) return 'en';
  return fallback;
}

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
});
export function istDate(now: number, offset = 0): string {
  const day = new Date(clock.format(now) + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}
export function allowedDate(date: string, now: number): boolean {
  return [0, 1, 2, 3].some(offset => istDate(now, offset) === date)
    && new Date(date + 'T00:00:00Z').getUTCDay() !== 0;
}
