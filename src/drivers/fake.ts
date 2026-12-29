import type { Driver, Picture, Point, Screen, ScreenElement, Target } from '../core/types';

/** A tiny pretend mail app, for tests and the no-key demo. */
export class FakeDriver implements Driver {
  log: string[] = [];
  state = { app: 'desktop' as 'desktop' | 'mail', view: 'inbox' as 'inbox' | 'compose' | 'sent', to: '', body: '', sent: '', focus: '' };
  /** Runs before each read; lets a test move the screen under the agent. */
  onObserve?: () => void;
  constructor(private delayMs = 0) {}

  private el(id: string, role: string, name: string, more: Partial<ScreenElement> = {}): ScreenElement {
    return { id, role, name, enabled: true, rect: { x: 0, y: 0, w: 100, h: 24 }, ...(this.state.focus === id ? { focused: true } : {}), ...more };
  }
  async observe(): Promise<Screen> {
    this.onObserve?.();
    const s = this.state;
    const desktop = { id: 'w1', title: 'Desktop', app: 'explorer' };
    const mail = { id: 'w2', title: `${{ inbox: 'Inbox', compose: 'New message', sent: 'Sent' }[s.view]} - Mail`, app: 'mail' };
    if (s.app === 'desktop') return { window: desktop, windows: [desktop], elements: [this.el('e1', 'listitem', 'Recycle Bin')] };
    const elements = [this.el('e2', 'button', 'New message'), this.el('e3', 'button', 'Sent items')];
    if (s.view === 'compose') elements.push(this.el('e4', 'edit', 'To', { value: s.to }), this.el('e5', 'edit', 'Message body', { value: s.body }), this.el('e6', 'button', 'Send'));
    if (s.view === 'sent' && s.sent) elements.push(this.el('e7', 'text', `Sent to ${s.sent}`), this.el('e8', 'text', s.body));
    return { window: mail, windows: [mail, desktop], elements };
  }
  private async did(what: string) { this.log.push(what); if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs)); }
  async picture(): Promise<Picture> {
    return { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', mediaType: 'image/png', width: 1, height: 1 };
  }
  async elementAt(): Promise<ScreenElement | null> { return null; }
  async click(t: Target) {
    const id = 'id' in t ? t.id : `${t.x},${t.y}`;
    await this.did(`click ${id}`);
    const s = this.state;
    if (id === 'e2') { s.view = 'compose'; s.focus = 'e4'; }
    if (id === 'e3') s.view = 'sent';
    if (id === 'e6') { s.sent = s.to; s.view = 'inbox'; }
  }
  async drag(points: Point[]) { await this.did(`drag ${points.map((p) => `${p.x},${p.y}`).join(' ')}`); }
  async move(to: object) { await this.did(`move ${JSON.stringify(to)}`); }
  async read(id: string) { return (await this.observe()).elements.find((e) => e.id === id)?.value ?? ''; }
  async focus(id: string) { this.state.focus = id; }
  async clear() { if (this.state.focus === 'e5') this.state.body = ''; if (this.state.focus === 'e4') this.state.to = ''; }
  async type(text: string) {
    await this.did(`type ${text}`);
    if (this.state.focus === 'e4') this.state.to += text;
    if (this.state.focus === 'e5') this.state.body += text;
  }
  async press(keys: string) { await this.did(`press ${keys}`); }
  async scroll(direction: string) { await this.did(`scroll ${direction}`); }
  async openApp(name: string) { await this.did(`open ${name}`); this.state.app = 'mail'; return `Opened ${name}.`; }
  async openUrl(url: string) { await this.did(`url ${url}`); }
  async focusWindow(id: string) { await this.did(`window ${id}`); this.state.app = id === 'w1' ? 'desktop' : 'mail'; }
}
