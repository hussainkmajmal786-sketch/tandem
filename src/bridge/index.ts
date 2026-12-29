// Runs inside the Claude desktop app as an extension. It only passes steps on to Tandem, which checks and performs them.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { LinkFile } from '../app/link';
import { MAX_STEPS, type Reply } from '../app/remote';
import { TOOLS } from '../core/tools';

const data = process.env.TANDEM_DATA
  ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'tandem') : join(homedir(), '.config', 'tandem'));
const START_MS = 20_000;

let link: { socket: Socket; token: string } | null = null;
let next = 1;
const waiting = new Map<number, (r: Reply) => void>();

const read = (): LinkFile | null => { try { return JSON.parse(readFileSync(join(data, 'link.json'), 'utf8')); } catch { return null; } };
const dial = (path: string) => new Promise<Socket | null>((resolve) => { const s = connect(path, () => resolve(s)); s.once('error', () => resolve(null)); });

async function open() {
  if (link) return link;
  let file = read();
  if (!file) throw new Error('Tandem is not connected. Ask the user to open Tandem, go to Settings, and choose "Claude desktop app" as the AI service.');
  let socket = await dial(file.path);
  if (!socket) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(file.command[0]!, file.command.slice(1), { detached: true, stdio: 'ignore', env }).on('error', () => {}).unref();
    for (const end = Date.now() + START_MS; !socket && Date.now() < end;) {
      await new Promise((r) => setTimeout(r, 400));
      file = read() ?? file;
      socket = await dial(file.path);
    }
    if (!socket) throw new Error('Tandem did not start. Ask the user to open it.');
  }
  const mine = (link = { socket, token: file.token });
  createInterface({ input: socket }).on('line', (l) => {
    const m = JSON.parse(l) as { id: number; reply: Reply };
    waiting.get(m.id)?.(m.reply);
    waiting.delete(m.id);
  });
  socket.on('error', () => {}).on('close', () => {
    if (link === mine) link = null;
    for (const f of waiting.values()) f({ text: 'Tandem was closed.', isError: true });
    waiting.clear();
  });
  return mine;
}

async function call(tool: string, input: unknown): Promise<Reply> {
  const { socket, token } = await open();
  const id = next++;
  return new Promise((resolve) => { waiting.set(id, resolve); socket.write(`${JSON.stringify({ token, id, tool, input })}\n`); });
}

const tools = [
  {
    name: 'start_task',
    description: 'Start a task on the user\'s Windows computer with Tandem. Always call this first. It returns the rules and what is on the screen. Then send steps, preferably many at once with do_steps, and end with finish. The user sees every step in the Tandem bar and approves risky ones there.',
    inputSchema: { type: 'object' as const, properties: { task: { type: 'string', description: 'What the user asked for, in their words' } }, required: ['task'], additionalProperties: false },
  },
  {
    name: 'do_steps',
    description: 'The fast way to work: do several steps in one call, in order. Each is one of the other tools with its input, for example [{"tool":"press","input":{"keys":"ctrl+n","effect":"none"}},{"tool":"type","input":{"text":"Hello","effect":"none"}}]. The rest is skipped when a step fails, an unexpected window opens or the user speaks.',
    inputSchema: {
      type: 'object' as const, required: ['steps'], additionalProperties: false,
      properties: { steps: { type: 'array', minItems: 1, maxItems: MAX_STEPS, items: { type: 'object', required: ['tool', 'input'], additionalProperties: false, properties: { tool: { type: 'string', enum: TOOLS.map((t) => t.name) }, input: { type: 'object' } } } } },
    },
  },
  ...TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema as { type: 'object' }, annotations: { readOnlyHint: ['look', 'read', 'wait'].includes(t.name) } })),
  { name: 'keep_waiting', description: 'Wait longer for a step that is still running, usually because the user is deciding.', inputSchema: { type: 'object' as const, properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
];

const server = new Server({ name: 'tandem', version: '0.3.1' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  let r: Reply;
  try { r = await call(params.name, params.arguments ?? {}); } catch (e) { r = { text: (e as Error).message, isError: true }; }
  return { isError: r.isError, content: [{ type: 'text' as const, text: r.text }, ...(r.picture ? [{ type: 'image' as const, data: r.picture.base64, mimeType: r.picture.mediaType }] : [])] };
});
void server.connect(new StdioServerTransport());
process.stdin.on('end', () => process.exit(0));
