import { expect, it } from 'vitest';
import { Budget, costOf, PRICES } from '../src/core/cost';
it('prices every kind of token', () => {
  expect(costOf(PRICES['claude-opus-5-6']!, { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 })).toBeCloseTo(29.2);
});
it('applies the long-prompt rate', () => {
  const p = PRICES['claude-haiku-5-5']!;
  expect(costOf(p, { input: 100_000, output: 0 })).toBeCloseTo(0.01);
  expect(costOf(p, { input: 200_000, output: 0 })).toBeCloseTo(0.1);
});
it('stops before a call that would pass the cap', () => {
  const b = new Budget(0.1); expect(b.canAfford()).toBe(true);
  b.add(0.04); expect(b.canAfford()).toBe(true);
  b.add(0.04); expect(b.canAfford()).toBe(false);
  const free = new Budget(0.1); free.add(0); expect(free.canAfford()).toBe(true);
});
