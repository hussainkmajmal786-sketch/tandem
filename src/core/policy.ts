import type { Effect, Screen, ScreenElement } from './types';

export type Action =
  | { kind: 'click'; element: ScreenElement | null; what: string; effect: Effect }
  | { kind: 'type'; element: ScreenElement | null; text: string; enter: boolean; effect: Effect }
  | { kind: 'drag'; from: ScreenElement | null; to: ScreenElement | null; what: string; effect: Effect }
  | { kind: 'press'; keys: string; element: ScreenElement | null; effect: Effect }
  | { kind: 'open_url'; url: string };

export type Verdict =
  | { decision: 'allow' }
  | { decision: 'ask'; reason: string; /** Offer "allow for this task" under this key. */ remember?: string }
  | { decision: 'refuse'; reason: string };

const allow: Verdict = { decision: 'allow' };
const ask = (reason: string, remember?: string): Verdict => ({ decision: 'ask', reason, remember });
const refuse = (reason: string): Verdict => ({ decision: 'refuse', reason });

/** Checked against control names. Whole words, so "Sender" and "Paypal logo" do not match. */
const RISKY: [RegExp, string][] = [
  [/\b(send|submit|reply all|forward now)\b/i, 'This sends something.'],
  [/\b(post|publish|tweet|share|go live|make public)\b/i, 'This makes something visible to others.'],
  [/\b(pay|buy|purchase|checkout|check out|place order|order now|subscribe|donate|transfer|withdraw|book now)\b/i, 'This may spend money.'],
  [/\b(delete|remove|erase|discard|empty recycle bin|empty trash|format|reset|wipe|uninstall|don['’]t save|overwrite|replace the file)\b/i, 'This may delete something for good.'],
  [/\b((voice|video|audio|start|new|group) call|call)\b/i, 'This calls someone.'],
  [/\b(clear chat|block|leave group|exit group|report)\b/i, 'This may be hard to undo.'],
  [/\b(install|run anyway|allow access|grant|authori[sz]e|i agree|accept and|sign document|merge)\b/i, 'This gives permission or changes your system.'],
];

const EFFECT_REASON: Record<Exclude<Effect, 'none'>, string> = {
  sends: 'This sends something.',
  publishes: 'This makes something visible to others.',
  pays: 'This may spend money.',
  deletes: 'This may delete something for good.',
  installs: 'This installs software or changes your system.',
  other_irreversible: 'This may be hard to undo.',
};

/** Apps where any keystroke can run a command. */
const COMMAND_APPS = /^(cmd|powershell|pwsh|powershell_ise|windowsterminal|wt|conhost|openconsole|regedit|mintty|wsl|ubuntu|bash)$/i;
/** The last two are the assistant's own shortcuts: it must not approve its own requests. */
const BLOCKED_KEYS = new Set(['win+r', 'win+x', 'win+l', 'ctrl+alt+delete', 'ctrl+shift+y', 'ctrl+shift+space']);
const EDITABLE = /^(edit|document|combobox)$/i;
/** Boxes for writing to someone. Checked first: "Type to Address team" is not an address bar. */
const MESSAGE = /\b(message|reply|comment|type to|chat)\b/i;
/** Fields where Enter looks something up. */
const LOOKUP = /\b(search|find|address|url|location|filter|file name|look up|go to)\b/i;
/** A folder on this computer: no file ending, no command options, no network share. */
const PLAIN_FOLDER = /^([a-z]:(\\(?! )(?:(?! [\/-])[^\\/:*?"<>|.%])*)*|desktop|documents|downloads|pictures|music|videos)$/i;
const TEXT_EDITORS = /^(notepad|winword|wordpad|excel|powerpnt|onenote|code|notepad\+\+|obsidian)$/i;
const SEARCH_HOSTS = /^([a-z0-9-]+\.)*(google|bing|duckduckgo|youtube|wikipedia)\.(com|org|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/i;

export function normalizeKeys(keys: string): string {
  const alias: Record<string, string> = { control: 'ctrl', return: 'enter', esc: 'escape', del: 'delete', windows: 'win', meta: 'win', super: 'win' };
  const order = ['ctrl', 'alt', 'shift', 'win'];
  const parts = keys.toLowerCase().split('+').map((k) => alias[k.trim()] ?? k.trim()).filter(Boolean);
  const mods = order.filter((m) => parts.includes(m));
  return [...mods, ...parts.filter((p) => !order.includes(p))].join('+');
}

function byName(name: string): Verdict | null {
  for (const [pattern, reason] of RISKY) if (pattern.test(name)) return ask(reason);
  return null;
}

function byEffect(effect: Effect): Verdict | null {
  return effect === 'none' ? null : ask(EFFECT_REASON[effect]);
}

/** A game or a similar app that draws everything itself, so asking about every key would be endless. */
const isBare = (s: Screen) => !s.truncated && s.elements.filter((e) => e.name && !/^(minimi[sz]e|maximi[sz]e|restore|close|system)$/i.test(e.name)).length <= 3;

/** Enter confirms, sends or adds a line, depending on where the cursor is. */
function enterVerdict(screen: Screen, focused: ScreenElement | null, typed?: string): Verdict {
  const app = screen.window?.app ?? '';
  if (!focused) return ask('Pressing Enter here could send or confirm something.', isBare(screen) ? `enter:${app}` : undefined);
  if (/^explorer$/i.test(app) && EDITABLE.test(focused.role)) {
    // Its address bar and the Run box start programs as well as opening folders.
    if (/\b(search|filter)\b/i.test(focused.name)) return allow;
    if (/address|open/i.test(focused.name)) return PLAIN_FOLDER.test((typed ?? focused.value ?? '').trim()) ? allow : ask('This can start a program, not just open a folder.');
    if (/ - File Explorer$/.test(screen.window!.title)) return allow; // Naming a file or folder.
    return ask('Pressing Enter in this field could start something.');
  }
  if (/button|menuitem|link/i.test(focused.role)) return byName(focused.name) ?? allow;
  if (!EDITABLE.test(focused.role)) return allow;
  if (/^(olk|outlook)$/i.test(app) && /message body|^page \d+ content/i.test(focused.name)) return allow; // Starts a new line.
  if (LOOKUP.test(focused.name) && (!MESSAGE.test(focused.name) || /^search\b/i.test(focused.name))) return allow;
  if (TEXT_EDITORS.test(app)) return allow;
  return ask('Pressing Enter in this field could send or submit it.');
}

/**
 * Decides in code whether an action may run. The model's own "effect" can only add
 * a question; it can never remove one.
 */
export function judge(action: Action, screen: Screen, task: string): Verdict {
  const app = screen.window?.app ?? '';

  if (action.kind === 'open_url') {
    let url: URL;
    try { url = new URL(action.url); } catch { return refuse('That is not a valid web address.'); }
    if (!/^https?:$/.test(url.protocol)) return refuse('Only http and https addresses can be opened.');
    const host = url.hostname.replace(/^www\./, '');
    const carriesData = url.search.length > 1 || url.hash.length > 40 || url.pathname.length > 120 || !!url.username;
    if (carriesData && !task.toLowerCase().includes(host) && !SEARCH_HOSTS.test(host)) {
      return ask(`This address passes information to ${host}, which you did not mention.`);
    }
    return allow;
  }

  if (action.kind === 'click') {
    const risky = byName(action.element?.name ?? '') ?? byName(action.what) ?? byEffect(action.effect);
    if (risky) return risky;
    if (!action.element?.name) {
      return ask('Windows gives no name for this spot, so I cannot check what it is.', `unnamed:${app}`);
    }
    return allow;
  }

  if (action.kind === 'drag') {
    const risky = byName(action.from?.name ?? '') ?? byName(action.to?.name ?? '') ?? byName(action.what) ?? byEffect(action.effect);
    if (risky) return risky;
    if (/recycle bin|trash/i.test(action.to?.name ?? '')) return ask('This may delete something for good.');
    if (/^explorer$/i.test(app)) return ask('This may move files.');
    if (!action.from?.name || !action.to?.name) return ask('Windows gives no name for this spot, so I cannot check what it is.', `unnamed:${app}`);
    return allow;
  }

  if (action.kind === 'type') {
    if (action.element?.password) return refuse('This is a password field. The user must fill it in.');
    if (COMMAND_APPS.test(app)) return ask('Text typed here can run commands on your computer.');
    const risky = byEffect(action.effect);
    if (risky) return risky;
    if (action.enter || /[\r\n]/.test(action.text)) return enterVerdict(screen, action.element, action.text);
    return allow;
  }

  const keys = normalizeKeys(action.keys);
  if (BLOCKED_KEYS.has(keys)) return refuse(`${keys} is not allowed.`);
  if (action.element?.password && !/^(shift\+)?tab$|^escape$/.test(keys)) return refuse('This is a password field. The user must fill it in.');
  if (COMMAND_APPS.test(app)) return ask('Keys pressed here can run commands on your computer.');
  const risky = byEffect(action.effect);
  if (risky) return risky;
  if (keys === 'ctrl+enter' || keys === 'alt+s') return ask('This shortcut often sends a message.');
  if (/^(shift\+)?delete$/.test(keys) || keys === 'ctrl+d') {
    if (!action.element || !EDITABLE.test(action.element.role)) return ask('This may delete the selected item.');
  }
  if (/(^|\+)enter$/.test(keys)) return enterVerdict(screen, action.element);
  if (keys === 'space' && action.element) return byName(/button/i.test(action.element.role) ? action.element.name : '') ?? allow;
  return allow;
}
