import type { AgentEvent, Approval, Outcome } from '../../core/agent';
import { PRICES } from '../../core/cost';
import type { Api, State } from '../api';
import { NVIDIA_MODELS, type Settings } from '../settings';
import { listen, type Listening } from './speech';

const api = (window as unknown as { tandem: Api }).tandem;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bar = $('bar'), ask = $<HTMLFormElement>('ask'), task = $<HTMLInputElement>('task'), run = $('run'), steps = $('steps'), panel = $('panel'), note = $('note');
let state: State;
let cap: number | null = 0;

/** Builds elements from text only, so nothing from the screen can become markup. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { for?: string } = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const { for: target, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  if (target) e.setAttribute('for', target);
  e.append(...kids);
  return e;
}
const button = (text: string, click: () => void, cls = '', key = '') => h('button', { type: 'button', className: cls, onclick: click }, text, ...(key ? [h('kbd', {}, key)] : []));
const usd = (n: number) => `$${n.toFixed(n < 0.1 && n > 0 ? 3 : 2)}`;

function open(cls: string, ...kids: Node[]) {
  closePanel();
  // Short screens: the panel scrolls, so its buttons can always be reached.
  panel.style.maxHeight = `${Math.max(160, screen.availHeight - bar.offsetHeight - 60)}px`;
  panel.className = cls; panel.replaceChildren(...kids); panel.hidden = false; panel.scrollTop = 0;
}
function closePanel() { answerBox = null; panel.hidden = true; panel.replaceChildren(); }
const spent = (n: number) => (cap === null ? (state.settings.provider === 'nvidia' ? 'NVIDIA trial' : 'on your Claude plan') : `${usd(n)} of ${usd(cap)}`);
function say(text: string | null, bad = false, ...more: Node[]) { note.replaceChildren(text ?? '', ...more); note.hidden = !text; note.classList.toggle('bad', bad); }

function idle() {
  run.hidden = true; ask.hidden = false; $('speak').hidden = !!state.demo;
  if (state.demo) { task.value = state.demo; task.readOnly = true; say('Demo: a pretend mail app. Nothing on this computer is touched.'); }
  else if (state.problem) say(`${state.problem} Open Settings.`);
  else if (state.settings.provider === 'claude-app') say('Ask here, or just ask Claude in its app.');
  else say(null);
}

const ICON = { running: '', ok: '✓', same: '–', failed: '✕', declined: '✕', interrupted: '–' };
const REMARK = { running: '', ok: '', same: 'no change', failed: 'did not work', declined: 'you said no', interrupted: 'you changed it' };
function onAgent(e: AgentEvent) {
  if (e.type === 'cost') { $('cost').textContent = spent(e.spent); return; }
  if (e.type === 'said') { steps.append(h('li', { className: 'said' }, h('span', { className: 'icon' }, '›'), h('span', {}, `You: ${e.text}`))); steps.hidden = false; steps.scrollTop = steps.scrollHeight; return; }
  if (e.type !== 'step') return;
  const row = h('li', { className: e.state }, h('span', { className: 'icon' }, ICON[e.state]), h('span', {}, e.text), h('small', {}, REMARK[e.state]));
  row.dataset.n = String(e.n);
  const old = steps.querySelector(`[data-n="${e.n}"]`);
  if (old) old.replaceWith(row); else steps.append(row);
  steps.hidden = false;
  steps.scrollTop = steps.scrollHeight;
}

let approving: Approval | null = null;
function onApproval(a: Approval) {
  approving = a;
  if (answerBox?.send) return; // Shown when the user is done with the change.
  open('approval',
    h('h2', {}, a.title), h('p', {}, a.reason), h('p', { className: 'soft detail' }, a.detail),
    h('div', { className: 'actions' },
      button('Allow', () => api.approve('allow'), 'primary', 'Ctrl+Shift+Y'),
      ...(a.canRemember ? [button('Allow for this task', () => api.approve('allow_task'))] : []),
      button('Don’t allow', () => api.approve('deny'))));
}

function onQuestion(q: string) {
  const box = h('textarea', { rows: 2 });
  box.setAttribute('aria-label', 'Your answer');
  const send = () => { if (box.value.trim()) api.answer(box.value.trim()); };
  box.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } };
  const speak = button('Speak', () => void talk());
  open('', h('h2', {}, q), box, h('div', { className: 'actions' }, button('Answer', send, 'primary'), speak));
  answerBox = { box, speak };
  box.focus();
}

/** The task is paused. What is typed or said here changes its course. */
function onChange() {
  const box = h('textarea', { rows: 2, placeholder: 'For example: use the blue one instead' });
  box.setAttribute('aria-label', 'What should change?');
  const end = async (text: string | null) => {
    if (answerBox?.box !== box) return;
    if (hearing) { cancelled = true; hearing.cancel(); }
    closePanel();
    say(null);
    if (approving) onApproval(approving);
    const remark = await api.change(text);
    if (remark) say(remark);
  };
  const send = () => { if (box.value.trim()) void end(box.value.trim()); };
  box.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void end(null); }
  };
  box.oninput = () => { if (hearing) { cancelled = true; hearing.cancel(); } };
  const speak = button('Speak', () => void talk());
  open('', h('h2', {}, 'What should change?'), h('p', { className: 'soft' }, 'The task is paused.'), box,
    h('div', { className: 'actions' }, button('Send', send, 'primary'), ...(state.voiceReady && !state.demo ? [speak] : []), button('Go on as before', () => void end(null), '', 'Esc')));
  answerBox = { box, speak, send };
  box.focus();
  if (state.voiceReady) { hearing?.cancel(); void untilQuiet().then(() => { if (answerBox?.box === box && !box.value) return talk(); }); }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Lets hands-free listening let go of the microphone first. */
async function untilQuiet() { while (hearing || busy) await pause(30); }

/** Hands-free: hears every sentence during a task. */
async function listenAlong() {
  if (following || state.settings.listen !== 'always' || !state.voiceReady || state.demo) return;
  following = true;
  api.warmVoice();
  try {
    while (!run.hidden) {
      if (answerBox || busy) { await pause(150); continue; }
      busy = true;
      let audio: Float32Array | null;
      try {
        hearing = await listen((rms) => $('change').style.setProperty('--level', String(Math.min(1, rms * 8))), { pauseMs: 700, giveUpMs: 20_000, maxMs: 20_000 });
        $('change').classList.add('live');
        audio = await hearing.audio;
      } finally { hearing = null; busy = false; $('change').classList.remove('live'); }
      if (!audio || run.hidden || answerBox) continue;
      // Written down while the next sentence is already being heard.
      void api.transcribe(audio).then(async (r) => { if (r.text && !run.hidden && !answerBox) { const remark = await api.change(r.text, true); if (remark) say(remark); } });
    }
  } catch (e) { say(`Hands-free listening stopped: ${(e as Error).message}`, true); }
  following = false;
}

const HEAD: Record<Outcome['status'], [string, string]> = {
  confirmed: ['Done', 'good'], unconfirmed: ['Finished, but not confirmed', 'bad'], failed: ['Not done', 'bad'], stopped: ['Stopped', ''], over_budget: ['Spending cap reached', 'bad'],
};
function onOutcome(o: Outcome) {
  idle();
  say(null);
  const [title, cls] = HEAD[o.status];
  const proof: Node[] = [];
  if (o.picture && o.picture.width > 1) proof.push(h('img', { src: `data:${o.picture.mediaType};base64,${o.picture.base64}`, alt: 'The screen when the task ended' }));
  if (o.evidence.length) proof.push(h('div', {}, h('p', { className: 'soft' }, 'Found on screen'), h('ul', {}, ...o.evidence.map((t) => h('li', {}, t)))));
  open('', h('h2', { className: cls }, title), h('p', {}, o.summary),
    ...(o.status === 'unconfirmed' ? [h('p', { className: 'soft' }, 'I could not find proof on the screen. Please check it yourself.')] : []),
    ...(proof.length ? [h('div', { className: 'proof' }, ...proof)] : []),
    h('p', { className: 'soft' }, `${o.steps} ${o.steps === 1 ? 'step' : 'steps'}, ${cap === null ? spent(0) : usd(o.costUsd)}`),
    h('div', { className: 'actions' }, button('Close', () => { closePanel(); steps.hidden = true; idle(); task.focus(); })));
  if (!state.demo) task.value = '';
}

const LANGUAGES = [['en', 'English (most accurate)'], ['', 'Detect automatically'], ['ar', 'Arabic'], ['zh', 'Chinese'], ['fr', 'French'], ['de', 'German'], ['hi', 'Hindi'], ['ja', 'Japanese'], ['ml', 'Malayalam'], ['pt', 'Portuguese'], ['ru', 'Russian'], ['es', 'Spanish'], ['ta', 'Tamil'], ['ur', 'Urdu']] as const;

function openSettings() {
  hold();
  if (!run.hidden) return;
  const s = state.settings;
  const provider = h('select', { id: 's-provider' }, h('option', { value: 'claude-app' }, 'Claude desktop app (your Claude plan, no key)'), h('option', { value: 'anthropic' }, 'Anthropic API (key)'), h('option', { value: 'nvidia' }, 'NVIDIA (key, free trial service)'), h('option', { value: 'openai' }, 'Other API (OpenRouter, OpenAI, Ollama)'));
  provider.value = s.provider;
  const claude = h('select', { id: 's-claude' }, ...Object.keys(PRICES).map((m) => h('option', { value: m }, `${m.replace(':fast', ' fast mode')} (${usd(PRICES[m]!.input)} in, ${usd(PRICES[m]!.output)} out)`)));
  if (s.model in PRICES) claude.value = s.model;
  const model = h('input', { id: 's-model', value: s.provider === 'openai' ? s.model : '', placeholder: 'Model name; it must understand pictures' });
  const row = (label: string, id: string, ...field: Node[]) => [h('label', { for: id }, label), field.length > 1 ? h('div', { className: 'two' }, ...field) : field[0]!];
  const nvidia = h('input', { id: 's-nvidia', value: s.provider === 'nvidia' ? s.model : NVIDIA_MODELS[0]!, autocomplete: 'off' });
  nvidia.setAttribute('list', 's-nvidia-list');
  const onlyNvidia = [...row('Model', 's-nvidia', nvidia), h('datalist', { id: 's-nvidia-list' }, ...NVIDIA_MODELS.map((m) => h('option', { value: m }))),
    h('p', { className: 'wide soft' }, 'Make a key at build.nvidia.com. NVIDIA offers this service for testing, limits requests per minute, and can be busy. What Tandem reads on your screen goes to NVIDIA, so avoid private content.')];
  const url = h('input', { id: 's-url', value: s.baseURL });
  const num = (id: string, v: number | null, placeholder: string) => { const i = h('input', { id, type: 'number', min: '0', step: 'any', value: v === null ? '' : String(v), placeholder }); i.setAttribute('aria-label', placeholder); return i; };
  const pin = num('s-in', s.priceIn, 'Input'), pout = num('s-out', s.priceOut, 'Output'), limit = num('s-cap', s.cap, 'Dollars');
  const key = h('input', { id: 's-key', type: 'password', autocomplete: 'off', placeholder: state.hasKey ? 'Saved. Type to replace it' : 'Paste your key' });
  const effort = h('select', { id: 's-effort' }, ...(['low', 'medium', 'high'] as const).map((v) => h('option', { value: v }, { low: 'Fast', medium: 'Balanced', high: 'Careful' }[v])));
  effort.value = s.effort;
  const apps = h('input', { id: 's-apps', value: s.privateApps.join(', '), placeholder: 'Program names, such as mybank, signal' });
  const onlyClaude = [...row('Model', 's-claude', claude), ...row('Thinking', 's-effort', effort)];
  const onlyOther = [...row('Server address', 's-url', url), ...row('Model', 's-model', model), ...row('$ per million tokens', 's-in', pin, pout)];
  const language = h('select', { id: 's-voice' }, ...LANGUAGES.map(([value, name]) => h('option', { value }, name)));
  language.value = s.voiceLanguage;
  const along = h('select', { id: 's-listen' }, h('option', { value: 'press' }, 'Listen when I press Ctrl+Shift+Space'), h('option', { value: 'always' }, 'Always listen (hands-free)'));
  along.value = s.listen;
  const onlyApp = [
    h('ol', {}, h('li', {}, 'Press the button. Claude opens and asks to install Tandem: choose Install.'), h('li', {}, 'In Claude, start with “Use Tandem to…”. Claude may ask to allow Tandem’s tools.'), h('li', {}, 'Tandem still asks you here before anything risky.')),
    h('div', { className: 'wide' }, button('Save and add to Claude', async () => { await save(); const problem = await api.connectClaude(); if (problem) say(problem, true); }, 'primary')),
  ];
  const onlyKey = [...row('Key', 's-key', key), h('p', { className: 'wide soft' }, state.canSaveKey ? 'Your key is encrypted on this computer and sent only to the service you chose.' : 'This computer cannot encrypt the key, so it is kept only until you quit.'),
  ];
  const onlyPaid = row('Cap per task ($)', 's-cap', limit);
  const form = h('form', { id: 'settings' }, h('h2', {}, 'Settings'),
    ...row('AI service', 's-provider', provider), ...onlyApp, ...onlyClaude, ...onlyNvidia, ...onlyOther, ...onlyKey, ...onlyPaid,
    ...row('You speak', 's-voice', language), ...row('During a task', 's-listen', along),
    h('p', { className: 'wide soft' }, 'Hands-free means anyone near the microphone, or a video, can redirect a task. They can never approve a step.'), ...row('Never look at', 's-apps', apps),
    h('p', { className: 'wide soft' }, 'Password managers are always off limits.'),
    h('div', { className: 'wide actions' }, h('button', { type: 'submit', className: 'primary' }, 'Save'), button('Cancel', () => { closePanel(); idle(); })));
  const sync = () => { for (const [only, on] of [[onlyApp, provider.value === 'claude-app'], [onlyClaude, provider.value === 'anthropic'], [onlyNvidia, provider.value === 'nvidia'], [onlyOther, provider.value === 'openai'], [onlyKey, provider.value !== 'claude-app'], [onlyPaid, provider.value !== 'claude-app' && provider.value !== 'nvidia']] as const) for (const e of only) (e as HTMLElement).hidden = !on; };
  provider.onchange = () => { sync(); key.placeholder = 'Paste the key for this service'; };
  sync();
  const read = (i: HTMLInputElement) => (i.value.trim() === '' ? null : Number(i.value));
  const save = async () => {
    const next: Settings = {
      provider: provider.value as Settings['provider'], model: provider.value === 'openai' ? model.value : provider.value === 'nvidia' ? nvidia.value : claude.value, baseURL: url.value, effort: effort.value as Settings['effort'],
      cap: Number(limit.value), priceIn: read(pin), priceOut: read(pout), privateApps: apps.value.split(','), voiceLanguage: language.value, listen: along.value as Settings['listen'],
    };
    // A key belongs to one service and is never sent to another.
    const moved = next.provider !== s.provider || (next.provider === 'openai' && next.baseURL.trim() !== s.baseURL);
    state = await api.save(next, key.value.trim() || (moved ? '' : null));
    closePanel(); idle(); task.focus();
  };
  form.onsubmit = (e) => { e.preventDefault(); void save(); };
  steps.hidden = true;
  open('', form);
}

async function begin() {
  hold();
  const wasSpoken = spoken;
  spoken = false;
  const r = await api.start(task.value, wasSpoken);
  if (r.problem) say(r.problem, true);
  else if (r.note) { task.value = ''; say(r.note); }
}
ask.onsubmit = (e) => { e.preventDefault(); void begin(); };

// ---- Voice ----
let answerBox: { box: HTMLTextAreaElement; speak: HTMLButtonElement; /** Sends without waiting for Enter. */ send?: () => void } | null = null;
let following = false;
let hearing: Listening | null = null;
let busy = false;
let spoken = false;
let cancelled = false;
let countdown: number | undefined;

/** Stops the countdown to an automatic start. True when there was one. */
function hold(): boolean { const was = countdown !== undefined; clearTimeout(countdown); countdown = undefined; return was; }

function startSoon() {
  say('Starting. Press Esc or edit the text to hold.');
  countdown = window.setTimeout(() => void begin(), 1500);
}

async function talk() {
  if (hearing) return hearing.finish();
  if (busy || state.demo || (!panel.hidden && !answerBox) || (ask.hidden && !answerBox)) return;
  hold();
  if (!state.voiceReady) {
    say('Voice needs one download of about 160 MB. After that it works offline.', false, button('Download', async () => {
      busy = true;
      const problem = await api.getVoice();
      busy = false;
      state = await api.state();
      say(problem ?? 'Voice is ready. Press Speak.', !!problem);
    }));
    return;
  }
  const target = answerBox;
  const field = target?.box ?? task;
  const mic = target?.speak ?? $<HTMLButtonElement>('speak');
  busy = true;
  cancelled = false;
  api.warmVoice();
  try {
    hearing = await listen((rms) => mic.style.setProperty('--level', String(Math.min(1, rms * 8))));
    mic.classList.add('live');
    mic.textContent = 'Done';
    say('Listening…');
    const audio = await hearing.audio;
    hearing = null;
    mic.classList.remove('live');
    mic.textContent = 'Speak';
    if (!audio) return say(cancelled ? null : 'I did not hear anything.');
    say('Writing down what you said…');
    const r = await api.transcribe(audio);
    if (target !== answerBox || (!target && ask.hidden)) return say(null);
    if (r.problem) return say(r.problem, true);
    if (!r.text) return say('I did not catch that. Try again.');
    field.value = r.text;
    field.focus();
    if (target?.send) return target.send();
    if (target) return say('Press Enter to answer.');
    spoken = true;
    startSoon();
  } catch (e) {
    const name = (e as Error).name;
    say(name === 'NotAllowedError' ? 'Windows is blocking the microphone. Turn it on in Settings, Privacy & security, Microphone.' : name === 'NotFoundError' ? 'No microphone was found.' : `Voice did not work: ${(e as Error).message}`, true);
  } finally {
    hearing = null;
    busy = false;
    mic.classList.remove('live');
    mic.textContent = 'Speak';
  }
}
$('speak').onclick = () => void talk();
task.oninput = () => { if (hold()) say(null); };
$('gear').onclick = openSettings;
$('stop').onclick = () => api.stop();
$('change').onclick = () => api.pause();
addEventListener('keydown', (e) => { if (e.key === 'Escape' && hearing) { cancelled = true; hearing.cancel(); } else if (e.key === 'Escape' && run.hidden) { if (hold()) say(null); else if (!panel.hidden) { closePanel(); steps.hidden = true; idle(); } else api.hide(); } });

api.on((m) => {
  switch (m.type) {
    case 'started':
      cap = m.cap; ask.hidden = true; run.hidden = false; $('running').textContent = m.task; $('cost').textContent = spent(0); approving = null;
      steps.replaceChildren(); steps.hidden = true; say(state.settings.listen === 'always' && state.voiceReady ? 'Listening. Just say what to change.' : null); closePanel(); void listenAlong(); break;
    case 'agent': onAgent(m.event); break;
    case 'approval': onApproval(m.approval); break;
    case 'question': onQuestion(m.question); break;
    case 'resume': approving = null; if (!answerBox?.send) closePanel(); break;
    case 'change': onChange(); break;
    case 'outcome': approving = null; hearing?.cancel(); onOutcome(m.outcome); break;
    case 'talk': void talk(); break;
    case 'voice-progress': say(`Downloading voice: ${Math.round(m.part * 100)}%`); break;
    case 'shown': if (run.hidden && panel.hidden) task.focus(); break;
    case 'open-settings': openSettings(); break;
  }
});
new ResizeObserver(() => api.resize(bar.offsetHeight + 26)).observe(bar);
void api.state().then((s) => { state = s; idle(); task.focus(); });
