// Fuzz the engine: many weddings, settings and nights; check invariants every tick.
// Usage: npx tsx scripts/fuzz.ts [scenarios=8] [nights=2]
import { createScenario, makePlan, checkPlan, replan, Simulation, SEATS_PER_TABLE, Rng } from '../engine';
import type { RsvpPolicy } from '../engine';

const S = Number(process.argv[2] ?? 8);
const NIGHTS = Number(process.argv[3] ?? 2);
const problems = new Map<string, { n: number; example: string }>();
function bad(kind: string, example: string) {
  const p = problems.get(kind);
  if (p) p.n++;
  else problems.set(kind, { n: 1, example });
}

function checkSim(sim: Simulation, ctx: string) {
  const sc = sim.sc;
  const seen = new Map<number, string>();
  sc.tables.forEach((t) => {
    const ch = sim.chairs[t.id];
    for (let k = 0; k < SEATS_PER_TABLE; k++) {
      const v = ch[k];
      if (v === -1) continue;
      if (v === -3) {
        const prev = ch[(k + SEATS_PER_TABLE - 1) % SEATS_PER_TABLE];
        if (prev < 0 || !sim.people[prev]?.wheelchair) bad('held chair without wheelchair beside it', `${ctx} t${t.id} k${k}`);
        continue;
      }
      if (v < 0 || v >= sim.people.length) { bad('chair holds invalid value', `${ctx} t${t.id} k${k}=${v}`); continue; }
      if (seen.has(v)) bad('member in two chairs', `${ctx} m${v}`);
      seen.set(v, `t${t.id}k${k}`);
      if (sim.seatTable[v] !== t.id || sim.seatK[v] !== k) bad('chair/seat arrays disagree', `${ctx} m${v} chair t${t.id}k${k} seat t${sim.seatTable[v]}k${sim.seatK[v]}`);
    }
    for (const mi of sim.extra[t.id]) {
      if (seen.has(mi)) bad('member on chair and extra chair', `${ctx} m${mi}`);
      seen.set(mi, `extra t${t.id}`);
      if (sim.seatTable[mi] !== t.id || sim.seatK[mi] < 100) bad('extra chair/seat arrays disagree', `${ctx} m${mi}`);
    }
    if (t.spare && !sim.spareOn.has(t.id) && (ch.some((c) => c !== -1) || sim.extra[t.id].length)) bad('people at a spare table never set up', `${ctx} t${t.id}`);
  });
  for (let i = 0; i < sim.people.length; i++) {
    const k = sim.seatK[i];
    if (k >= 0 && k < SEATS_PER_TABLE && sim.chairs[sim.seatTable[i]]?.[k] !== i) bad('seat points to chair not holding member', `${ctx} m${i}`);
    if (!Number.isFinite(sim.x[i]) || !Number.isFinite(sim.z[i])) bad('NaN position', `${ctx} m${i}`);
    if (sim.visible[i] && (Math.abs(sim.x[i]) > sc.lawn.halfX + 0.5 || Math.abs(sim.z[i]) > sc.lawn.halfZ + 0.5)) bad('visible person outside lawn', `${ctx} m${i} (${sim.x[i].toFixed(1)},${sim.z[i].toFixed(1)}) fam ${sim.familyOfMember(i).fam.name} phase ${sim.familyOfMember(i).phase}`);
    if (!Number.isFinite(sim.coldMin[i])) bad('NaN cold minutes', `${ctx} m${i}`);
  }
  for (const fs of sim.fams) {
    if (fs.phase === 'gone') for (const mi of fs.members) if (sim.visible[mi]) bad('gone family still visible', `${ctx} ${fs.fam.name}`);
    if (fs.phase === 'gone') for (const mi of fs.members) if (sim.seatTable[mi] >= 0) bad('gone family still holds seats', `${ctx} ${fs.fam.name}`);
    if (!Number.isFinite(fs.mood)) bad('NaN mood', ctx);
  }
}

let nights = 0;
const t0 = Date.now();
const kanaats = [
  { north: true, south: false, east: false, west: false },
  { north: false, south: false, east: false, west: false },
  { north: true, south: true, east: true, west: true },
  { north: false, south: false, east: false, west: true },
];
for (let s = 1; s <= S; s++) {
  for (const hb of [4, 8, 12]) {
    const kan = kanaats[(s + hb) % kanaats.length];
    const sc = createScenario(s * 7 + hb);
    sc.heaterBudget = hb;
    sc.lawn.kanaat = { ...kan };
    let plan;
    try {
      plan = makePlan(sc);
    } catch (e) { bad('makePlan threw', `${s}/${hb}: ${(e as Error).stack}`); continue; }
    const v = checkPlan(sc, plan);
    if (v.length) bad('plan breaks a rule', `${s}/${hb}: ${JSON.stringify(v[0])}`);
    if (plan.heaters.length !== hb) bad('plan uses wrong heater count', `${s}/${hb}: ${plan.heaters.length}`);
    for (const pol of ['naive', 'minChurn'] as const) {
      const r = replan(sc, plan, sc.rsvpFamily, pol);
      const v2 = checkPlan(sc, r.plan);
      if (v2.length) bad(`${pol} re-plan breaks a rule`, `${s}/${hb}: ${JSON.stringify(v2[0])}`);
      if (r.plan.assign[sc.rsvpFamily.id] === undefined) bad(`${pol} re-plan leaves newcomers unseated`, `${s}/${hb}`);
      const lost = Object.keys(plan.assign).filter((f) => r.plan.assign[Number(f)] === undefined);
      if (lost.length && pol === 'minChurn') bad(`${pol} re-plan drops families that had a table`, `${s}/${hb}: ${lost.length} families`);
    }
    const setups: { mode: 'noPlan' | 'plan'; rsvp: RsvpPolicy }[] = [
      { mode: 'noPlan', rsvp: 'none' }, { mode: 'plan', rsvp: 'none' }, { mode: 'plan', rsvp: 'naive' }, { mode: 'plan', rsvp: 'minChurn' },
    ];
    for (const st of setups) {
      for (let n = 1; n <= NIGHTS; n++) {
        const ctx = `sc${s * 7 + hb} hb${hb} ${st.mode}/${st.rsvp} night${n}`;
        try {
          // A careless player: every 20 minutes, seat a random family at a random allowed table.
          const pr = new Rng(s * 1000 + hb * 10 + n);
          const manual: Record<number, number> = {};
          const sim = new Simulation(sc, { mode: st.mode, plan, runSeed: n * 13, rsvpPolicy: st.rsvp, manual });
          let tries = 0;
          let okMoves = 0;
          while (!sim.done) {
            sim.step();
            if (sim.tick % 240 === 1) {
              const fam = pr.pick(sim.fams);
              const opts = sc.tables.map((t) => sim.rateTable(fam.fam.id, t.id)).filter((r) => r.allowed);
              tries++;
              if (opts.length) {
                const res = sim.playerSeat(fam.fam.id, pr.pick(opts).tableId);
                if (res.ok) okMoves++;
                else bad('allowed table refused by playerSeat', `${ctx}: ${res.text}`);
              }
            }
            if (sim.tick % 6 === 0) checkSim(sim, `${ctx} ${sim.t.toFixed(1)}`);
          }
          if (tries > 5 && okMoves === 0) bad('player could not move anyone all night', ctx);
          const m = sim.metrics;
          for (const [k, val] of Object.entries(m)) if (typeof val === 'number' && (!Number.isFinite(val) || val < 0)) bad('bad metric', `${ctx} ${k}=${val}`);
          // Families that arrived but never got a table, and never left.
          const stuck = sim.fams.filter((f) => f.attending && f.phase === 'seated' && f.table < 0);
          if (stuck.length) bad('family arrived with no table and stays stuck all night', `${ctx}: ${stuck.map((f) => f.fam.name).join('; ')}`);
          const blockedEnd = sim.fams.filter((f) => f.phase === 'blocked');
          if (blockedEnd.length) bad('wheelchair family still blocked at 1 AM', `${ctx}: ${blockedEnd.map((f) => f.fam.name).join('; ')}`);
          const walkingForever = sim.fams.filter((f) => f.phase === 'walking' && f.goal !== 'exit');
          if (walkingForever.length > 3) bad('many families still walking at 1 AM', `${ctx}: ${walkingForever.length}`);
          nights++;
        } catch (e) {
          bad('simulation threw', `${ctx}: ${(e as Error).stack?.split('\n').slice(0, 3).join(' | ')}`);
        }
      }
    }
  }
}
console.log(`${nights} nights in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (!problems.size) console.log('NO PROBLEMS');
for (const [k, v] of problems) console.log(`[${v.n}x] ${k}\n      e.g. ${v.example}`);
