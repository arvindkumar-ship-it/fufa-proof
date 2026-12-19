// Pure functions behind the Lambdas, so the whole pipeline can run on a laptop
// (scripts/pipeline-local.ts) and in AWS with the same code.

import {
  COMFORT, FEUD_MIN_DIST, bujurgCount, createScenario, dist, familyScore, feelsLike, fromOpenMeteo,
  heaterBoostAt, makePlan, plannedSize, runNight, seatNeed, hasWheelchair, stageSpares, checkPlan,
} from '../../engine';
import type { Metrics, Plan, RsvpPolicy, Scenario, Weather } from '../../engine';

export interface PlanRequest {
  scenarioSeed: number;
  heaterBudget: number;
  kanaat: Scenario['lawn']['kanaat'];
  city: string;
  date: string;
  nights: number;
}

export function scenarioFor(req: PlanRequest, weather?: Weather): Scenario {
  const sc = createScenario(req.scenarioSeed, weather);
  sc.heaterBudget = req.heaterBudget;
  sc.lawn.kanaat = { ...req.kanaat };
  return sc;
}

/** Everything the CP-SAT model needs, as plain integers (tenths). */
export interface SolverInput {
  families: { id: number; need: number; wheelchair: boolean; warmValue: number }[];
  tables: { id: number; cap: number; accessible: boolean }[];
  /** static[f][t]: score x10 for family f at table t, without the warmth term. */
  static: number[][];
  heaters: number[]; // spot ids
  /** boost[t][h]: heater h's boost at table t, tenths of a degree. */
  boost: number[][];
  /** needBoost[t]: tenths of a degree table t needs to reach the bujurg comfort line at 10:30 PM. */
  needBoost: number[];
  /** needBoostLate[t]: the same at 11:30 PM, when the night is colder. */
  needBoostLate: number[];
  heaterBudget: number;
  /** Feuding family index pairs and close table index pairs (distance < FEUD_MIN_DIST, incl. same table). */
  feuds: [number, number][];
  closeTables: [number, number][];
  hint: { assign: Record<number, number>; heaters: number[] };
  timeLimitSec: number;
}

const PLAN_MINUTE = 210;

export function buildSolverInput(sc: Scenario, hint: Plan): SolverInput {
  const fams = sc.families.filter((f) => plannedSize(f) > 0);
  const tables = sc.tables.filter((t) => !t.spare);
  const famIdx = new Map(fams.map((f, i) => [f.id, i]));
  const noHeat: never[] = [];
  const staticM = fams.map((f) =>
    tables.map((t) => {
      // familyScore with zero warmth margin leaves only the stage, side and noise terms.
      return Math.round(familyScore(f, t, 0) * 10);
    }),
  );
  const boost = tables.map((t) => sc.heaterSpots.map((h) => Math.round(heaterBoostAt(t.pos, [h]) * 10)));
  const needAt = (minute: number) =>
    tables.map((t) => {
      const base = feelsLike(t.pos, sc.lawn, sc.weather, minute, noHeat);
      return Math.max(0, Math.ceil((COMFORT.bujurg - base) * 10));
    });
  const needBoost = needAt(PLAN_MINUTE);
  const needBoostLate = needAt(PLAN_MINUTE + 60);
  const close: [number, number][] = [];
  tables.forEach((a, i) => tables.forEach((b, j) => { if (dist(a.pos, b.pos) < FEUD_MIN_DIST) close.push([i, j]); }));
  const feuds: [number, number][] = [];
  for (const [a, b] of sc.feuds) if (famIdx.has(a) && famIdx.has(b)) feuds.push([famIdx.get(a)!, famIdx.get(b)!]);
  return {
    families: fams.map((f) => ({
      id: f.id,
      need: seatNeed(f, plannedSize(f)),
      wheelchair: hasWheelchair(f),
      // Being at a warm table is worth 4 C of margin, as in the heuristic: bujurg x10, others x1, scaled x10.
      warmValue: Math.round((bujurgCount(f) * 10 + (f.members.length - bujurgCount(f))) * 4 * 10),
    })),
    tables: tables.map((t) => ({ id: t.id, cap: t.seats, accessible: t.accessible })),
    static: staticM,
    heaters: sc.heaterSpots.map((h) => h.id),
    boost,
    needBoost,
    needBoostLate,
    heaterBudget: sc.heaterBudget,
    feuds,
    closeTables: close,
    hint: { assign: hint.assign, heaters: hint.heaters },
    timeLimitSec: 20,
  };
}

export interface SolverOutput {
  status: string;
  assign: Record<number, number>;
  heaters: number[];
  objective: number;
  bound: number;
  wallMs: number;
}

/** Turn the solver's answer into a full Plan (planned sizes, staged spare chairs) and check it. */
export function finalizePlan(sc: Scenario, out: SolverOutput): { plan: Plan; violations: number } {
  const ps: Record<number, number> = {};
  for (const f of sc.families) ps[f.id] = plannedSize(f);
  const plan: Plan = {
    assign: out.assign,
    heaters: out.heaters,
    score: out.objective / 10,
    plannedSize: ps,
    spareAt: stageSpares(sc, sc.families, out.assign, ps),
    spareTables: [],
    solver: 'cp-sat',
  };
  return { plan, violations: checkPlan(sc, plan).length };
}

export const CONFIGS: { label: string; mode: 'noPlan' | 'plan'; rsvp: RsvpPolicy }[] = [
  { label: 'Bina plan', mode: 'noPlan', rsvp: 'none' },
  { label: 'Plan + poora re-plan', mode: 'plan', rsvp: 'naive' },
  { label: 'Plan + min-churn', mode: 'plan', rsvp: 'minChurn' },
];

/** One Map item: a batch of night seeds, all three setups on each. */
export function simulateBatch(sc: Scenario, plan: Plan, seeds: number[]): Metrics[][] {
  return CONFIGS.map((c) => seeds.map((s) => runNight(sc, { mode: c.mode, plan, runSeed: s, rsvpPolicy: c.rsvp })));
}

export function summarize(batches: Metrics[][][]) {
  return CONFIGS.map((c, i) => {
    const ms = batches.flatMap((b) => b[i]);
    const keys: (keyof Metrics)[] = ['elderColdMin', 'eldersColdOver30', 'feudIncidents', 'wheelchairBlocked', 'standingMin', 'familiesMoved', 'organiserBusyMin', 'avgMood'];
    const avg = Object.fromEntries(keys.map((k) => [k, ms.reduce((s, m) => s + Number(m[k]), 0) / ms.length]));
    return { label: c.label, nights: ms.length, avg, pNoColdElder: ms.filter((m) => m.eldersColdOver30 === 0).length / ms.length };
  });
}

/** Open-Meteo forecast for a city (only Bareilly and a few UP cities are mapped here). */
export const CITIES: Record<string, { lat: number; lon: number }> = {
  Bareilly: { lat: 28.37, lon: 79.43 },
  Lucknow: { lat: 26.85, lon: 80.95 },
  Kanpur: { lat: 26.45, lon: 80.33 },
  Delhi: { lat: 28.61, lon: 77.21 },
  Meerut: { lat: 28.98, lon: 77.71 },
};

export async function fetchForecast(city: string, date: string): Promise<Weather> {
  const c = CITIES[city] ?? CITIES.Bareilly;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${c.lat}&longitude=${c.lon}` +
    `&hourly=temperature_2m,wind_speed_10m,wind_direction_10m&timezone=Asia%2FKolkata&forecast_days=16`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`open-meteo ${res.status}`);
  const j = (await res.json()) as { hourly: Parameters<typeof fromOpenMeteo>[2] };
  return fromOpenMeteo(city, date, j.hourly);
}

export { makePlan };
