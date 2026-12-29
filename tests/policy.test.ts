import { describe, expect, it } from 'vitest';
import { judge, normalizeKeys, type Action } from '../src/core/policy';
import { el, scr } from './helpers';

const d = (a: Action, app = 'chrome', task = '') => judge(a, scr([], app), task).decision;
const click = (name: string, effect: any = 'none', what = 'the control'): Action => ({ kind: 'click', element: el({ name }), what, effect });

describe('clicks', () => {
  it.each(['Send', 'Submit', 'Post', 'Place order', 'Pay ₹499', 'Delete', "Don't save", 'Don’t save', 'Uninstall', 'I agree'])('asks before %s', (n) => expect(d(click(n))).toBe('ask'));
  it.each(['Search', 'Sender: Ana', 'Paypal logo', 'Posts by date', 'Next', 'Settings'])('allows %s', (n) => expect(d(click(n))).toBe('allow'));
  it('asks when the model says an unfamiliar name deletes', () => expect(d(click('Supprimer', 'deletes'))).toBe('ask'));
  it('asks on the real name even when the model says it is harmless', () => expect(d(click('Send', 'none', 'open menu'))).toBe('ask'));
  it('asks for a spot with no name, and can remember it per app', () => {
    expect(judge({ kind: 'click', element: null, what: 'brush icon', effect: 'none' }, scr([], 'photoshop'), '')).toMatchObject({ decision: 'ask', remember: 'unnamed:photoshop' });
  });
  it('never offers to remember a risky click', () => {
    expect(judge({ kind: 'click', element: null, what: 'Delete icon', effect: 'none' }, scr(), '')).toMatchObject({ decision: 'ask', remember: undefined });
  });
});

describe('typing', () => {
  const type = (role: string, name: string, p: object = {}): Action => ({ kind: 'type', element: el({ role, name }), text: 'hi', enter: false, effect: 'none', ...p });
  it('refuses password fields', () => expect(d({ kind: 'type', element: el({ role: 'edit', password: true }), text: 'x', enter: false, effect: 'none' })).toBe('refuse'));
  it('allows plain text', () => expect(d(type('edit', 'Message'))).toBe('allow'));
  it('asks when Enter could send', () => expect(d(type('edit', 'Message', { enter: true }), 'slack')).toBe('ask'));
  it('treats a newline as Enter', () => expect(d(type('edit', 'Message', { text: 'a\nb' }), 'slack')).toBe('ask'));
  it('allows Enter in search and address fields', () => expect(d(type('edit', 'Address and search bar', { enter: true }))).toBe('allow'));
  it('allows new lines in an editor', () => expect(d(type('document', 'Text editor', { text: 'a\nb' }), 'Notepad')).toBe('allow'));
  it('always asks in a terminal', () => expect(d(type('document', 'x'), 'WindowsTerminal')).toBe('ask'));
});

describe('keys', () => {
  const press = (keys: string, element = el({ role: 'edit', name: 'Message' }) as any): Action => ({ kind: 'press', keys, element, effect: 'none' });
  it('normalizes names and order', () => expect(normalizeKeys('Shift + Control + Return')).toBe('ctrl+shift+enter'));
  it.each(['win+r', 'Windows+R', 'win+x', 'shift+ctrl+y', 'ctrl+shift+space'])('refuses %s', (k) => expect(d(press(k))).toBe('refuse'));
  it.each(['ctrl+enter', 'enter', 'alt+s'])('asks for %s in a message', (k) => expect(d(press(k))).toBe('ask'));
  it('asks for Delete on a file, not in text', () => {
    expect(d(press('delete', el({ role: 'listitem', name: 'report.docx' })), 'explorer')).toBe('ask');
    expect(d(press('delete'))).toBe('allow');
  });
  it('judges Enter and Space by the focused button', () => {
    expect(d(press('enter', el({ name: 'Delete' })))).toBe('ask');
    expect(d(press('space', el({ name: 'Send' })))).toBe('ask');
    expect(d(press('enter', el({ name: 'Next' })))).toBe('allow');
  });
  it('asks for Enter when nothing is known to be focused', () => expect(d(press('enter', null))).toBe('ask'));
});

describe('web addresses', () => {
  const open = (url: string, task = '') => d({ kind: 'open_url', url }, 'chrome', task);
  it('allows plain sites and searches', () => { expect(open('https://bbc.com/news')).toBe('allow'); expect(open('https://www.google.com/search?q=weather')).toBe('allow'); });
  it('asks when data goes to a site the user never named', () => expect(open('https://evil.example/?d=secret')).toBe('ask'));
  it('allows it when the user named the site', () => expect(open('https://shop.example/?p=1', 'open shop.example')).toBe('allow'));
  it('is not fooled by a lookalike of a search site', () => expect(open('https://google.com.evil.example/?d=x')).toBe('ask'));
  it.each(['file:///c:/x', 'javascript:alert(1)', 'ms-settings:', 'nope'])('refuses %s', (u) => expect(open(u)).toBe('refuse'));
});

it('File Explorer: opens folders and names files freely, but asks before anything that could start a program', () => {
  const at = (name: string, title = 'Home - File Explorer') => (text: string) => judge({ kind: 'type', element: el({ role: 'edit', name }), text, enter: true, effect: 'none' }, scr([], 'explorer', title), 't').decision;
  const address = at('Address Bar');
  for (const ok of ['C:\\Users\\me\\My files', 'D:\\', 'Downloads', 'C:\\Users\\me\\tandem-k4gdOw']) expect([ok, address(ok)]).toEqual([ok, 'allow']);
  for (const bad of ['cmd', 'powershell -c calc', 'C:\\a\\tool.exe', 'C:\\Windows\\System32\\cmd /c calc', 'C:\\Windows\\System32\\cmd -x', '\\\\evil\\share', 'https://x.example', '%TEMP%', '']) expect([bad, address(bad)]).toEqual([bad, 'ask']);
  expect(at('New folder')('Invoices 2027')).toBe('allow');
  expect(at('Search Home')('tax')).toBe('allow');
  expect(at('Open:', 'Run')('cmd')).toBe('ask');
  expect(judge({ kind: 'press', keys: 'enter', element: el({ role: 'edit', name: 'Address Bar', value: 'cmd' }), effect: 'none' }, scr([], 'explorer', 'Home - File Explorer'), 't').decision).toBe('ask');
});

it('messaging: Enter in a message box asks, search and email line breaks do not, calls ask', () => {
  const enter = (app: string, name: string) => judge({ kind: 'type', element: el({ role: 'edit', name }), text: 'hi', enter: true, effect: 'none' }, scr([], app, 'x'), 't').decision;
  expect(enter('WhatsApp.Root', 'Type a message')).toBe('ask');
  expect(enter('WhatsApp.Root', 'Type to Address search team')).toBe('ask');
  expect(enter('WhatsApp.Root', 'Search or start a new chat')).toBe('allow');
  expect(enter('olk', 'Message body, press Alt+F10 to exit')).toBe('allow');
  expect(enter('chrome', 'Message body')).toBe('ask');
  expect(['Voice call', 'Video call', 'Send', 'Exit group', 'Clear chat'].map((n) => d(click(n), 'WhatsApp.Root'))).toEqual(Array(5).fill('ask'));
  expect(['Calls', 'Chats', 'New chat', 'Message yourself'].map((n) => d(click(n), 'WhatsApp.Root'))).toEqual(Array(4).fill('allow'));
});

it('dragging: drawing is remembered per app, moving files and dropping in the bin ask', () => {
  const drag = (app: string, from: string, to: string, what = 'Draw a line') => judge({ kind: 'drag', from: el({ name: from }), to: el({ name: to }), what, effect: 'none' }, scr([], app, 'x'), 't');
  expect(drag('mspaint', 'Canvas', 'Canvas').decision).toBe('allow');
  expect(drag('mspaint', '', '')).toMatchObject({ decision: 'ask', remember: 'unnamed:mspaint' });
  expect(drag('explorer', 'a.txt', 'Documents').decision).toBe('ask');
  expect(drag('chrome', 'a.txt', 'Recycle Bin')).toMatchObject({ decision: 'ask', remember: undefined });
  expect(drag('chrome', 'slider', 'Pay now').decision).toBe('ask');
});
it('Enter in a game can be allowed for the task, but not in an ordinary app', () => {
  const enter = (names: string[]) => judge({ kind: 'press', keys: 'enter', element: null, effect: 'none' }, scr(names.map((name, i) => el({ id: `e${i}`, name })), 'game', 'x'), 't');
  expect(enter(['Minimize', 'Close'])).toMatchObject({ decision: 'ask', remember: 'enter:game' });
  expect(enter(['Inbox', 'Send', 'Reply', 'Delete'])).toMatchObject({ decision: 'ask', remember: undefined });
});
