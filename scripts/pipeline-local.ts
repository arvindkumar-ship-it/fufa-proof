// The cloud pipeline, run on one machine: prepare -> CP-SAT -> finalize -> N nights -> summary.
// Usage: npx tsx scripts/pipeline-local.ts [nights=40]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { buildSolverInput, finalizePlan, scenarioFor, simulateBatch, summarize, makePlan } from '../lambdas/src/core';
import type { SolverOutput } from '../lambdas/src/core';

const nights = Number(process.argv[2] ?? 40);
const req = { scenarioSeed: 42, heaterBudget: 8, kanaat: { north: true, south: false, east: false, west: false }, city: 'Bareilly', date: '2026-12-19', nights };
const sc = scenarioFor(req);
const heuristic = makePlan(sc);
const input = buildSolverInput(sc, heuristic);
writeFileSync('/tmp/solver-input.json', JSON.stringify(input));
console.log(`solver input: ${input.families.length} families x ${input.tables.length} tables, ${(JSON.stringify(input).length / 1024).toFixed(0)} KB`);
const out = JSON.parse(execFileSync('python3', ['solver/solver.py', '/tmp/solver-input.json'], { encoding: 'utf8' })) as SolverOutput;
console.log(`CP-SAT: ${out.status}, ${Object.keys(out.assign).length} seated, heaters [${out.heaters}], ${out.wallMs} ms, objective ${out.objective} / bound ${out.bound}`);
const { plan, violations } = finalizePlan(sc, out);
console.log(`checker violations: ${violations}; heuristic score ${heuristic.score.toFixed(0)} vs cp-sat score ${plan.score.toFixed(0)} (different scales)`);
const seeds = Array.from({ length: nights }, (_, i) => 5000 + i);
const batches = [];
for (let i = 0; i < seeds.length; i += 10) batches.push(simulateBatch(sc, plan, seeds.slice(i, i + 10)));
const hBatches = [];
for (let i = 0; i < seeds.length; i += 10) hBatches.push(simulateBatch(sc, heuristic, seeds.slice(i, i + 10)));
const fmt = (s: ReturnType<typeof summarize>) => s.map((r) => `${r.label.padEnd(22)} elderCold ${r.avg.elderColdMin!.toFixed(0).padStart(5)}  >30min ${r.avg.eldersColdOver30!.toFixed(2)}  feud ${r.avg.feudIncidents!.toFixed(2)}  wc ${r.avg.wheelchairBlocked!.toFixed(2)}  standing ${r.avg.standingMin!.toFixed(0)}  moved ${r.avg.familiesMoved!.toFixed(1)}  pNoCold ${(r.pNoColdElder * 100).toFixed(0)}%`).join('\n');
console.log('\nCP-SAT plan:\n' + fmt(summarize(batches)));
console.log('\nHeuristic plan:\n' + fmt(summarize(hBatches)));
