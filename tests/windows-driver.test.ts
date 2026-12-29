import { afterEach, expect, it } from 'vitest';
import { WindowsDriver } from '../src/drivers/windows';

/** A stand-in helper: answers out of order, prints noise, and can die. */
const helper = `
const rl = require('readline').createInterface({ input: process.stdin });
const say = (o) => console.log(JSON.stringify(o));
rl.on('line', (l) => { const m = JSON.parse(l);
  if (m.cmd === 'openApp') { console.log('noise'); setTimeout(() => say({ id: m.id, result: 'late ' + m.args.name }), 60); }
  else if (m.cmd === 'focus') say({ id: m.id, error: 'That control is gone.' });
  else if (m.cmd === 'clear') process.exit(1);
  else say({ id: m.id, result: m.args }); });`;
let d: WindowsDriver;
afterEach(() => d?.close());
const make = () => (d = new WindowsDriver(process.execPath, ['-e', helper]));

it('matches answers to questions and ignores noise', async () => {
  make();
  const [a, b] = await Promise.all([d.openApp('é"x'), d.elementAt(1, 2)]);
  expect(a).toBe('late é"x');
  expect(b).toEqual({ x: 1, y: 2 });
});
it('passes on helper errors', async () => { await expect(make().focus('e1')).rejects.toThrow('That control is gone.'); });
it('fails everything waiting when the helper dies, and later calls too', async () => {
  make();
  const slow = d.openApp('x');
  const dies = d.clear();
  await expect(slow).rejects.toThrow('stopped');
  await expect(dies).rejects.toThrow('stopped');
  await expect(d.observe()).rejects.toThrow('stopped');
});
it('reports a missing helper', async () => { d = new WindowsDriver('/nope/missing.exe'); await expect(d.observe()).rejects.toThrow('could not start'); });
