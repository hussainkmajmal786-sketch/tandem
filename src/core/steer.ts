/** Thrown into a step when the user has said something new. */
export class Interrupted extends Error {
  constructor() { super('Not finished: the user said something first.'); }
}

/** Lets the user pause a running task and change its course. */
export class Steer {
  /** Called at once when the user says something. */
  onSay: (() => void) | null = null;
  private notes: string[] = [];
  private held = false;
  private running = 0;
  private waiting: (() => void)[] = [];
  private resting: (() => void)[] = [];

  get pending() { return this.notes.length > 0; }
  say(text: string) { this.notes.push(text); this.release(); this.onSay?.(); }
  take(): string[] { return this.notes.splice(0); }

  /** Pauses before the next input. Resolves when no input is under way, so the keyboard is free. */
  hold(): Promise<void> {
    this.held = true;
    return this.running ? new Promise((r) => this.resting.push(r)) : Promise.resolve();
  }
  release() { this.held = false; for (const f of this.waiting.splice(0)) f(); }

  /** Waits out a pause. Fails when the user has said something the model has not heard yet. */
  async gate(): Promise<void> {
    while (this.held) await new Promise<void>((r) => this.waiting.push(r));
    if (this.pending) throw new Interrupted();
  }
  async track<T>(input: () => Promise<T>): Promise<T> {
    this.running++;
    try { return await input(); } finally { if (!--this.running) for (const f of this.resting.splice(0)) f(); }
  }
}
