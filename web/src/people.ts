// The guests, drawn as slim, elegant figures in the style of Indian wedding
// illustrations: faceless heads, long braided hair, flared lehengas with a gold
// border, kurtas and nehru jackets in pastel colours.
//
// Every body part is an InstancedMesh with one instance per guest (index = member
// index), so 400+ animated people cost about twenty draw calls. Each frame a small
// rig turns the simulation's state into a pose: walking swings legs and arms in
// opposite phase, sitting bends hips and knees onto the chair, bujurg stoop a
// little, children's feet dangle off the chair. The pose blends smoothly, so a
// guest who reaches their chair visibly sits down.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Simulation } from '../../engine/sim';
import type { Role, SimEvent, Vec2 } from '../../engine/types';
import { canvasTexture } from './scene';

const CAP = 760;

/** Clothes for each theme: pastels by day, jewel tones for the marigold night. */
interface Wardrobe {
  ladki: string[];
  baraat: string[];
  kurta: string[];
  jacket: string[];
  pyjama: string[];
  dupatta: string[];
  elder: string[];
  shawl: string[];
  kids: string[];
  safa: string[];
}
const WARDROBES: Record<'din' | 'raat', Wardrobe> = {
  din: {
    ladki: ['#f4b6c2', '#f7c8a0', '#f3d27a', '#e98aa5', '#f2a7b8', '#ffd9a8', '#e6a0c4', '#f6c1c9'],
    baraat: ['#a8d5ba', '#b9b3e6', '#9fc9e8', '#c5e0a5', '#a7d8d8', '#cdb4db', '#b5d3ec', '#bfe3cf'],
    kurta: ['#f6efe2', '#efe2cc', '#f3d9dc', '#dfe9e1', '#e8dcc8', '#fbf7ef', '#e9d8b4', '#e3e6f2'],
    jacket: ['#7b2d3b', '#2f3e63', '#b58a3c', '#7f9a7a', '#c98a95', '#5e4b6b'],
    pyjama: ['#fbf7ef', '#f2ead9', '#efe6d6', '#f7f1e6'],
    dupatta: ['#fff3e6', '#fbe3e8', '#f6e7c1', '#fdf0f3', '#eef3ea'],
    elder: ['#c48a92', '#a3b18a', '#d8b48a', '#b59bc4', '#9db4c0', '#c9a3a0'],
    shawl: ['#a1887f', '#8d6e63', '#b08f7a', '#c9b8a6', '#9c7b6f', '#b9a28a'],
    kids: ['#ffb3c6', '#ffe08a', '#a0d8ef', '#b8f2c8', '#d7b8f3', '#ffc9a8'],
    safa: ['#f1b7c0', '#f6c38a', '#e9a06a', '#f4d06f', '#d97a8c'],
  },
  raat: {
    ladki: ['#d81b60', '#e65100', '#c2185b', '#f9a825', '#ad1457', '#ff7043', '#8e24aa', '#ec407a'],
    baraat: ['#1565c0', '#00897b', '#3949ab', '#2e7d32', '#00838f', '#6a1b9a', '#283593', '#0277bd'],
    kurta: ['#f5e6c8', '#7b1f2e', '#1a237e', '#4e342e', '#fafafa', '#263238', '#bf8f2e', '#004d40'],
    jacket: ['#4a148c', '#b71c1c', '#bf8f2e', '#1b5e20', '#0d47a1', '#3e2723'],
    pyjama: ['#f3ead7', '#fafafa', '#f3ead7', '#212121', '#e0d6c2'],
    dupatta: ['#f9a825', '#ffd54f', '#f48fb1', '#fff3e0', '#e65100'],
    elder: ['#7b1f2e', '#5d4037', '#33691e', '#4a148c', '#bf360c', '#6d4c41'],
    shawl: ['#8d6e63', '#6d4c41', '#9e9e9e', '#795548', '#a1887f', '#4e342e'],
    kids: ['#ff4081', '#ffca28', '#40c4ff', '#69f0ae', '#ff6e40', '#b388ff'],
    safa: ['#ff9800', '#e91e63', '#f44336', '#ffc107', '#ff5722'],
  },
};
const SKIN = ['#c68642', '#b07a4f', '#d09a6a', '#a8693f', '#8d5a35', '#c99068'];
const HAIR = ['#1f1612', '#2a1d16', '#16100c'];
const HAIR_ELDER = ['#e3e0dc', '#c4c0bb', '#d6d2cc'];

const FEMALE_ROLES: Role[] = ['bua', 'dadi', 'nani', 'samdhan'];
const MALE_ROLES: Role[] = ['fufa', 'mausa-kanpur', 'mausa-agra', 'dada', 'nana', 'samdhi', 'dulhe-dada'];

// Body measurements of an adult, in metres; children are the same rig scaled down.
const THIGH = 0.42;
const SHIN = 0.42;
const STAND_HIP = THIGH + SHIN;
const TORSO_UP = 0.5; // hip to shoulder line
const ARM = 0.54;
const HEAD_R = 0.115;
const NECK = 0.09;
const CHAIR_SEAT = 0.46;
const WHEELCHAIR_SEAT = 0.52;

function hash(n: number): number {
  let h = n * 2654435761;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function pick<T>(arr: T[], n: number): T {
  return arr[Math.floor(hash(n) * arr.length) % arr.length];
}

/** Bake a flat colour into a geometry (multiplied by the instance colour). */
function tint(g: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const g2 = g.index ? g.toNonIndexed() : g;
  const n = g2.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g2.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g2;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
}

function lathe(profile: [number, number][], segments: number, depth: number): THREE.BufferGeometry {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments).scale(1, 1, depth);
}

export interface Look {
  female: boolean;
  scale: number;
  headScale: number;
  shoulder: number;
  stoop: number;
  pace: number;
  top: THREE.Color; // kurta / choli
  legs: THREE.Color; // churidar, or the skirt colour for women
  skirt: THREE.Color | null;
  jacket: THREE.Color | null;
  dupatta: THREE.Color | null;
  shawl: THREE.Color | null;
  skin: THREE.Color;
  hair: THREE.Color;
  hairStyle: 'short' | 'braid' | 'bun';
  safa: THREE.Color | null;
  jewel: boolean;
}

/** Local matrices of one pose, in the person's frame (+z forward, y up, feet at 0). */
class Pose {
  readonly thigh = [new THREE.Matrix4(), new THREE.Matrix4()];
  readonly shin = [new THREE.Matrix4(), new THREE.Matrix4()];
  readonly arm = [new THREE.Matrix4(), new THREE.Matrix4()];
  readonly hand = [new THREE.Matrix4(), new THREE.Matrix4()];
  readonly torso = new THREE.Matrix4();
  readonly chest = new THREE.Matrix4(); // frame at the shoulder line, for shawl and dupatta
  readonly head = new THREE.Matrix4();
  readonly skirt = new THREE.Matrix4();
  readonly headPos = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly r = new THREE.Matrix4();
  private readonly s = new THREE.Matrix4();

  /**
   * sit: 0 standing .. 1 seated. walk: 0 still .. 1 striding. phase: gait angle.
   * seatLocal: seat height in this person's own (unscaled) units.
   */
  set(look: Look, sit: number, walk: number, phase: number, seatLocal: number, nod: number): void {
    const lerp = (a: number, b: number) => a + (b - a) * sit;
    const bob = Math.abs(Math.sin(phase)) * 0.03 * walk * (1 - sit);
    const hipY = lerp(STAND_HIP, seatLocal + 0.06) + bob;
    const hipZ = lerp(0, -0.06);
    const stride = look.female ? 0.38 : 0.5; // a lehenga takes shorter steps

    for (let side = 0; side < 2; side++) {
      const sx = side === 0 ? 0.085 : -0.085;
      const ph = phase + side * Math.PI;
      // Thigh: swings when walking, horizontal when seated.
      const a = lerp(Math.sin(ph) * stride * walk, -Math.PI / 2);
      this.thigh[side].makeRotationX(a).setPosition(sx, hipY, hipZ);
      const kneeY = hipY - THIGH * Math.cos(a);
      const kneeZ = hipZ - THIGH * Math.sin(a);
      // Shin: follows the thigh with a heel kick when walking, hangs down when seated.
      const kick = Math.max(0, -Math.sin(ph)) * 0.6 * walk;
      const b = lerp(a + kick, 0);
      this.shin[side].makeRotationX(b).setPosition(sx, kneeY, kneeZ);
    }

    // Torso, tilted by the stoop; a kurta reaches the knee standing, folds when seated.
    const tilt = look.stoop + sit * 0.04;
    const bottom = look.female ? hipY - 0.02 : hipY + lerp(-0.34, -0.02);
    const height = hipY + TORSO_UP - bottom;
    this.r.makeRotationX(tilt);
    this.s.makeScale(1, height, 1);
    this.torso.multiplyMatrices(this.r, this.s).setPosition(0, bottom, hipZ);
    const topY = bottom + height * Math.cos(tilt);
    const topZ = hipZ + height * Math.sin(tilt);
    this.chest.makeRotationX(tilt).setPosition(0, topY, topZ);

    // Arms swing opposite to the legs; seated, hands rest on the lap or the table.
    for (let side = 0; side < 2; side++) {
      const sx = side === 0 ? 1 : -1;
      const swing = -Math.sin(phase + side * Math.PI) * 0.35 * walk;
      const c = lerp(swing, -0.7) - tilt * 0.5;
      this.r.makeRotationZ(sx * 0.07);
      this.s.makeRotationX(c);
      this.arm[side].multiplyMatrices(this.r, this.s).setPosition(sx * look.shoulder, topY - 0.04, topZ);
      this.v.set(0, -ARM - 0.01, 0).applyMatrix4(this.arm[side]);
      this.hand[side].makeTranslation(this.v.x, this.v.y, this.v.z);
    }

    // Head on a slim neck, nodding a little while seated.
    const hs = look.headScale;
    const lift = (NECK + HEAD_R * 1.05) * hs;
    this.headPos.set(0, topY + lift * Math.cos(tilt), topZ + lift * Math.sin(tilt));
    this.r.makeRotationX(tilt * 0.5 + nod);
    this.s.makeScale(hs, hs, hs);
    this.head.multiplyMatrices(this.r, this.s).setPosition(this.headPos);

    // Lehenga / saree: from the waist to the ground, spread over the knees when seated.
    const skirtTop = hipY + 0.04;
    const spread = 1 + 0.15 * sit;
    this.skirt.makeScale(spread, skirtTop, spread).setPosition(0, skirtTop, hipZ + 0.2 * sit);
  }
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

type PartName =
  | 'kurta' | 'choli' | 'jacket' | 'head' | 'hairShort' | 'hairBraid' | 'hairBun' | 'jewel' | 'safa'
  | 'shawl' | 'dupatta' | 'skirt' | 'hem' | 'thighL' | 'thighR' | 'shinL' | 'shinR'
  | 'armL' | 'armR' | 'handL' | 'handR';

const VERTEX_COLOURED: PartName[] = ['safa', 'shinL', 'shinR'];
const GOLDEN: PartName[] = ['hem', 'jewel'];

let geoCache: Record<PartName, THREE.BufferGeometry> | null = null;

/** Geometry of every part, each in the frame its pose matrix gives it. */
function partGeometries(): Record<PartName, THREE.BufferGeometry> {
  if (geoCache) return geoCache;
  const r = HEAD_R;
  const kurtaProfile: [number, number][] = [
    [0.2, 0], [0.195, 0.06], [0.175, 0.3], [0.15, 0.5], [0.162, 0.72], [0.168, 0.85], [0.15, 0.95], [0.085, 1.0], [0.001, 1.01],
  ];
  const choliProfile: [number, number][] = [
    [0.135, 0], [0.12, 0.2], [0.112, 0.36], [0.138, 0.62], [0.143, 0.78], [0.128, 0.92], [0.07, 1.0], [0.001, 1.01],
  ];
  const jacketProfile = kurtaProfile.filter(([, y]) => y >= 0.3 && y <= 0.95).map(([rr, y]) => [rr * 1.07, y] as [number, number]);
  // Lehenga: a flared, pleated bell from the waist (y 0) down to the floor (y -1).
  const lehenga = lathe(
    [[0.41, -1], [0.412, -0.97], [0.37, -0.8], [0.29, -0.5], [0.205, -0.22], [0.15, -0.05], [0.13, 0]],
    48,
    0.92,
  );
  const pos = lehenga.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = pos.getY(i);
    const pleat = 1 + 0.045 * Math.sin(Math.atan2(z, x) * 14) * Math.min(1, -y * 1.4);
    pos.setX(i, x * pleat);
    pos.setZ(i, z * pleat);
  }
  lehenga.computeVertexNormals();
  // Long hair: a cap, a fall down the back and a braid to the waist.
  const braid: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 9; k++) {
    const t = k / 8;
    braid.push(new THREE.SphereGeometry(0.046 - t * 0.016, 8, 6).scale(1, 1.25, 0.85).translate(0, -0.14 - t * 0.5, -0.11 - t * 0.05));
  }
  geoCache = {
    kurta: lathe(kurtaProfile, 20, 0.8),
    choli: lathe(choliProfile, 20, 0.82),
    jacket: lathe(jacketProfile, 20, 0.8),
    head: merge([
      new THREE.SphereGeometry(r, 20, 16).scale(0.9, 1.08, 0.96),
      new THREE.CylinderGeometry(0.04, 0.046, NECK + 0.04, 10).translate(0, -r - NECK / 2 + 0.03, -0.01),
    ]),
    hairShort: new THREE.SphereGeometry(r * 1.07, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).scale(0.92, 1.08, 1).rotateX(-0.4).translate(0, 0.012, -0.01),
    hairBraid: merge([
      new THREE.SphereGeometry(r * 1.08, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.6).scale(0.93, 1.08, 1).rotateX(-0.55).translate(0, 0.01, -0.01),
      new THREE.SphereGeometry(0.1, 12, 10).scale(1, 1.25, 0.55).translate(0, -0.06, -0.075),
      ...braid,
    ]),
    hairBun: merge([
      new THREE.SphereGeometry(r * 1.07, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.92, 1.08, 1).rotateX(-0.45).translate(0, 0.012, -0.01),
      new THREE.SphereGeometry(0.058, 10, 8).translate(0, 0.0, -0.125),
    ]),
    jewel: merge([
      new THREE.SphereGeometry(0.02, 8, 6).translate(0.1, -0.055, 0.0),
      new THREE.ConeGeometry(0.022, 0.035, 8).rotateX(Math.PI).translate(0.1, -0.08, 0.0),
      new THREE.SphereGeometry(0.02, 8, 6).translate(-0.1, -0.055, 0.0),
      new THREE.ConeGeometry(0.022, 0.035, 8).rotateX(Math.PI).translate(-0.1, -0.08, 0.0),
      new THREE.SphereGeometry(0.014, 6, 4).translate(0, 0.09, 0.1),
    ]),
    safa: merge([
      tint(new THREE.CylinderGeometry(r * 1.12, r * 1.04, 0.13, 16).translate(0, r * 0.62, -0.005), '#fff'),
      tint(new THREE.SphereGeometry(r * 0.72, 12, 8).scale(1, 0.55, 1.05).translate(0, r * 1.15, 0), '#fff'),
      tint(new THREE.ConeGeometry(0.02, 0.14, 6).rotateX(-0.3).translate(0.03, r * 1.5, r * 0.5), '#f6e7c1'),
      tint(new THREE.BoxGeometry(0.05, 0.22, 0.02).rotateX(0.25).translate(0, r * 0.1, -r * 1.05), '#fff'),
    ]),
    shawl: lathe([[0.215, -0.24], [0.2, -0.12], [0.175, -0.02], [0.12, 0.02]], 20, 0.85),
    dupatta: merge([
      new THREE.BoxGeometry(0.085, 0.52, 0.012).rotateZ(0.48).translate(0.0, -0.2, 0.13),
      new THREE.BoxGeometry(0.16, 0.62, 0.012).rotateX(0.08).translate(0.09, -0.28, -0.135),
    ]),
    skirt: lehenga,
    hem: new THREE.CylinderGeometry(0.43, 0.43, 0.05, 48, 1, true).scale(1, 1, 0.92).translate(0, -0.975, 0),
    thighL: new THREE.CylinderGeometry(0.066, 0.055, THIGH, 10).translate(0, -THIGH / 2, 0),
    thighR: new THREE.CylinderGeometry(0.066, 0.055, THIGH, 10).translate(0, -THIGH / 2, 0),
    shinL: merge([
      tint(new THREE.CylinderGeometry(0.052, 0.04, SHIN - 0.05, 10).translate(0, -(SHIN - 0.05) / 2, 0), '#fff'),
      tint(new THREE.BoxGeometry(0.08, 0.05, 0.19).translate(0, -SHIN + 0.025, 0.045), '#7a5236'),
    ]),
    shinR: merge([
      tint(new THREE.CylinderGeometry(0.052, 0.04, SHIN - 0.05, 10).translate(0, -(SHIN - 0.05) / 2, 0), '#fff'),
      tint(new THREE.BoxGeometry(0.08, 0.05, 0.19).translate(0, -SHIN + 0.025, 0.045), '#7a5236'),
    ]),
    armL: new THREE.CylinderGeometry(0.04, 0.032, ARM, 10).translate(0, -ARM / 2, 0),
    armR: new THREE.CylinderGeometry(0.04, 0.032, ARM, 10).translate(0, -ARM / 2, 0),
    handL: new THREE.SphereGeometry(0.036, 8, 6).scale(0.8, 1.2, 0.9),
    handR: new THREE.SphereGeometry(0.036, 8, 6).scale(0.8, 1.2, 0.9),
  };
  return geoCache;
}

function partMaterial(name: PartName, color: THREE.ColorRepresentation = '#ffffff'): THREE.MeshStandardMaterial {
  if (GOLDEN.includes(name)) return new THREE.MeshStandardMaterial({ color: '#d9b45a', metalness: 0.6, roughness: 0.35, side: THREE.DoubleSide });
  return new THREE.MeshStandardMaterial({
    color,
    roughness: name === 'skirt' || name === 'dupatta' ? 0.5 : 0.72,
    metalness: 0,
    vertexColors: VERTEX_COLOURED.includes(name),
    side: name === 'shawl' || name === 'jacket' || name === 'dupatta' ? THREE.DoubleSide : THREE.FrontSide,
  });
}

/** Which parts a look wears, and in which colour (null: not worn). */
function wardrobe(L: Look): Record<PartName, THREE.Color | null> {
  const f = L.female;
  return {
    kurta: f ? null : L.top,
    choli: f ? L.top : null,
    jacket: L.jacket,
    head: L.skin,
    hairShort: L.safa || L.hairStyle !== 'short' ? null : L.hair,
    hairBraid: L.hairStyle === 'braid' ? L.hair : null,
    hairBun: L.hairStyle === 'bun' ? L.hair : null,
    jewel: L.jewel ? L.hair : null, // colour unused: gold material
    safa: L.safa,
    shawl: L.shawl,
    dupatta: L.dupatta,
    skirt: L.skirt,
    hem: L.skirt ? L.hair : null,
    thighL: L.legs,
    thighR: L.legs,
    shinL: L.legs,
    shinR: L.legs,
    armL: L.top,
    armR: L.top,
    handL: L.skin,
    handR: L.skin,
  };
}

function poseMatrix(pose: Pose, p: PartName): THREE.Matrix4 {
  switch (p) {
    case 'kurta': case 'choli': case 'jacket': return pose.torso;
    case 'head': case 'hairShort': case 'hairBraid': case 'hairBun': case 'jewel': case 'safa': return pose.head;
    case 'shawl': case 'dupatta': return pose.chest;
    case 'skirt': case 'hem': return pose.skirt;
    case 'thighL': return pose.thigh[0];
    case 'thighR': return pose.thigh[1];
    case 'shinL': return pose.shin[0];
    case 'shinR': return pose.shin[1];
    case 'armL': return pose.arm[0];
    case 'armR': return pose.arm[1];
    case 'handL': return pose.hand[0];
    case 'handR': return pose.hand[1];
  }
}

const c = (s: string) => new THREE.Color(s);

/** A standing figure as a plain group (the couple on the mandap, the organiser). */
function buildFigure(look: Look): { group: THREE.Group; meshes: Partial<Record<PartName, THREE.Mesh>> } {
  const geos = partGeometries();
  const group = new THREE.Group();
  const meshes: Partial<Record<PartName, THREE.Mesh>> = {};
  for (const [name, col] of Object.entries(wardrobe(look)) as [PartName, THREE.Color | null][]) {
    if (!col) continue;
    const mesh = new THREE.Mesh(geos[name], partMaterial(name, col));
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = true;
    group.add(mesh);
    meshes[name] = mesh;
  }
  return { group, meshes };
}

function poseFigure(meshes: Partial<Record<PartName, THREE.Mesh>>, pose: Pose): void {
  for (const [name, mesh] of Object.entries(meshes) as [PartName, THREE.Mesh][]) mesh.matrix.copy(poseMatrix(pose, name));
}

/** Dulhan and dulha standing on the mandap, facing the guests. */
export function makeCouple(stage: Vec2): THREE.Group {
  const base: Omit<Look, 'female' | 'top' | 'legs' | 'skirt' | 'dupatta' | 'safa' | 'hairStyle' | 'jewel' | 'shoulder'> = {
    scale: 1, headScale: 1, stoop: 0, pace: 1, jacket: null, shawl: null, skin: c('#c68642'), hair: c('#1f1612'),
  };
  const bride: Look = {
    ...base, female: true, shoulder: 0.155, top: c('#b3123f'), legs: c('#b3123f'), skirt: c('#c2185b'),
    dupatta: c('#f3b9c4'), safa: null, hairStyle: 'braid', jewel: true,
  };
  const groom: Look = {
    ...base, female: false, shoulder: 0.19, top: c('#f3e7cf'), legs: c('#fbf3e4'), skirt: null,
    dupatta: c('#e9b3bc'), safa: c('#e9a6b4'), hairStyle: 'short', jewel: false,
  };
  const g = new THREE.Group();
  const pose = new Pose();
  [bride, groom].forEach((look, k) => {
    const f = buildFigure(look);
    pose.set(look, 0, 0, 0, CHAIR_SEAT, 0);
    poseFigure(f.meshes, pose);
    f.group.position.set(stage.x + 1.55, 1.0, k === 0 ? -0.42 : 0.42);
    f.group.rotation.y = -Math.PI / 2; // face the guests (towards -x)
    g.add(f.group);
  });
  // A varmala on each.
  for (const z of [-0.42, 0.42]) {
    const mala = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.03, 6, 20), new THREE.MeshStandardMaterial({ color: '#fff6ef', roughness: 0.6 }));
    mala.rotation.set(Math.PI / 2 + 0.35, 0, Math.PI / 2);
    mala.position.set(stage.x + 1.52, 1.0 + 1.24, z);
    g.add(mala);
  }
  return g;
}

export class Crowd {
  /** Meshes to raycast when picking a guest (instance id = member index). */
  readonly pickables: THREE.InstancedMesh[];
  readonly chairsWheel: THREE.InstancedMesh;
  readonly breath: THREE.Points;
  readonly organiser: THREE.Group;
  private readonly parts = {} as Record<PartName, THREE.InstancedMesh>;
  private looks: Look[] = [];
  private worn: Record<PartName, THREE.Color | null>[] = [];
  private sit = new Float32Array(CAP);
  private walk = new Float32Array(CAP);
  private phase = new Float32Array(CAP);
  private lastX = new Float32Array(CAP);
  private lastZ = new Float32Array(CAP);
  private lastTime = -1;
  private readonly pose = new Pose();
  private readonly base = new THREE.Matrix4();
  private readonly out = new THREE.Matrix4();
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  private readonly breathPos = new Float32Array(CAP * 3);
  // Organiser bhaiya: the same rig as a plain group of meshes.
  private readonly orgMeshes: Partial<Record<PartName, THREE.Mesh>>;
  private readonly orgLook: Look;
  private orgPhase = 0;
  private orgWalk = 0;
  private orgLast = { x: 0, z: 0 };
  private readonly clipboard: THREE.Mesh;

  constructor(root: THREE.Group) {
    const geos = partGeometries();
    for (const name of Object.keys(geos) as PartName[]) {
      const m = new THREE.InstancedMesh(geos[name], partMaterial(name), CAP);
      m.castShadow = name === 'kurta' || name === 'choli' || name === 'head' || name === 'skirt';
      m.count = 0;
      m.frustumCulled = false;
      root.add(m);
      this.parts[name] = m;
    }
    this.pickables = [this.parts.kurta, this.parts.choli, this.parts.skirt, this.parts.head];

    const wc = mergeGeometries([
      new THREE.BoxGeometry(0.5, 0.08, 0.45).translate(0, 0.48, 0),
      new THREE.BoxGeometry(0.5, 0.45, 0.06).translate(0, 0.72, -0.22),
      new THREE.TorusGeometry(0.3, 0.04, 6, 14).rotateY(Math.PI / 2).translate(0.28, 0.3, -0.02),
      new THREE.TorusGeometry(0.3, 0.04, 6, 14).rotateY(Math.PI / 2).translate(-0.28, 0.3, -0.02),
    ])!;
    this.chairsWheel = new THREE.InstancedMesh(wc, new THREE.MeshStandardMaterial({ color: '#c9ccd2', metalness: 0.6, roughness: 0.4 }), 16);
    this.chairsWheel.castShadow = true;
    this.chairsWheel.count = 0;
    this.chairsWheel.frustumCulled = false;
    root.add(this.chairsWheel);

    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(this.breathPos, 3));
    const puff = canvasTexture(32, 32, (cx) => {
      const g = cx.createRadialGradient(16, 16, 0, 16, 16, 16);
      g.addColorStop(0, 'rgba(255,250,250,0.85)');
      g.addColorStop(1, 'rgba(255,250,250,0)');
      cx.fillStyle = g;
      cx.fillRect(0, 0, 32, 32);
    });
    this.breath = new THREE.Points(bg, new THREE.PointsMaterial({ size: 0.24, map: puff, transparent: true, depthWrite: false, opacity: 0.75 }));
    this.breath.frustumCulled = false;
    root.add(this.breath);

    // The organiser: peach kurta, navy churidar, a clipboard and a label.
    this.orgLook = {
      female: false, scale: 1, headScale: 1, shoulder: 0.19, stoop: 0, pace: 1.15,
      top: c('#f0a37a'), legs: c('#2f3e63'), skirt: null, jacket: null, dupatta: null, shawl: null,
      skin: c('#a8693f'), hair: c('#1f1612'), hairStyle: 'short', safa: null, jewel: false,
    };
    const fig = buildFigure(this.orgLook);
    this.organiser = fig.group;
    this.orgMeshes = fig.meshes;
    (fig.meshes.kurta!.material as THREE.MeshStandardMaterial).emissive = new THREE.Color('#5a2a10');
    this.clipboard = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.025, 0.28), new THREE.MeshStandardMaterial({ color: '#fffaf3' }));
    this.clipboard.matrixAutoUpdate = false;
    const label = makeLabel('Organiser bhaiya', '#e08a5f');
    label.position.y = 2.2;
    this.organiser.add(this.clipboard, label);
    root.add(this.organiser);
  }

  /** Assign clothing and sizes, deterministic per person. */
  setup(sim: Simulation, theme: 'din' | 'raat' = 'din'): void {
    const W = WARDROBES[theme];
    this.looks = sim.people.map((m, i) => {
      const f = sim.fams[sim.famOf[i]].fam;
      const female = m.role && FEMALE_ROLES.includes(m.role) ? true : m.role && MALE_ROLES.includes(m.role) ? false : hash(m.id * 7 + 3) < 0.5;
      const kid = m.age === 'bachcha';
      const elder = m.age === 'bujurg';
      const side = f.side === 'baraat' ? W.baraat : W.ladki;
      let top: string;
      let legs: string;
      let skirt: string | null = null;
      let jacket: string | null = null;
      if (female) {
        skirt = kid ? pick(W.kids, m.id + 9) : elder ? pick(W.elder, m.id) : pick(side, m.id + f.id);
        top = kid ? skirt : elder ? skirt : pick(side, m.id + 31);
        legs = skirt;
      } else {
        top = m.role === 'fufa' ? '#f3e5ab' : kid ? pick(W.kids, m.id + 4) : elder ? pick(['#fbf7ef', '#f3ead7', '#f6f1e8'], m.id) : pick(W.kurta, m.id + 11);
        legs = pick(W.pyjama, m.id + 17);
        if (!kid && !elder && hash(m.id + 91) < 0.45) jacket = pick(W.jacket, m.id + 23);
      }
      const safa =
        m.role === 'fufa' ? '#d4af37'
        : !female && !kid && (f.side === 'baraat' || m.role === 'samdhi' || m.role === 'dulhe-dada') ? pick(W.safa, m.id)
        : null;
      return {
        female,
        scale: kid ? 0.6 : elder ? 0.96 : female ? 0.96 : 1.02,
        headScale: kid ? 1.12 : 1,
        shoulder: female ? 0.155 : 0.19,
        stoop: elder ? 0.14 : 0,
        pace: elder ? 0.75 : kid ? 1.3 : 1,
        top: c(top),
        legs: c(legs),
        skirt: skirt ? c(skirt) : null,
        jacket: jacket ? c(jacket) : null,
        dupatta: female && !kid ? c(elder ? pick(W.shawl, m.id + 2) : pick(W.dupatta, m.id + 3)) : null,
        shawl: (elder && !female) || m.role === 'fufa' ? c(m.role === 'fufa' ? '#7b2d3b' : pick(W.shawl, m.id + 5)) : null,
        skin: c(pick(SKIN, m.id + 2)),
        hair: c(elder ? pick(HAIR_ELDER, m.id) : pick(HAIR, m.id)),
        hairStyle: female ? (elder ? 'bun' : 'braid') : 'short',
        safa: safa ? c(safa) : null,
        jewel: female && !kid,
      } satisfies Look;
    });
    const n = sim.people.length;
    const none = c('#000000');
    for (const m of Object.values(this.parts)) m.count = n;
    this.worn = this.looks.map(wardrobe);
    for (let i = 0; i < n; i++) {
      for (const [p, col] of Object.entries(this.worn[i]) as [PartName, THREE.Color | null][]) this.parts[p].setColorAt(i, col ?? none);
      this.sit[i] = sim.seated[i] === 1 || sim.people[i].wheelchair ? 1 : 0;
      this.walk[i] = 0;
      this.phase[i] = hash(i + 77) * 6.28;
      this.lastX[i] = sim.x[i];
      this.lastZ[i] = sim.z[i];
    }
    for (const m of Object.values(this.parts)) if (m.instanceColor) m.instanceColor.needsUpdate = true;
    this.lastTime = -1;
  }

  /** alpha: 0..1 between the previous and the current simulation tick. time: seconds. */
  update(sim: Simulation, alpha: number, cold: Uint8Array, time: number): void {
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, time - this.lastTime));
    this.lastTime = time;
    const ease = Math.min(1, dt * 7);
    const n = sim.people.length;
    let wcn = 0;
    let bn = 0;
    const pose = this.pose;
    const names = Object.keys(this.parts) as PartName[];
    for (let i = 0; i < n; i++) {
      const look = this.looks[i];
      if (!sim.visible[i]) {
        for (const p of names) this.parts[p].setMatrixAt(i, ZERO);
        continue;
      }
      const x = sim.px[i] + (sim.x[i] - sim.px[i]) * alpha;
      const z = sim.pz[i] + (sim.z[i] - sim.pz[i]) * alpha;
      const person = sim.people[i];
      // How fast is this guest moving on screen? That drives the stride.
      const moved = Math.hypot(x - this.lastX[i], z - this.lastZ[i]);
      this.lastX[i] = x;
      this.lastZ[i] = z;
      const speed = dt > 0 && moved < 3 ? moved / dt : 0;
      const seatedNow = sim.seated[i] === 1 || person.wheelchair;
      const walking = !seatedNow && speed > 0.15;
      this.walk[i] += ((walking ? 1 : 0) - this.walk[i]) * ease;
      this.sit[i] += ((seatedNow ? 1 : 0) - this.sit[i]) * Math.min(1, dt * 5);
      this.phase[i] += Math.min(20, (speed / 0.7) * Math.PI * look.pace + 2) * dt * this.walk[i];
      const s = look.scale;
      const seat = (person.wheelchair ? WHEELCHAIR_SEAT : CHAIR_SEAT) / s;
      const nod = Math.sin(time * 0.8 + i) * 0.05 * this.sit[i];
      pose.set(look, this.sit[i], this.walk[i], this.phase[i], seat, nod);
      this.q.setFromAxisAngle(this.up, sim.yaw[i]);
      this.base.compose(this.pos.set(x, 0, z), this.q, this.scl.set(s, s, s));

      const worn = this.worn[i];
      for (const p of names) {
        if (!worn[p]) {
          this.parts[p].setMatrixAt(i, ZERO);
          continue;
        }
        this.out.multiplyMatrices(this.base, poseMatrix(pose, p));
        this.parts[p].setMatrixAt(i, this.out);
      }

      if (person.wheelchair && wcn < 16) {
        this.m4.compose(this.pos.set(x, 0, z), this.q, this.scl.set(1, 1, 1));
        this.chairsWheel.setMatrixAt(wcn++, this.m4);
      }
      if (cold[i] && bn < CAP) {
        const headY = pose.headPos.y * s;
        const ph = (time * 0.9 + hash(i) * 6) % 1;
        const fx = Math.sin(sim.yaw[i]);
        const fz = Math.cos(sim.yaw[i]);
        this.breathPos[bn * 3] = x + fx * (0.16 + ph * 0.25);
        this.breathPos[bn * 3 + 1] = headY - 0.02 + ph * 0.25;
        this.breathPos[bn * 3 + 2] = z + fz * (0.16 + ph * 0.25);
        bn++;
      }
    }
    this.chairsWheel.count = wcn;
    for (const m of Object.values(this.parts)) m.instanceMatrix.needsUpdate = true;
    this.chairsWheel.instanceMatrix.needsUpdate = true;
    this.breath.geometry.setDrawRange(0, bn);
    (this.breath.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // Organiser bhaiya walks with the same rig.
    const ox = sim.orgPrev.x + (sim.org.x - sim.orgPrev.x) * alpha;
    const oz = sim.orgPrev.z + (sim.org.z - sim.orgPrev.z) * alpha;
    const dx = sim.org.x - sim.orgPrev.x;
    const dz = sim.org.z - sim.orgPrev.z;
    const om = Math.hypot(ox - this.orgLast.x, oz - this.orgLast.z);
    this.orgLast = { x: ox, z: oz };
    const ospeed = dt > 0 && om < 3 ? om / dt : 0;
    this.orgWalk += ((ospeed > 0.15 ? 1 : 0) - this.orgWalk) * ease;
    this.orgPhase += Math.min(20, (ospeed / 0.7) * Math.PI + 2) * dt * this.orgWalk;
    this.organiser.position.set(ox, 0, oz);
    if (Math.abs(dx) + Math.abs(dz) > 0.001) this.organiser.rotation.y = Math.atan2(dx, dz);
    pose.set(this.orgLook, 0, this.orgWalk, this.orgPhase, CHAIR_SEAT, 0);
    poseFigure(this.orgMeshes, pose);
    // Clipboard held in the right hand, tilted up like he is reading the seating chart.
    this.clipboard.matrix.copy(pose.hand[1]).multiply(this.m4.makeRotationX(-0.9).setPosition(0, 0.02, 0.09));
  }
}

let darkLabels = false;
/** Labels follow the theme: ivory pills by day, dark pills at night. */
export function setLabelTheme(theme: 'din' | 'raat'): void {
  darkLabels = theme === 'raat';
}

export function makeLabel(text: string, color = '#f4b43c', size = 1): THREE.Sprite {
  const tex = canvasTexture(512, 128, (c) => {
    c.font = 'bold 44px Segoe UI, sans-serif';
    const w = c.measureText(text).width + 48;
    c.fillStyle = darkLabels ? 'rgba(10,12,24,0.82)' : 'rgba(255,250,245,0.92)';
    const x0 = (512 - w) / 2;
    c.beginPath();
    c.roundRect(x0, 22, w, 84, 22);
    c.fill();
    c.strokeStyle = color;
    c.lineWidth = 4;
    c.stroke();
    c.fillStyle = darkLabels ? '#fff6e5' : '#4a2f33';
    c.textAlign = 'center';
    c.fillText(text, 256, 80);
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(4 * size, 1 * size, 1);
  sp.renderOrder = 10;
  return sp;
}

const ICON: Partial<Record<SimEvent['kind'], [string, string]>> = {
  feud: ['😠 Bahas!', '#ff5252'],
  'heater-out': ['🔥✖ Gas khatam', '#ffab40'],
  wheelchair: ['♿ Atak gaye', '#ea80fc'],
  baraat: ['🥁 Baraat aa gayi!', '#f4b43c'],
  move: ['🔄 Shift', '#80d8ff'],
  fufa: ['😤 Fufa ji naraz', '#ff1744'],
  standing: ['🧍 Jagah nahi', '#ffd740'],
  varmala: ['💐 Varmala', '#f48fb1'],
  player: ['👆 Aapka order', '#80d8ff'],
};

/** Floating icons where things happen; each lasts a few simulated minutes. */
export class Markers {
  private items: { sprite: THREE.Sprite; until: number; y0: number }[] = [];
  private seen = 0;
  constructor(private root: THREE.Group) {}

  reset(): void {
    for (const it of this.items) this.root.remove(it.sprite);
    this.items = [];
    this.seen = 0;
  }

  update(sim: Simulation, time: number): void {
    while (this.seen < sim.events.length) {
      const e = sim.events[this.seen++];
      const icon = ICON[e.kind];
      if (!icon || !e.at) continue;
      const sp = makeLabel(icon[0], icon[1], 0.8);
      sp.position.set(e.at.x, 3.2, e.at.z);
      this.root.add(sp);
      this.items.push({ sprite: sp, until: sim.t + (e.kind === 'baraat' ? 12 : 7), y0: 3.2 });
    }
    this.items = this.items.filter((it) => {
      if (sim.t > it.until) {
        this.root.remove(it.sprite);
        return false;
      }
      it.sprite.position.y = it.y0 + Math.sin(time * 3) * 0.12;
      return true;
    });
  }
}
