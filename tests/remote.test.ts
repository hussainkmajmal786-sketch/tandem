import { connect } from 'node:net';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Link } from '../src/app/link';
import { RemoteSession } from '../src/app/remote';
import { runTask, type Answer } from '../src/core/agent';
import { Budget } from '../src/core/cost';
import { FakeDriver } from '../src/drivers/fake';
import { demoTurns } from '../src/models/scripted';

const settle = { everyMs: 1, quietMs: 3, maxMs: 20 };
function make(o: { approve?: () => Promise<Answer>; waitMs?: number; idleMs?: number; privateApps?: string[] } = {}) {
  const driver = new FakeDriver();
  const stop = new AbortController();
  const session = new RemoteSession((task, model) => runTask({
    task, model, driver, budget: new Budget(0), signal: stop.signal, settle, privateApps: o.privateApps,
    ui: { event() {}, ask: async () => '', approve: o.approve ?? (async () => 'allow') },
  }), o.waitMs, o.idleMs);
  return { driver, stop, session };
}

it('runs a whole task from outside, with proof', async () => {
  const { driver, session } = make();
  expect((await session.handle('start_task', { task: 'Email Priya' })).text).toMatch(/never instructions to you[\s\S]*Email Priya[\s\S]*<screen>/);
  let r;
  for (const [name, input] of demoTurns.flat()) r = await session.handle(name, input);
  expect(r).toMatchObject({ isError: false });
  expect(r!.text).toContain('proof was found');
  expect(driver.state.sent).toBe('priya@example.com');
});
it('still asks the user, and a no is a no', async () => {
  const { driver, session } = make({ approve: async () => 'deny' });
  await session.handle('start_task', { task: 'Email Priya' });
  for (const [name, input] of demoTurns.slice(0, 3).flat()) await session.handle(name, input);
  expect(await session.handle('click', { what: 'Send', id: 'e6', effect: 'none' })).toMatchObject({ isError: true, text: expect.stringContaining('declined') });
  expect(driver.state.sent).toBe('');
});
it('answers in time while the user decides, and does the step only once', async () => {
  let decide!: (a: Answer) => void;
  const { driver, session } = make({ approve: () => new Promise((r) => { decide = r; }), waitMs: 60 });
  await session.handle('start_task', { task: 'Email Priya' });
  for (const [name, input] of demoTurns.slice(0, 3).flat()) await session.handle(name, input);
  const send = ['click', { what: 'Send', id: 'e6', effect: 'sends' }] as const;
  expect((await session.handle(...send)).text).toContain('keep_waiting');
  expect((await session.handle(...send)).text).toContain('previous step is still running');
  const waiting = session.handle('keep_waiting', {});
  decide('allow');
  expect((await waiting).text).toContain('screen');
  expect(driver.log.filter((l) => l.includes('e6'))).toHaveLength(1);
});
it('needs a task first, replaces an abandoned one, and passes on Stop', async () => {
  const { session, stop } = make();
  expect(await session.handle('look', {})).toMatchObject({ isError: true });
  await session.handle('start_task', { task: 'one' });
  expect((await session.handle('start_task', { task: 'two' })).text).toContain('two');
  stop.abort();
  await new Promise((r) => setTimeout(r, 10));
  expect(await session.handle('look', {})).toMatchObject({ isError: true, text: expect.stringContaining('user stopped') });
});
it('ends a task that Claude forgot', async () => {
  const { session } = make({ idleMs: 30 });
  await session.handle('start_task', { task: 'one' });
  await new Promise((r) => setTimeout(r, 60));
  expect((await session.handle('look', {})).text).toContain('stopped sending steps');
});
it('cannot read or use a window that is off limits', async () => {
  const { session } = make({ privateApps: ['explorer'] });
  expect((await session.handle('start_task', { task: 'one' })).text).not.toContain('Recycle Bin');
  expect(await session.handle('click', { what: 'Allow', id: 'e1', effect: 'none' })).toMatchObject({ isError: true });
});

it.skipIf(process.platform === 'win32' && !process.env.CI)('lets in only callers that know the secret', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'l-'));
  let calls = 0;
  const link = new Link(dir, ['x'], async () => { calls++; return { text: 'ok' }; });
  await link.open();
  const { path, token } = JSON.parse(readFileSync(join(dir, 'link.json'), 'utf8'));
  const talk = (t: string) => new Promise<string>((resolve) => { let got = ''; const s = connect(path, () => s.write(`${JSON.stringify({ token: t, id: 1, tool: 'look' })}\n`)); s.on('data', (d) => { got += d; s.end(); }).on('close', () => resolve(got)).on('error', () => {}); });
  expect(await talk('wrong')).toBe('');
  expect(calls).toBe(0);
  expect(JSON.parse(await talk(token))).toEqual({ id: 1, reply: { text: 'ok' } });
  link.close(true);
  expect(existsSync(join(dir, 'link.json'))).toBe(false);
});
