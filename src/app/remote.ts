import type { Outcome } from '../core/agent';
import { INPUTS, SYSTEM } from '../core/tools';
import type { ModelClient, ModelTurn, Picture, UserItem } from '../core/types';

export interface Reply { text: string; picture?: Picture; isError?: boolean }

/** Stands in for the AI model when the steps come from outside, one at a time. */
class RemoteModel implements ModelClient {
  private next: { resolve: (t: ModelTurn) => void; reject: (e: Error) => void } | null = null;
  private deliver: ((r: Reply) => void) | null = null;
  private timer?: NodeJS.Timeout;
  private n = 0;
  constructor(private idleMs: number) {}

  /** What the user said while Claude was thinking. It has to be read before the next step. */
  private news: Reply | null = null;
  private delivered = new WeakSet<UserItem>();

  /** Runs these steps in order, or with none just waits for the first look at the screen. */
  request(steps: { name: string; input: unknown }[] = []): Promise<Reply> {
    if (this.news && steps.length) {
      const news = this.news;
      this.news = null;
      return Promise.resolve({ ...news, text: `Nothing was done yet, because the user spoke first.\n${news.text}`, isError: true });
    }
    const answer = new Promise<Reply>((resolve) => { this.deliver = resolve; });
    if (steps.length) { clearTimeout(this.timer); this.next?.resolve({ text: '', calls: steps.map((s) => ({ id: `r${++this.n}`, ...s })), costUsd: 0 }); this.next = null; }
    return answer;
  }
  send(items: UserItem[], signal: AbortSignal): Promise<ModelTurn> {
    const turn = new Promise<ModelTurn>((resolve, reject) => { this.next = { resolve, reject }; });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.abandon('Claude stopped sending steps.'), this.idleMs);
    signal.addEventListener('abort', () => this.abandon('Interrupted.'), { once: true });
    // After an interruption the same items come again with the user's words added.
    const fresh = items.filter((i) => !this.delivered.has(i));
    for (const i of fresh) this.delivered.add(i);
    const results = fresh.filter((i) => i.type === 'tool_result');
    const text = fresh.map((i) => (results.length > 1 && i.type === 'tool_result' ? `Step ${results.indexOf(i) + 1}: ${i.text}` : i.text)).join('\n');
    const reply = { text, picture: results.findLast((i) => i.picture)?.picture, isError: results.some((i) => i.isError) };
    if (this.deliver) this.reply(reply);
    else this.news = { ...reply, picture: undefined, text: [this.news?.text, text].filter(Boolean).join('\n') };
    return turn;
  }
  abandon(why: string) { clearTimeout(this.timer); this.next?.reject(new Error(why)); this.next = null; }
  close(r: Reply) { clearTimeout(this.timer); this.reply(r); }
  private reply(r: Reply) { this.deliver?.(r); this.deliver = null; }
}

export const MAX_STEPS = 30;

const ENDED: Record<Outcome['status'], string> = {
  confirmed: 'Finished, and the proof was found on the screen.',
  unconfirmed: 'Ended, but the proof was not found on the screen. Tell the user it is not confirmed.',
  failed: 'Ended without success.',
  stopped: 'The user stopped this task. Do not continue it unless they ask.',
  over_budget: 'Ended.',
};

/**
 * Lets another AI app send the steps. Everything still goes through the normal task loop,
 * so the safety rules, the approvals in the bar and the proof check stay the same.
 */
export class RemoteSession {
  private model: RemoteModel | null = null;
  private running: Promise<void> = Promise.resolve();
  private pending: Promise<Reply> | null = null;
  private last = 'Call start_task first.';

  /** @param run starts the task, or throws when it cannot start now. */
  constructor(private run: (task: string, model: ModelClient) => Promise<Outcome>, private waitMs = 45_000, private idleMs = 600_000) {}

  async handle(tool: string, input: unknown): Promise<Reply> {
    if (tool === 'keep_waiting') return this.pending ? this.wait() : { text: `Nothing is running. ${this.model ? 'Send the next step.' : this.last}` };
    if (this.pending) return { text: 'The previous step is still running. Wait for it with keep_waiting before sending more.', isError: true };
    if (tool === 'start_task') {
      const task = (input as { task?: unknown } | null)?.task;
      if (typeof task !== 'string' || !task.trim()) return { text: 'Say what the task is.', isError: true };
      if (this.model) { this.model.abandon('A new task replaced this one.'); await this.running; }
      const model = new RemoteModel(this.idleMs);
      const first = model.request();
      let outcome: Promise<Outcome>;
      try { outcome = this.run(task.trim(), model); } catch (e) { return { text: (e as Error).message, isError: true }; }
      this.model = model;
      this.running = outcome.then((o) => {
        this.model = null;
        this.last = `${ENDED[o.status]} ${o.summary}`;
        model.close({ text: this.last, picture: o.picture && o.picture.width > 1 ? o.picture : undefined, isError: o.status !== 'confirmed' });
      });
      this.pending = first.then((r) => (r.isError ? r : { ...r, text: `${SYSTEM}\n\nEvery call to Tandem takes seconds, so use do_steps to send all the steps you are sure of together. This matters more than anything else for speed.\n\n${r.text}` }));
    } else {
      if (!this.model) return { text: `No task is running. ${this.last}`, isError: true };
      let steps = [{ name: tool, input }];
      if (tool === 'do_steps') {
        const list = (input as { steps?: unknown } | null)?.steps;
        const ok = Array.isArray(list) && list.length > 0 && list.length <= MAX_STEPS && list.every((s) => typeof s?.tool === 'string' && Object.hasOwn(INPUTS, s.tool));
        if (!ok) return { text: `Give 1 to ${MAX_STEPS} steps, each with a tool name and its input. do_steps cannot contain itself.`, isError: true };
        steps = list.map((s: { tool: string; input?: unknown }) => ({ name: s.tool, input: s.input ?? {} }));
      }
      this.pending = this.model.request(steps);
    }
    return this.wait();
  }

  /** Answers in time even when the user takes long to approve: the calling app gives up on slow tools. */
  private async wait(): Promise<Reply> {
    const pending = this.pending!;
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<null>((r) => { timer = setTimeout(() => r(null), this.waitMs); });
    const r = await Promise.race([pending, slow]);
    clearTimeout(timer);
    if (!r) return { text: 'Still working. The user is probably deciding in the Tandem bar. Call keep_waiting. Do not repeat the step.' };
    if (this.pending === pending) this.pending = null;
    return r;
  }
}
