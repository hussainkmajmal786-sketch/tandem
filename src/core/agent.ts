import type { Budget } from './cost';
import { judge, normalizeKeys, type Action } from './policy';
import { cleanText, findEvidence, isPrivate, renderChange, renderFull, sanitize, wrap } from './screen';
import { Interrupted, Steer } from './steer';
import { INPUTS, type ToolName } from './tools';
import type { Driver, Glance, ModelClient, Picture, Rect, Screen, ScreenElement, ToolCall, UserItem } from './types';

export interface Approval { title: string; detail: string; reason: string; canRemember: boolean }
export type Answer = 'allow' | 'allow_task' | 'deny';

export type AgentEvent =
  | { type: 'thinking' }
  | { type: 'step'; n: number; text: string; state: 'running' | 'ok' | 'same' | 'failed' | 'declined' | 'interrupted' }
  | { type: 'said'; text: string }
  | { type: 'cost'; spent: number };

export interface Ui {
  event(e: AgentEvent): void;
  approve(a: Approval): Promise<Answer>;
  ask(question: string): Promise<string>;
}

export interface Outcome {
  /** confirmed: the proof was found on screen. unconfirmed: the model says it is done, the proof was not found. */
  status: 'confirmed' | 'unconfirmed' | 'failed' | 'stopped' | 'over_budget';
  summary: string;
  evidence: string[];
  picture?: Picture;
  costUsd: number;
  steps: number;
}

export interface TaskOptions {
  task: string;
  driver: Driver;
  model: ModelClient;
  budget: Budget;
  ui: Ui;
  signal: AbortSignal;
  privateApps?: string[];
  /** Said aloud, so a word may be misheard. */
  spoken?: boolean;
  /** Lets the user pause the task or change it on the way. */
  steer?: Steer;
  maxSteps?: number;
  /** After an action, read the screen this often until two reads match. Wait at least quietMs for a first reaction, and maxMs at most. */
  settle?: { everyMs: number; quietMs: number; maxMs: number };
}

class Stopped extends Error {}
/** A problem the model can react to. */
class Hiccup extends Error {}
class Declined extends Error {}

const TYPE_CHUNK = 80;
/** Keys that move the cursor or the player but cannot open or confirm anything. */
const MOVING = /^((shift\+)?(tab|up|down|left|right|home|end|pageup|pagedown)|[a-z0-9.,](\+[a-z0-9])*)$/;
/** Editors mark unsaved work in the title, which is not a new page. */
const plainTitle = (s: Screen) => (s.window?.title ?? '').replace(/[*•●]/g, '').trim();
/** More than a blinking cursor: over two squares of the window look different. */
const moved = (a: string, b: string) => {
  if (a.length !== b.length) return true;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++n > 2) return true;
  return false;
};
/** Steps aimed at a picture. Their effect often shows only in a new picture. */
const visual = (name: ToolName, i: any) => name === 'drag' || (name === 'move_mouse' && !i.id) || (name === 'click' && !i.id) || (name === 'press' && !!i.hold_ms) || (name === 'scroll' && (!!i.zoom || i.x !== undefined));

export async function runTask(o: TaskOptions): Promise<Outcome> {
  const { ui, signal, budget } = o;
  const steer = o.steer ?? new Steer();
  const settle = o.settle ?? { everyMs: 80, quietMs: 350, maxMs: 2500 };
  const maxSteps = o.maxSteps ?? 200;
  const remembered = new Set<string>();
  let steps = 0;
  let badFinishes = 0;
  let screen!: Screen;
  let lastCall = '';
  let repeats = 0;
  /** The last read was a quick one after a step that moves the cursor, so where the cursor is now is not certain. */
  let unsure = false;

  const check = () => { if (signal.aborted) throw new Stopped(); };
  const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped());
    const stop = () => { clearTimeout(timer); reject(new Stopped()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
  /** Lets Stop win over anything that is waiting, such as an open question. */
  const orStop = <T>(p: Promise<T>) => new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped());
    const stop = () => reject(new Stopped());
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });

  /** Every input waits while the user holds the task, and is dropped when they have said something new. */
  const gated = <A extends unknown[], T>(input: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
    await orStop(steer.gate());
    return steer.track(() => input.apply(o.driver, a));
  };
  const driver: Driver = Object.assign(Object.create(o.driver), Object.fromEntries((['click', 'drag', 'move', 'focus', 'clear', 'type', 'press', 'scroll', 'openApp', 'openUrl', 'focusWindow'] as const)
    .map((k) => [k, gated(o.driver[k] as (...a: unknown[]) => Promise<unknown>)])),
    { observe: () => o.driver.observe(), picture: (region?: Rect) => o.driver.picture(region), elementAt: (x: number, y: number) => o.driver.elementAt(x, y), read: (id: string) => o.driver.read(id) });

  const see = async () => sanitize(await orStop(driver.observe()), o.privateApps);
  const glance = o.driver.glance ? (id?: string) => orStop(o.driver.glance!(id)) : null;
  let print: Glance | null = null;
  /** The window never stands still, as with a video or a game, so waiting for that is pointless. */
  let restless = false;
  const sameWindow = (a: Glance, b: Glance) => a.window === b.window && a.title === b.title;
  /** Watches the pixels until they rest, then reads the controls once. Reads again when something moved during the read. */
  const watchThenSee = async (before?: Screen) => {
    const start = Date.now();
    const left = () => settle.maxMs - (Date.now() - start);
    const old = print;
    const most = restless ? settle.quietMs : settle.maxMs / 2;
    let now = await glance!();
    let still = false;
    while (!still && Date.now() - start < most) {
      await sleep(settle.everyMs);
      const next = await glance!();
      still = sameWindow(now, next) && !moved(now.pixels, next.pixels) && (!before || !old || next.pixels !== old.pixels || next.window !== old.window || Date.now() - start >= settle.quietMs);
      now = next;
    }
    restless = !still;
    while (true) {
      let seen = await see();
      const after = await glance!();
      const steady = sameWindow(now, after) && after.window === (seen.window?.id ?? '') && (restless || !moved(now.pixels, after.pixels));
      // Some apps list a change a moment after they show it.
      const late = !!before && !!old && moved(old.pixels, after.pixels) && renderFull(seen) === renderFull(before);
      print = now = after;
      if ((steady && !late) || left() <= 0) return seen;
      await sleep(settle.everyMs * 2);
      if (steady && late) { seen = await see(); return seen; }
    }
  };

  /** @param before what was there before the action, to give a slow app time to react. */
  const seeSettled = async (before?: Screen) => {
    unsure = false;
    if (glance) return watchThenSee(before);
    const start = Date.now();
    const old = before && renderFull(before);
    await sleep(settle.everyMs);
    let now = await see();
    let text = renderFull(now);
    while (Date.now() - start < settle.maxMs) {
      await sleep(settle.everyMs);
      const next = await see();
      const same = renderFull(next);
      if (same === text && (same !== old || Date.now() - start >= settle.quietMs)) return next;
      now = next;
      text = same;
    }
    return now;
  };
  const end = (status: Outcome['status'], summary: string, extra: Partial<Outcome> = {}): Outcome =>
    ({ status, summary, evidence: [], costUsd: budget.spent, steps, ...extra });

  const byId = async (id: string): Promise<ScreenElement> => {
    const known = () => screen.elements.find((x) => x.id === id);
    if (!known() && unsure) screen = await seeSettled();
    let e = known();
    if (e && unsure && glance) {
      // The last full read is a few steps old, so make sure the control still is what it was.
      const now = (await glance(id)).element;
      if (now) screen = { ...screen, elements: screen.elements.map((x) => (x.id === id ? now : x)) };
      else screen = await seeSettled();
      e = known();
    }
    if (!e) throw new Hiccup(`There is no control ${id} on the screen now.`);
    return e;
  };
  const focused = () => screen.elements.find((e) => e.focused) ?? null;
  const notPrivate = () => {
    if (isPrivate(screen.window, o.privateApps)) throw new Hiccup('This app is private. You cannot see or use it. Switch away, or ask the user.');
  };

  /** Runs the safety check. When the user had to be asked, makes sure the target is still the same afterwards. */
  const clear = async (action: Action, title: string, detail: string, again?: () => Promise<ScreenElement | null>, before = 'element' in action ? action.element : null) => {
    const verdict = judge(action, screen, o.task);
    if (verdict.decision === 'allow') return;
    if (verdict.decision === 'refuse') throw new Hiccup(`Not allowed: ${verdict.reason}`);
    if (verdict.remember && remembered.has(verdict.remember)) return;
    const answer = await orStop(ui.approve({ title, detail, reason: verdict.reason, canRemember: !!verdict.remember }));
    if (steer.pending) throw new Interrupted();
    if (answer === 'deny') throw new Declined('The user declined this.');
    if (answer === 'allow_task' && verdict.remember) remembered.add(verdict.remember);
    const windowBefore = screen.window;
    screen = await see();
    const now = again ? await again() : null;
    if (screen.window?.id !== windowBefore?.id || (again && (now?.id !== before?.id || now?.name !== before?.name))) {
      throw new Hiccup('Approved, but the screen changed while waiting, so it was not done. Look at the screen again and retry if it still makes sense.');
    }
  };

  const describe = (name: ToolName, input: any): string => {
    const label = (id?: string) => screen.elements.find((e) => e.id === id)?.name || 'the field';
    switch (name) {
      case 'open_app': return `Open ${input.name}`;
      case 'open_url': return `Go to ${input.url}`;
      case 'switch_window': return `Switch to ${screen.windows.find((w) => w.id === input.id)?.title ?? 'another window'}`;
      case 'look': return input.region ? 'Look closer' : 'Look at the screen';
      case 'read': return `Read ${label(input.id)}`;
      case 'click': return `${input.double ? 'Double-click' : input.right ? 'Right-click' : 'Click'} ${screen.elements.find((e) => e.id === input.id)?.name || input.what}`;
      case 'type': return `Type "${input.text.length > 60 ? `${input.text.slice(0, 60)}…` : input.text}"${input.id ? ` in ${label(input.id)}` : ''}`;
      case 'drag': return input.what;
      case 'move_mouse': return input.id ? `Point at ${label(input.id)}` : 'Move the mouse';
      case 'press': return `${input.hold_ms ? 'Hold' : 'Press'} ${normalizeKeys(input.keys)}${input.times > 1 ? ` ${input.times} times` : ''}`;
      case 'scroll': return input.zoom ? `Zoom ${input.direction === 'up' ? 'in' : 'out'}` : `Scroll ${input.direction}`;
      case 'wait': return input.for_text ? `Wait for "${input.for_text}"` : 'Wait a moment';
      case 'ask_user': return 'Ask you a question';
      case 'finish': return 'Check the result';
    }
  };

  /** Does one action. Returns text for the model when the action itself has an answer. */
  const act = async (name: ToolName, input: any): Promise<{ text?: string; picture?: Picture; hit?: ScreenElement | null }> => {
    const where = screen.window ? `In ${screen.window.title || screen.window.app}` : '';
    switch (name) {
      case 'open_app':
        return { text: await driver.openApp(input.name) };
      case 'open_url':
        await clear({ kind: 'open_url', url: input.url }, 'Open this address?', input.url);
        await driver.openUrl(input.url);
        return {};
      case 'switch_window':
        if (!screen.windows.some((w) => w.id === input.id)) throw new Hiccup(`There is no window ${input.id}.`);
        await driver.focusWindow(input.id);
        return {};
      case 'look':
        notPrivate();
        return { text: 'Picture of the front window. x and y in click are pixels in this picture.', picture: await driver.picture(input.region) };
      case 'read': {
        notPrivate();
        const e = await byId(input.id);
        if (e.password) throw new Hiccup('This is a password field, so it cannot be read.');
        return { text: wrap(cleanText(await driver.read(input.id)) || '(no text)') };
      }
      case 'click': {
        notPrivate();
        const opts = { double: input.double, right: input.right, holding: input.holding };
        if (input.id) {
          const e = await byId(input.id);
          if (!e.enabled) throw new Hiccup(`${input.id} is disabled.`);
          await clear({ kind: 'click', element: e, what: input.what, effect: input.effect }, `Click "${e.name || input.what}"?`, where,
            async () => screen.elements.find((x) => x.id === e.id) ?? null);
          await driver.click({ id: e.id }, opts);
        } else {
          if (input.x === undefined || input.y === undefined) throw new Hiccup('Give an id, or both x and y.');
          const at = () => driver.elementAt(input.x, input.y);
          const e = await at();
          await clear({ kind: 'click', element: e, what: input.what, effect: input.effect }, `Click "${e?.name || input.what}"?`, where, at);
          await driver.click({ x: input.x, y: input.y }, opts);
          return { hit: e };
        }
        return {};
      }
      case 'drag': {
        notPrivate();
        const first = input.points[0], last = input.points.at(-1);
        const at = () => driver.elementAt(first.x, first.y);
        const from = await at();
        await clear({ kind: 'drag', from, to: await driver.elementAt(last.x, last.y), what: input.what, effect: input.effect }, `${input.what}?`, where, at, from);
        await driver.drag(input.points, { right: input.right, holding: input.holding });
        return {};
      }
      case 'move_mouse':
        notPrivate();
        if (input.id) { await byId(input.id); await driver.move({ id: input.id }); }
        else if (input.x !== undefined && input.y !== undefined) await driver.move({ x: input.x, y: input.y });
        else if (input.dx || input.dy) await driver.move({ dx: input.dx ?? 0, dy: input.dy ?? 0 });
        else throw new Hiccup('Give an id, x and y, or dx and dy.');
        return {};
      case 'type': {
        notPrivate();
        if (!input.id && unsure) screen = await seeSettled();
        const e = input.id ? await byId(input.id) : focused();
        const again = async () => (input.id ? screen.elements.find((x) => x.id === input.id) ?? null : focused());
        const enters = input.enter || /[\r\n]/.test(input.text);
        await clear({ kind: 'type', element: e, text: input.text, enter: !!input.enter, effect: input.effect },
          enters ? 'Type this and press Enter?' : 'Type this?', `${input.text}\n\n${e?.name ? `Field: ${e.name}\n` : ''}${where}`, again);
        if (input.id) await driver.focus(input.id);
        if (input.replace) await driver.clear();
        const text = input.text.replace(/\r\n?/g, '\n');
        const chars = Array.from(text);
        for (let i = 0; i < chars.length; i += TYPE_CHUNK) { check(); await driver.type(chars.slice(i, i + TYPE_CHUNK).join('')); }
        check();
        if (input.enter) await driver.press('enter');
        return {};
      }
      case 'press': {
        notPrivate();
        const keys = normalizeKeys(input.keys);
        // What a key does depends on where the cursor is, so be sure of that first.
        if (unsure && !MOVING.test(keys)) screen = await seeSettled();
        const e = focused();
        await clear({ kind: 'press', keys, element: e, effect: input.effect }, `Press ${keys}${input.times > 1 ? ` ${input.times} times` : ''}?`, `${e?.name ? `On: ${e.name}\n` : ''}${where}`, async () => focused());
        await driver.press(keys, { holdMs: input.hold_ms, times: input.times });
        return {};
      }
      case 'scroll':
        notPrivate();
        if (input.id) await byId(input.id);
        await driver.scroll(input.direction, input.amount, { id: input.id, x: input.x, y: input.y, zoom: input.zoom });
        return {};
      case 'wait': {
        const until = Date.now() + input.seconds * 1000;
        while (Date.now() < until) {
          await orStop(steer.gate());
          await sleep(Math.min(400, Math.max(1, until - Date.now())));
          if (input.for_text && findEvidence([input.for_text], await see()).found.length) return { text: `"${input.for_text}" appeared.` };
        }
        return input.for_text ? { text: `"${input.for_text}" did not appear.` } : {};
      }
      case 'ask_user':
        return { text: `The user answered: ${await orStop(ui.ask(input.question))}` };
      case 'finish':
        return {};
    }
  };

  const finish = async (input: any): Promise<Outcome | string> => {
    screen = await seeSettled();
    if (findEvidence(input.evidence, screen).missing.length) { await sleep(settle.quietMs); screen = await seeSettled(); }
    const { found, missing } = findEvidence(input.evidence, screen);
    const picture = isPrivate(screen.window, o.privateApps) ? undefined : await driver.picture().catch(() => undefined);
    if (!input.success) return end('failed', input.summary, { evidence: found, picture });
    if (found.length && !missing.length) return end('confirmed', input.summary, { evidence: found, picture });
    if (++badFinishes >= 3) return end('unconfirmed', input.summary, { evidence: found, picture });
    return `Not accepted: ${missing.length ? `not on the screen now: ${missing.map((m) => `"${m}"`).join(', ')}` : 'no evidence was given'}. Bring the proof into view, or quote text that is visible. If the task did not work, say so with success false.\n${renderFull(screen)}`;
  };

  /** True when nothing this step does could open a window or change what the next one means, so one quick read is enough. */
  const isQuick = (name: ToolName, input: any, e?: ScreenElement): boolean => {
    switch (name) {
      case 'type': return !input.enter && !/[\r\n]/.test(input.text);
      case 'press': return MOVING.test(normalizeKeys(input.keys));
      case 'click': return !input.right && (/^(edit|checkbox|radiobutton|slider)$/.test(e?.role ?? '') || (!input.id && (!e?.name || /^(document|image|text)$/.test(e.role))));
      default: return name === 'drag' || name === 'move_mouse' || name === 'scroll';
    }
  };
  /** The page or document under the mouse became another one, so points chosen earlier no longer fit. */
  const movedOn = (before: Screen, next?: ToolCall) => {
    const i = next?.input as { x?: unknown; points?: unknown } | undefined;
    return (i?.x !== undefined || !!i?.points) && plainTitle(before) !== plainTitle(screen);
  };
  /** Keyboard steps may follow the opening of a window that was asked for. Anything else needs a look first. */
  const mayFollow = (name: ToolName, opened: string | undefined, next?: ToolCall) =>
    (name === 'switch_window' || (name === 'open_app' && !!opened?.startsWith('Opened'))) && !!next && ['type', 'press', 'wait'].includes(next.name) && !(next.input as any)?.id;

  const runCall = async (call: ToolCall, next?: ToolCall): Promise<{ item: UserItem; done?: Outcome; stopBatch?: boolean; visual?: boolean }> => {
    const reply = (text: string, more: { picture?: Picture; isError?: boolean } = {}): UserItem => ({ type: 'tool_result', id: call.id, text, ...more });
    const schema = INPUTS[call.name as ToolName];
    if (!schema) return { item: reply(`There is no tool ${call.name}.`, { isError: true }) };
    const parsed = schema.safeParse(call.input);
    if (!parsed.success) return { item: reply(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, { isError: true }) };
    const name = call.name as ToolName;
    const input = parsed.data as any;

    try { await orStop(steer.gate()); } catch (err) {
      if (!(err instanceof Interrupted)) throw err;
      return { item: reply('Not done: the user said something first.', { isError: true }), stopBatch: true };
    }
    const n = ++steps;
    const text = describe(name, input);
    ui.event({ type: 'step', n, text, state: 'running' });
    const mark = (state: 'ok' | 'same' | 'failed' | 'declined' | 'interrupted') => ui.event({ type: 'step', n, text, state });
    try {
      if (name === 'finish') {
        const r = await finish(input);
        await orStop(steer.gate());
        mark(typeof r === 'string' ? 'failed' : r.status === 'confirmed' ? 'ok' : 'failed');
        return typeof r === 'string' ? { item: reply(r, { isError: true }), stopBatch: true } : { item: reply('Done.'), done: r };
      }
      const before = screen;
      const target = screen.elements.find((e) => e.id === input.id);
      const result = await act(name, input);
      if (name === 'look' || name === 'read') { mark('ok'); return { item: reply(result.text!, { picture: result.picture }) }; }
      if (next && isQuick(name, input, input.id ? target : result.hit ?? undefined)) {
        await sleep(settle.everyMs / 2);
        if (glance) {
          const now = await glance();
          if (now.window === screen.window?.id && now.title === print?.title) {
            print = now;
            unsure = true;
            repeats = 0;
            lastCall = '';
            mark('ok');
            return { item: reply('Done.'), visual: visual(name, input) };
          }
          screen = await seeSettled(before);
        } else screen = await see();
        unsure = name !== 'type' && !input.hold_ms;
      } else screen = await seeSettled(before);
      const change = renderChange(before, screen);
      const seen = visual(name, input);
      const passive = seen || name === 'wait' || name === 'ask_user' || name === 'move_mouse';
      mark(change.changed || passive ? 'ok' : 'same');
      const key = `${name}:${JSON.stringify(input)}`;
      repeats = !change.changed && !passive && key === lastCall ? repeats + 1 : 0;
      lastCall = key;
      if (repeats >= 3) {
        const summary = `I got stuck: "${text}" had no effect after several tries.`;
        return { item: reply('Stuck.'), done: end('failed', summary) };
      }
      return {
        item: reply([result.text, seen && !change.changed ? 'Done. No listed control changed.' : change.text].filter(Boolean).join('\n')),
        stopBatch: movedOn(before, next) || before.window?.id !== screen.window?.id && !mayFollow(name, result.text, next), visual: seen,
      };
    } catch (err) {
      if (err instanceof Stopped || signal.aborted) throw new Stopped();
      mark(err instanceof Declined ? 'declined' : err instanceof Interrupted ? 'interrupted' : 'failed');
      const before = screen;
      screen = await see();
      const change = renderChange(before, screen);
      return { item: reply(`${(err as Error).message}${change.changed ? `\n${change.text}` : ''}`, { isError: true }), stopBatch: true };
    }
  };

  /** What the user said meanwhile, with what is on the screen by now. */
  const corrections = async (): Promise<UserItem[]> => {
    const said = steer.take();
    if (!said.length) return [];
    for (const text of said) ui.event({ type: 'said', text });
    const before = screen;
    screen = await seeSettled();
    const change = renderChange(before, screen);
    return [{ type: 'text', text: `The user just said, while you were working (if spoken, a word may be misheard): ${said.join(' / ')}\nFollow this now. Where it differs from the task, it wins.${change.changed ? `\n${change.text}` : ''}` }];
  };

  try {
    if (glance) print = await glance();
    screen = await see();
    let items: UserItem[] = [{ type: 'text', text: `Task from the user${o.spoken ? ' (spoken aloud, so a word may be misheard; ask if a name, amount or date seems off)' : ''}: ${o.task}\n\n${renderFull(screen)}` }];
    let silent = 0;
    while (true) {
      check();
      if (!budget.canAfford()) return end('over_budget', `Stopped at your spending cap of $${budget.cap.toFixed(2)}.`);
      if (steps >= maxSteps) return end('failed', `Stopped after ${maxSteps} steps without finishing.`);
      ui.event({ type: 'thinking' });
      const cut = new AbortController();
      const onStop = () => cut.abort();
      signal.addEventListener('abort', onStop, { once: true });
      steer.onSay = onStop;
      let turn;
      try {
        if (steer.pending) cut.abort(); else turn = await orStop(o.model.send(items, cut.signal));
      } catch (err) {
        if (signal.aborted || !steer.pending) throw err;
        budget.addAgain();
      } finally { steer.onSay = null; signal.removeEventListener('abort', onStop); }
      if (!turn) { items = [...items, ...await corrections()]; continue; }
      budget.add(turn.costUsd);
      ui.event({ type: 'cost', spent: budget.spent });
      if (!turn.calls.length) {
        if (steer.pending) { items = await corrections(); continue; }
        if (++silent > 1) return end('unconfirmed', turn.text || 'The model ended without a result.');
        items = [{ type: 'text', text: 'Use finish to end the task, or ask_user to ask a question.' }];
        continue;
      }
      silent = 0;
      items = [];
      let skip = false;
      let pointed = false;
      for (const [k, call] of turn.calls.entries()) {
        if (skip) { items.push({ type: 'tool_result', id: call.id, text: 'Skipped: an earlier step failed or changed the window. Decide again from the screen above.', isError: true }); continue; }
        const r = await runCall(call, turn.calls[k + 1]);
        if (r.done) return { ...r.done, costUsd: budget.spent, steps };
        items.push(r.item);
        pointed ||= !!r.visual;
        skip = !!r.stopBatch;
      }
      // Saves asking for a picture after every move in a game or a drawing.
      const last = items.at(-1);
      if (pointed && last?.type === 'tool_result' && !last.picture && !isPrivate(screen.window, o.privateApps)) {
        const picture = await driver.picture().catch(() => undefined);
        if (picture) { last.picture = picture; last.text += '\nThe picture shows the window now. x and y refer to it from here on.'; }
      }
      items.push(...await corrections());
    }
  } catch (err) {
    if (err instanceof Stopped || signal.aborted) return end('stopped', 'Stopped.');
    return end('failed', (err as Error).message || 'Something went wrong.');
  }
}
