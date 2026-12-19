// Independent plan checker. It re-reads the plan against the hard rules using
// only the scenario data and plain geometry, without the planner's code, so a
// planner bug cannot hide behind itself.

import type { Plan, Scenario } from './types';

export interface Violation {
  rule: 'capacity' | 'wheelchair' | 'feud' | 'heater-budget' | 'unknown-table';
  detail: string;
}

const FEUD_MIN = 8;
const SEATS = 8;

export function checkPlan(sc: Scenario, plan: Plan, extraFamilies = [sc.rsvpFamily]): Violation[] {
  const out: Violation[] = [];
  const fams = new Map([...sc.families, ...extraFamilies].map((f) => [f.id, f]));
  const tables = new Map(sc.tables.map((t) => [t.id, t]));
  const load = new Map<number, number>();

  for (const [fidS, tid] of Object.entries(plan.assign)) {
    const fid = Number(fidS);
    const f = fams.get(fid);
    const t = tables.get(tid);
    if (!f || !t) {
      out.push({ rule: 'unknown-table', detail: `family ${fid} -> table ${tid}` });
      continue;
    }
    const wc = f.members.some((m) => m.wheelchair);
    const people = plan.plannedSize[fid] ?? f.members.length;
    load.set(tid, (load.get(tid) ?? 0) + people + (wc ? 1 : 0));
    if (wc && !t.accessible) out.push({ rule: 'wheelchair', detail: `${f.name} at table ${tid + 1} (no carpet)` });
  }
  for (const [tid, n] of load) {
    if (n > SEATS) out.push({ rule: 'capacity', detail: `table ${tid + 1}: ${n} places for ${SEATS} chairs` });
  }
  for (const [a, b] of sc.feuds) {
    const ta = plan.assign[a];
    const tb = plan.assign[b];
    if (ta === undefined || tb === undefined) continue;
    const pa = tables.get(ta)!.pos;
    const pb = tables.get(tb)!.pos;
    const d = Math.hypot(pa.x - pb.x, pa.z - pb.z);
    if (d < FEUD_MIN) out.push({ rule: 'feud', detail: `families ${a} and ${b} only ${d.toFixed(1)} m apart` });
  }
  if (new Set(plan.heaters).size > sc.heaterBudget) {
    out.push({ rule: 'heater-budget', detail: `${plan.heaters.length} heaters, budget ${sc.heaterBudget}` });
  }
  return out;
}
