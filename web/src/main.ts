import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  COMFORT,
  DT_SEC,
  NIGHT_MIN,
  SEATS_PER_TABLE,
  Simulation,
  chairPos,
  chairYaw,
  checkPlan,
  clock,
  compassWord,
  createScenario,
  feelsLike,
  fixtureWeather,
  makePlan,
  runNight,
  weatherAt,
  windwardEdges,
  CHAIR_RADIUS,
} from '../../engine';
import type { Metrics, Plan, RsvpPolicy, Scenario, Weather } from '../../engine';
import { HEATMAP_SIZE, THEMES, buildWorld, heatColor, setTableVisible, type Theme } from './scene';
import type { World } from './scene';
import { Crowd, Markers, makeCouple, setLabelTheme } from './people';
import { API_URL, cloudPlan, fetchWeather } from './api';
import { Seating, closePanelsOnPhone } from './seating';
import { ROLE_NAMES } from '../../engine/scenario';
import type { NightSummary } from './api';

const SCENARIO_SEED = 42;
// Night shown in the 3D view. Night 12 sits close to the 200-night averages
// (Bina plan: feuds + a stuck wheelchair; plan: none), so one demo night is a fair sample.
const DEMO_NIGHT = 12;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- renderer, camera ----------
const canvas = $<HTMLCanvasElement>('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 6;
controls.maxDistance = 120;

const CAMS: Record<string, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [-31, 27, 31], target: [-3, 0, 1] },
  gate: { pos: [-40, 8, 12], target: [-26, 1.5, 0] },
  heater: { pos: [-14, 9, 16], target: [-6, 1, 6] },
  stage: { pos: [6, 9, 14], target: [24, 2, 0] },
  top: { pos: [0, 70, 0.01], target: [0, 0, 0] },
};
let camTween: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; t: number } | null = null;
function goCam(name: string, instant = false) {
  const c = CAMS[name];
  const to = new THREE.Vector3(...c.pos);
  const tTo = new THREE.Vector3(...c.target);
  if (instant) {
    camera.position.copy(to);
    controls.target.copy(tTo);
    return;
  }
  camTween = { from: camera.position.clone(), to, tFrom: controls.target.clone(), tTo, t: 0 };
}

function focusOn(x: number, z: number) {
  // Portrait screens see less sideways, so stand further back.
  const k = camera.aspect < 1 ? 2.4 : 1;
  camTween = {
    from: camera.position.clone(),
    to: new THREE.Vector3(x - 9 * k, 11 * k, z + 12 * k),
    tFrom: controls.target.clone(),
    tTo: new THREE.Vector3(x, 0.6, z),
    t: 0,
  };
}

// ---------- state ----------
let weather: Weather = fixtureWeather();
let sc: Scenario;
let world: World;
let crowd: Crowd;
let markers: Markers;
let plan: Plan | null = null;
let planStale = true;
let sim: Simulation;
let playing = false;
let speed = 4; // simulated minutes per real second
let accum = 0;
let cold = new Uint8Array(0);
let lastMinute = -1;
let lastEvent = 0;
let mode: 'noPlan' | 'plan' = 'plan';
let rsvp: RsvpPolicy = 'minChurn';
let shownEnd = false;
const kanaat = { north: true, south: false, east: false, west: false };
const seating = new Seating({
  sim: () => sim,
  scenario: () => sc,
  world: () => world,
  camera,
  focus: focusOn,
  changed: () => {
    refreshMinute(true);
    updateHud();
    seating.minute();
  },
});
let heaterBudget = 8;

// ---------- theme: gulabi din / marigold raat ----------
let theme: Theme = 'din';
try {
  const saved = localStorage.getItem('fufa-theme');
  if (saved === 'din' || saved === 'raat') theme = saved;
} catch {
  /* storage unavailable: keep the default */
}

/** Build the 3D venue, guests, couple and markers for the current theme. */
function buildScene() {
  setLabelTheme(theme);
  document.body.classList.toggle('raat', theme === 'raat');
  renderer.toneMappingExposure = THEMES[theme].exposure;
  world = buildWorld(scene, sc, theme);
  crowd = new Crowd(world.root);
  world.root.add(makeCouple(sc.lawn.stage));
  markers = new Markers(world.root);
  seating.attach();
  document.querySelectorAll('#theme button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.v === theme));
}

/** Switch theme without restarting the night: rebuild only the 3D world, keep the simulation. */
function applyTheme(t: Theme) {
  if (t === theme) return;
  theme = t;
  try {
    localStorage.setItem('fufa-theme', t);
  } catch {
    /* not saved: fine */
  }
  scene.remove(world.root);
  world.root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
    }
  });
  buildScene();
  for (const k of Object.keys(world.kanaat) as (keyof typeof kanaat)[]) world.kanaat[k].visible = kanaat[k];
  for (const t2 of sc.tables) if (t2.spare) setTableVisible(world, t2, false);
  spareShown.clear();
  world.heatmap.visible = $<HTMLInputElement>('heatmap').checked;
  crowd.setup(sim, theme);
  seating.newNight();
  refreshMinute(true);
  updateHud();
}

function buildScenario(): Scenario {
  const s = createScenario(SCENARIO_SEED, weather);
  s.heaterBudget = heaterBudget;
  s.lawn.kanaat = { ...kanaat };
  return s;
}

function init() {
  sc = buildScenario();
  buildScene();
  for (const t of sc.tables) if (t.spare) setTableVisible(world, t, false);
  goCam('overview', true);
  newNight();
  updateKanaatHint();
  updatePlanStatus();
}

function newNight(runSeed = DEMO_NIGHT) {
  sc.heaterBudget = heaterBudget;
  sc.lawn.kanaat = { ...kanaat };
  if (mode === 'plan' && (!plan || planStale)) {
    plan = makePlan(sc);
    planStale = false;
    updatePlanStatus(`Local plan (browser): ${Object.keys(plan.assign).length} families, ${plan.heaters.length} heater`);
  }
  sim = new Simulation(sc, {
    mode,
    plan: plan ?? undefined,
    runSeed,
    rsvpPolicy: mode === 'plan' ? rsvp : 'none',
    manual: Object.fromEntries(seating.overrides),
  });
  crowd.setup(sim, theme);
  seating.newNight();
  markers.reset();
  cold = new Uint8Array(sim.people.length);
  lastMinute = -1;
  lastEvent = 0;
  accum = 0;
  shownEnd = false;
  $('tooltip').style.display = 'none'; // it described the old night
  $('ticker').innerHTML = '';
  for (const t of sc.tables) if (t.spare) setTableVisible(world, t, false);
  for (const k of Object.keys(world.kanaat) as (keyof typeof kanaat)[]) world.kanaat[k].visible = kanaat[k];
  refreshMinute(true);
  updateHud();
}

// ---------- once per simulated minute ----------
const spareShown = new Set<number>();
function refreshMinute(force = false) {
  const minute = Math.floor(sim.t);
  if (!force && minute === lastMinute) return;
  lastMinute = minute;
  const on = sim.heaterSpotsOn();

  // Heaters.
  world.heaters.forEach((h, id) => {
    const used = sim.activeHeaters.includes(id);
    h.group.visible = used;
    const burning = sim.isHeaterOn(id);
    h.flame.visible = burning;
    h.glow.visible = burning;
    h.light.intensity = burning ? 14 : 0;
  });

  // Reserved boards (plan mode): pink for ladkiwale, blue for baraat.
  const m4 = new THREE.Matrix4();
  sc.tables.forEach((t, i) => {
    const res = sim.reservedBy[t.id];
    if (sim.plan && res.size) {
      const fid = [...res][0];
      const side = fid === sc.rsvpFamily.id ? 'ladkiwale' : sc.families.find((f) => f.id === fid)?.side;
      m4.makeTranslation(t.pos.x, 0, t.pos.z);
      world.boards.setColorAt(i, new THREE.Color(side === 'baraat' ? '#64b5f6' : '#f48fb1'));
    } else m4.makeScale(0, 0, 0);
    world.boards.setMatrixAt(i, m4);
  });
  world.boards.instanceMatrix.needsUpdate = true;
  if (world.boards.instanceColor) world.boards.instanceColor.needsUpdate = true;

  // Chairs cleared for a wheelchair; extra and staged chairs.
  const q = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  const none = new THREE.Vector3(0, 0, 0);
  let extraN = 0;
  sc.tables.forEach((t) => {
    if (t.spare && !sim.spareOn.has(t.id)) return;
    for (let k = 0; k < SEATS_PER_TABLE; k++) {
      const p = chairPos(t, k);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), chairYaw(k) + Math.PI);
      const held = sim.chairs[t.id][k] === -3;
      m4.compose(new THREE.Vector3(p.x, 0, p.z), q, held ? none : one);
      world.chairs.setMatrixAt(t.id * SEATS_PER_TABLE + k, m4);
    }
    const nExtra = sim.extra[t.id].length + sim.staged[t.id];
    for (let e = 0; e < nExtra && extraN < 64; e++) {
      const a = (e / 6) * Math.PI * 2 + 0.3;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a - Math.PI / 2 + Math.PI);
      m4.compose(new THREE.Vector3(t.pos.x + Math.cos(a) * (CHAIR_RADIUS + 0.85), 0, t.pos.z + Math.sin(a) * (CHAIR_RADIUS + 0.85)), q, one);
      world.extraChairs.setMatrixAt(extraN++, m4);
    }
  });
  world.extraChairs.count = extraN;
  world.extraChairs.instanceMatrix.needsUpdate = true;
  world.chairs.instanceMatrix.needsUpdate = true;
  for (const t of sc.tables) {
    if (t.spare && sim.spareOn.has(t.id) && !spareShown.has(t.id)) {
      setTableVisible(world, t, true);
      spareShown.add(t.id);
    }
  }
  if (force) spareShown.clear();

  // Who is cold right now (for the breath puffs).
  for (let i = 0; i < sim.people.length; i++) {
    if (!sim.visible[i]) {
      cold[i] = 0;
      continue;
    }
    const fl = feelsLike({ x: sim.x[i], z: sim.z[i] }, sc.lawn, sc.weather, sim.t, on);
    cold[i] = fl < COMFORT[sim.people[i].age] ? 1 : 0;
  }

  // Kohra after 11:30 PM (assumption: typical UP winter fog builds late at night).
  const fogF = Math.max(0, Math.min(1, (sim.t - 270) / 90));
  world.fog.density = 0.006 + fogF * 0.016;

  if (world.heatmap.visible) paintHeatmap();
  seating.minute();
}

function paintHeatmap() {
  const { w, h } = HEATMAP_SIZE;
  const data = world.heatTex.image.data as Uint8Array;
  const on = sim.heaterSpotsOn();
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = -sc.lawn.halfX + ((i + 0.5) / w) * sc.lawn.halfX * 2;
      const z = sc.lawn.halfZ - ((j + 0.5) / h) * sc.lawn.halfZ * 2;
      const c = heatColor(feelsLike({ x, z }, sc.lawn, sc.weather, sim.t, on));
      const o = (j * w + i) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 200;
    }
  }
  world.heatTex.needsUpdate = true;
}

// ---------- HUD ----------
function fmt(n: number) {
  return Math.round(n).toLocaleString('en-IN');
}

function updateHud() {
  $('clock').textContent = clock(sim.t);
  const w = weatherAt(sc.weather, sim.t);
  const fog = sim.t > 300 ? ' · kohra' : '';
  $('weather').textContent = `${w.tempC.toFixed(1)}°C · hawa ${compassWord(w.windFromDeg)} ${Math.round(w.windKmh)} km/h${fog}`;
  const fm = Math.min(100, sim.fufaMeter);
  $('fufa-fill').style.width = `${fm}%`;
  $('fufa-value').textContent = sim.metrics.fufaLeft ? 'Fufa ji ruth ke chale gaye!' : `${Math.round(fm)}%`;
  const m = sim.metrics;
  const set = (k: keyof Metrics, v: number, badAbove = 0) => {
    const el = document.querySelector(`.metric[data-k="${k}"]`) as HTMLElement;
    el.querySelector('b')!.textContent = fmt(v);
    el.classList.toggle('bad', v > badAbove);
    el.classList.toggle('good', v <= badAbove);
  };
  set('elderColdMin', m.elderColdMin, 600);
  let over30 = 0;
  for (let i = 0; i < sim.people.length; i++) if (sim.people[i].age === 'bujurg' && sim.coldMin[i] > 30) over30++;
  set('eldersColdOver30', over30, 2);
  set('feudIncidents', m.feudIncidents);
  set('wheelchairBlocked', m.wheelchairBlocked);
  set('standingMin', m.standingMin, 60);
  set('familiesMoved', m.familiesMoved, 3);
  const g = document.querySelector('.metric[data-k="guestsArrived"] b')!;
  g.textContent = fmt(m.guestsArrived);
  // Ticker.
  const tk = $('ticker');
  while (lastEvent < sim.events.length) {
    const e = sim.events[lastEvent++];
    if (e.kind === 'arrive' || e.kind === 'leave' || e.kind === 'heater-back') continue;
    const d = document.createElement('div');
    d.className = `ev-${e.kind}`;
    d.textContent = e.text;
    tk.prepend(d);
    while (tk.children.length > 6) tk.lastChild!.remove();
  }
  $('btn-play').textContent = playing ? '❚❚ Roko' : sim.done ? '▶ Phir se' : '▶ Shuru';
  $('solver-note').textContent =
    mode === 'plan'
      ? `Plan: ${plan?.solver === 'cp-sat' ? 'CP-SAT (cloud)' : 'heuristic (browser)'} · heater ${sim.activeHeaters.length}`
      : 'Bina plan: tent wale ne heater barabar doori pe lagaye';
}

let lastPlanText = '';
function updatePlanStatus(text?: string) {
  const el = $('plan-status');
  if (mode === 'noPlan') {
    el.textContent = 'Bina plan mode: log jahan jagah mile wahan baithenge.';
    return;
  }
  if (!text && !planStale && lastPlanText) text = lastPlanText;
  if (text) {
    lastPlanText = text;
    const v = plan ? checkPlan(sc, plan).length : 0;
    el.innerHTML = `${text}<br>Checker: <b style="color:${v ? '#ff5252' : '#3cc6b8'}">${v} rule toote</b> · wheelchair, Mausa ji, capacity`;
    return;
  }
  el.textContent = planStale ? 'Plan abhi bana nahi (ya settings badli). "Plan banao" dabao.' : 'Plan ready.';
}

function updateKanaatHint() {
  const w = weatherAt(sc.weather, 210);
  const names = { north: 'Uttar', south: 'Dakshin', east: 'Purab', west: 'Pashchim' } as const;
  const edges = windwardEdges(w.windFromDeg);
  const open = edges.filter((e) => !kanaat[e]);
  const from = `Hawa ${compassWord(w.windFromDeg)} se aa rahi hai (10:30 PM).`;
  $('kanaat-hint').textContent = open.length
    ? `${from} ${open.map((e) => names[e]).join(' aur ')} kinare pe kanaat lagao, draught kam hoga.`
    : `${from} ${edges.map((e) => names[e]).join(' aur ')} kinare pe kanaat lagi hai.`;
}

// ---------- tooltip ----------
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2();
/** Member index of the guest under the pointer, or null. */
function personUnder(clientX: number, clientY: number): number | null {
  mouse.x = (clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(clientY / window.innerHeight) * 2 + 1;
  ray.setFromCamera(mouse, camera);
  // People move, so the instanced meshes' bounding spheres must be recomputed before picking.
  for (const m of crowd.pickables) m.computeBoundingSphere();
  const hits = ray.intersectObjects(crowd.pickables, false);
  const hit = hits.find((h) => h.instanceId !== undefined && sim.visible[h.instanceId!]);
  return hit ? hit.instanceId! : null;
}

// A click (not a drag of the camera) picks a guest or a table.
let downAt: { x: number; y: number } | null = null;
canvas.addEventListener('pointerdown', (ev) => {
  downAt = { x: ev.clientX, y: ev.clientY };
});
canvas.addEventListener('pointerup', (ev) => {
  if (!downAt || ev.button !== 0) return;
  const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
  downAt = null;
  if (moved > 6) return;
  const person = personUnder(ev.clientX, ev.clientY);
  seating.click(mouse.clone(), person);
  $('tooltip').style.display = 'none';
});

canvas.addEventListener('pointerleave', () => {
  $('tooltip').style.display = 'none';
});

canvas.addEventListener('pointermove', (ev) => {
  const tip = $('tooltip');
  const i0 = personUnder(ev.clientX, ev.clientY);
  if (i0 === null) {
    const html = seating.hover(mouse.clone());
    if (html) {
      tip.innerHTML = html;
      tip.style.display = 'block';
      tip.style.left = `${ev.clientX + 14}px`;
      tip.style.top = `${ev.clientY + 14}px`;
    } else tip.style.display = 'none';
    return;
  }
  const i = i0;
  const p = sim.people[i];
  const fs = sim.familyOfMember(i);
  const t = sim.seatTable[i];
  const fl = feelsLike({ x: sim.x[i], z: sim.z[i] }, sc.lawn, sc.weather, sim.t, sim.heaterSpotsOn());
  const role = p.role ? ` · <b>${ROLE_NAMES[p.role]}</b>` : '';
  const age = { bujurg: 'bujurg', adult: 'adult', bachcha: 'bachcha' }[p.age] + (p.wheelchair ? ' · wheelchair' : '');
  tip.innerHTML = `<b>${fs.fam.name}</b>${role}<br>${age} · ${fs.fam.side}<br>${
    t >= 0 ? `Table ${t + 1}` : 'chal rahe hain'
  } · feels-like ${fl.toFixed(1)}°C<br>Thand mein: ${Math.round(sim.coldMin[i])} min · mood ${Math.round(fs.mood)}<br><i>Click: is family ko chuno</i>`;
  tip.style.display = 'block';
  tip.style.left = `${ev.clientX + 14}px`;
  tip.style.top = `${ev.clientY + 14}px`;
});

// ---------- controls ----------
function seg(id: string, onPick: (v: string) => void) {
  const root = $(id);
  root.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      root.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      onPick(b.dataset.v!);
    }),
  );
}
seg('mode', (v) => {
  mode = v as typeof mode;
  playing = false;
  newNight();
  updatePlanStatus();
});
seg('rsvp', (v) => {
  rsvp = v as RsvpPolicy;
  playing = false;
  newNight();
});
seg('speed', (v) => (speed = Number(v)));
seg('theme', (v) => applyTheme(v as Theme));
seg('cams', (v) => {
  closePanelsOnPhone();
  goCam(v);
});

$('heaters').addEventListener('input', (e) => {
  heaterBudget = Number((e.target as HTMLInputElement).value);
  $('heaters-v').textContent = String(heaterBudget);
  planStale = true;
  updatePlanStatus();
});
document.querySelectorAll<HTMLInputElement>('.kanaat input').forEach((cb) =>
  cb.addEventListener('change', () => {
    kanaat[cb.dataset.edge as keyof typeof kanaat] = cb.checked;
    planStale = true;
    sc.lawn.kanaat = { ...kanaat };
    for (const k of Object.keys(world.kanaat) as (keyof typeof kanaat)[]) world.kanaat[k].visible = kanaat[k];
    updateKanaatHint();
    updatePlanStatus();
    if (world.heatmap.visible) paintHeatmap();
  }),
);
$('heatmap').addEventListener('change', (e) => {
  world.heatmap.visible = (e.target as HTMLInputElement).checked;
  if (world.heatmap.visible) paintHeatmap();
});

$('btn-plan').addEventListener('click', async () => {
  sc.heaterBudget = heaterBudget;
  sc.lawn.kanaat = { ...kanaat };
  const btn = $<HTMLButtonElement>('btn-plan');
  btn.disabled = true;
  playing = false;
  let used = 'local';
  if (API_URL) {
    updatePlanStatus('Cloud pe plan ban raha hai (Step Functions → CP-SAT → 200 raatein)...');
    const r = await cloudPlan(
      { scenarioSeed: SCENARIO_SEED, heaterBudget, kanaat, city: weather.city, date: weather.date, nights: 200 },
      (s) => updatePlanStatus(s),
    );
    if (r?.status === 'SUCCEEDED' && r.plan) {
      plan = r.plan;
      used = 'cloud';
      planStale = false;
      if (r.summaries) showSummaries(r.summaries, 'Cloud: 200 raatein, Step Functions Map');
      updatePlanStatus(
        `Cloud plan · simulation mein jeeta: ${r.winner === 'cpsat' ? 'CP-SAT' : 'heuristic'} · ${Object.keys(plan.assign).length} families`,
      );
    }
  }
  if (used === 'local') {
    const t0 = performance.now();
    plan = makePlan(sc);
    planStale = false;
    updatePlanStatus(`Local plan (browser): ${Object.keys(plan.assign).length} families, ${plan.heaters.length} heater, ${Math.round(performance.now() - t0)} ms`);
  }
  mode = 'plan';
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.v === 'plan'));
  newNight();
  btn.disabled = false;
  // On a phone the controls cover the lawn: close them so the new plan (boards, heaters) is visible.
  closePanelsOnPhone();
  const broken = checkPlan(sc, plan!).length;
  seating.toast(
    `Plan ban gaya: ${Object.keys(plan!.assign).length} families ko table mili, ${plan!.heaters.length} heater lage` +
      (broken ? ` · ${broken} rule toote!` : ' · koi rule nahi toota'),
    broken === 0,
  );
  goCam('overview');
});

$('btn-play').addEventListener('click', () => {
  if (sim.done) newNight();
  playing = !playing;
  if (playing) closePanelsOnPhone(); // watch the night, not the controls
  updateHud();
});
$('btn-reset').addEventListener('click', () => {
  playing = false;
  newNight();
});

$('btn-compare').addEventListener('click', async () => {
  const note = $('compare-note');
  const N = 30;
  sc.heaterBudget = heaterBudget;
  sc.lawn.kanaat = { ...kanaat };
  const p = plan && !planStale ? plan : makePlan(sc);
  const cfgs: { label: string; mode: 'noPlan' | 'plan'; rsvp: RsvpPolicy }[] = [
    { label: 'Bina plan', mode: 'noPlan', rsvp: 'none' },
    { label: 'Plan + poora re-plan', mode: 'plan', rsvp: 'naive' },
    { label: 'Plan + min-churn', mode: 'plan', rsvp: 'minChurn' },
  ];
  const res: Metrics[][] = cfgs.map(() => []);
  for (let n = 1; n <= N; n++) {
    cfgs.forEach((c, i) => res[i].push(runNight(sc, { mode: c.mode, plan: p, runSeed: 1000 + n, rsvpPolicy: c.rsvp })));
    note.textContent = `Browser mein chal raha hai: ${n}/${N} raatein × 3`;
    await new Promise((r) => setTimeout(r, 0));
  }
  note.textContent = `${N} raatein × 3 browser mein. Cloud pe 200 raatein Step Functions Map se chalti hain.`;
  const sums: NightSummary[] = cfgs.map((c, i) => {
    const ms = res[i];
    const avg = (k: keyof Metrics) => ms.reduce((s, m) => s + Number(m[k]), 0) / ms.length;
    const keys: (keyof Metrics)[] = ['elderColdMin', 'eldersColdOver30', 'feudIncidents', 'wheelchairBlocked', 'standingMin', 'familiesMoved', 'organiserBusyMin', 'avgMood'];
    return {
      label: c.label,
      nights: N,
      avg: Object.fromEntries(keys.map((k) => [k, avg(k)])),
      pNoColdElder: ms.filter((m) => m.eldersColdOver30 === 0).length / ms.length,
    };
  });
  showSummaries(sums, `${N} raatein (browser)`);
});

function showSummaries(sums: NightSummary[], title: string) {
  const rows: [keyof Metrics | 'p', string, 'low' | 'high'][] = [
    ['elderColdMin', 'Bujurg thand mein (min)', 'low'],
    ['eldersColdOver30', '30+ min thand wale bujurg', 'low'],
    ['p', 'Raatein jab koi bujurg 30+ min thand mein nahi', 'high'],
    ['feudIncidents', 'Mausa ji wali bahas', 'low'],
    ['wheelchairBlocked', 'Wheelchair atki', 'low'],
    ['standingMin', 'Khade log (person-min)', 'low'],
    ['familiesMoved', 'Families uthayi', 'low'],
    ['organiserBusyMin', 'Organiser ki bhaag-daud (min)', 'low'],
    ['avgMood', 'Average mood', 'high'],
  ];
  const val = (s: NightSummary, k: keyof Metrics | 'p') => (k === 'p' ? s.pNoColdElder * 100 : s.avg[k] ?? 0);
  let html = `<h2>Same plan, alag-alag raatein</h2><p class="note">${title}. Har raat mein kaun aaya, kab aaya, kis heater ka gas kab khatam hua, sab alag hai. Teeno setups ek hi raaton pe chale.</p><table><tr><th></th>${sums
    .map((s) => `<th>${s.label}</th>`)
    .join('')}</tr>`;
  for (const [k, label, better] of rows) {
    const vals = sums.map((s) => val(s, k));
    const best = better === 'low' ? Math.min(...vals) : Math.max(...vals);
    html += `<tr><td>${label}</td>${vals
      .map((v) => `<td class="${v === best ? 'win' : ''}">${k === 'p' ? `${v.toFixed(0)}%` : v.toFixed(1)}</td>`)
      .join('')}</tr>`;
  }
  html += '</table><p class="note small">Thand ka matlab: feels-like (hawa + heater) bujurg ke liye 11°C se neeche. Saare parameters engine/thermal.ts mein likhe hain.</p>';
  $('modal-body').innerHTML = html;
  $('modal').classList.remove('hidden');
}
$('modal-close').addEventListener('click', () => $('modal').classList.add('hidden'));

// Narrow screens (chat side pane, phones): panels open on demand.
// Side panels: close and reopen, like a sidebar toggle. On a phone the close button just hides the open panel.
const narrow = () => window.matchMedia('(max-width: 1100px)').matches;
function setPanel(side: 'left' | 'right', open: boolean) {
  if (narrow()) {
    if (!open) document.body.classList.remove(`show-${side}`);
    return;
  }
  document.body.classList.toggle(`hide-${side}`, !open);
  try {
    localStorage.setItem(`fufa-hide-${side}`, open ? '0' : '1');
  } catch {
    /* not saved: fine */
  }
}
document.querySelectorAll<HTMLButtonElement>('.panel-close').forEach((b) =>
  b.addEventListener('click', () => setPanel(b.dataset.side as 'left' | 'right', false)),
);
document.querySelectorAll<HTMLButtonElement>('.panel-open').forEach((b) =>
  b.addEventListener('click', () => setPanel(b.dataset.side as 'left' | 'right', true)),
);
try {
  for (const side of ['left', 'right'] as const) if (localStorage.getItem(`fufa-hide-${side}`) === '1') document.body.classList.add(`hide-${side}`);
} catch {
  /* storage unavailable */
}
// The end-of-night card closes on a click outside it too.
$('modal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) $('modal').classList.add('hidden');
});

for (const [btn, cls] of [['toggle-left', 'show-left'], ['toggle-right', 'show-right']] as const) {
  $(btn).addEventListener('click', () => {
    const on = !document.body.classList.contains(cls);
    document.body.classList.remove('show-left', 'show-right');
    if (on) document.body.classList.add(cls);
  });
}

function showEnd() {
  const m = sim.metrics;
  $('modal-body').innerHTML = `<h2>Raat khatam · ${mode === 'plan' ? 'Fufa-Proof plan' : 'Bina plan'}</h2>
  <table>
    <tr><td>Bujurg thand mein</td><td>${fmt(m.elderColdMin)} min</td></tr>
    <tr><td>30+ min thand wale bujurg</td><td>${m.eldersColdOver30}</td></tr>
    <tr><td>Mausa ji wali bahas</td><td>${m.feudIncidents}</td></tr>
    <tr><td>Wheelchair atki</td><td>${m.wheelchairBlocked}</td></tr>
    <tr><td>Khade log</td><td>${fmt(m.standingMin)} person-min</td></tr>
    <tr><td>Families uthayi</td><td>${m.familiesMoved}</td></tr>
    <tr><td>Aapke orders</td><td>${sim.playerMoves}</td></tr>
    <tr><td>Fufa ji</td><td>${m.fufaLeft ? 'ruth ke chale gaye' : `naraz meter max ${m.fufaMeterMax}%`}</td></tr>
  </table>
  <p class="note">Ab doosra mode chala ke dekho, ya "30 raatein simulate karo" se average dekho (cloud pe 200).</p>`;
  $('modal').classList.remove('hidden');
}

// ---------- loop ----------
function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

const clockReal = new THREE.Clock();
function frame() {
  const dt = Math.min(0.1, clockReal.getDelta());
  const time = clockReal.elapsedTime;
  if (playing && !sim.done) {
    accum += dt * speed;
    const tickMin = DT_SEC / 60;
    let steps = 0;
    while (accum >= tickMin && steps < 400) {
      sim.step();
      accum -= tickMin;
      steps++;
      refreshMinute();
    }
    if (sim.done) {
      playing = false;
      if (!shownEnd) {
        shownEnd = true;
        showEnd();
      }
    }
    if (steps) updateHud();
  }
  const alpha = playing ? Math.min(1, accum / (DT_SEC / 60)) : 1;
  crowd.update(sim, alpha, cold, time);
  markers.update(sim, time);
  seating.frame(alpha, time);
  if (camTween) {
    camTween.t = Math.min(1, camTween.t + dt * 0.8);
    const e = 1 - Math.pow(1 - camTween.t, 3);
    camera.position.lerpVectors(camTween.from, camTween.to, e);
    controls.target.lerpVectors(camTween.tFrom, camTween.tTo, e);
    if (camTween.t >= 1) camTween = null;
  }
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// Test hook: lets a headless check jump to a time without real-time play.
(window as unknown as Record<string, unknown>).fufa = {
  jump(min: number) {
    while (sim.t < min && !sim.done) {
      sim.step();
      refreshMinute();
    }
    updateHud();
  },
  cam: goCam,
  /** Put the camera anywhere (test and screenshot hook). */
  view(px: number, py: number, pz: number, tx: number, ty: number, tz: number) {
    camTween = null;
    camera.position.set(px, py, pz);
    controls.target.set(tx, ty, tz);
    controls.update();
  },
  heat(on: boolean) {
    world.heatmap.visible = on;
    if (on) paintHeatmap();
  },
  setMode(m: 'noPlan' | 'plan') {
    mode = m;
    document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.v === m));
    newNight();
  },
  get sim() {
    return sim;
  },
  seating,
  /** True while the camera is still flying somewhere. */
  get camMoving() {
    return camTween !== null;
  },
  /** Screen position (CSS px) of a point on the lawn, for headless click tests. */
  screenOf(x: number, z: number, y = 0.8) {
    const v = new THREE.Vector3(x, y, z).project(camera);
    return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
  },
  heatStats() {
    const d = world.heatTex.image.data as Uint8Array;
    let mn = 255, mx = 0;
    for (let i = 0; i < d.length; i += 4) { mn = Math.min(mn, d[i]); mx = Math.max(mx, d[i]); }
    return [mn, mx, d.length, world.heatTex.version];
  },
  NIGHT_MIN,
};

async function boot() {
  resize();
  const w = await fetchWeather('Bareilly', weather.date);
  if (w) weather = w;
  $('venue').textContent = `${weather.city} · ${weather.date} · mausam: ${weather.source === 'open-meteo' ? 'Open-Meteo forecast' : 'fixture (typical December raat)'}`;
  init();
  frame();
}
boot();
