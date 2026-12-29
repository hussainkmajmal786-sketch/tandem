import { expect, it } from 'vitest';
import { runTask, type Answer, type Approval, type TaskOptions } from '../src/core/agent';
import { Budget } from '../src/core/cost';
import { FakeDriver } from '../src/drivers/fake';
import { demoTurns, ScriptedModel } from '../src/models/scripted';

function setup(turns: any[], p: Partial<TaskOptions> & { answer?: Answer | ((a: Approval) => Promise<Answer>); cost?: number } = {}) {
  const driver = (p.driver as FakeDriver) ?? new FakeDriver();
  const model = new ScriptedModel(turns, p.cost);
  const asked: Approval[] = [];
  const stop = new AbortController();
  const run = () => runTask({
    task: 'test', model, budget: new Budget(1), signal: stop.signal, settle: { everyMs: 1, quietMs: 3, maxMs: 20 }, ...p, driver,
    ui: { event() {}, ask: async () => 'the blue one', approve: async (a) => { asked.push(a); return typeof p.answer === 'function' ? p.answer(a) : p.answer ?? 'allow'; } },
  });
  return { driver, model, asked, stop, run };
}
const replies = (m: ScriptedModel) => m.received.slice(1).flat().map((i) => i.text).join('\n---\n');
const done = ['finish', { success: true, summary: 'ok', evidence: ['Inbox'] }];
const open = ['open_app', { name: 'Mail' }];
const send = ['click', { what: 'Send', id: 'e6', effect: 'sends' }];

it('does a whole task, asks once before sending, and proves the result', async () => {
  const t = setup(demoTurns);
  const r = await t.run();
  expect(r).toMatchObject({ status: 'confirmed', evidence: ['Sent to priya@example.com', 'Running 10 minutes late'] });
  expect(r.picture).toBeDefined();
  expect(t.asked.map((a) => a.title)).toEqual(['Click "Send"?']);
});

it('does not send when the user declines', async () => {
  const t = setup([...demoTurns.slice(0, 4), [['finish', { success: false, summary: 'You declined.', evidence: [] }]]], { answer: 'deny' });
  expect((await t.run()).status).toBe('failed');
  expect(t.driver.log).not.toContain('click e6');
  expect(replies(t.model)).toContain('The user declined this.');
});

it('cancels an approved click when the button is gone by then', async () => {
  const driver = new FakeDriver();
  const t = setup([...demoTurns.slice(0, 4), [done]], { driver, answer: async () => { driver.state.view = 'inbox'; return 'allow'; } });
  await t.run();
  expect(driver.log).not.toContain('click e6');
  expect(replies(t.model)).toContain('the screen changed while waiting');
});

it('rejects made-up proof, then reports the result as unconfirmed', async () => {
  const lie = ['finish', { success: true, summary: 'Paid!', evidence: ['Payment complete'] }];
  const t = setup([[open], [lie], [lie], [lie]]);
  expect(await t.run()).toMatchObject({ status: 'unconfirmed', evidence: [] });
  expect(replies(t.model)).toContain('not on the screen now: "Payment complete"');
});

it('needs some proof', async () => {
  const t = setup([[open], [['finish', { success: true, summary: 'ok', evidence: [] }]], [done]]);
  expect((await t.run()).status).toBe('confirmed');
  expect(replies(t.model)).toContain('no evidence was given');
});

it('stops at the spending cap', async () => {
  const t = setup(Array(20).fill([['scroll', { direction: 'down', amount: 1 }]]), { cost: 0.3 });
  const r = await t.run();
  expect(r.status).toBe('over_budget');
  expect(r.costUsd).toBeLessThanOrEqual(1);
});

it('stops in the middle of long typing', async () => {
  const driver = new FakeDriver();
  const t = setup([[open], [demoTurns[1]![0]!], [['type', { id: 'e5', text: 'x'.repeat(5000), effect: 'none' }]]], { driver });
  const type = driver.type.bind(driver);
  let chunks = 0;
  driver.type = async (s) => { if (++chunks === 2) t.stop.abort(); return type(s); };
  expect((await t.run()).status).toBe('stopped');
  expect(chunks).toBe(2);
});

it('stops while a question is open', async () => {
  const t = setup(demoTurns, { answer: () => { setTimeout(() => t.stop.abort(), 5); return new Promise(() => {}); } });
  expect((await t.run()).status).toBe('stopped');
  expect(t.driver.log).not.toContain('click e6');
});

it('skips later calls once the window changed', async () => {
  const t = setup([[open, ['click', { what: 'bin', id: 'e1', effect: 'none' }]], [done]]);
  await t.run();
  expect(t.driver.log).toEqual(['open Mail']);
});

it('gives up instead of repeating a dead click', async () => {
  const click = ['click', { what: 'Bin', id: 'e1', effect: 'none' }];
  const t = setup(Array(10).fill([click]));
  expect((await t.run()).summary).toContain('stuck');
  expect(t.driver.log).toHaveLength(4);
});

it('survives bad input, unknown tools and stale ids', async () => {
  const t = setup([[['click', { id: 'e1' }], ['fly', {}], ['click', { what: 'x', id: 'e99', effect: 'none' }]], [open], [done]]);
  expect((await t.run()).status).toBe('confirmed');
  expect(replies(t.model)).toMatch(/Invalid input[\s\S]*no tool fly[\s\S]*no control e99/);
});

it('never shows or touches a private app', async () => {
  const t = setup([[open], [['look', {}]], [['click', { what: 'x', x: 1, y: 1, effect: 'none' }]], [['press', { keys: 'a', effect: 'none' }]], [['finish', { success: false, summary: 'private', evidence: [] }]]], { privateApps: ['mail'] });
  expect((await t.run()).picture).toBeUndefined();
  expect(t.driver.log).toEqual(['open Mail']);
  expect(replies(t.model)).not.toContain('New message');
});

it('passes the user answer back', async () => {
  const t = setup([[['ask_user', { question: 'Which?' }]], [open], [done]]);
  await t.run();
  expect(replies(t.model)).toContain('the blue one');
});

it('asks once per app for unnamed spots when told to remember', async () => {
  const at = (x: number) => [['click', { what: 'brush', x, y: 1, effect: 'none' }]];
  const t = setup([[open], at(1), at(2), [done]], { answer: 'allow_task' });
  await t.run();
  expect(t.asked).toHaveLength(1);
  expect(t.asked[0]!.canRemember).toBe(true);
});

it('reports a model failure as a failure', async () => {
  const t = setup([]);
  t.model.send = async () => { throw new Error('Invalid API key'); };
  expect(await t.run()).toMatchObject({ status: 'failed', summary: 'Invalid API key' });
});
