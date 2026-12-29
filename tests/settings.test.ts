import { expect, it } from 'vitest';
import { cleanSettings, DEFAULTS, priceFor, problemWith } from '../src/app/settings';
it('repairs damaged settings', () => {
  expect(cleanSettings(null)).toEqual(DEFAULTS);
  expect(cleanSettings({ cap: -5, priceIn: 'x', privateApps: [' a ', 3], provider: '?' })).toMatchObject({ cap: 0.5, priceIn: null, privateApps: ['a'], provider: 'anthropic' });
});
it('says what is missing', () => {
  const s = (p: object) => cleanSettings({ ...DEFAULTS, ...p });
  expect(problemWith(s({}), true)).toBeNull();
  expect(problemWith(s({}), false)).toContain('key');
  expect(problemWith(s({ model: 'toString' }), true)).toContain('prices');
  expect(problemWith(s({ provider: 'openai', model: 'x', baseURL: 'http://evil.example' }), true)).toContain('https');
  expect(problemWith(s({ provider: 'openai', model: 'x', baseURL: 'http://localhost:11434/v1', priceIn: 0, priceOut: 0 }), false)).toBeNull();
  expect(priceFor(s({ model: 'new', priceIn: 1, priceOut: 2 }))).toMatchObject({ input: 1, output: 2 });
});
it('NVIDIA needs only a key and a model', () => {
  const s = cleanSettings({ ...DEFAULTS, provider: 'nvidia', model: 'a/b', baseURL: 'http://evil.example' });
  expect(s.provider).toBe('nvidia');
  expect(problemWith(s, true)).toBeNull();
  expect(problemWith(s, false)).toContain('key');
  expect(priceFor(s)).toMatchObject({ input: 0, output: 0 });
});
