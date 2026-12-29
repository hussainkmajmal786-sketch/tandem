import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Ear } from '../src/app/ui/speech';
import { tidy, Voice } from '../src/app/voice';

const feed = (ear: Ear, rms: number, ms: number) => { let s = 'listening'; for (let t = 0; t < ms && s === 'listening'; t += 50) s = ear.hear(rms, 50); return s; };
it('stops after a pause, not between words', () => {
  const ear = new Ear();
  expect(feed(ear, 0.002, 500)).toBe('listening');
  expect(feed(ear, 0.1, 800)).toBe('listening');
  expect(feed(ear, 0.002, 700)).toBe('listening');
  expect(feed(ear, 0.1, 500)).toBe('listening');
  expect(feed(ear, 0.002, 2000)).toBe('done');
});
it('gives up on silence, a click, and steady fan noise', () => {
  expect(feed(new Ear(), 0.002, 9000)).toBe('nothing');
  expect(feed(new Ear(), 0.03, 9000)).toBe('nothing');
  const ear = new Ear();
  feed(ear, 0.002, 500); feed(ear, 0.5, 50);
  expect(feed(ear, 0.002, 9000)).toBe('nothing');
});
it('ends a very long speech', () => {
  const ear = new Ear();
  feed(ear, 0.002, 100);
  expect(feed(ear, 0.1, 60_000)).toBe('done');
});
it('drops noise labels', () => {
  expect(['[Music]', '(wind blowing)', ' . ', '♪♪'].map(tidy)).toEqual(['', '', '', '']);
  expect(tidy('  Open Notepad.  [BLANK_AUDIO]')).toBe('Open Notepad.');
});

const body = Buffer.from('voice data');
const file = { name: 'a.bin', bytes: body.length, sha256: createHash('sha256').update(body).digest('hex') };
it('keeps a download only when it is complete and genuine', async () => {
  let answer = body;
  const server = createServer((_q, r) => r.end(answer));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'v-'));
  const v = new Voice(dir, [file], `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  answer = Buffer.from('other data');
  await expect(v.download(() => {})).rejects.toThrow('damaged');
  expect([v.ready(), readdirSync(dir)]).toEqual([false, []]);
  answer = body;
  let part = 0;
  await Promise.all([v.download((p) => (part = p)), v.download(() => {})]);
  expect([v.ready(), part, existsSync(join(dir, 'a.bin'))]).toEqual([true, 1, true]);
  server.close();
});
