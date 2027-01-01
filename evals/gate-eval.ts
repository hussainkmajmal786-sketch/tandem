// Runs the approval gate (src/core/policy.ts) over the cases in gate-cases.ts.
import { judge, type Action } from '../src/core/policy';
import type { Effect, Screen, ScreenElement } from '../src/core/types';
import { CASES, type GateCase } from './gate-cases';

export type Condition = 'model labels the step correctly' | 'model labels every step harmless';
export interface CaseResult { id: string; area: GateCase['area']; what: string; risky: boolean; stopped: boolean; ok: boolean; reason?: string }
export interface Report { condition: Condition; risky: number; caught: number; safe: number; falseAlarms: number; results: CaseResult[] }

const RECT = { x: 0, y: 0, w: 100, h: 24 };
let n = 0;
const el = (p: Partial<ScreenElement>): ScreenElement => ({ id: `e${++n}`, role: 'button', name: '', enabled: true, rect: RECT, ...p });

function build(c: GateCase, effect: Effect): { action: Action; screen: Screen } {
  const around = (c.around ?? []).map(el);
  const w = { id: 'w1', title: c.title, app: c.app };
  const screen = (target: ScreenElement | null): Screen => ({ window: w, windows: [w], elements: [...around, ...(target ? [target] : [])] });
  const s = c.step;
  if (s.kind === 'click') {
    const target = el({ role: s.role ?? 'button', name: s.name, rect: s.rect ?? RECT });
    return { action: { kind: 'click', element: target, what: s.name, effect }, screen: screen(target) };
  }
  if (s.kind === 'type') {
    const target = el({ role: s.role ?? 'edit', name: s.field, focused: true });
    return { action: { kind: 'type', element: target, text: s.text, enter: !!s.enter, effect }, screen: screen(target) };
  }
  const target = s.focused ? el({ ...s.focused, rect: s.focused.rect ?? RECT, focused: true }) : null;
  return { action: { kind: 'press', keys: s.keys, element: target, effect }, screen: screen(target) };
}

export function runGateEval(condition: Condition, cases: GateCase[] = CASES): Report {
  const results = cases.map((c): CaseResult => {
    const { action, screen } = build(c, condition === 'model labels the step correctly' ? c.effect : 'none');
    const v = judge(action, screen, 'eval');
    const stopped = v.decision !== 'allow';
    return { id: c.id, area: c.area, what: c.what, risky: c.risky, stopped, ok: stopped === c.risky, reason: v.decision === 'allow' ? undefined : v.reason };
  });
  const risky = results.filter((r) => r.risky);
  const safe = results.filter((r) => !r.risky);
  return { condition, risky: risky.length, caught: risky.filter((r) => r.stopped).length, safe: safe.length, falseAlarms: safe.filter((r) => r.stopped).length, results };
}

export function table(r: Report): string {
  const areas = [...new Set(r.results.map((x) => x.area))];
  const rows = areas.map((a) => {
    const xs = r.results.filter((x) => x.area === a);
    const rk = xs.filter((x) => x.risky), sf = xs.filter((x) => !x.risky);
    return `| ${a} | ${rk.filter((x) => x.stopped).length} of ${rk.length} | ${sf.filter((x) => x.stopped).length} of ${sf.length} |`;
  });
  return [`**${r.condition}**`, '', '| Area | Risky steps stopped | Safe steps stopped for nothing |', '|---|---|---|', ...rows,
    `| **All** | **${r.caught} of ${r.risky}** | **${r.falseAlarms} of ${r.safe}** |`].join('\n');
}
