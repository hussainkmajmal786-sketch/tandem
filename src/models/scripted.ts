import type { ModelClient, ModelTurn, ToolCall, UserItem } from '../core/types';

type Step = [name: string, input: unknown];

/** Plays fixed turns. Used by tests and by the demo. */
export class ScriptedModel implements ModelClient {
  received: UserItem[][] = [];
  private n = 0;
  constructor(private turns: Step[][], private costUsd = 0.01, private delayMs = 0) {}
  async send(items: UserItem[]): Promise<ModelTurn> {
    this.received.push(items);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const turn = this.turns[this.received.length - 1] ?? [];
    const calls: ToolCall[] = turn.map(([name, input]) => ({ id: `c${++this.n}`, name, input }));
    return { text: '', calls, costUsd: this.costUsd };
  }
}

export const DEMO_TASK = 'Email Priya that I will be 10 minutes late';
export const demoTurns: Step[][] = [
  [['open_app', { name: 'Mail' }]],
  [['click', { what: 'New message', id: 'e2', effect: 'none' }]],
  [['type', { id: 'e4', text: 'priya@example.com', effect: 'none' }], ['type', { id: 'e5', text: 'Running 10 minutes late, see you soon!', effect: 'none' }]],
  [['click', { what: 'Send', id: 'e6', effect: 'sends' }]],
  [['click', { what: 'Sent items', id: 'e3', effect: 'none' }]],
  [['finish', { success: true, summary: 'I emailed Priya that you will be 10 minutes late.', evidence: ['Sent to priya@example.com', 'Running 10 minutes late'] }]],
];
