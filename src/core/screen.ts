import type { Screen, ScreenElement, WindowInfo } from './types';

/** Apps the assistant never reads or touches. Matched on the program name. */
export const PRIVATE_APPS = ['1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'protonpass', 'enpass', 'credentialuibroker', 'consent', 'logonui'];

export function isPrivate(w: WindowInfo | null, extra: string[] = []): boolean {
  if (!w) return false;
  const app = w.app.toLowerCase();
  return [...PRIVATE_APPS, ...extra.map((a) => a.toLowerCase().replace(/\.exe$/, '').trim())].some((p) => p && app === p);
}

/** Drops private windows and password values before anything else can see them. */
export function sanitize(screen: Screen, extra: string[] = []): Screen {
  const hidden = isPrivate(screen.window, extra);
  return {
    ...screen,
    window: screen.window && hidden ? { ...screen.window, title: 'Private app (hidden)' } : screen.window,
    windows: screen.windows.filter((w) => !isPrivate(w, extra)),
    elements: hidden ? [] : screen.elements.map((e) => (e.password ? { ...e, value: undefined } : e)),
  };
}

/** Keeps on-screen text on one line and unable to close the <screen> block it is shown in. */
const clean = (s: string, max = 200) => {
  const t = s.replace(/\s+/g, ' ').replace(/</g, '‹').replace(/>/g, '›').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** Long text with its line breaks, still unable to close the <screen> block. */
export const cleanText = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›').trim();

export function line(e: ScreenElement): string {
  const bits = [`[${e.id}] ${e.role} "${clean(e.name)}"`];
  if (e.value) bits.push(`value="${clean(e.value, 400)}"`);
  if (e.password) bits.push('(password, off limits)');
  if (e.state) bits.push(`(${e.state})`);
  if (e.focused) bits.push('(focused)');
  if (!e.enabled) bits.push('(disabled)');
  return bits.join(' ');
}

const header = (s: Screen) => {
  const others = s.windows.filter((w) => w.id !== s.window?.id).map((w) => `[${w.id}] ${clean(w.title, 80)} (${w.app})`);
  return [
    `Window: ${s.window ? `${clean(s.window.title, 120)} (${s.window.app})` : 'none'}`,
    others.length ? `Other windows: ${others.join('; ')}` : '',
  ].filter(Boolean).join('\n');
};

export const wrap = (body: string) => `<screen>\n${body}\n</screen>`;

export function renderFull(s: Screen): string {
  const body = s.elements.map(line).join('\n') || '(no readable controls; use look to see a picture)';
  return wrap(`${header(s)}\n${body}${s.truncated ? '\n(more controls exist; scroll to reach them)' : ''}`);
}

/** What changed, or everything when the window changed or most of it is new. */
export function renderChange(before: Screen, after: Screen): { text: string; changed: boolean } {
  const old = new Map(before.elements.map((e) => [e.id, line(e)]));
  const now = new Map(after.elements.map((e) => [e.id, line(e)]));
  const added = [...now].filter(([id]) => !old.has(id)).map(([, l]) => `+ ${l}`);
  const updated = [...now].filter(([id, l]) => old.has(id) && old.get(id) !== l).map(([, l]) => `~ ${l}`);
  const gone = [...old.keys()].filter((id) => !now.has(id));
  const sameWindow = before.window?.id === after.window?.id;
  const headerChanged = header(before) !== header(after);
  const changed = headerChanged || added.length + updated.length + gone.length > 0;
  if (!changed) return { text: 'Nothing on screen changed.', changed };
  if (!sameWindow || added.length > now.size / 2) return { text: `The screen is now:\n${renderFull(after)}`, changed };
  const parts = [header(after), ...added, ...updated, gone.length ? `- gone: ${gone.join(' ')}` : ''].filter(Boolean);
  return { text: `What changed (+ new, ~ updated):\n${wrap(parts.join('\n'))}`, changed };
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[‹]/g, '<').replace(/[›]/g, '>').replace(/\s+/g, ' ').trim();

/** Which quoted phrases are really on the screen right now. */
export function findEvidence(quotes: string[], s: Screen): { found: string[]; missing: string[] } {
  const hay = [s.window?.title ?? '', ...s.elements.flatMap((e) => [e.name, e.value ?? ''])].map(fold);
  const found: string[] = [];
  const missing: string[] = [];
  for (const q of quotes) {
    const needle = fold(q);
    (needle.length >= 2 && hay.some((h) => h.includes(needle)) ? found : missing).push(q);
  }
  return { found, missing };
}
