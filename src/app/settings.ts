import { PRICES, type Price } from '../core/cost';

export interface Settings {
  /** claude-app: the Claude desktop app sends the steps, so no key is needed. */
  provider: 'anthropic' | 'openai' | 'nvidia' | 'claude-app';
  model: string;
  baseURL: string;
  effort: 'low' | 'medium' | 'high';
  /** Dollars per task. */
  cap: number;
  /** Dollars per million tokens, for models without a built-in price. */
  priceIn: number | null;
  priceOut: number | null;
  privateApps: string[];
  /** Two-letter code of the spoken language, or '' to detect it. */
  voiceLanguage: string;
  /** always: during a task, everything said near the microphone can redirect it. */
  listen: 'press' | 'always';
}
/** Models on NVIDIA's service that finished a practice task in Tandem, best first. The service changes its list often. */
export const NVIDIA_MODELS = ['thinkingmachines/inkling-2-mini', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3.5-super-vl-120b-a12b'];
export const NVIDIA_URL = 'https://integrate.api.nvidia.com/v1';
export const DEFAULTS: Settings = { provider: 'anthropic', model: 'claude-opus-5-6', baseURL: 'https://openrouter.ai/api/v1', effort: 'medium', cap: 0.5, priceIn: null, priceOut: null, privateApps: [], voiceLanguage: 'en', listen: 'press' };

/** Accepts whatever is in the file or the form and returns something safe to use. */
export function cleanSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);
  const price = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const cap = Number(r.cap);
  return {
    provider: r.provider === 'openai' || r.provider === 'nvidia' || r.provider === 'claude-app' ? r.provider : 'anthropic',
    model: text(r.model, DEFAULTS.model),
    baseURL: text(r.baseURL, DEFAULTS.baseURL),
    effort: r.effort === 'low' || r.effort === 'high' ? r.effort : 'medium',
    cap: Number.isFinite(cap) && cap > 0 ? Math.min(cap, 100) : DEFAULTS.cap,
    priceIn: price(r.priceIn), priceOut: price(r.priceOut),
    privateApps: Array.isArray(r.privateApps) ? r.privateApps.filter((a): a is string => typeof a === 'string' && !!a.trim()).map((a) => a.trim()) : [],
    voiceLanguage: typeof r.voiceLanguage === 'string' && /^([a-z]{2})?$/.test(r.voiceLanguage) ? r.voiceLanguage : DEFAULTS.voiceLanguage,
    listen: r.listen === 'always' ? 'always' : 'press',
  };
}

/** Null when the price is unknown: without it the spending cap could not work. */
export function priceFor(s: Settings): Price | null {
  if (s.provider === 'anthropic' && Object.hasOwn(PRICES, s.model)) return PRICES[s.model]!;
  // NVIDIA's trial service bills nothing; it limits requests per minute instead.
  if (s.provider === 'nvidia') return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  if (s.priceIn === null || s.priceOut === null) return null;
  return { input: s.priceIn, output: s.priceOut, cacheRead: s.priceIn, cacheWrite: s.priceIn * 1.25 };
}

export function isLocal(baseURL: string): boolean {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname); } catch { return false; }
}

/** What is missing before a task can run, in plain words. */
export function problemWith(s: Settings, hasKey: boolean): string | null {
  if (s.provider === 'claude-app') return null;
  if (s.provider === 'openai') {
    let u: URL;
    try { u = new URL(s.baseURL); } catch { return 'The server address is not valid.'; }
    if (u.protocol !== 'https:' && !isLocal(s.baseURL)) return 'The server address must start with https://, or your key could be read on the way.';
  }
  if (!hasKey && !(s.provider === 'openai' && isLocal(s.baseURL))) return 'Add your AI key to start.';
  if (!priceFor(s)) return 'Enter this model’s prices so the spending cap works. Use 0 for a local model.';
  return null;
}
