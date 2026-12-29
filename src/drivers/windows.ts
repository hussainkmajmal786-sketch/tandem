import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Direction, Driver, Glance, Picture, Point, Rect, Screen, ScreenElement, Target } from '../core/types';

const TIMEOUT_MS = 30_000;

/** Talks to TandemHost.exe, one JSON message per line. */
export class WindowsDriver implements Driver {
  private child: ChildProcessWithoutNullStreams;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private next = 1;
  private dead: Error | null = null;
  /** Wraps every key press, so the app can lift its own Esc shortcut while the agent presses Esc. */
  aroundPress: (keys: string, run: () => Promise<void>) => Promise<void> = (_k, run) => run();

  /** @param excludePids programs whose windows are never read or clicked: the assistant itself. */
  constructor(command: string, args: string[] = [], excludePids: number[] = [process.pid]) {
    this.child = spawn(command, args, { windowsHide: true });
    this.child.stdin.on('error', () => {});
    this.child.stderr.resume();
    this.child.on('error', (e) => this.fail(new Error(`The Windows helper could not start: ${e.message}`)));
    this.child.on('exit', () => this.fail(new Error('The Windows helper stopped. Restart Tandem.')));
    createInterface({ input: this.child.stdout }).on('line', (l) => this.receive(l));
    this.call('init', { exclude: excludePids }).catch(() => {});
  }

  private receive(line: string) {
    let m: { id?: number; result?: unknown; error?: string };
    try { m = JSON.parse(line); } catch { return; }
    const w = this.waiting.get(m.id ?? -1);
    if (!w) return;
    this.waiting.delete(m.id!);
    clearTimeout(w.timer);
    if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
  }
  private fail(e: Error) {
    this.dead ??= e;
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(this.dead); }
    this.waiting.clear();
  }

  call<T>(cmd: string, args: object = {}): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('Windows took too long to answer.')); }, TIMEOUT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
    });
  }
  close() { this.child.kill(); }

  observe() { return this.call<Screen>('observe'); }
  glance(id?: string) { return this.call<Glance>('glance', { id }); }
  picture(region?: Rect) { return this.call<Picture>('picture', region ?? {}); }
  elementAt(x: number, y: number) { return this.call<ScreenElement | null>('elementAt', { x, y }); }
  async click(target: Target, opts: { double?: boolean; right?: boolean; holding?: string }) { await this.call('click', { ...target, double: !!opts.double, right: !!opts.right, holding: opts.holding }); }
  async drag(points: Point[], opts: { right?: boolean; holding?: string }) { await this.call('drag', { points, right: !!opts.right, holding: opts.holding }); }
  async move(to: Target | { dx: number; dy: number }) { await this.call('move', to); }
  read(id: string) { return this.call<string>('read', { id }); }
  async focus(id: string) { await this.call('focus', { id }); }
  async clear() { await this.call('clear'); }
  async type(text: string) { await this.call('type', { text }); }
  async press(keys: string, opts: { holdMs?: number; times?: number } = {}) { await this.aroundPress(keys, async () => { await this.call('press', { keys, ...opts }); }); }
  async scroll(direction: Direction, amount: number, at: { id?: string; x?: number; y?: number; zoom?: boolean } = {}) { await this.call('scroll', { direction, amount, ...at }); }
  openApp(name: string) { return this.call<string>('openApp', { name }); }
  async openUrl(url: string) { await this.call('openUrl', { url }); }
  async focusWindow(id: string) { await this.call('focusWindow', { id }); }
}
