import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPlan, createScenario, makePlan, replan, runNight, Simulation, windChill, feelsLikeAir, exposure, makeLawn,
} from '../engine';

test('wind chill matches the published formula at -10 C, 20 km/h', () => {
  // Environment Canada table value: about -18 C.
  assert.ok(Math.abs(windChill(-10, 20) - -17.9) < 0.2);
  assert.equal(windChill(12, 20), 12); // undefined above 10 C
  assert.ok(feelsLikeAir(13, 10) < 13); // our extension keeps a draught penalty
});

test('windward open edge is draughtier than the middle, kanaat helps', () => {
  const lawn = makeLawn();
  const edge = exposure({ x: -29, z: 8 }, lawn, 270); // west wind, west edge
  const mid = exposure({ x: 0, z: 0 }, lawn, 270);
  assert.ok(edge > mid);
  const walled = exposure({ x: -29, z: 8 }, { ...lawn, kanaat: { ...lawn.kanaat, west: true } }, 270);
  assert.ok(walled < edge);
});

test('same seed, same night (deterministic)', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const a = runNight(sc, { mode: 'plan', plan, runSeed: 7, rsvpPolicy: 'minChurn' });
  const b = runNight(createScenario(42), { mode: 'plan', plan: makePlan(createScenario(42)), runSeed: 7, rsvpPolicy: 'minChurn' });
  assert.deepEqual(a, b);
});

test('plans break no hard rule on 20 different weddings', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const sc = createScenario(seed);
    const plan = makePlan(sc);
    assert.deepEqual(checkPlan(sc, plan), [], `seed ${seed}`);
    const { plan: p2, moves } = replan(sc, plan, sc.rsvpFamily, 'minChurn');
    assert.deepEqual(checkPlan(sc, p2), [], `re-plan seed ${seed}`);
    assert.ok(p2.assign[sc.rsvpFamily.id] !== undefined, `newcomers seated, seed ${seed}`);
    assert.ok(moves.length <= 3, `min-churn moves ${moves.length} on seed ${seed}`);
  }
});

test('min-churn re-plan changes at most two existing families', () => {
  const sc = createScenario(5);
  const plan = makePlan(sc);
  const { plan: p2 } = replan(sc, plan, sc.rsvpFamily, 'minChurn');
  const changed = Object.entries(plan.assign).filter(([f, t]) => p2.assign[Number(f)] !== t).length;
  assert.ok(changed <= 2, `changed ${changed}`);
});

test('the plan keeps bujurg warmer than self-seating', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  let base = 0;
  let ours = 0;
  for (let n = 1; n <= 5; n++) {
    base += runNight(sc, { mode: 'noPlan', runSeed: n, rsvpPolicy: 'none' }).elderColdMin;
    ours += runNight(sc, { mode: 'plan', plan, runSeed: n, rsvpPolicy: 'minChurn' }).elderColdMin;
  }
  assert.ok(ours < base * 0.5, `${ours} vs ${base}`);
});

test('the night ends at 1 AM and 400-ish guests came', () => {
  const sc = createScenario(42);
  const sim = new Simulation(sc, { mode: 'noPlan', runSeed: 1, rsvpPolicy: 'none' });
  sim.run();
  assert.ok(sim.t >= 360);
  assert.ok(sim.metrics.guestsArrived > 360 && sim.metrics.guestsArrived < 440);
});

// ---------- the player seats characters ----------
import { ROLE_NAMES } from '../engine';

function familyWithRole(sc: ReturnType<typeof createScenario>, role: string) {
  return sc.families.find((f) => f.members.some((m) => m.role === role))!;
}

test('every wedding has its named characters', () => {
  for (const seed of [1, 7, 42, 99]) {
    const sc = createScenario(seed);
    for (const role of ['fufa', 'bua', 'mausa-kanpur', 'mausa-agra', 'dada', 'nani', 'samdhi', 'dulhe-dada']) {
      assert.ok(familyWithRole(sc, role), `${ROLE_NAMES[role as keyof typeof ROLE_NAMES]} missing in seed ${seed}`);
    }
  }
});

test('a board set before the night is where the family sits', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const dada = familyWithRole(sc, 'dada');
  const sim = new Simulation(sc, { mode: 'plan', plan, runSeed: 3, rsvpPolicy: 'minChurn' });
  const ratings = sc.tables.filter((t) => !t.spare).map((t) => sim.rateTable(dada.id, t.id)).filter((r) => r.allowed && r.tableId !== plan.assign[dada.id]);
  const target = ratings.sort((a, b) => b.score - a.score)[0].tableId;
  const res = sim.playerSeat(dada.id, target);
  assert.ok(res.ok, res.text);
  assert.equal(plan.assign[dada.id] === target, false, 'caller plan is not changed');
  while (sim.famState(dada.id)!.phase !== 'seated' && !sim.done) sim.step();
  assert.equal(sim.famState(dada.id)!.table, target);
});

test('moving a seated family sends the organiser and they end up there', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const sim = new Simulation(sc, { mode: 'plan', plan, runSeed: 3, rsvpPolicy: 'none' });
  while (sim.t < 100) sim.step();
  const seated = sim.fams.find((f) => f.phase === 'seated' && f.table >= 0 && f.fam.members.length <= 4 && !f.fam.members.some((m) => m.wheelchair))!;
  const options = sc.tables.filter((t) => !t.spare && t.id !== seated.table).map((t) => sim.rateTable(seated.fam.id, t.id)).filter((r) => r.allowed);
  const target = options.find((r) => r.swapWith === undefined) ?? options[0];
  const res = sim.playerSeat(seated.fam.id, target.tableId);
  assert.ok(res.ok, res.text);
  const before = sim.metrics.familiesMoved;
  while (sim.t < 130 && sim.famState(seated.fam.id)!.table !== target.tableId) sim.step();
  assert.equal(sim.famState(seated.fam.id)!.table, target.tableId);
  const swappedSeated = target.swapWith !== undefined && sim.famState(target.swapWith)!.phase !== 'notYet';
  assert.equal(sim.metrics.familiesMoved, before + (swappedSeated ? 2 : 1));
});

test('refuses a full table and a wheelchair off the carpet', () => {
  const sc = createScenario(7);
  const plan = makePlan(sc);
  const sim = new Simulation(sc, { mode: 'plan', plan, runSeed: 1, rsvpPolicy: 'none' });
  const wcFam = sc.families.find((f) => f.members.some((m) => m.wheelchair))!;
  const offCarpet = sc.tables.find((t) => !t.accessible)!;
  const r = sim.playerSeat(wcFam.id, offCarpet.id);
  assert.equal(r.ok, false);
  assert.match(r.text, /Wheelchair/);
  // Without a plan nobody has a home table, so a full table cannot be swapped into.
  const free = new Simulation(sc, { mode: 'noPlan', runSeed: 1, rsvpPolicy: 'none' });
  const big = sc.families.filter((f) => f.members.length >= 6 && !f.members.some((m) => m.wheelchair)).slice(0, 2);
  const t = sc.tables.find((x) => !x.spare && x.accessible)!;
  assert.ok(free.playerSeat(big[0].id, t.id).ok);
  const second = free.playerSeat(big[1].id, t.id);
  assert.equal(second.ok, false);
  assert.match(second.text, /Jagah nahi/);
});

test('Fufa ji is happier at a better table and angrier when moved for nothing', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const fufa = familyWithRole(sc, 'fufa');
  const sim = new Simulation(sc, { mode: 'noPlan', runSeed: 5, rsvpPolicy: 'none' });
  while (sim.famState(fufa.id)!.phase !== 'seated' || sim.famState(fufa.id)!.table < 0) sim.step();
  const cur = sc.tables[sim.famState(fufa.id)!.table];
  const worse = sc.tables
    .filter((t) => !t.spare && t.stageDist > cur.stageDist + 5 && sim.rateTable(fufa.id, t.id).allowed)
    .sort((a, b) => b.stageDist - a.stageDist)[0];
  const meter0 = sim.fufaMeter;
  assert.ok(sim.playerSeat(fufa.id, worse.id).ok);
  while (sim.famState(fufa.id)!.table !== worse.id && sim.t < 300) sim.step();
  assert.ok(sim.fufaMeter >= meter0 + 30, `meter ${meter0} -> ${sim.fufaMeter}`);
  void plan;
});

test('a warm table at the back never promises Fufa ji a happy face', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const fufa = familyWithRole(sc, 'fufa');
  const sim = new Simulation(sc, { mode: 'plan', plan, runSeed: 12, rsvpPolicy: 'minChurn' });
  while (sim.t < 150) sim.step();
  const cur = sc.tables[sim.famState(fufa.id)!.table];
  let checked = 0;
  for (const t of sc.tables) {
    if (t.stageDist <= cur.stageDist + 3) continue;
    const r = sim.rateTable(fufa.id, t.id);
    if (!r.allowed) continue;
    checked++;
    assert.ok(!r.reasons.some((x) => x.includes('khush')), `Table ${t.id + 1}: ${r.reasons.join(' / ')}`);
  }
  assert.ok(checked > 0);
});

test('manual choices made before the night come back on a new night', () => {
  const sc = createScenario(42);
  const plan = makePlan(sc);
  const nani = familyWithRole(sc, 'nani');
  const t = sc.tables.find((x) => !x.spare && x.accessible && x.id !== plan.assign[nani.id])!;
  const sim = new Simulation(sc, { mode: 'plan', plan, runSeed: 2, rsvpPolicy: 'none', manual: { [nani.id]: t.id } });
  assert.ok(sim.reservedBy[t.id].has(nani.id));
  assert.ok(!sim.reservedBy[plan.assign[nani.id]].has(nani.id));
});
