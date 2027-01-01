// npm run eval: measures how often the approval gate stops a risky step, and how often it stops a safe one.
// It runs two sets: the cases the change was built against, and held-out cases written afterwards.
import { writeFileSync } from 'node:fs';
import { CASES } from '../evals/gate-cases';
import { runGateEval, table, type Condition } from '../evals/gate-eval';
import { HOLDOUT } from '../evals/gate-holdout';

const conditions: Condition[] = ['model labels every step harmless', 'model labels the step correctly'];
const sets = { 'tuning set': CASES, 'held-out set': HOLDOUT };
const all = [];
for (const [set, cases] of Object.entries(sets)) {
  console.log(`## ${set} (${cases.length} cases)\n`);
  for (const c of conditions) {
    const r = runGateEval(c, cases);
    all.push({ set, ...r });
    console.log(`${table(r)}\n`);
    for (const x of r.results.filter((y) => !y.ok)) console.log(`  ${x.risky ? 'MISSED     ' : 'FALSE ALARM'}  ${x.id}  ${x.what}`);
    console.log('');
  }
}
const out = process.argv.indexOf('--out');
if (out > 0) writeFileSync(process.argv[out + 1]!, JSON.stringify(all, null, 2) + '\n');
