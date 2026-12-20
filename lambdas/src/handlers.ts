// AWS Lambda handlers. Pipeline (Step Functions, see infra/plan.asl.json):
//   Prepare -> Solve (Python CP-SAT) -> Finalize -> Simulate (Map, 10 nights per item) -> Aggregate
// The API Lambda starts executions and serves results from DynamoDB.

import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { fixtureWeather, makePlan, checkPlan } from '../../engine';
import type { Metrics, Plan, Weather } from '../../engine';
import { CONFIGS, buildSolverInput, fetchForecast, finalizePlan, scenarioFor, simulateBatch } from './core';
import type { PlanRequest, SolverInput, SolverOutput } from './core';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const sfn = new SFNClient({});
const TABLE = process.env.TABLE ?? '';
const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN ?? '';
const NIGHTS_PER_ITEM = 10;

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'content-type': 'application/json',
};
const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({ statusCode, headers: cors, body: JSON.stringify(body) });

function cleanRequest(b: Partial<PlanRequest>): PlanRequest {
  const k = b.kanaat ?? { north: true, south: false, east: false, west: false };
  return {
    scenarioSeed: Number.isInteger(b.scenarioSeed) ? Number(b.scenarioSeed) : 42,
    heaterBudget: Math.min(12, Math.max(4, Number(b.heaterBudget ?? 8))),
    kanaat: { north: !!k.north, south: !!k.south, east: !!k.east, west: !!k.west },
    city: typeof b.city === 'string' ? b.city.slice(0, 40) : 'Bareilly',
    date: /^\d{4}-\d{2}-\d{2}$/.test(b.date ?? '') ? b.date! : new Date().toISOString().slice(0, 10),
    nights: Math.min(400, Math.max(20, Number(b.nights ?? 200))),
  };
}

// ---------- API (HTTP API routes) ----------
export async function api(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const route = `${event.requestContext.http.method} ${event.rawPath}`;
  try {
    if (event.requestContext.http.method === 'OPTIONS') return json(204, {});
    if (route === 'POST /plans') {
      let body: Partial<PlanRequest>;
      try {
        body = JSON.parse(event.body ?? '{}');
      } catch {
        return json(400, { error: 'body must be JSON' });
      }
      const req = cleanRequest(body);
      const planId = randomUUID();
      await ddb.send(new PutCommand({
        TableName: TABLE,
        Item: { pk: `plan#${planId}`, status: 'RUNNING', request: req, createdAt: Date.now(), ttl: Math.floor(Date.now() / 1000) + 7 * 86400 },
      }));
      await sfn.send(new StartExecutionCommand({ stateMachineArn: STATE_MACHINE_ARN, name: planId, input: JSON.stringify({ planId, request: req }) }));
      return json(202, { planId });
    }
    if (event.requestContext.http.method === 'GET' && event.rawPath.startsWith('/plans/')) {
      const planId = event.rawPath.split('/')[2];
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk: `plan#${planId}` } }));
      if (!r.Item) return json(404, { error: 'not found' });
      const { status, plan, summaries, weather, solveMs, winner, alternatives, error } = r.Item;
      return json(200, { status, plan, summaries, weather, solveMs, winner, alternatives, error });
    }
    if (route === 'GET /weather') {
      const city = event.queryStringParameters?.city ?? 'Bareilly';
      const date = event.queryStringParameters?.date ?? new Date().toISOString().slice(0, 10);
      return json(200, await cachedWeather(city, date));
    }
    return json(404, { error: `no route ${route}` });
  } catch (e) {
    return json(500, { error: (e as Error).message });
  }
}

async function cachedWeather(city: string, date: string): Promise<Weather> {
  if (!TABLE) {
    try {
      return await fetchForecast(city, date);
    } catch {
      return fixtureWeather(date);
    }
  }
  const pk = `weather#${city}#${date}`;
  const hit = await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk } }));
  if (hit.Item && hit.Item.ttl > Date.now() / 1000) return hit.Item.weather as Weather;
  let weather: Weather;
  try {
    weather = await fetchForecast(city, date);
  } catch {
    weather = fixtureWeather(date);
  }
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { pk, weather, ttl: Math.floor(Date.now() / 1000) + 3 * 3600 } }));
  return weather;
}

// ---------- Step Functions tasks ----------
interface PrepareIn { planId: string; request: PlanRequest }
export async function prepare(ev: PrepareIn) {
  const weather = await cachedWeather(ev.request.city, ev.request.date);
  const sc = scenarioFor(ev.request, weather);
  const t0 = Date.now();
  const heuristic = makePlan(sc);
  const solverInput: SolverInput = buildSolverInput(sc, heuristic);
  return { planId: ev.planId, request: ev.request, weather, heuristic, heuristicMs: Date.now() - t0, solverInput };
}

interface FinalizeIn {
  planId: string;
  request: PlanRequest;
  weather: Weather;
  heuristic: Plan;
  solverOutput?: SolverOutput | null;
}
export async function finalize(ev: FinalizeIn) {
  const sc = scenarioFor(ev.request, ev.weather);
  const candidates: Record<string, Plan> = { heuristic: ev.heuristic };
  let cpsat: { status: string; gapPct: number; wallMs: number; violations: number } | null = null;
  if (ev.solverOutput && Object.keys(ev.solverOutput.assign).length) {
    const { plan, violations } = finalizePlan(sc, ev.solverOutput);
    const o = ev.solverOutput;
    cpsat = { status: o.status, gapPct: o.bound ? (100 * (o.bound - o.objective)) / o.bound : 0, wallMs: o.wallMs, violations };
    if (violations === 0) candidates.cpsat = plan;
  }
  const seeds = Array.from({ length: ev.request.nights }, (_, i) => 10_000 + i);
  const items: { candidate: string; seeds: number[] }[] = [];
  for (const name of Object.keys(candidates)) {
    for (let i = 0; i < seeds.length; i += NIGHTS_PER_ITEM) items.push({ candidate: name, seeds: seeds.slice(i, i + NIGHTS_PER_ITEM) });
  }
  return { planId: ev.planId, request: ev.request, weather: ev.weather, candidates, cpsat, items };
}

type Partial3 = { candidate: string; configs: { sum: Record<string, number>; n: number; noColdNights: number }[] };
interface SimulateIn { request: PlanRequest; weather: Weather; candidates: Record<string, Plan>; item: { candidate: string; seeds: number[] } }
export async function simulate(ev: SimulateIn): Promise<Partial3> {
  const sc = scenarioFor(ev.request, ev.weather);
  const res = simulateBatch(sc, ev.candidates[ev.item.candidate], ev.item.seeds);
  return {
    candidate: ev.item.candidate,
    configs: res.map((ms) => {
      const sum: Record<string, number> = {};
      for (const m of ms) for (const [k, v] of Object.entries(m)) sum[k] = (sum[k] ?? 0) + Number(v);
      return { sum, n: ms.length, noColdNights: ms.filter((m) => m.eldersColdOver30 === 0).length };
    }),
  };
}

interface AggregateIn extends Omit<FinalizeIn, 'heuristic' | 'solverOutput'> {
  candidates: Record<string, Plan>;
  cpsat: unknown;
  results: Partial3[];
}
export async function aggregate(ev: AggregateIn) {
  const by: Record<string, { label: string; nights: number; avg: Partial<Record<keyof Metrics, number>>; pNoColdElder: number }[]> = {};
  for (const name of Object.keys(ev.candidates)) {
    const parts = ev.results.filter((r) => r.candidate === name);
    by[name] = CONFIGS.map((c, i) => {
      const n = parts.reduce((s, p) => s + p.configs[i].n, 0);
      const sum: Record<string, number> = {};
      for (const p of parts) for (const [k, v] of Object.entries(p.configs[i].sum)) sum[k] = (sum[k] ?? 0) + v;
      const avg = Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / n]));
      return { label: c.label, nights: n, avg, pNoColdElder: parts.reduce((s, p) => s + p.configs[i].noColdNights, 0) / n };
    });
  }
  // Pick the plan that does best in simulation with the min-churn policy.
  const cost = (name: string) => {
    const a = by[name][2].avg;
    return (a.elderColdMin ?? 0) + 50 * (a.feudIncidents ?? 0) + 200 * (a.wheelchairBlocked ?? 0) + 0.5 * (a.standingMin ?? 0);
  };
  const names = Object.keys(by).sort((a, b) => cost(a) - cost(b));
  const winner = names[0];
  const plan = ev.candidates[winner];
  const sc = scenarioFor(ev.request, ev.weather);
  if (!TABLE) return { planId: ev.planId, winner, summaries: by, costs: Object.fromEntries(names.map((n) => [n, cost(n)])) };
  await ddb.send(new UpdateCommand({
    TableName: TABLE,
    Key: { pk: `plan#${ev.planId}` },
    UpdateExpression: 'SET #s = :s, #plan = :p, #summaries = :sum, #weather = :w, #winner = :win, #alternatives = :alt, #violations = :v, #cpsat = :c',
    ExpressionAttributeNames: { '#s': 'status', '#plan': 'plan', '#summaries': 'summaries', '#weather': 'weather', '#winner': 'winner', '#alternatives': 'alternatives', '#violations': 'violations', '#cpsat': 'cpsat' },
    ExpressionAttributeValues: {
      ':s': 'SUCCEEDED',
      ':p': plan,
      ':sum': by[winner],
      ':w': ev.weather,
      ':win': winner,
      ':alt': Object.fromEntries(names.map((n) => [n, { cost: cost(n), summary: by[n] }])),
      ':v': checkPlan(sc, plan).length,
      ':c': ev.cpsat ?? null,
    },
  }));
  return { planId: ev.planId, winner };
}

export async function markFailed(ev: { planId: string; error?: { Error?: string; Cause?: string } }) {
  await ddb.send(new UpdateCommand({
    TableName: TABLE,
    Key: { pk: `plan#${ev.planId}` },
    UpdateExpression: 'SET #s = :s, #e = :e',
    ExpressionAttributeNames: { '#s': 'status', '#e': 'error' },
    ExpressionAttributeValues: { ':s': 'FAILED', ':e': `${ev.error?.Error ?? 'error'}: ${(ev.error?.Cause ?? '').slice(0, 300)}` },
  }));
  return ev;
}
