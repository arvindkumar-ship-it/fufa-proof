// The lawn: a typical UP marriage lawn, 60 m x 34 m, gate on the west side,
// stage on the east, buffet along the north edge. North is -z.
//
// Wheelchair rule used here: a wheelchair cannot cross wet winter grass, so a
// table is reachable only if it sits next to a carpeted aisle (the main aisle
// from gate to stage, or one of the two cross aisles).

import type { HeaterSpot, Lawn, Table, Vec2 } from './types';

export const SEATS_PER_TABLE = 8;
export const TABLE_RADIUS = 0.9;
export const CHAIR_RADIUS = 1.35;

const COLS = [-24, -20.6, -17.2, -11, -7.6, -4.2, 2, 5.4, 8.8];
const ROWS = [-10.5, -7, -3.5, 3.5, 7, 10.5];
const CROSS_AISLES = [-14.1, -1.1];
/** Columns that touch a cross aisle. */
const CROSS_AISLE_COLS = new Set([-17.2, -11, -4.2, 2]);
/** Narrow gaps used for walking between paired columns. */
const GROUPS = [
  [-24, -20.6, -17.2],
  [-11, -7.6, -4.2],
  [2, 5.4, 8.8],
];

export function makeLawn(): Lawn {
  return {
    halfX: 30,
    halfZ: 17,
    gate: { x: -29.5, z: 0 },
    stage: { x: 26.5, z: 0 },
    buffet: [-13, -9, -5, -1, 3, 7].map((x) => ({ x, z: -15.2 })),
    dj: { x: 17, z: 9.5 },
    danceFloor: { x0: 13, x1: 22, z0: -6, z1: 6 },
    kanaat: { north: true, south: false, east: false, west: false },
    mainAisleZ: 0,
    crossAislesX: CROSS_AISLES,
  };
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function gapXFor(x: number): number {
  // Cross-aisle columns walk in on the cross aisle.
  if (CROSS_AISLE_COLS.has(x)) {
    let best = CROSS_AISLES[0];
    for (const c of CROSS_AISLES) if (Math.abs(c - x) < Math.abs(best - x)) best = c;
    return best;
  }
  // Otherwise squeeze through the narrow gap to a neighbour in the same group.
  for (const g of GROUPS) {
    const i = g.indexOf(x);
    if (i < 0) continue;
    const nb = i + 1 < g.length ? g[i + 1] : g[i - 1];
    return (x + nb) / 2;
  }
  return x + 1.7;
}

export function makeTables(lawn: Lawn): Table[] {
  const tables: Table[] = [];
  let id = 0;
  for (const z of ROWS) {
    for (const x of COLS) {
      // Leave the entrance near the gate open.
      if (x === -24 && Math.abs(z) === 3.5) continue;
      const pos = { x, z };
      const nearMain = Math.abs(z) === 3.5;
      const accessible = nearMain || CROSS_AISLE_COLS.has(x);
      let path: Vec2[];
      if (nearMain) {
        const side = Math.sign(z);
        path = [lawn.gate, { x, z: side * 1.2 }];
      } else {
        const gx = gapXFor(x);
        path = [lawn.gate, { x: gx, z: 0 }, { x: gx, z }];
      }
      const stageDist = dist(pos, lawn.stage);
      const noise = Math.max(0, 1 - dist(pos, lawn.dj) / 22);
      tables.push({ id: id++, pos, seats: SEATS_PER_TABLE, accessible, path, stageDist, noise });
    }
  }
  // Two spare tables beside the dance floor, set up only on request.
  for (const z of [-4.5, 4.5]) {
    const pos = { x: 11.6, z };
    tables.push({
      id: id++,
      pos,
      seats: SEATS_PER_TABLE,
      accessible: true,
      path: [lawn.gate, { x: 11.6, z: Math.sign(z) * 1.2 }],
      stageDist: dist(pos, lawn.stage),
      noise: Math.max(0, 1 - dist(pos, lawn.dj) / 22),
      spare: true,
    });
  }
  return tables;
}

export function makeHeaterSpots(): HeaterSpot[] {
  const xs: number[] = [];
  for (const g of GROUPS) {
    for (let i = 0; i + 1 < g.length; i++) xs.push((g[i] + g[i + 1]) / 2);
  }
  const zs = [-8.75, -5.25, 5.25, 8.75];
  const spots: HeaterSpot[] = [];
  let id = 0;
  for (const z of zs) for (const x of xs) spots.push({ id: id++, pos: { x, z } });
  return spots;
}

/** World position of chair k (0..7) around a table. */
export function chairPos(t: Table, k: number): Vec2 {
  const a = (k / SEATS_PER_TABLE) * Math.PI * 2 + Math.PI / 8;
  return { x: t.pos.x + Math.cos(a) * CHAIR_RADIUS, z: t.pos.z + Math.sin(a) * CHAIR_RADIUS };
}

/** Facing angle (radians, around y) for someone sitting in chair k, looking at the table. */
export function chairYaw(k: number): number {
  const a = (k / SEATS_PER_TABLE) * Math.PI * 2 + Math.PI / 8;
  return -a - Math.PI / 2;
}

/** Path from the gate to a table, ending at the table edge. */
export function pathToTable(t: Table): Vec2[] {
  return [...t.path, t.pos];
}

export function pathFromTable(t: Table): Vec2[] {
  return [...pathToTable(t)].reverse();
}

/** From a table out to the main aisle (no gate). */
function toAisle(a: Table): Vec2[] {
  return [a.pos, ...a.path.slice(1).reverse()];
}

/** Walk from table a to table b via the main aisle. */
export function pathBetweenTables(a: Table, b: Table): Vec2[] {
  return [...toAisle(a), ...b.path.slice(1), b.pos];
}

/** Round trip leg from a table to a buffet counter, along the nearest cross aisle. */
export function pathTableToBuffet(a: Table, lawn: Lawn, counter: Vec2): Vec2[] {
  let cx = lawn.crossAislesX[0];
  for (const c of lawn.crossAislesX) if (Math.abs(c - a.pos.x) < Math.abs(cx - a.pos.x)) cx = c;
  return [...toAisle(a), { x: cx, z: 0 }, { x: cx, z: -13 }, { x: counter.x, z: -14.2 }];
}

/** From a table to the stage for photos. */
export function pathTableToStage(a: Table, lawn: Lawn): Vec2[] {
  return [...toAisle(a), { x: 12, z: 0 }, { x: lawn.stage.x - 3.2, z: 0.6 }];
}

/** From wherever someone stands back to the gate along the main aisle. */
export function pathToGate(from: Vec2, lawn: Lawn): Vec2[] {
  return [from, { x: from.x, z: 0 }, lawn.gate];
}
