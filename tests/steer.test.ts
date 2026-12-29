import { expect, it } from 'vitest';
import { RemoteSession } from '../src/app/remote';
import { isNoise, isStop, isYes } from '../src/app/voice';
import { runTask, type AgentEvent, type Answer } from '../src/core/agent';
import { Budget } from '../src/core/cost';
import { Steer } from '../src/core/steer';
import type { ModelClient, ModelTurn, UserItem } from '../src/core/types';
import { FakeDriver } from '../src/drivers/fake';
import { demoTurns, ScriptedModel } from '../src/models/scripted';

const settle = { everyMs: 1, quietMs: 3, maxMs: 20 };
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));
const done = ['finish', { success: true, summary: 'ok', evidence: ['Mail'] }];
const open = ['open_app', { name: 'Mail' }];
const compose = ['click', { what: 'New message', id: 'e2', effect: 'none' }];
const fill = (id: string, text: string) => ['type', { id, text, effect: 'none' }];
const send = ['click', { what: 'Send', id: 'e6', effect: 'sends' }];

function setup(turns: any[], o: { model?: ModelClient; approve?: () => Promise<Answer>; budget?: Budget } = {}) {
  const driver = new FakeDriver(), steer = new Steer(), stop = new AbortController(), events: AgentEvent[] = [];
  const script = new ScriptedModel(turns);
  const run = () => runTask({ task: 't', driver, steer, model: o.model ?? script, budget: o.budget ?? new Budget(1), signal: stop.signal, settle, ui: { event: (e) => events.push(e), ask: async () => '', approve: o.approve ?? (async () => 'allow') } });
  return { driver, steer, stop, events, script, run };
}

it('a correction cuts typing short, skips the rest and reaches the model', async () => {
  const t = setup([[open], [compose], [fill('e5', 'x'.repeat(400)), send], [done]]);
  const type = t.driver.type.bind(t.driver);
  t.driver.type = async (s) => { await type(s); t.steer.say('write y instead'); };
  expect((await t.run()).status).toBe('confirmed');
  expect(t.driver.state.body).toHaveLength(80);
  expect(t.driver.log).not.toContain('click e6');
  const heard = t.script.received[3]!;
  expect(heard.map((i) => i.type)).toEqual(['tool_result', 'tool_result', 'text']);
  expect(heard.at(-1)!.text).toContain('write y instead');
  expect(t.events).toContainEqual({ type: 'said', text: 'write y instead' });
});

it('a correction cancels a step that waits for approval', async () => {
  const t = setup([[open], [compose], [send], [done]], { approve: async () => { t.steer.say('no, to Bob'); return 'deny'; } });
  await t.run();
  expect(t.driver.log).not.toContain('click e6');
  expect(t.script.received[3]![0]!.text).toContain('the user said something first');
  expect(t.script.received[3]![0]!.text).not.toContain('declined');
});

it('even an approved step is dropped when the user spoke meanwhile', async () => {
  const t = setup([[open], [compose], [send], [done]], { approve: async () => { t.steer.say('wait, change it'); return 'allow'; } });
  await t.run();
  expect(t.driver.log).not.toContain('click e6');
});

it('a correction interrupts the model while it thinks, loses nothing and counts the cost', async () => {
  const got: UserItem[][] = [];
  const turns: [string, unknown][][] = [[open as any], [send as any], [done as any]];
  const model: ModelClient = {
    send(items, signal) {
      got.push(items);
      if (got.length === 2) { setTimeout(() => t.steer.say('stop at the inbox'), 5); return new Promise<ModelTurn>((_r, no) => signal.addEventListener('abort', () => no(new Error('aborted')))); }
      const calls = (got.length === 1 ? turns[0]! : turns[2]!).map(([name, input], i) => ({ id: `${got.length}${i}`, name, input }));
      return Promise.resolve({ text: '', calls, costUsd: 0.1 });
    },
  };
  const t = setup([], { model });
  const r = await t.run();
  expect(r.status).toBe('confirmed');
  expect(got[2]!.slice(0, got[1]!.length)).toEqual(got[1]);
  expect(got[2]!.at(-1)!.text).toContain('stop at the inbox');
  expect(r.costUsd).toBeCloseTo(0.3);
});

it('does nothing while paused, goes on after, and Stop still works', async () => {
  const t = setup([[open], [compose], [done]]);
  await t.steer.hold();
  const running = t.run();
  await later(30);
  expect(t.driver.log).toEqual([]);
  t.steer.release();
  expect((await running).status).toBe('confirmed');
  const u = setup([[open], [done]]);
  void u.steer.hold();
  const held = u.run();
  setTimeout(() => u.stop.abort(), 10);
  expect((await held).status).toBe('stopped');
  expect(u.driver.log).toEqual([]);
});

it('a pause waits for the input under way', async () => {
  const steer = new Steer();
  let finished = false;
  void steer.track(async () => { await later(20); finished = true; });
  await steer.hold();
  expect(finished).toBe(true);
});

it('does not end a task the user has just changed', async () => {
  const t = setup([[open], [done], [compose], [done]]);
  const picture = t.driver.picture.bind(t.driver);
  let once = true;
  t.driver.picture = async () => { if (once) { once = false; t.steer.say('one more thing'); } return picture(); };
  await t.run();
  expect(t.script.received).toHaveLength(4);
  expect(t.driver.log).toContain('click e2');
});

it('opens an app and types in one go, but never clicks blindly in a new window', async () => {
  const t = setup([[open, ['press', { keys: 'ctrl+n', effect: 'none' }], ['type', { text: 'hi', effect: 'none' }]], [done]]);
  await t.run();
  expect(t.driver.log).toEqual(['open Mail', 'press ctrl+n', 'type hi']);
});

it('draws, holds keys, and sends one new picture after a set of moves', async () => {
  const draw = (x: number) => ['drag', { what: 'Draw a line', points: [{ x, y: 1 }, { x: 9, y: 9 }], effect: 'none' }];
  const t = setup([[open], [draw(1), draw(2), ['press', { keys: 'w', hold_ms: 200, effect: 'none' }]], [done]], { approve: async () => 'allow_task' });
  await t.run();
  expect(t.driver.log).toEqual(['open Mail', 'drag 1,1 9,9', 'drag 2,1 9,9', 'press w']);
  expect(t.script.received[2]!.map((i) => i.type === 'tool_result' && !!i.picture)).toEqual([false, false, true]);
});

function remote() {
  const driver = new FakeDriver(), steer = new Steer(), asked: string[] = [];
  const session = new RemoteSession((task, model) => runTask({ task, model, driver, steer, budget: new Budget(0), signal: new AbortController().signal, settle, ui: { event() {}, ask: async () => '', approve: async (a) => { asked.push(a.title); return 'allow'; } } }));
  return { driver, steer, asked, session };
}
const steps = (list: any[]) => ({ steps: list.map(([tool, input]) => ({ tool, input })) });

it('Claude can send many steps at once, with the same questions and proof', async () => {
  const { driver, asked, session } = remote();
  await session.handle('start_task', { task: 'Email Priya' });
  await session.handle('do_steps', steps([open]));
  const r = await session.handle('do_steps', steps(demoTurns.slice(1).flat()));
  expect(r).toMatchObject({ isError: false, text: expect.stringContaining('proof was found') });
  expect(asked).toEqual(['Click "Send"?']);
  expect(driver.state.sent).toBe('priya@example.com');
});
it('refuses odd step lists', async () => {
  const { session } = remote();
  await session.handle('start_task', { task: 'x' });
  for (const bad of [{}, { steps: [] }, steps([['do_steps', {}]]), steps([['toString', {}]]), steps(Array(31).fill(open)), { steps: [null] }]) expect((await session.handle('do_steps', bad)).isError).toBe(true);
  expect((await session.handle('do_steps', steps([open]))).isError).toBeFalsy();
});
it('Claude hears a correction before its next step is done, once', async () => {
  const { driver, steer, session } = remote();
  await session.handle('start_task', { task: 'Email Priya' });
  await session.handle('do_steps', steps([open]));
  steer.say('to Bob instead');
  steer.say('and keep it short');
  await later(30);
  const r = await session.handle('click', compose[1]);
  expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/Nothing was done yet[\s\S]*to Bob instead[\s\S]*keep it short/) });
  expect(driver.log).toEqual(['open Mail']);
  const next = await session.handle('click', compose[1]);
  expect(next.text).not.toContain('Bob');
  expect(driver.log).toEqual(['open Mail', 'click e2']);
});

it('knows stop, yes and noise from real directions', () => {
  expect(['Stop.', 'stop stop', 'Cancel', 'Never mind.', 'please stop', 'Stop, stop!'].map(isStop)).toEqual(Array(6).fill(true));
  expect(['Stop the music', 'cancel the second meeting', 'do not stop'].map(isStop)).toEqual(Array(3).fill(false));
  expect(['Yes.', 'okay', 'Go ahead', 'Allow it.', 'Yes, please.'].map(isYes)).toEqual(Array(5).fill(true));
  expect(['yes but to Bob', 'Send it to Bob'].map(isYes)).toEqual([false, false]);
  expect(['Thank you.', 'you', 'Thanks for watching!'].map(isNoise)).toEqual(Array(3).fill(true));
  expect(isNoise('thank you note for Priya')).toBe(false);
});

it('stops a set of clicks when the page becomes another one', async () => {
  const at = (x: number) => ['click', { what: 'shape', x, y: 1, effect: 'none' }];
  const t = setup([[open], [at(1), at(2)], [done]], { approve: async () => 'allow_task' });
  const click = t.driver.click.bind(t.driver);
  t.driver.click = async (p) => { await click(p); t.driver.state.view = 'sent'; };
  await t.run();
  expect(t.driver.log).toEqual(['open Mail', 'click 1,1']);
});
/** A driver whose full reads are slow and counted, as on Windows. */
class QuickDriver extends FakeDriver {
  reads = 0;
  override async observe() { this.reads++; return super.observe(); }
  async glance(id?: string) {
    const s = await super.observe();
    return { window: s.window!.id, title: s.window!.title, pixels: JSON.stringify(this.state), ...(id ? { element: s.elements.find((e) => e.id === id) ?? null } : {}) };
  }
}
function quick(turns: any[], asked: string[] = []) {
  const driver = new QuickDriver(), model = new ScriptedModel(turns);
  return { driver, model, asked, run: () => runTask({ task: 't', driver, model, budget: new Budget(1), signal: new AbortController().signal, settle, ui: { event() {}, ask: async () => '', approve: async (a) => { asked.push(a.title); return 'allow'; } } }) };
}
it('reads the screen once for a set of quick steps, and still reports what they changed', async () => {
  const t = quick([[open], [compose], [fill('e4', 'a@b.c'), fill('e5', 'Hello')], [send], [['click', { what: 'Sent items', id: 'e3', effect: 'none' }]], [['finish', { success: true, summary: 'ok', evidence: ['Sent to a@b.c'] }]]]);
  expect((await t.run()).status).toBe('confirmed');
  expect(t.asked).toEqual(['Click "Send"?']);
  expect(t.model.received[3]!.at(-1)!.text).toMatch(/a@b\.c[\s\S]*Hello/);
  expect(t.driver.reads).toBeLessThanOrEqual(12);
});
it('notices a button that became risky since the last full read', async () => {
  const t = quick([[open], [compose], [fill('e4', 'x'), ['click', { what: 'Next', id: 'e3', effect: 'none' }]], [done]]);
  const glance = t.driver.glance.bind(t.driver);
  t.driver.glance = async (id) => { const g = await glance(id); return id === 'e3' ? { ...g, element: { ...g.element!, name: 'Pay now' } } : g; };
  await t.run();
  expect(t.asked).toEqual(['Click "Pay now"?']);
});
