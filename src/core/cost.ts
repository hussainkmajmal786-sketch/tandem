/** US dollars per million tokens. */
export interface Price {
  input: number; output: number; cacheRead: number; cacheWrite: number;
  /** Above this many prompt tokens every rate is multiplied. */
  long?: { over: number; times: number };
}
export interface Usage { input: number; output: number; cacheRead?: number; cacheWrite?: number }

/** First-party API prices, December 2026. Settings can override them. */
export const PRICES: Record<string, Price> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  // Fast mode. Cache reads counted at a tenth of the input rate, which is no lower than the real one.
  'claude-opus-5-5:fast': { input: 8, output: 40, cacheRead: 0.8, cacheWrite: 10 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Cache reads counted at the full input rate: the lower rate is not confirmed.
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.1, cacheWrite: 0.125, long: { over: 100_000, times: 5 } },
};

export function costOf(p: Price, u: Usage): number {
  const read = u.cacheRead ?? 0;
  const write = u.cacheWrite ?? 0;
  const times = p.long && u.input + read + write > p.long.over ? p.long.times : 1;
  return (times * (u.input * p.input + u.output * p.output + read * p.cacheRead + write * p.cacheWrite)) / 1e6;
}

export class Budget {
  spent = 0;
  private last = 0;
  constructor(public cap: number) {}
  /** For a call that was cut off: it may still be billed, so count it like the one before. */
  addAgain() { this.add(this.last); }
  add(usd: number) { this.spent += usd; this.last = usd; }
  /** False when a call about as big as the last one would pass the cap. */
  canAfford(): boolean { return this.cap > 0 ? this.spent + this.last <= this.cap && this.spent < this.cap : true; }
}
