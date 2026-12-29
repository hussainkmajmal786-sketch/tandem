import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTask, type Answer, type Outcome } from '../core/agent';
import { Budget } from '../core/cost';
import { Steer } from '../core/steer';
import { SYSTEM, TOOLS } from '../core/tools';
import type { Driver, ModelClient } from '../core/types';
import { FakeDriver } from '../drivers/fake';
import { WindowsDriver } from '../drivers/windows';
import { AnthropicModel } from '../models/anthropic';
import { OpenAICompatibleModel } from '../models/openai';
import { DEMO_TASK, demoTurns, ScriptedModel } from '../models/scripted';
import type { State, ToUi } from './api';
import { Link } from './link';
import { RemoteSession } from './remote';
import { NVIDIA_URL, cleanSettings, priceFor, problemWith, type Settings } from './settings';
import { isNoise, isStop, isYes, SAMPLE_RATE, Voice } from './voice';

const SHOW = 'Control+Shift+Space';
const APPROVE = 'Control+Shift+Y';
const demo = process.argv.includes('--demo');
const WIDTH = 640;

let win: BrowserWindow;
let tray: Tray | null = null;
let windows: WindowsDriver | null = null;
let shortcutWorks = false;
let stop: AbortController | null = null;
let approval: ((a: Answer) => void) | null = null;
let question: ((t: string) => void) | null = null;
let voice: Voice;
let steer: Steer | null = null;
/** The user is telling the running task something. */
let changing = false;
let link: Link;

// ---- Settings ----
const file = () => join(app.getPath('userData'), 'settings.json');
let settings: Settings;
let key = '';
function load() {
  let raw: any = null;
  try { raw = JSON.parse(readFileSync(file(), 'utf8')); } catch { /* first start, or damaged */ }
  settings = cleanSettings(raw);
  if (typeof raw?.key === 'string' && safeStorage.isEncryptionAvailable()) {
    try { key = safeStorage.decryptString(Buffer.from(raw.key, 'base64')); } catch { key = ''; }
  }
}
function store() {
  // Without encryption the key stays in memory and is never written to disk.
  const saved = key && safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key).toString('base64') : undefined;
  writeFileSync(file(), JSON.stringify({ ...settings, key: saved }, null, 2), { mode: 0o600 });
}
const state = (): State => ({
  settings, hasKey: !!key, canSaveKey: safeStorage.isEncryptionAvailable(),
  problem: demo ? null : problemWith(settings, !!key), demo: demo ? DEMO_TASK : null, shortcut: shortcutWorks ? 'Ctrl+Shift+Space' : null, voiceReady: voice.ready(),
});

// ---- Window ----
const tell = (m: ToUi) => { if (!win.isDestroyed()) win.webContents.send('ui', m); };
/** While working, the bar must not take the keyboard away from the app being operated. */
function canType(yes: boolean) { win.setFocusable(yes); win.setAlwaysOnTop(true, 'screen-saver'); }
function show() { canType(!stop || !!question || changing); win.show(); if (!stop || question) win.focus(); tell({ type: 'shown' }); }
/** The shortcut opens the bar, and pressed again it starts or ends listening. During a task it pauses the task to hear a change. */
function toggle() {
  if (stop && !question && !changing) void openChange();
  else if (win.isVisible() && win.isFocused()) tell({ type: 'talk' });
  else show();
}
async function openChange() {
  if (!stop || !steer || question || changing) return;
  changing = true;
  // The keyboard moves to the bar only when no typing or key press is under way.
  await steer.hold();
  if (!stop || !changing) return;
  globalShortcut.unregister('Escape');
  canType(true);
  win.show();
  win.focus();
  tell({ type: 'change' });
}
function closeChange() {
  if (!changing) return;
  changing = false;
  if (stop) { canType(false); globalShortcut.register('Escape', halt); }
  steer?.release();
}
function change(text: string | null, heard: boolean): string | null {
  const said = text?.trim();
  if (!stop || !steer || !said || (heard && isNoise(said))) { if (!heard) closeChange(); return null; }
  if (isStop(said)) { halt(); return null; }
  // Anyone nearby, or a video, could say yes. Hands-free words never touch an open approval.
  if (approval && (heard || isYes(said))) { if (!heard) closeChange(); return 'Voice cannot approve. Press Allow or Don’t allow, or press Ctrl+Shift+Space to change the task.'; }
  steer.say(said);
  approval?.('deny');
  if (!heard) closeChange();
  return null;
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: WIDTH, height: 120, x: Math.round(area.x + (area.width - WIDTH) / 2), y: area.y + 12,
    frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, show: false, hasShadow: false,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // Leaves the bar out of the pictures the agent takes.
  win.setContentProtection(!demo);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); if (!stop) win.hide(); } });
  void win.loadFile(join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', show);
}

// ---- Tasks ----
function driver(): Driver {
  if (demo) return new FakeDriver(500);
  if (process.platform !== 'win32') throw new Error('Tandem works on Windows. Use the demo to try the bar here.');
  if (!windows) {
    const packed = join(process.resourcesPath, 'TandemHost.exe');
    const exe = app.isPackaged ? packed : join(app.getAppPath(), 'native', 'bin', 'TandemHost.exe');
    if (!existsSync(exe)) throw new Error('The Windows helper is missing. Run: npm run build:host');
    windows = new WindowsDriver(exe);
    windows.aroundPress = async (keys, run) => {
      if (!keys.split('+').includes('escape')) return run();
      globalShortcut.unregister('Escape');
      try { await run(); await new Promise((r) => setTimeout(r, 60)); } finally { if (stop && !changing) globalShortcut.register('Escape', halt); }
    };
  }
  return windows;
}
function model(): ModelClient {
  if (demo) return new ScriptedModel(demoTurns, 0.004, 700);
  const common = { apiKey: key, model: settings.model, price: priceFor(settings)!, system: SYSTEM, tools: TOOLS };
  return settings.provider === 'anthropic' ? new AnthropicModel({ ...common, effort: settings.effort }) : new OpenAICompatibleModel(settings.provider === 'nvidia' ? { ...common, baseURL: NVIDIA_URL, strict: true, waitMs: 60_000 } : { ...common, baseURL: settings.baseURL });
}
function halt() { stop?.abort(); }

async function start(task: string, spoken: boolean): Promise<{ problem?: string; note?: string }> {
  if (settings.provider === 'claude-app' && !demo) {
    const text = `Use Tandem to do this on my computer: ${task}`;
    try { await shell.openExternal(`claude://claude.ai/new?q=${encodeURIComponent(text)}`); } catch { return { problem: 'The Claude desktop app did not open. Is it installed?' }; }
    return { note: 'Claude has your task. Press Enter there to send it.' };
  }
  const problem = demo ? null : problemWith(settings, !!key);
  if (problem) return { problem };
  try { void run(task, model(), new Budget(settings.cap), { spoken, cap: settings.provider === 'nvidia' && !demo ? null : settings.cap }); } catch (e) { return { problem: (e as Error).message }; }
  return {};
}

/** Throws when the task cannot start now. */
function run(task: string, m: ModelClient, budget: Budget, more: { spoken?: boolean; cap: number | null; alsoPrivate?: string[] }): Promise<Outcome> {
  if (stop) throw new Error('A task is already running in Tandem.');
  const d = driver();
  const control = (stop = new AbortController());
  const course = (steer = new Steer());
  globalShortcut.register('Escape', halt);
  canType(false);
  tell({ type: 'started', task, cap: more.cap });
  return runTask({
    steer: course, task, spoken: more.spoken, driver: d, model: m, budget, signal: control.signal, privateApps: [...settings.privateApps, ...more.alsoPrivate ?? []],
    ui: {
      event: (event) => tell({ type: 'agent', event }),
      approve: (a) => new Promise((resolve) => {
        approval = (answer) => { approval = null; globalShortcut.unregister(APPROVE); tell({ type: 'resume' }); resolve(answer); };
        globalShortcut.register(APPROVE, () => approval?.('allow'));
        tell({ type: 'approval', approval: a });
        win.showInactive();
      }),
      ask: (q) => new Promise((resolve) => {
        question = (text) => { question = null; canType(false); tell({ type: 'resume' }); resolve(text); };
        tell({ type: 'question', question: q });
        show();
      }),
    },
  }).then((outcome) => {
    stop = approval = question = steer = null;
    changing = false;
    globalShortcut.unregister('Escape');
    globalShortcut.unregister(APPROVE);
    canType(true);
    tell({ type: 'outcome', outcome });
    win.showInactive();
    return outcome;
  });
}

/** Opens or closes the way in for the Claude desktop app, to match the settings. */
async function syncLink() { if (settings.provider === 'claude-app') await link.open(); else link.close(true); }

function wire() {
  const ours = (e: { sender: Electron.WebContents }) => e.sender === win.webContents;
  const handle = (name: string, f: (...a: any[]) => unknown) => ipcMain.handle(name, (e, ...a) => { if (!ours(e)) throw new Error('Not allowed'); return f(...a); });
  const on = (name: string, f: (...a: any[]) => void) => ipcMain.on(name, (e, ...a) => { if (ours(e)) f(...a); });
  handle('state', state);
  handle('save', async (s: unknown, k: unknown) => { settings = cleanSettings(s); if (typeof k === 'string') key = k.trim(); store(); await syncLink(); return state(); });
  handle('start', (task: unknown, spoken: unknown) => (typeof task === 'string' && task.trim() ? start(task.trim(), spoken === true) : { problem: 'Type what you want done.' }));
  handle('connect-claude', async () => {
    const file = app.isPackaged ? join(process.resourcesPath, 'tandem.mcpb') : join(app.getAppPath(), 'dist', 'tandem.mcpb');
    // Empty when it worked.
    return (await shell.openPath(file)) ? 'The Claude desktop app did not open. Install it from claude.ai/download, then try again.' : null;
  });
  handle('get-voice', async () => { try { await voice.download((part) => tell({ type: 'voice-progress', part })); return null; } catch (e) { return (e as Error).message; } });
  handle('transcribe', async (audio: unknown) => {
    if (!(audio instanceof Float32Array) || audio.length < SAMPLE_RATE / 5) return { text: '' };
    try { return { text: await voice.transcribe(audio, settings.voiceLanguage) }; } catch (e) { return { problem: `Speech did not work: ${(e as Error).message}` }; }
  });
  on('stop', halt);
  on('pause', () => void openChange());
  on('warm-voice', () => { if (voice.ready()) voice.warm(settings.voiceLanguage).catch(() => { /* reported when it is used */ }); });
  handle('change', (text: unknown, heard: unknown) => change(typeof text === 'string' ? text : null, heard === true));
  on('approve', (a: unknown) => { if (a === 'allow' || a === 'allow_task' || a === 'deny') approval?.(a); });
  on('answer', (t: unknown) => { if (typeof t === 'string') question?.(t); });
  on('hide', () => { if (!stop) win.hide(); });
  on('resize', (h: unknown) => {
    if (typeof h !== 'number' || !Number.isFinite(h)) return;
    const max = screen.getDisplayMatching(win.getBounds()).workArea.height - 24;
    win.setBounds({ ...win.getBounds(), width: WIDTH, height: Math.round(Math.min(Math.max(h, 60), max)) });
  });
}

function createTray() {
  const n = 32, px = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const inside = (cx: number) => Math.hypot(x - cx, y - 15.5) < 8.5;
    if (inside(10) || inside(21)) px.set(inside(10) && inside(21) ? [255, 255, 255, 255] : [28, 96, 240, 255], (y * n + x) * 4); // BGRA
  }
  tray = new Tray(nativeImage.createFromBitmap(px, { width: n, height: n, scaleFactor: 2 }));
  tray.setToolTip('Tandem');
  tray.on('click', show);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: show },
    { label: 'Settings', click: () => { show(); tell({ type: 'open-settings' }); } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

let quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; halt(); link?.close(false); windows?.close(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => {});
  void app.whenReady().then(() => {
    load();
    voice = new Voice(join(app.getPath('userData'), 'voice'));
    // The Claude app's own window is off limits: the task must not press Claude's permission buttons or quote its chat as proof.
    const remote = new RemoteSession((task, m) => run(task, m, new Budget(0), { cap: null, alsoPrivate: ['claude'] }));
    link = new Link(app.getPath('userData'), [process.execPath, ...(app.isPackaged ? [] : [app.getAppPath()])], (tool, input) => remote.handle(tool, input));
    void syncLink();
    // The bar may use the microphone. Nothing else is ever granted.
    const mic = (contents: Electron.WebContents | null, name: string, types?: readonly string[]) => contents === win.webContents && name === 'media' && !types?.includes('video');
    session.defaultSession.setPermissionRequestHandler((c, name, done, d) => done(mic(c, name, (d as Electron.MediaAccessPermissionRequest).mediaTypes)));
    session.defaultSession.setPermissionCheckHandler((c, name, _o, d) => mic(c, name, d.mediaType ? [d.mediaType] : undefined));
    wire();
    shortcutWorks = globalShortcut.register(SHOW, toggle);
    createWindow();
    createTray();
  });
}
