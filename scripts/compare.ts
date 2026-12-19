// Run the same nights with and without the plan and print the difference.
// Usage: npx tsx scripts/compare.ts [nights=20] [scenarioSeed=42]
import { createScenario, makePlan, runNight, checkPlan, countGuests } from '../engine';
import type { Metrics, RsvpPolicy } from '../engine';

const nights = Number(process.argv[2] ?? 20);
const seed = Number(process.argv[3] ?? 42);
const sc = createScenario(seed);
const t0 = Date.now();
const plan = makePlan(sc);
const planMs = Date.now() - t0;
console.log(`Scenario ${seed}: ${sc.families.length} families, ${countGuests(sc.families)} invited, ${sc.tables.length} tables (${sc.tables.length * 8} seats)`);
console.log(`Plan: ${Object.keys(plan.assign).length} families seated, heaters [${plan.heaters.join(', ')}], ${planMs} ms, violations: ${checkPlan(sc, plan).length}`);

type Row = { label: string; m: Metrics[] };
const rows: Row[] = [
  { label: 'Bina plan (khud baitho)', m: [] },
  { label: 'Plan, 9 PM: naive re-plan', m: [] },
  { label: 'Plan, 9 PM: min-churn', m: [] },
];
const t1 = Date.now();
for (let n = 1; n <= nights; n++) {
  rows[0].m.push(runNight(sc, { mode: 'noPlan', runSeed: n, rsvpPolicy: 'none' }));
  rows[1].m.push(runNight(sc, { mode: 'plan', plan, runSeed: n, rsvpPolicy: 'naive' as RsvpPolicy }));
  rows[2].m.push(runNight(sc, { mode: 'plan', plan, runSeed: n, rsvpPolicy: 'minChurn' }));
}
const ms = Date.now() - t1;
const avg = (ms: Metrics[], k: keyof Metrics) => ms.reduce((s, m) => s + Number(m[k]), 0) / ms.length;
const keys: (keyof Metrics)[] = ['guestsArrived', 'elderColdMin', 'eldersColdOver30', 'feudIncidents', 'wheelchairBlocked', 'standingMin', 'familiesMoved', 'organiserBusyMin', 'fufaMeterMax', 'fufaLeft', 'avgMood'];
console.log(`\n${nights} nights each, ${(ms / (nights * 3)).toFixed(0)} ms per night\n`);
console.log(['metric'.padEnd(20), ...rows.map((r) => r.label.padStart(28))].join(''));
for (const k of keys) console.log([String(k).padEnd(20), ...rows.map((r) => avg(r.m, k).toFixed(1).padStart(28))].join(''));
