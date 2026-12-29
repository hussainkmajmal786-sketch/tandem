// Checks the packaged app the way it is really used: the Claude extension starts it and runs a task, and voice loads inside it.
// It changes Tandem's settings and opens apps, so it only runs on a throwaway test machine.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'win32' || !process.env.CI) { console.error('Runs only on a test machine (CI=1).'); process.exit(1); }
const exe = resolve('release', 'win-unpacked', 'Tandem.exe');
const data = join(process.env.APPDATA!, 'tandem');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (what: string, ok: boolean, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `  ${more.slice(0, 1500)}`}`); if (!ok) failed++; };

mkdirSync(data, { recursive: true });
writeFileSync(join(data, 'settings.json'), JSON.stringify({ provider: 'claude-app' }));
const tandem = spawn(exe, ['--remote-debugging-port=9333'], { stdio: 'ignore' });
for (let i = 0; i < 60 && !existsSync(join(data, 'link.json')); i++) await sleep(500);
check('the packaged app starts and opens its private channel', existsSync(join(data, 'link.json')));

const client = new Client({ name: 'packagetest', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist', 'extension', 'server', 'index.cjs')], env: process.env as Record<string, string> }));
const call = async (name: string, args: object = {}) => {
  const r = await client.callTool({ name, arguments: { ...args } });
  return { error: !!r.isError, text: (r.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n') };
};
try {
  let r = await call('start_task', { task: 'Write hello in Notepad' });
  check('Claude can start a task', !r.error && r.text.includes('<screen>'), r.text);
  await call('open_app', { name: 'Notepad' });
  r = await call('type', { text: 'Hello from Claude – José', effect: 'none' });
  check('Claude can type in an app', !r.error, r.text);
  r = await call('finish', { success: true, summary: 'Written.', evidence: ['Hello from Claude – José'] });
  check('the result is proved on the screen', !r.error && r.text.includes('proof was found'), r.text);

  const pages = (await (await fetch('http://127.0.0.1:9333/json')).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(pages.find((p) => p.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((ok) => ws.addEventListener('open', ok));
  const answer = new Promise<string>((ok) => ws.addEventListener('message', (m) => ok(String(m.data))));
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { awaitPromise: true, returnByValue: true, expression: '(async () => JSON.stringify([await tandem.getVoice(), await tandem.transcribe(new Float32Array(32000))]))()' } }));
  const voice = await answer;
  check('voice downloads and runs inside the packaged app', JSON.parse(voice).result?.result?.value === '[null,{"text":""}]', voice);
  ws.close();

  tandem.kill();
  await sleep(1500);
  r = await call('start_task', { task: 'Look around' });
  check('the extension starts Tandem again when it is closed', !r.error && r.text.includes('<screen>'), r.text);
} catch (e) { check('ran to the end', false, (e as Error).stack ?? ''); }
await client.close();
try { execSync('taskkill /f /im Tandem.exe /im notepad.exe', { stdio: 'ignore' }); } catch { /* already closed */ }
process.exit(failed ? 1 : 0);
