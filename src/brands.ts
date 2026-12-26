import type { Action, Language } from './domain.ts';

export type BrandPolicy = {
  tone: 'neutral' | 'formal';
  languages: Language[];
  actions: Action['kind'][];
};
const languages: Language[] = ['en', 'hi', 'hinglish', 'ta'];
const actions: Action['kind'][] = ['reattempt', 'address', 'payment-mode', 'rto', 'opt-out'];
const defaults: BrandPolicy = { tone: 'neutral', languages, actions };

export class BrandPolicies {
  private policies = new Map<string, BrandPolicy>();
  constructor(raw?: string) {
    if (!raw) return;
    const data = JSON.parse(raw);
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('BRAND_POLICIES_JSON must be an object keyed by brand.');
    for (const [brand, value] of Object.entries(data)) {
      const config = value as Partial<BrandPolicy> | null;
      if (!config || (config.tone !== undefined && !['neutral', 'formal'].includes(config.tone))
        || (config.languages !== undefined && (!Array.isArray(config.languages) || !config.languages.length || !config.languages.every(item => languages.includes(item))))
        || (config.actions !== undefined && (!Array.isArray(config.actions) || !config.actions.every(item => actions.includes(item))))) {
        throw new Error('Invalid brand policy configuration.');
      }
      this.policies.set(brand, { tone: config.tone ?? defaults.tone, languages: config.languages ?? languages, actions: config.actions ?? actions });
    }
  }
  get(brand: string): BrandPolicy { return this.policies.get(brand) ?? defaults; }
  language(brand: string, requested: string | undefined): Language {
    const allowed = this.get(brand).languages;
    return allowed.find(language => language === requested) ?? allowed[0];
  }
  action(brand: string, action: Action['kind']): boolean { return action === 'opt-out' || this.get(brand).actions.includes(action); }
}
