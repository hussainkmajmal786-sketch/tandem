// Proves on a real Windows desktop that reading, typing and clicking work. No AI key, no cost.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { WindowsDriver } from '../src/drivers/windows';
import type { Screen } from '../src/core/types';

if (process.platform !== 'win32') { console.error('The self-test needs Windows.'); process.exit(1); }
const exe = join('native', 'bin', 'TandemHost.exe');
const target = spawn(exe, ['--testwindow'], { stdio: 'ignore' });
const d = new WindowsDriver(exe);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (what: string, ok: boolean, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  ${more}`}`); if (!ok) failed++; };
const find = (s: Screen, name: string) => { const e = s.elements.find((x) => x.name === name); if (!e) throw new Error(`"${name}" not found in ${JSON.stringify(s.window)}: ${s.elements.map((x) => x.name).join(' | ')}`); return e; };

try {
  let s = await d.observe();
  for (let i = 0; i < 40 && !s.windows.some((w) => w.title === 'Tandem self-test'); i++) { await sleep(250); s = await d.observe(); }
  await d.focusWindow(s.windows.find((w) => w.title === 'Tandem self-test')!.id);
  s = await d.observe();
  check('sees the front window', s.window?.title === 'Tandem self-test', JSON.stringify(s.window));
  const name = find(s, 'Your name'), greet = find(s, 'Greet');
  const secret = find(s, 'Secret');
  check('marks the password field and hides its value', secret.password === true && !JSON.stringify(s).includes('hunter2'));
  await d.focus(name.id); await d.type('José 👋');
  s = await d.observe();
  check('types, accents and emoji included', find(s, 'Your name').value === 'José 👋', JSON.stringify(find(s, 'Your name')));
  check('keeps ids stable', find(s, 'Your name').id === name.id);
  await d.click({ id: greet.id }, {}); await sleep(200);
  s = await d.observe();
  check('clicks a button by name', s.elements.some((e) => e.name === 'Hello José 👋'), s.elements.map((e) => e.name).join(' | '));
  await d.focus(name.id); await d.clear(); await sleep(100);
  s = await d.observe();
  check('clears a field', !find(s, 'Your name').value, JSON.stringify(find(s, 'Your name')));
  await d.type('Ana'); await d.press('tab'); await sleep(100);
  s = await d.observe();
  check('types into the cleared field', find(s, 'Your name').value === 'Ana', JSON.stringify(find(s, 'Your name')));
  check('presses keys', !!find(s, 'Secret').focused, JSON.stringify(s.elements));
  const pic = await d.picture();
  check('takes a picture', pic.base64.length > 1000 && pic.width > 100);
  // The picture starts at the window's corner, so any control's place in it follows from the window size.
  let hit = null;
  for (let y = 5; y < pic.height && hit?.name !== 'Greet'; y += 10) for (let x = 5; x < pic.width && hit?.name !== 'Greet'; x += 20) hit = await d.elementAt(x, y);
  check('names what is under a point in the picture', hit?.name === 'Greet');
} catch (e) { check('ran to the end', false, (e as Error).message); }
d.close(); target.kill();
console.log(failed ? `\n${failed} failed` : '\nAll good: Tandem can read and operate this computer.');
process.exit(failed ? 1 : 0);
