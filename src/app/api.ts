import type { AgentEvent, Answer, Approval, Outcome } from '../core/agent';
import type { Settings } from './settings';

export type ToUi =
  | { type: 'started'; task: string; cap: number | null }
  | { type: 'agent'; event: AgentEvent }
  | { type: 'approval'; approval: Approval }
  | { type: 'question'; question: string }
  | { type: 'resume' }
  /** The user wants to change the running task. It waits until change() is called. */
  | { type: 'change' }
  | { type: 'outcome'; outcome: Outcome }
  | { type: 'shown' }
  /** The shortcut was pressed again while the bar was open. */
  | { type: 'talk' }
  | { type: 'voice-progress'; part: number }
  | { type: 'open-settings' };

export interface State { settings: Settings; hasKey: boolean; canSaveKey: boolean; problem: string | null; demo: string | null; shortcut: string | null; voiceReady: boolean }

export interface Api {
  state(): Promise<State>;
  save(s: Settings, key: string | null): Promise<State>;
  /** problem: why it did not start. note: what to do next, when the task continues elsewhere. */
  start(task: string, spoken: boolean): Promise<{ problem?: string; note?: string }>;
  /** Installs the extension in the Claude desktop app. Returns a problem, or null. */
  connectClaude(): Promise<string | null>;
  /** Fetches the speech files once. Returns a problem, or null. */
  getVoice(): Promise<string | null>;
  transcribe(audio: Float32Array): Promise<{ text?: string; problem?: string }>;
  warmVoice(): void;
  /** Pauses the running task and answers with a 'change' message when the keyboard is free. */
  pause(): void;
  /** New directions for the running task, or null to go on as before. heard: picked up hands-free. Returns a remark, or null. */
  change(text: string | null, heard?: boolean): Promise<string | null>;
  stop(): void;
  approve(a: Answer): void;
  answer(text: string): void;
  hide(): void;
  resize(height: number): void;
  on(f: (m: ToUi) => void): void;
}
