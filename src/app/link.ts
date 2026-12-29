import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Reply } from './remote';

/** What the Claude extension needs to find Tandem and prove it may talk to it. */
export interface LinkFile { path: string; token: string; command: string[] }

/** A private channel on this computer. The address and the secret are new each time and only this Windows user can read them. */
export class Link {
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private file: string;
  constructor(private dir: string, private command: string[], private handle: (tool: string, input: unknown) => Promise<Reply>) { this.file = join(dir, 'link.json'); }

  async open() {
    if (this.server) return;
    const token = randomBytes(24).toString('hex');
    const name = `tandem-${randomBytes(8).toString('hex')}`;
    const path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(this.dir, 'link.sock');
    if (process.platform !== 'win32') rmSync(path, { force: true });
    const server = (this.server = createServer((s) => this.serve(s, token)));
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
    writeFileSync(this.file, JSON.stringify({ path, token, command: this.command } satisfies LinkFile), { mode: 0o600 });
  }
  /** @param forget also stops the extension from starting Tandem again. */
  close(forget: boolean) {
    for (const s of this.sockets) s.destroy();
    this.server?.close();
    this.server = null;
    if (forget) rmSync(this.file, { force: true });
  }

  private serve(s: Socket, token: string) {
    this.sockets.add(s);
    s.on('error', () => {}).on('close', () => this.sockets.delete(s));
    createInterface({ input: s }).on('line', async (line) => {
      let m: { token?: string; id?: number; tool?: string; input?: unknown };
      try { m = JSON.parse(line); } catch { return s.destroy(); }
      if (m.token !== token || typeof m.tool !== 'string') return s.destroy();
      const reply = await this.handle(m.tool, m.input).catch((e): Reply => ({ text: (e as Error).message, isError: true }));
      if (!s.destroyed) s.write(`${JSON.stringify({ id: m.id, reply })}\n`);
    });
  }
}
