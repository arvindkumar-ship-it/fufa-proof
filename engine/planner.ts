// In-browser planner. The cloud path uses an exact CP-SAT model (solver/);
// this heuristic gives the same kind of plan in milliseconds, works offline,
// and is what the live re-plan uses.
//
// Hard rules (never broken):
//   capacity per table (a wheelchair takes 2 places)
//   wheelchair families only at tables on a carpeted aisle
//   feuding families at least FEUD_MIN_DIST metres apart
// Soft goals (weighted):
//   bujurg at warm tables (weight 10 per bujurg), everyone else likes warm too (1)
//   izzat: samdhi and Fufa ji close to the stage
//   ladkiwale on the north half, baraat on the south half
//   bujurg away from the DJ speakers

import { dist } from './layout';
import { VIP_ELDER_ROLES, bujurgCount, expectedSize, hasWheelchair, seatNeed } from './scenario';
import { COMFORT, feelsLike } from './thermal';
import type { Family, HeaterSpot, Move, Plan, Scenario, Table } from './types';

export const FEUD_MIN_DIST = 8;
/** Plan warmth at 10:30 PM, when the baraat has arrived and the air is cold. */
const PLAN_MINUTE = 210;

export const WEIGHTS = {
  bujurgWarm: 10,
  otherWarm: 1,
  samdhiStage: 40,
  fufaStage: 30,
  vipElderStage: 15,
  kareebiStage: 6,
  sideHalf: 2,
  bujurgNoise: 6,
};

export function plannedSize(f: Family): number {
  if (f.status === 'mushkil') return 0;
  return Math.max(1, Math.round(expectedSize(f)));
}

function warmMargin(t: Table, sc: Scenario, heaters: HeaterSpot[]): number {
  const fl = feelsLike(t.pos, sc.lawn, sc.weather, PLAN_MINUTE, heaters);
  return Math.max(-6, Math.min(4, fl - COMFORT.bujurg));
}

interface Ctx {
  sc: Scenario;
  fams: Family[];
  size: Map<number, number>;
  margin: Map<number, number>;
  tableById: Map<number, Table>;
  famById: Map<number, Family>;
  feudOf: Map<number, number[]>;
}

export function familyScore(f: Family, t: Table, margin: number): number {
  const b = bujurgCount(f);
  const others = f.members.length - b;
  let s = b * WEIGHTS.bujurgWarm * margin + others * WEIGHTS.otherWarm * margin;
  const stageW = 1 - t.stageDist / 55;
  if (f.tier === 'samdhi') s += WEIGHTS.samdhiStage * stageW;
  else if (f.members.some((m) => m.role === 'fufa')) s += WEIGHTS.fufaStage * stageW;
  else if (f.members.some((m) => m.role && VIP_ELDER_ROLES.includes(m.role))) s += WEIGHTS.vipElderStage * stageW;
  else if (f.tier === 'kareebi') s += WEIGHTS.kareebiStage * stageW;
  const wantSouth = f.side === 'baraat';
  if (wantSouth === t.pos.z > 0) s += WEIGHTS.sideHalf * f.members.length;
  s -= b * WEIGHTS.bujurgNoise * t.noise;
  return s;
}

function used(assign: Map<number, number>, ctx: Ctx, tableId: number, except?: number): number {
  let u = 0;
  for (const [fid, tid] of assign) {
    if (tid !== tableId || fid === except) continue;
    const f = ctx.famById.get(fid)!;
    u += seatNeed(f, ctx.size.get(fid)!);
  }
  return u;
}

function feasible(f: Family, t: Table, assign: Map<number, number>, ctx: Ctx, except?: number): boolean {
  const need = seatNeed(f, ctx.size.get(f.id)!);
  if (used(assign, ctx, t.id, except ?? f.id) + need > t.seats) return false;
  if (hasWheelchair(f) && !t.accessible) return false;
  for (const enemy of ctx.feudOf.get(f.id) ?? []) {
    const et = assign.get(enemy);
    if (et === undefined || enemy === except) continue;
    if (dist(ctx.tableById.get(et)!.pos, t.pos) < FEUD_MIN_DIST) return false;
  }
  return true;
}

function totalScore(assign: Map<number, number>, ctx: Ctx): number {
  let s = 0;
  for (const [fid, tid] of assign) {
    const f = ctx.famById.get(fid)!;
    s += familyScore(f, ctx.tableById.get(tid)!, ctx.margin.get(tid)!);
  }
  return s;
}

function makeCtx(sc: Scenario, fams: Family[], heaters: HeaterSpot[]): Ctx {
  const size = new Map<number, number>();
  for (const f of fams) size.set(f.id, f.lateRsvp ? f.members.length : plannedSize(f));
  const margin = new Map<number, number>();
  for (const t of sc.tables) margin.set(t.id, warmMargin(t, sc, heaters));
  const feudOf = new Map<number, number[]>();
  for (const [a, b] of sc.feuds) {
    feudOf.set(a, [...(feudOf.get(a) ?? []), b]);
    feudOf.set(b, [...(feudOf.get(b) ?? []), a]);
  }
  return {
    sc,
    fams,
    size,
    margin,
    tableById: new Map(sc.tables.map((t) => [t.id, t])),
    famById: new Map(fams.map((f) => [f.id, f])),
    feudOf,
  };
}

function priority(f: Family): number {
  return (
    (hasWheelchair(f) ? 1000 : 0) +
    (f.tier === 'samdhi' ? 500 : 0) +
    (f.members.some((m) => m.role) ? 300 : 0) +
    bujurgCount(f) * 50 +
    (f.tier === 'kareebi' ? 10 : 0) +
    f.members.length
  );
}

function greedySeat(ctx: Ctx, order: Family[], assign: Map<number, number>): void {
  for (const f of order) {
    if (ctx.size.get(f.id)! <= 0 || assign.has(f.id)) continue;
    let best: Table | null = null;
    let bestS = -Infinity;
    for (const t of ctx.sc.tables) {
      if (t.spare) continue;
      if (!feasible(f, t, assign, ctx)) continue;
      const s = familyScore(f, t, ctx.margin.get(t.id)!);
      if (s > bestS || (s === bestS && best && t.id < best.id)) {
        bestS = s;
        best = t;
      }
    }
    if (best) assign.set(f.id, best.id);
  }
}

function localSearch(ctx: Ctx, assign: Map<number, number>, rounds = 6): void {
  const fams = ctx.fams.filter((f) => assign.has(f.id));
  for (let round = 0; round < rounds; round++) {
    let improved = false;
    // Single moves.
    for (const f of fams) {
      const cur = ctx.tableById.get(assign.get(f.id)!)!;
      const curS = familyScore(f, cur, ctx.margin.get(cur.id)!);
      for (const t of ctx.sc.tables) {
        if (t.id === cur.id || t.spare) continue;
        const s = familyScore(f, t, ctx.margin.get(t.id)!);
        if (s <= curS + 1e-9) continue;
        if (!feasible(f, t, assign, ctx)) continue;
        assign.set(f.id, t.id);
        improved = true;
        break;
      }
    }
    // Pair swaps between tables.
    for (let i = 0; i < fams.length; i++) {
      for (let j = i + 1; j < fams.length; j++) {
        const a = fams[i];
        const b = fams[j];
        const ta = assign.get(a.id)!;
        const tb = assign.get(b.id)!;
        if (ta === tb) continue;
        const TA = ctx.tableById.get(ta)!;
        const TB = ctx.tableById.get(tb)!;
        const before =
          familyScore(a, TA, ctx.margin.get(ta)!) + familyScore(b, TB, ctx.margin.get(tb)!);
        const after =
          familyScore(a, TB, ctx.margin.get(tb)!) + familyScore(b, TA, ctx.margin.get(ta)!);
        if (after <= before + 1e-9) continue;
        assign.set(a.id, tb);
        assign.set(b.id, ta);
        if (feasible(a, TB, assign, ctx) && feasible(b, TA, assign, ctx)) {
          improved = true;
        } else {
          assign.set(a.id, ta);
          assign.set(b.id, tb);
        }
      }
    }
    if (!improved) break;
  }
}

/** Tent house default: spread the heaters evenly (farthest-point), ignoring who sits where. */
export function spreadHeaters(sc: Scenario, k = sc.heaterBudget): number[] {
  const spots = sc.heaterSpots;
  const centre = { x: -6, z: 0 };
  let first = spots[0];
  for (const s of spots) if (dist(s.pos, centre) < dist(first.pos, centre)) first = s;
  const chosen = [first];
  while (chosen.length < k) {
    let best = spots[0];
    let bestD = -1;
    for (const s of spots) {
      if (chosen.includes(s)) continue;
      const d = Math.min(...chosen.map((c) => dist(c.pos, s.pos)));
      if (d > bestD) {
        bestD = d;
        best = s;
      }
    }
    chosen.push(best);
  }
  return chosen.map((s) => s.id);
}

/** Pick K heater spots that warm the most demand-weighted tables. */
function chooseHeaters(sc: Scenario, demand: Map<number, number>): HeaterSpot[] {
  const chosen: HeaterSpot[] = [];
  const marg = (t: Table, hs: HeaterSpot[]) => warmMargin(t, sc, hs);
  for (let k = 0; k < sc.heaterBudget; k++) {
    let best: HeaterSpot | null = null;
    let bestGain = -Infinity;
    for (const s of sc.heaterSpots) {
      if (chosen.includes(s)) continue;
      const withS = [...chosen, s];
      let gain = 0;
      for (const t of sc.tables) {
        const w = demand.get(t.id) ?? 0;
        if (w === 0) continue;
        gain += w * (marg(t, withS) - marg(t, chosen));
      }
      if (gain > bestGain) {
        bestGain = gain;
        best = s;
      }
    }
    if (best) chosen.push(best);
  }
  return chosen;
}

function demandFrom(assign: Map<number, number>, ctx: Ctx): Map<number, number> {
  const d = new Map<number, number>();
  for (const [fid, tid] of assign) {
    const f = ctx.famById.get(fid)!;
    const b = bujurgCount(f);
    d.set(tid, (d.get(tid) ?? 0) + b * WEIGHTS.bujurgWarm + (f.members.length - b) * WEIGHTS.otherWarm);
  }
  return d;
}

/**
 * Stage spare chairs where overflow is likely: tables that are nearly full and
 * hold families who may bring more people than planned.
 */
export function stageSpares(sc: Scenario, fams: Family[], assign: Record<number, number>, ps: Record<number, number>): Record<number, number> {
  const risk = new Map<number, number>();
  const load = new Map<number, number>();
  const byId = new Map(fams.map((f) => [f.id, f]));
  for (const [fidS, tid] of Object.entries(assign)) {
    const f = byId.get(Number(fidS));
    if (!f) continue;
    const planned = ps[f.id] ?? 0;
    load.set(tid, (load.get(tid) ?? 0) + seatNeed(f, planned));
    const upside = Math.max(0, f.members.length + (f.bringsExtra ? 2 : 0) - planned);
    risk.set(tid, (risk.get(tid) ?? 0) + upside);
  }
  const want = sc.tables
    .filter((t) => !t.spare)
    .map((t) => ({ id: t.id, need: Math.max(0, (load.get(t.id) ?? 0) + 0.5 * (risk.get(t.id) ?? 0) - t.seats) }))
    .filter((x) => x.need > 0)
    .sort((a, b) => b.need - a.need || a.id - b.id);
  const out: Record<number, number> = {};
  let left = Math.floor(sc.spareChairs / 2); // keep half at the gate for surprises
  for (const pass of [1, 2]) {
    for (const w of want) {
      if (left <= 0) break;
      if (pass === 2 && w.need < 1.5) continue;
      out[w.id] = (out[w.id] ?? 0) + 1;
      left--;
    }
  }
  return out;
}

/** Full plan: choose heaters and seat every expected family. */
export function makePlan(sc: Scenario, families: Family[] = sc.families): Plan {
  // Start: demand favours tables near the stage and on carpeted aisles.
  let demand = new Map<number, number>();
  for (const t of sc.tables) if (!t.spare) demand.set(t.id, 1 + (t.accessible ? 0.5 : 0) + (1 - t.stageDist / 55));
  let heaters = chooseHeaters(sc, demand);
  let assign = new Map<number, number>();
  const order = [...families].sort((a, b) => priority(b) - priority(a) || a.id - b.id);
  for (let iter = 0; iter < 3; iter++) {
    const ctx = makeCtx(sc, families, heaters);
    assign = new Map();
    greedySeat(ctx, order, assign);
    localSearch(ctx, assign);
    demand = demandFrom(assign, ctx);
    const next = chooseHeaters(sc, demand);
    if (next.map((h) => h.id).join() === heaters.map((h) => h.id).join()) break;
    heaters = next;
  }
  const ctx = makeCtx(sc, families, heaters);
  const out: Record<number, number> = {};
  for (const [f, t] of assign) out[f] = t;
  const ps: Record<number, number> = {};
  for (const f of families) ps[f.id] = ctx.size.get(f.id)!;
  return {
    assign: out,
    heaters: heaters.map((h) => h.id),
    score: totalScore(assign, ctx),
    plannedSize: ps,
    spareAt: stageSpares(sc, families, out, ps),
    spareTables: [],
    solver: 'heuristic',
  };
}

/** Cost, in score units, of asking a family that is already seated to get up and move. */
export const MOVE_COST = { seated: 60, notArrived: 2, fufa: 400, spareTable: 20 };

/**
 * Re-plan for a family that calls late.
 *  naive:     re-solve everything from scratch (what a planner without memory does)
 *  minChurn:  keep the plan, find the cheapest way to fit the newcomers,
 *             allowing at most one other family to move
 */
export function replan(
  sc: Scenario,
  prev: Plan,
  newcomer: Family,
  policy: 'naive' | 'minChurn',
  seatedIds: Set<number> = new Set(),
): { plan: Plan; moves: Move[] } {
  const fams = [...sc.families, newcomer];
  if (policy === 'naive') {
    const plan = makePlan(sc, fams);
    const moves: Move[] = [];
    for (const f of fams) {
      const to = plan.assign[f.id];
      const from = f.id === newcomer.id ? null : prev.assign[f.id] ?? null;
      // A family that had a table and has none in the new plan loses its board (to = -1).
      if (to === undefined) {
        if (from !== null) moves.push({ familyId: f.id, from, to: -1 });
        continue;
      }
      if (from !== to) moves.push({ familyId: f.id, from, to });
    }
    return { plan, moves };
  }

  const heaters = prev.heaters.map((id) => sc.heaterSpots[id]);
  const ctx = makeCtx(sc, fams, heaters);
  const assign = new Map<number, number>(Object.entries(prev.assign).map(([f, t]) => [Number(f), t]));
  const spareOn = new Set(prev.spareTables ?? []);
  const tableCost = (t: Table) => (t.spare && !spareOn.has(t.id) ? MOVE_COST.spareTable : 0);
  const moveCostOf = (g: Family) =>
    g.members.some((m) => m.role === 'fufa') ? MOVE_COST.fufa : seatedIds.has(g.id) ? MOVE_COST.seated : MOVE_COST.notArrived;

  let bestCost = Infinity;
  let bestMoves: Move[] = [];
  let bestAssign: Map<number, number> | null = null;

  // Option A: the newcomers fit somewhere (maybe at a spare table) without moving anyone.
  for (const t of sc.tables) {
    if (!feasible(newcomer, t, assign, ctx)) continue;
    const cost = tableCost(t) - familyScore(newcomer, t, ctx.margin.get(t.id)!);
    if (cost < bestCost) {
      bestCost = cost;
      const a = new Map(assign);
      a.set(newcomer.id, t.id);
      bestAssign = a;
      bestMoves = [{ familyId: newcomer.id, from: null, to: t.id }];
    }
  }

  // Option B: move one or two families from table t to table u, then seat the newcomers at t.
  for (const t of sc.tables) {
    if (t.spare) continue;
    const here = [...assign].filter(([, tid]) => tid === t.id).map(([fid]) => ctx.famById.get(fid)!);
    const groups: Family[][] = [];
    for (let i = 0; i < here.length; i++) {
      groups.push([here[i]]);
      for (let j = i + 1; j < here.length; j++) groups.push([here[i], here[j]]);
    }
    for (const group of groups) {
      for (const u of sc.tables) {
        if (u.id === t.id) continue;
        const a = new Map(assign);
        let ok = true;
        for (const g of group) {
          a.set(g.id, u.id);
          if (!feasible(g, u, a, ctx)) ok = false;
        }
        if (!ok || !feasible(newcomer, t, a, ctx)) continue;
        a.set(newcomer.id, t.id);
        let cost = tableCost(u) - familyScore(newcomer, t, ctx.margin.get(t.id)!);
        for (const g of group) {
          cost += moveCostOf(g) + familyScore(g, t, ctx.margin.get(t.id)!) - familyScore(g, u, ctx.margin.get(u.id)!);
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestAssign = a;
          bestMoves = [
            ...group.map((g) => ({ familyId: g.id, from: t.id, to: u.id })),
            { familyId: newcomer.id, from: null, to: t.id },
          ];
        }
      }
    }
  }

  const out: Record<number, number> = {};
  for (const [f, t] of bestAssign ?? assign) out[f] = t;
  const ps: Record<number, number> = { ...prev.plannedSize, [newcomer.id]: newcomer.members.length };
  return {
    plan: {
      assign: out,
      heaters: prev.heaters,
      score: totalScore(bestAssign ?? assign, ctx),
      plannedSize: ps,
      spareAt: prev.spareAt,
      spareTables: [
        ...new Set([
          ...(prev.spareTables ?? []),
          ...[...(bestAssign ?? assign).values()].filter((tid) => ctx.tableById.get(tid)?.spare),
        ]),
      ],
      solver: prev.solver,
    },
    moves: bestMoves,
  };
}
