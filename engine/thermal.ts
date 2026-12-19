// Thermal model. A ranking model, not a physics simulation: it answers
// "which spot is colder, and how much does a heater help", with every
// parameter visible and editable.
//
// feels-like = windChill(T, V_local) + heater boost
//   V_local = V * exposure(spot)    (draught from open, windward edges)
// Above 10 C the wind-chill formula is not defined; we extend it by taking the
// chill at 10 C and adding back (T - 10). This keeps a draught penalty in the
// early evening. That extension is our assumption.

import type { AgeGroup, HeaterSpot, Lawn, Vec2, Weather } from './types';
import { weatherAt, windChill } from './weather';

export const THERMAL = {
  /** Wind still reaches the middle of an open lawn. */
  interiorExposure: 0.35,
  /** Depth (m) over which an open windward edge stays draughty. */
  edgeDepth: 14,
  /** A kanaat (fabric wall) lets this share of the wind through. */
  kanaatFactor: 0.3,
  /** Patio heater: peak boost (C) and radius (m). Assumptions, tune with the tent house. */
  heaterBoost: 7,
  heaterRadius: 3.6,
  maxBoost: 10,
};

/** Comfort lines (feels-like, C) per age group. Below this, minutes count as cold. */
export const COMFORT: Record<AgeGroup, number> = { bujurg: 11, bachcha: 9, adult: 7 };

export function feelsLikeAir(tempC: number, windKmh: number): number {
  if (tempC <= 10) return windChill(tempC, windKmh);
  return windChill(10, windKmh) + (tempC - 10);
}

/** 0..1 draught exposure at a point, for wind coming FROM windFromDeg. */
export function exposure(p: Vec2, lawn: Lawn, windFromDeg: number): number {
  const th = (windFromDeg * Math.PI) / 180;
  // Unit vector pointing to where the wind comes from (north is -z).
  const fx = Math.sin(th);
  const fz = -Math.cos(th);
  const edges = [
    { n: { x: 0, z: -1 }, depth: p.z + lawn.halfZ, kanaat: lawn.kanaat.north },
    { n: { x: 0, z: 1 }, depth: lawn.halfZ - p.z, kanaat: lawn.kanaat.south },
    { n: { x: 1, z: 0 }, depth: lawn.halfX - p.x, kanaat: lawn.kanaat.east },
    // The gate is a gap in any west kanaat.
    { n: { x: -1, z: 0 }, depth: p.x + lawn.halfX, kanaat: lawn.kanaat.west && Math.abs(p.z) > 3 },
  ];
  let edge = 0;
  for (const e of edges) {
    const w = Math.max(0, fx * e.n.x + fz * e.n.z);
    if (w <= 0) continue;
    const near = Math.max(0, 1 - e.depth / THERMAL.edgeDepth);
    edge = Math.max(edge, w * near * (e.kanaat ? THERMAL.kanaatFactor : 1));
  }
  return Math.min(1, THERMAL.interiorExposure + (1 - THERMAL.interiorExposure) * edge);
}

export function heaterBoostAt(p: Vec2, heaters: HeaterSpot[]): number {
  let b = 0;
  const r2 = THERMAL.heaterRadius * THERMAL.heaterRadius;
  for (const h of heaters) {
    const d2 = (p.x - h.pos.x) ** 2 + (p.z - h.pos.z) ** 2;
    if (d2 < r2) b += THERMAL.heaterBoost * (1 - d2 / r2);
  }
  return Math.min(THERMAL.maxBoost, b);
}

/** Feels-like temperature at a point and time (minutes after 7 PM), with these heaters burning. */
export function feelsLike(p: Vec2, lawn: Lawn, weather: Weather, minutes: number, heaters: HeaterSpot[]): number {
  const w = weatherAt(weather, minutes);
  const v = w.windKmh * exposure(p, lawn, w.windFromDeg);
  return feelsLikeAir(w.tempC, v) + heaterBoostAt(p, heaters);
}

/** Lawn edges facing the wind (a diagonal wind like NW has two), most exposed first. */
export function windwardEdges(windFromDeg: number): ('north' | 'south' | 'east' | 'west')[] {
  const th = (windFromDeg * Math.PI) / 180;
  const fx = Math.sin(th);
  const fz = -Math.cos(th);
  const edges: [('north' | 'south' | 'east' | 'west'), number][] = [
    ['north', -fz],
    ['south', fz],
    ['east', fx],
    ['west', -fx],
  ];
  return edges
    .filter(([, w]) => w > 0.38)
    .sort((a, b) => b[1] - a[1])
    .map(([e]) => e);
}

/** Which lawn edge is windward right now, in words, for the kanaat suggestion. */
export function windwardEdge(windFromDeg: number): 'north' | 'south' | 'east' | 'west' {
  const d = ((windFromDeg % 360) + 360) % 360;
  if (d >= 315 || d < 45) return 'north';
  if (d < 135) return 'east';
  if (d < 225) return 'south';
  return 'west';
}

export function compassWord(deg: number): string {
  const words = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return words[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
