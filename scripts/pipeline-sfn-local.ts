// Walks the Step Functions definition by hand with the real Lambda handlers
// (no DynamoDB: TABLE is unset). Usage: npx tsx scripts/pipeline-sfn-local.ts [nights=40]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { prepare, finalize, simulate, aggregate } from '../lambdas/src/handlers';

async function main() {
const nights = Number(process.argv[2] ?? 40);
const t0 = Date.now();
const request = { scenarioSeed: 42, heaterBudget: 8, kanaat: { north: true, south: false, east: false, west: false }, city: 'Bareilly', date: '2026-12-19', nights };
const p = await prepare({ planId: 'local-1', request });
writeFileSync('/tmp/sfn-event.json', JSON.stringify(p));
const solved = JSON.parse(
  execFileSync('python3', ['-c', 'import json,sys; sys.path.insert(0,"solver"); from handler import handler; print(json.dumps(handler(json.load(open("/tmp/sfn-event.json")), None)))'], { encoding: 'utf8', maxBuffer: 64 << 20 }),
);
const f = await finalize(solved);
console.log(`Finalize: candidates ${Object.keys(f.candidates)}, items ${f.items.length}, cpsat ${JSON.stringify(f.cpsat)}`);
const payload = JSON.stringify(f).length;
console.log(`Finalize output ${(payload / 1024).toFixed(0)} KB (Step Functions limit 256 KB)`);
const results = await Promise.all(f.items.map((item) => simulate({ request: f.request, weather: f.weather, candidates: f.candidates, item })));
console.log(`Map results ${(JSON.stringify(results).length / 1024).toFixed(0)} KB`);
const a = (await aggregate({ ...f, results })) as unknown as { winner: string; summaries: Record<string, { label: string; avg: Record<string, number>; pNoColdElder: number }[]>; costs: Record<string, number> };
console.log(`Winner: ${a.winner}; costs ${JSON.stringify(a.costs)}`);
for (const r of a.summaries[a.winner]) console.log(`  ${r.label.padEnd(22)} elderCold ${r.avg.elderColdMin.toFixed(0)}  feud ${r.avg.feudIncidents.toFixed(2)}  standing ${r.avg.standingMin.toFixed(0)}  moved ${r.avg.familiesMoved.toFixed(1)}  pNoCold ${(r.pNoColdElder * 100).toFixed(0)}%`);
console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
main();
