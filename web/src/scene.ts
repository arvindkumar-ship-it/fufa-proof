// Static 3D world: an open-air shaadi venue on a December night, styled like a
// palace courtyard wedding: ivory marble floor, blush-pink aisles with gold
// borders, a floral mandap, rows of candles, pastel drapes and a dusky pink sky.
// Everything is built from code (no downloaded models or images).

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SEATS_PER_TABLE, chairPos, chairYaw } from '../../engine/layout';
import type { Lawn, Scenario, Table } from '../../engine/types';

export function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d')!);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function std(color: THREE.ColorRepresentation, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.02, ...extra });
}

function colorGeom(g: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const g2 = g.index ? g.toNonIndexed() : g;
  const n = g2.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g2.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g2;
}

/** Palette shared by the venue (the guests have their own in people.ts). */
export const PALETTE = {
  ivory: '#f7efe4',
  marble: '#efe3d3',
  sand: '#d9c4aa',
  blush: '#e9b3bc',
  rose: '#d98a9c',
  gold: '#c9a24a',
  goldLight: '#e6c97a',
  white: '#fffaf3',
};

const GOLD = () => std(PALETTE.gold, { metalness: 0.65, roughness: 0.35 });

/** Two looks for the same venue: a blush-and-ivory day theme and the classic marigold night. */
export type Theme = 'din' | 'raat';

interface ThemeLook {
  sky: [number, string][];
  fog: string;
  hemi: [string, string, number];
  sun: [string, number];
  ambient: [string, number];
  exposure: number;
  ground: string;
  floor: 'marble' | 'grass';
  carpet: string;
  carpetCross: string;
  carpetBorder: string;
  dance: 'rangoli' | 'checker';
  flowers: string[];
  flowerGlow: string;
  deck: string;
  deckSkirt: string;
  backdrop: 'blush' | 'marigold';
  sign: [string, string];
  kanaat: 'drape' | 'stripes';
  buffetSkirt: string;
  canopy: string[];
  djBody: string;
  djGlow: string;
  cloth: [string, string, string];
  centre: string[];
  chair: [string, string, string];
  tank: string;
  metal: string;
  bulb: string;
  pole: string;
  pillar: string;
  stars: number;
}

export const THEMES: Record<Theme, ThemeLook> = {
  din: {
    sky: [[0, '#7f97cf'], [0.45, '#b6a3cc'], [0.78, '#e7b9bd'], [1, '#f6d2b8']],
    fog: '#d9bfc2',
    hemi: ['#fff1f4', '#b09078', 1.3],
    sun: ['#fff0dd', 1.05],
    ambient: ['#ffeee4', 0.35],
    exposure: 1.0,
    ground: '#d8c2aa',
    floor: 'marble',
    carpet: '#e9b3bc',
    carpetCross: '#e9b3bc',
    carpetBorder: '#e6c97a',
    dance: 'rangoli',
    flowers: ['#fffaf3', '#f3c1cb', '#fffaf3', '#e99aae', '#f7d6dc'],
    flowerGlow: '#3a2028',
    deck: '#f7efe4',
    deckSkirt: '#c9a24a',
    backdrop: 'blush',
    sign: ['#f4d2d6', '#a97a22'],
    kanaat: 'drape',
    buffetSkirt: '#e9b3bc',
    canopy: ['#f7efe4', '#efc3ca'],
    djBody: '#f3e9dc',
    djGlow: '#ff8fb8',
    cloth: ['#fffaf3', '#f3e6d8', '#e9b3bc'],
    centre: ['#c9a24a', '#f3c1cb', '#fffaf3', '#e99aae'],
    chair: ['#f8f1e8', '#e9b3bc', '#d98a9c'],
    tank: '#efe4d6',
    metal: '#c9a24a',
    bulb: '#ffe9bd',
    pole: '#f7efe4',
    pillar: '#f7efe4',
    stars: 0,
  },
  raat: {
    sky: [[0, '#04061a'], [0.6, '#0a0f24'], [1, '#1c1f3e']],
    fog: '#141a33',
    hemi: ['#6f80c8', '#2a1c10', 1.1],
    sun: ['#b8c8ff', 0.9],
    ambient: ['#ffc890', 0.42],
    exposure: 1.3,
    ground: '#17140f',
    floor: 'grass',
    carpet: '#a3172c',
    carpetCross: '#6e1424',
    carpetBorder: '#d4a017',
    dance: 'checker',
    flowers: ['#ff8c1a', '#ffb703', '#ffd23f', '#f77f00', '#d62828'],
    flowerGlow: '#4a1e00',
    deck: '#f4ead2',
    deckSkirt: '#8e1430',
    backdrop: 'marigold',
    sign: ['#8e1430', '#ffe9b0'],
    kanaat: 'stripes',
    buffetSkirt: '#c0392b',
    canopy: ['#d62828', '#fcbf49', '#2a9d8f', '#f77f00'],
    djBody: '#1b1b24',
    djGlow: '#7b2cff',
    cloth: ['#fbf6ea', '#f1e3c4', '#a3172c'],
    centre: ['#d4a017', '#ff8c1a', '#ffd23f', '#f77f00'],
    chair: ['#f7f3ea', '#d4a017', '#c1121f'],
    tank: '#b23a1f',
    metal: '#8d939c',
    bulb: '#ffd88a',
    pole: '#5c4a3a',
    pillar: '#f5d76e',
    stars: 900,
  },
};

let T: ThemeLook = THEMES.din;

export interface World {
  root: THREE.Group;
  tables: THREE.InstancedMesh;
  centrepieces: THREE.InstancedMesh;
  boards: THREE.InstancedMesh;
  chairs: THREE.InstancedMesh;
  extraChairs: THREE.InstancedMesh;
  heaters: { group: THREE.Group; light: THREE.PointLight; flame: THREE.Mesh; glow: THREE.Sprite }[];
  kanaat: Record<'north' | 'south' | 'east' | 'west', THREE.Group>;
  heatmap: THREE.Mesh;
  heatTex: THREE.DataTexture;
  bulbs: THREE.InstancedMesh;
  fog: THREE.FogExp2;
}

const HEAT_W = 120;
const HEAT_H = 68;

/** A soft glow sprite texture (heaters, candles, lamps). */
function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  return canvasTexture(64, 64, (c) => {
    const gr = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, inner);
    gr.addColorStop(1, outer);
    c.fillStyle = gr;
    c.fillRect(0, 0, 64, 64);
  });
}

/** Strings of small flowers hanging between two points (white and pink, like the mandap). */
function flowerStrings(
  root: THREE.Group,
  strands: { x: number; z: number; top: number; len: number }[],
  colors = T.flowers,
): void {
  const per = 30;
  const geo = new THREE.IcosahedronGeometry(0.045, 1);
  const mesh = new THREE.InstancedMesh(geo, std('#ffffff', { roughness: 0.6, emissive: T.flowerGlow, emissiveIntensity: 0.25 }), strands.length * per);
  const m4 = new THREE.Matrix4();
  const col = new THREE.Color();
  let n = 0;
  strands.forEach((s, si) => {
    for (let k = 0; k < per; k++) {
      const wob = Math.sin(k * 2.1 + si) * 0.012;
      m4.makeTranslation(s.x + wob, s.top - (k / (per - 1)) * s.len, s.z + Math.cos(k * 1.7 + si) * 0.012);
      mesh.setMatrixAt(n, m4);
      mesh.setColorAt(n, col.set(colors[(si + k) % colors.length]));
      n++;
    }
  });
  root.add(mesh);
}

export function buildWorld(scene: THREE.Scene, sc: Scenario, theme: Theme = 'din'): World {
  T = THEMES[theme];
  const root = new THREE.Group();
  scene.add(root);
  const L = sc.lawn;

  // Sky: dusky indigo above, rose and peach at the horizon.
  scene.background = canvasTexture(4, 256, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 256);
    for (const [at, col] of T.sky) g.addColorStop(at, col);
    c.fillStyle = g;
    c.fillRect(0, 0, 4, 256);
  });
  const fog = new THREE.FogExp2(T.fog, 0.006);
  scene.fog = fog;
  root.add(new THREE.HemisphereLight(T.hemi[0], T.hemi[1], T.hemi[2]));
  const moon = new THREE.DirectionalLight(T.sun[0], T.sun[1]);
  moon.position.set(-40, 60, -30);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  const sc2 = moon.shadow.camera as THREE.OrthographicCamera;
  sc2.left = -45; sc2.right = 45; sc2.top = 35; sc2.bottom = -35; sc2.far = 160;
  root.add(moon);
  root.add(new THREE.AmbientLight(T.ambient[0], T.ambient[1]));

  // A few stars high up.
  const starPos: number[] = [];
  for (let i = 0; i < T.stars; i++) {
    const a = (i * 2.399) % (Math.PI * 2);
    const r = 120 + ((i * 37) % 80);
    const y = 60 + ((i * 53) % 80);
    starPos.push(Math.cos(a) * r, y, Math.sin(a) * r);
  }
  root.add(
    new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3)),
      new THREE.PointsMaterial({ color: '#fff3e6', size: 0.6, fog: false }),
    ),
  );

  // Sandstone surround and the marble courtyard floor.
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), std(T.ground, { roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  root.add(ground);
  const marbleTex = canvasTexture(1024, 1024, (c) => {
    c.fillStyle = PALETTE.marble;
    c.fillRect(0, 0, 1024, 1024);
    // Soft veins.
    for (let i = 0; i < 160; i++) {
      c.strokeStyle = `rgba(${170 + (i % 30)},${150 + (i % 20)},${135 + (i % 25)},0.16)`;
      c.lineWidth = 1 + (i % 3);
      c.beginPath();
      let x = (i * 211.3) % 1024;
      let y = (i * 97.7) % 1024;
      c.moveTo(x, y);
      for (let k = 0; k < 6; k++) {
        x += Math.sin(i * 1.7 + k) * 40;
        y += Math.cos(i * 1.3 + k * 0.7) * 40;
        c.lineTo(x, y);
      }
      c.stroke();
    }
    // Tile joints and a small inlay medallion at every other tile corner.
    c.strokeStyle = '#d6c3ab';
    c.lineWidth = 3;
    for (let k = 0; k <= 8; k++) {
      c.beginPath(); c.moveTo(k * 128, 0); c.lineTo(k * 128, 1024); c.stroke();
      c.beginPath(); c.moveTo(0, k * 128); c.lineTo(1024, k * 128); c.stroke();
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const cx = i * 256 + 128;
      const cy = j * 256 + 128;
      c.strokeStyle = 'rgba(176,138,96,0.55)';
      c.lineWidth = 2;
      for (const r of [14, 24]) { c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke(); }
      for (let p = 0; p < 8; p++) {
        const a = (p / 8) * Math.PI * 2;
        c.beginPath();
        c.ellipse(cx + Math.cos(a) * 19, cy + Math.sin(a) * 19, 7, 3, a, 0, Math.PI * 2);
        c.stroke();
      }
    }
  });
  marbleTex.wrapS = marbleTex.wrapT = THREE.RepeatWrapping;
  marbleTex.repeat.set((L.halfX * 2) / 10, (L.halfZ * 2) / 10);
  const grassTex = canvasTexture(512, 512, (c) => {
    c.fillStyle = '#3b6a30';
    c.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 9000; i++) {
      const x = (i * 97.13) % 512;
      const y = (i * 61.7 + (i % 7) * 13) % 512;
      c.fillStyle = i % 3 ? 'rgba(70,120,55,0.35)' : 'rgba(20,40,18,0.4)';
      c.fillRect(x, y, 2, 4);
    }
  });
  grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;
  grassTex.repeat.set(8, 5);
  const floorMat = T.floor === 'marble' ? std('#ffffff', { map: marbleTex, roughness: 0.45 }) : std('#ffffff', { map: grassTex, roughness: 0.95 });
  const lawn = new THREE.Mesh(new THREE.PlaneGeometry(L.halfX * 2, L.halfZ * 2), floorMat);
  lawn.rotation.x = -Math.PI / 2;
  lawn.position.y = 0.01;
  lawn.receiveShadow = true;
  root.add(lawn);

  // Aisles: blush carpet with gold borders. Wheelchairs only roll here.
  const carpetTex = (along: 'x' | 'z', base: string) =>
    canvasTexture(along === 'x' ? 256 : 64, along === 'x' ? 64 : 256, (c) => {
      const w = c.canvas.width;
      const h = c.canvas.height;
      c.fillStyle = base;
      c.fillRect(0, 0, w, h);
      c.fillStyle = T.carpetBorder;
      if (along === 'x') {
        c.fillRect(0, 3, w, 5); c.fillRect(0, h - 8, w, 5);
        c.fillStyle = 'rgba(255,240,235,0.35)';
        for (let i = 0; i < 8; i++) { c.beginPath(); c.arc(16 + i * 32, h / 2, 6, 0, Math.PI * 2); c.fill(); }
      } else {
        c.fillRect(3, 0, 5, h); c.fillRect(w - 8, 0, 5, h);
        c.fillStyle = 'rgba(255,240,235,0.35)';
        for (let i = 0; i < 8; i++) { c.beginPath(); c.arc(w / 2, 16 + i * 32, 6, 0, Math.PI * 2); c.fill(); }
      }
    });
  const carpet = (x: number, z: number, w: number, d: number, along: 'x' | 'z') => {
    const t = carpetTex(along, along === 'x' ? T.carpet : T.carpetCross);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (along === 'x') t.repeat.set(w / 4, 1);
    else t.repeat.set(1, d / 4);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), std('#ffffff', { map: t, roughness: 0.95 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, 0.025, z);
    m.receiveShadow = true;
    root.add(m);
  };
  const aisleX0 = -L.halfX;
  const aisleX1 = 23;
  carpet((aisleX0 + aisleX1) / 2, 0, aisleX1 - aisleX0, 2.6, 'x');
  for (const x of L.crossAislesX) carpet(x, 0, 2.4, 26, 'z');

  // Candles along the aisles, and flower bowls where aisles cross.
  const candleSpots: [number, number][] = [];
  for (let x = aisleX0 + 2; x < aisleX1 - 1; x += 1.6) {
    if (L.crossAislesX.some((cx) => Math.abs(cx - x) < 1.6)) continue;
    candleSpots.push([x, 1.5], [x, -1.5]);
  }
  for (const cx of L.crossAislesX) for (let z = 2.4; z < 12.5; z += 1.6) candleSpots.push([cx - 1.4, z], [cx + 1.4, z], [cx - 1.4, -z], [cx + 1.4, -z]);
  const candles = new THREE.InstancedMesh(
    mergeGeometries([
      colorGeom(new THREE.CylinderGeometry(0.11, 0.12, 0.05, 10).translate(0, 0.025, 0), PALETTE.gold),
      colorGeom(new THREE.CylinderGeometry(0.075, 0.075, 0.2, 10).translate(0, 0.15, 0), PALETTE.white),
    ])!,
    std('#ffffff', { vertexColors: true, roughness: 0.5 }),
    candleSpots.length,
  );
  const flames = new THREE.InstancedMesh(new THREE.SphereGeometry(0.035, 6, 5).scale(1, 1.7, 1), new THREE.MeshBasicMaterial({ color: '#ffd27a' }), candleSpots.length);
  const glowMat = new THREE.SpriteMaterial({ map: glowTexture('rgba(255,210,140,0.8)', 'rgba(255,170,120,0)'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  const m4 = new THREE.Matrix4();
  candleSpots.forEach(([x, z], i) => {
    candles.setMatrixAt(i, m4.makeTranslation(x, 0, z));
    flames.setMatrixAt(i, m4.makeTranslation(x, 0.3, z));
    if (i % 2 === 0) {
      const g = new THREE.Sprite(glowMat);
      g.scale.set(0.9, 0.9, 1);
      g.position.set(x, 0.32, z);
      root.add(g);
    }
  });
  root.add(candles, flames);
  const bowls: [number, number][] = [];
  for (const cx of L.crossAislesX) for (const dz of [-1.9, 1.9]) for (const dx of [-1.9, 1.9]) bowls.push([cx + dx, dz]);
  const bowlGeo = mergeGeometries([
    colorGeom(new THREE.CylinderGeometry(0.22, 0.14, 0.5, 12).translate(0, 0.25, 0), PALETTE.gold),
    colorGeom(new THREE.SphereGeometry(0.2, 10, 8).translate(0.1, 0.62, 0), T.flowers[1]),
    colorGeom(new THREE.SphereGeometry(0.18, 10, 8).translate(-0.12, 0.6, 0.06), T.flowers[0]),
    colorGeom(new THREE.SphereGeometry(0.17, 10, 8).translate(0, 0.66, -0.12), T.flowers[3]),
  ])!;
  const urns = new THREE.InstancedMesh(bowlGeo, std('#ffffff', { vertexColors: true, roughness: 0.55 }), bowls.length);
  bowls.forEach(([x, z], i) => urns.setMatrixAt(i, m4.makeTranslation(x, 0, z)));
  urns.castShadow = true;
  root.add(urns);

  // Dance floor: pale marble with a gold rangoli medallion.
  const danceTex = canvasTexture(512, 512, (c) => {
    c.fillStyle = '#f6ece2';
    c.fillRect(0, 0, 512, 512);
    c.strokeStyle = PALETTE.gold;
    c.lineWidth = 6;
    c.strokeRect(12, 12, 488, 488);
    c.lineWidth = 3;
    for (const r of [60, 110, 170, 220]) { c.beginPath(); c.arc(256, 256, r, 0, Math.PI * 2); c.stroke(); }
    c.fillStyle = 'rgba(233,154,174,0.55)';
    for (let p = 0; p < 16; p++) {
      const a = (p / 16) * Math.PI * 2;
      c.beginPath();
      c.ellipse(256 + Math.cos(a) * 140, 256 + Math.sin(a) * 140, 34, 12, a, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = 'rgba(201,162,74,0.6)';
    for (let p = 0; p < 8; p++) {
      const a = (p / 8) * Math.PI * 2 + 0.2;
      c.beginPath();
      c.ellipse(256 + Math.cos(a) * 82, 256 + Math.sin(a) * 82, 24, 9, a, 0, Math.PI * 2);
      c.fill();
    }
  });
  const checkerTex = canvasTexture(256, 256, (c) => {
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      c.fillStyle = (i + j) % 2 ? '#2a1b4a' : '#d9c26a';
      c.fillRect(i * 32, j * 32, 32, 32);
    }
  });
  const df = L.danceFloor;
  const dance = new THREE.Mesh(
    new THREE.PlaneGeometry(df.x1 - df.x0, df.z1 - df.z0),
    T.dance === 'rangoli'
      ? std('#ffffff', { map: danceTex, roughness: 0.3, metalness: 0.05 })
      : std('#ffffff', { map: checkerTex, emissive: '#3a2a10', emissiveIntensity: 0.6 }),
  );
  dance.rotation.x = -Math.PI / 2;
  dance.position.set((df.x0 + df.x1) / 2, 0.03, (df.z0 + df.z1) / 2);
  dance.receiveShadow = true;
  root.add(dance);

  buildStage(root, L);
  buildGate(root, L);
  buildBuffet(root, L);
  buildDj(root, L);
  const kanaat = buildKanaat(root, L);
  const bulbs = buildFairyLights(root, L);

  // Tables: ivory cloth with a blush runner ring; centrepiece of flowers in a gold bowl.
  const nT = sc.tables.length;
  const tableGeo = mergeGeometries([
    colorGeom(new THREE.CylinderGeometry(0.9, 0.98, 0.06, 28).translate(0, 0.76, 0), T.cloth[0]),
    colorGeom(new THREE.CylinderGeometry(0.96, 1.04, 0.72, 28, 1, true).translate(0, 0.38, 0), T.cloth[1]),
    colorGeom(new THREE.TorusGeometry(0.62, 0.035, 6, 32).rotateX(Math.PI / 2).translate(0, 0.795, 0), T.cloth[2]),
    colorGeom(new THREE.CylinderGeometry(1.045, 1.045, 0.06, 28, 1, true).translate(0, 0.7, 0), PALETTE.goldLight),
  ])!;
  const tables = new THREE.InstancedMesh(tableGeo, std('#ffffff', { vertexColors: true, roughness: 0.7 }), nT);
  tables.castShadow = true;
  tables.receiveShadow = true;
  const centreGeo = mergeGeometries([
    colorGeom(new THREE.CylinderGeometry(0.13, 0.09, 0.1, 12).translate(0, 0.05, 0), T.centre[0]),
    colorGeom(new THREE.SphereGeometry(0.08, 8, 6).translate(0.06, 0.15, 0), T.centre[1]),
    colorGeom(new THREE.SphereGeometry(0.075, 8, 6).translate(-0.06, 0.14, 0.03), T.centre[2]),
    colorGeom(new THREE.SphereGeometry(0.07, 8, 6).translate(0, 0.16, -0.06), T.centre[3]),
    colorGeom(new THREE.CylinderGeometry(0.025, 0.025, 0.16, 8).translate(0.0, 0.26, 0.09), PALETTE.white),
  ])!;
  const centre = new THREE.InstancedMesh(centreGeo, std('#ffffff', { vertexColors: true, roughness: 0.55 }), nT);
  const boards = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.34, 0.22, 0.03).translate(0, 0.9, 0),
    std('#ffffff', { emissive: '#2a2020', roughness: 0.5 }),
    nT,
  );
  sc.tables.forEach((t, i) => {
    tables.setMatrixAt(i, m4.makeTranslation(t.pos.x, 0, t.pos.z));
    centre.setMatrixAt(i, m4.makeTranslation(t.pos.x, 0.88, t.pos.z));
    boards.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
    boards.setColorAt(i, new THREE.Color('#ffffff'));
  });
  root.add(tables, centre, boards);

  // Chairs: ivory covers with a blush sash and bow.
  const chairGeo = mergeGeometries([
    colorGeom(new THREE.BoxGeometry(0.46, 0.46, 0.46).translate(0, 0.23, 0), T.chair[0]),
    colorGeom(new THREE.BoxGeometry(0.46, 0.55, 0.07).translate(0, 0.72, 0.2), T.chair[0]),
    colorGeom(new THREE.BoxGeometry(0.48, 0.08, 0.09).translate(0, 0.62, 0.21), T.chair[1]),
    colorGeom(new THREE.SphereGeometry(0.06, 8, 6).scale(1.6, 0.8, 0.6).translate(0, 0.62, 0.26), T.chair[2]),
  ])!;
  const chairs = new THREE.InstancedMesh(chairGeo, std('#ffffff', { vertexColors: true, roughness: 0.75 }), nT * SEATS_PER_TABLE);
  chairs.castShadow = true;
  const q = new THREE.Quaternion();
  const s1 = new THREE.Vector3(1, 1, 1);
  sc.tables.forEach((t, ti) => {
    for (let k = 0; k < SEATS_PER_TABLE; k++) {
      const p = chairPos(t, k);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), chairYaw(k) + Math.PI);
      m4.compose(new THREE.Vector3(p.x, 0, p.z), q, s1);
      chairs.setMatrixAt(ti * SEATS_PER_TABLE + k, m4);
    }
  });
  root.add(chairs);
  const extraChairs = new THREE.InstancedMesh(chairGeo, std('#ffffff', { vertexColors: true }), 64);
  extraChairs.count = 0;
  root.add(extraChairs);

  // Patio heaters in brass and ivory, at every candidate spot; shown only when in use.
  const heaterGlow = glowTexture('rgba(255,170,80,0.9)', 'rgba(255,120,40,0)');
  const heaters = sc.heaterSpots.map((h) => {
    const g = new THREE.Group();
    g.position.set(h.pos.x, 0, h.pos.z);
    const brass = std(T.metal, { metalness: 0.7, roughness: 0.35 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.12, 14), brass);
    base.position.y = 0.06;
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.7, 14), std(T.tank, { roughness: 0.5 }));
    tank.position.y = 0.47;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.5, 8), brass);
    pole.position.y = 1.55;
    const flame = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.09, 0.45, 10),
      new THREE.MeshStandardMaterial({ color: '#ff6a00', emissive: '#ff5a00', emissiveIntensity: 2.2 }),
    );
    flame.position.y = 2.15;
    const hood = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.3, 16, 1, true), brass);
    hood.position.y = 2.5;
    for (const m of [base, tank, pole, hood]) m.castShadow = true;
    g.add(base, tank, pole, flame, hood);
    const light = new THREE.PointLight('#ff8a3e', 14, 7.5, 1.6);
    light.position.y = 2.1;
    g.add(light);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: heaterGlow, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    glow.scale.set(2.6, 2.6, 1);
    glow.position.y = 2.15;
    g.add(glow);
    g.visible = false;
    root.add(g);
    return { group: g, light, flame, glow };
  });

  // Heat map overlay.
  const data = new Uint8Array(HEAT_W * HEAT_H * 4);
  const heatTex = new THREE.DataTexture(data, HEAT_W, HEAT_H, THREE.RGBAFormat);
  heatTex.magFilter = THREE.LinearFilter;
  heatTex.needsUpdate = true;
  const heatmap = new THREE.Mesh(
    new THREE.PlaneGeometry(L.halfX * 2, L.halfZ * 2),
    new THREE.MeshBasicMaterial({ map: heatTex, transparent: true, opacity: 0.68, depthWrite: false, fog: false, toneMapped: false }),
  );
  heatmap.rotation.x = -Math.PI / 2;
  heatmap.position.y = 0.95;
  heatmap.visible = false;
  root.add(heatmap);

  return { root, tables, centrepieces: centre, boards, chairs, extraChairs, heaters, kanaat, heatmap, heatTex, bulbs, fog };
}

export const HEATMAP_SIZE = { w: HEAT_W, h: HEAT_H };

/**
 * Feels-like (C) to a colour, with a hard edge at the bujurg comfort line (11 C):
 * blues below it (too cold for bujurg), yellow to orange above it.
 */
export function heatColor(c: number): [number, number, number] {
  const cold: [number, [number, number, number]][] = [
    [5, [20, 30, 120]],
    [8, [30, 80, 210]],
    [10.99, [110, 170, 255]],
  ];
  const warm: [number, [number, number, number]][] = [
    [11, [255, 225, 90]],
    [14, [255, 150, 40]],
    [17, [235, 70, 30]],
  ];
  const stops = c < 11 ? cold : warm;
  if (c <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (c <= stops[i][0]) {
      const [a, ca] = stops[i - 1];
      const [b, cb] = stops[i];
      const f = (c - a) / (b - a);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
  }
  return stops[stops.length - 1][1];
}

/** The mandap: ivory stage, gold pillars, a dome of white and pink flowers, hanging strings. */
function buildStage(root: THREE.Group, L: Lawn) {
  const sx = L.stage.x;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(5.5, 1, 12), std(T.deck, { roughness: 0.5 }));
  deck.position.set(sx + 0.3, 0.5, 0);
  deck.castShadow = deck.receiveShadow = true;
  const trim = new THREE.Mesh(new THREE.BoxGeometry(5.56, T.backdrop === 'blush' ? 0.12 : 0.9, 12.06), T.backdrop === 'blush' ? GOLD() : std(T.deckSkirt));
  trim.position.set(sx + 0.3, 0.94, 0);
  root.add(deck, trim);
  for (const [dx, h] of [[-2.75, 0.66], [-3.05, 0.33]] as const) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(0.32, h, 5), std(T.deck, { roughness: 0.5 }));
    step.position.set(sx + dx, h / 2, 0);
    step.receiveShadow = true;
    root.add(step);
  }

  // Backdrop: ivory panel with a blush floral arch and gold lettering.
  const wallTex = T.backdrop === 'marigold' ? canvasTexture(1024, 448, (c) => {
    c.fillStyle = '#2a0a14';
    c.fillRect(0, 0, 1024, 448);
    for (let i = 0; i < 80; i++) {
      c.fillStyle = i % 2 ? '#ff8c1a' : '#ffd23f';
      c.fillRect(i * 13, 0, 6, 448);
    }
    c.fillStyle = 'rgba(42,10,20,0.78)';
    c.fillRect(170, 120, 684, 190);
    c.fillStyle = 'rgba(255,240,220,0.97)';
    c.textAlign = 'center';
    c.font = 'italic bold 78px Georgia';
    c.fillText('Shubh Vivah', 512, 205);
    c.font = 'italic 40px Georgia';
    c.fillText('Ananya  ♥  Rohan', 512, 265);
  }) : canvasTexture(1024, 448, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 448);
    g.addColorStop(0, '#fbf3ea');
    g.addColorStop(1, '#f1dfd2');
    c.fillStyle = g;
    c.fillRect(0, 0, 1024, 448);
    // Arch outline and flowers along it.
    c.strokeStyle = '#c9a24a';
    c.lineWidth = 8;
    c.beginPath();
    c.moveTo(250, 448); c.lineTo(250, 210); c.arc(512, 210, 262, Math.PI, 0); c.lineTo(774, 448);
    c.stroke();
    for (let i = 0; i <= 60; i++) {
      const a = Math.PI + (i / 60) * Math.PI;
      const x = 512 + Math.cos(a) * 262;
      const y = 210 + Math.sin(a) * 262;
      c.fillStyle = ['#f3c1cb', '#fffaf3', '#e99aae', '#f7d6dc'][i % 4];
      c.beginPath(); c.arc(x, y, 15 + (i % 3) * 3, 0, Math.PI * 2); c.fill();
    }
    for (const x of [250, 774]) for (let y = 220; y < 448; y += 26) {
      c.fillStyle = ['#f3c1cb', '#fffaf3', '#e99aae'][(y / 26) % 3 | 0];
      c.beginPath(); c.arc(x, y, 15, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#b8892f';
    c.textAlign = 'center';
    c.font = 'italic bold 78px Georgia';
    c.fillText('Shubh Vivah', 512, 205);
    c.font = 'italic 40px Georgia';
    c.fillText('Ananya  ♥  Rohan', 512, 265);
  });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 5, 12), std('#ffffff', { map: wallTex, emissive: '#2a1a14', emissiveIntensity: 0.25 }));
  wall.position.set(sx + 3, 3, 0);
  root.add(wall);

  // Sofa for the couple: ivory with gold frame and pink cushions.
  const sofa = new THREE.Mesh(
    mergeGeometries([
      colorGeom(new THREE.BoxGeometry(0.9, 0.45, 2.8).translate(0, 0.22, 0), '#f8efe4'),
      colorGeom(new THREE.BoxGeometry(0.2, 0.9, 2.9).translate(0.38, 0.6, 0), PALETTE.goldLight),
      colorGeom(new THREE.BoxGeometry(0.16, 0.36, 0.42).translate(0.22, 0.6, -0.6), T.chair[1]),
      colorGeom(new THREE.BoxGeometry(0.16, 0.36, 0.42).translate(0.22, 0.6, 0.6), T.chair[1]),
    ])!,
    std('#ffffff', { vertexColors: true, roughness: 0.5 }),
  );
  sofa.position.set(sx + 2.35, 1.0, 0);
  sofa.castShadow = true;
  root.add(sofa);

  // Mandap pillars and canopy.
  const px = [sx - 2.0, sx + 2.6];
  const pz = [-4.6, 4.6];
  for (const x of px) for (const z of pz) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.17, 3.3, 14), GOLD());
    p.position.set(x, 1 + 1.65, z);
    p.castShadow = true;
    root.add(p);
  }
  const beam = (len: number, x: number, z: number, alongZ: boolean) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(alongZ ? 0.24 : len, 0.24, alongZ ? len : 0.24), GOLD());
    b.position.set(x, 4.35, z);
    root.add(b);
  };
  beam(9.6, px[0], 0, true);
  beam(9.6, px[1], 0, true);
  beam(4.8, (px[0] + px[1]) / 2, pz[0], false);
  beam(4.8, (px[0] + px[1]) / 2, pz[1], false);
  // Flower dome on top.
  const domeN = 1100;
  const dome = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.1, 1), std('#ffffff', { roughness: 0.6, emissive: T.flowerGlow, emissiveIntensity: 0.25 }), domeN);
  const m4 = new THREE.Matrix4();
  const col = new THREE.Color();
  const cx = (px[0] + px[1]) / 2;
  for (let i = 0; i < domeN; i++) {
    const u = (i + 0.5) / domeN;
    const phi = Math.acos(1 - u); // upper hemisphere
    const th = i * 2.399963;
    const x = cx + Math.sin(phi) * Math.cos(th) * 2.5;
    const z = Math.sin(phi) * Math.sin(th) * 4.9;
    const y = 4.45 + Math.cos(phi) * 1.3;
    m4.makeTranslation(x, y, z);
    dome.setMatrixAt(i, m4);
    dome.setColorAt(i, col.set(T.flowers[i % T.flowers.length]));
  }
  root.add(dome);
  // Hanging flower strings along the front and sides of the canopy.
  const strands: { x: number; z: number; top: number; len: number }[] = [];
  for (let z = -4.3; z <= 4.31; z += 0.43) strands.push({ x: px[0], z, top: 4.2, len: 0.9 + Math.abs(Math.sin(z)) * 0.35 });
  for (const z of pz) for (let x = px[0] + 0.45; x < px[1]; x += 0.45) strands.push({ x, z, top: 4.2, len: 0.8 });
  flowerStrings(root, strands);

  // Two tall brass diya stands at the front corners, and a warm key light.
  for (const z of [-5.4, 5.4]) {
    const stand = new THREE.Mesh(
      mergeGeometries([
        new THREE.CylinderGeometry(0.22, 0.28, 0.1, 12).translate(0, 0.05, 0),
        new THREE.CylinderGeometry(0.04, 0.05, 1.5, 8).translate(0, 0.8, 0),
        new THREE.CylinderGeometry(0.22, 0.1, 0.12, 12).translate(0, 1.6, 0),
      ])!,
      GOLD(),
    );
    stand.position.set(sx - 2.2, 1, z);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture('rgba(255,200,120,0.95)', 'rgba(255,150,80,0)'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    glow.scale.set(1.2, 1.2, 1);
    glow.position.set(sx - 2.2, 2.75, z);
    const light = new THREE.PointLight('#ffcf9a', 8, 8, 1.6);
    light.position.set(sx - 2.2, 2.8, z);
    root.add(stand, glow, light);
  }
  const spot = new THREE.SpotLight('#ffe9d6', 55, 30, 0.5, 0.5, 1.2);
  spot.position.set(sx - 8, 8, 0);
  spot.target.position.set(sx + 1.7, 1.5, 0);
  root.add(spot, spot.target);
}

/** Entrance: ivory pillars, a gold arch, a blush 'Swagatam' board and flower strings. */
function buildGate(root: THREE.Group, L: Lawn) {
  const gx = -L.halfX;
  for (const z of [-2.9, 2.9]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.75, 4.6, 0.75), std(T.pillar, { roughness: 0.5, emissive: T.backdrop === 'blush' ? '#000000' : '#3a2a00' }));
    p.position.set(gx, 2.3, z);
    p.castShadow = true;
    const band1 = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.16, 0.82), GOLD());
    band1.position.set(gx, 0.3, z);
    const band2 = band1.clone();
    band2.position.y = 4.5;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), GOLD());
    cap.position.set(gx, 4.6, z);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture('rgba(255,215,150,0.9)', 'rgba(255,180,120,0)'), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    glow.scale.set(1.4, 1.4, 1);
    glow.position.set(gx, 5.0, z);
    root.add(p, band1, band2, cap, glow);
  }
  const arch = new THREE.Mesh(new THREE.TorusGeometry(2.9, 0.16, 10, 36, Math.PI).rotateY(Math.PI / 2), GOLD());
  arch.position.set(gx, 4.6, 0);
  root.add(arch);
  const signTex = canvasTexture(512, 128, (c) => {
    c.fillStyle = T.sign[0];
    c.fillRect(0, 0, 512, 128);
    c.strokeStyle = '#c9a24a';
    c.lineWidth = 8;
    c.strokeRect(6, 6, 500, 116);
    c.fillStyle = T.sign[1];
    c.font = 'italic bold 62px Georgia';
    c.textAlign = 'center';
    c.fillText('Swagatam', 256, 86);
  });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.0, 4.4), std(T.sign[0]));
  sign.position.set(gx, 5.55, 0);
  root.add(sign);
  for (const side of [1, -1]) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 0.95), std('#ffffff', { map: signTex, emissive: '#2a1a14', emissiveIntensity: 0.25 }));
    face.position.set(gx + side * 0.11, 5.55, 0);
    face.rotation.y = side * Math.PI / 2;
    root.add(face);
  }
  const strands: { x: number; z: number; top: number; len: number }[] = [];
  for (let z = -2.5; z <= 2.51; z += 0.36) {
    const top = 4.6 + Math.sqrt(Math.max(0, 2.9 * 2.9 - z * z)) - 0.25;
    strands.push({ x: gx + 0.05, z, top, len: Math.min(1.6, top - 3.3) });
  }
  flowerStrings(root, strands);
}

/** Buffet: ivory counter, blush skirt with a gold band, brass chafing dishes, pastel canopy. */
function buildBuffet(root: THREE.Group, L: Lawn) {
  void L;
  const z = -15.9;
  const counter = new THREE.Mesh(new THREE.BoxGeometry(24, 0.9, 1), std(PALETTE.white, { roughness: 0.5 }));
  counter.position.set(-3, 0.45, z);
  counter.castShadow = true;
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(24.1, 0.55, 1.05), std(T.buffetSkirt));
  skirt.position.set(-3, 0.28, z);
  const band = new THREE.Mesh(new THREE.BoxGeometry(24.12, 0.07, 1.07), GOLD());
  band.position.set(-3, 0.58, z);
  root.add(counter, skirt, band);
  const dish = new THREE.InstancedMesh(
    mergeGeometries([
      new THREE.CylinderGeometry(0.3, 0.26, 0.12, 14).translate(0, 0.06, 0),
      new THREE.SphereGeometry(0.28, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.12, 0),
      new THREE.SphereGeometry(0.04, 8, 6).translate(0, 0.42, 0),
    ])!,
    GOLD(),
    24,
  );
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < 24; i++) dish.setMatrixAt(i, m4.makeTranslation(-14.5 + i, 0.9, z));
  root.add(dish);
  const canopyTex = canvasTexture(256, 64, (c) => {
    for (let i = 0; i < 16; i++) {
      c.fillStyle = T.canopy[i % T.canopy.length];
      c.fillRect(i * 16, 0, 16, 64);
    }
    c.fillStyle = '#c9a24a';
    c.fillRect(0, 56, 256, 8);
  });
  canopyTex.wrapS = THREE.RepeatWrapping;
  canopyTex.repeat.set(4, 1);
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(25, 0.08, 3), std('#ffffff', { map: canopyTex }));
  canopy.position.set(-3, 2.8, z + 0.3);
  root.add(canopy);
  for (const x of [-15.3, 9.3]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.8, 8), GOLD());
    pole.position.set(x, 1.4, z + 1.6);
    root.add(pole);
  }
}

function buildDj(root: THREE.Group, L: Lawn) {
  const { x, z } = L.dj;
  const desk = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1, 0.9), std(T.djBody, { roughness: 0.5 }));
  desk.position.set(x, 0.5, z);
  const front = new THREE.Mesh(new THREE.BoxGeometry(2.42, 0.12, 0.92), GOLD());
  front.position.set(x, 0.85, z);
  root.add(desk, front);
  for (const dx of [-1.8, 1.8]) {
    const sp = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.8, 0.7), std('#4a3a3c', { roughness: 0.6 }));
    sp.position.set(x + dx, 0.9, z);
    sp.castShadow = true;
    const cone = new THREE.Mesh(new THREE.CircleGeometry(0.28, 16), std('#5a4648', { emissive: T.djGlow, emissiveIntensity: 0.8 }));
    cone.position.set(x + dx, 1.2, z - 0.36);
    cone.rotation.y = Math.PI;
    root.add(sp, cone);
  }
  const party = new THREE.PointLight(T.djGlow, 9, 12, 1.5);
  party.position.set(x, 3, z - 2);
  root.add(party);
}

/** Kanaat: pleated ivory and blush drapes with a gold top band and a scalloped pink pelmet. */
function buildKanaat(root: THREE.Group, L: Lawn) {
  const stripes = canvasTexture(256, 128, (c) => {
    const cols = ['#c1121f', '#ffd166', '#06a77d', '#ffffff', '#c1121f', '#f77f00'];
    for (let i = 0; i < 24; i++) {
      c.fillStyle = cols[i % cols.length];
      c.fillRect(i * 11, 0, 11, 128);
    }
    c.fillStyle = 'rgba(120,0,20,0.9)';
    c.fillRect(0, 0, 256, 14);
  });
  const drape = canvasTexture(256, 128, (c) => {
    for (let i = 0; i < 16; i++) {
      const g = c.createLinearGradient(i * 16, 0, i * 16 + 16, 0);
      const base = i % 4 === 3 ? ['#efc7cd', '#e3b0b9'] : ['#fbf4ec', '#eadbcd'];
      g.addColorStop(0, base[0]);
      g.addColorStop(1, base[1]);
      c.fillStyle = g;
      c.fillRect(i * 16, 0, 16, 128);
    }
    c.fillStyle = '#c9a24a';
    c.fillRect(0, 0, 256, 9);
    c.fillStyle = '#e9b3bc';
    for (let i = 0; i < 8; i++) {
      c.beginPath();
      c.arc(16 + i * 32, 9, 16, 0, Math.PI);
      c.fill();
    }
  });
  const tex = T.kanaat === 'drape' ? drape : stripes;
  tex.wrapS = THREE.RepeatWrapping;
  const make = (len: number) => {
    const t = tex.clone();
    t.needsUpdate = true;
    t.repeat.set(len / 4, 1);
    return new THREE.Mesh(new THREE.BoxGeometry(len, 2.4, 0.06), std('#ffffff', { map: t, side: THREE.DoubleSide, roughness: 0.9 }));
  };
  const out = {} as Record<'north' | 'south' | 'east' | 'west', THREE.Group>;
  const north = new THREE.Group();
  const nm = make(L.halfX * 2);
  nm.position.set(0, 1.2, -L.halfZ);
  north.add(nm);
  const south = new THREE.Group();
  const sm = make(L.halfX * 2);
  sm.position.set(0, 1.2, L.halfZ);
  south.add(sm);
  const east = new THREE.Group();
  const em = make(L.halfZ * 2);
  em.rotation.y = Math.PI / 2;
  em.position.set(L.halfX, 1.2, 0);
  east.add(em);
  const west = new THREE.Group();
  for (const side of [-1, 1]) {
    const len = L.halfZ - 3;
    const wm = make(len);
    wm.rotation.y = Math.PI / 2;
    wm.position.set(-L.halfX, 1.2, side * (3 + len / 2));
    west.add(wm);
  }
  out.north = north;
  out.south = south;
  out.east = east;
  out.west = west;
  for (const g of Object.values(out)) {
    g.traverse((o) => ((o as THREE.Mesh).castShadow = true));
    root.add(g);
  }
  return out;
}

/** Warm fairy lights strung between slim ivory poles with gold caps. */
function buildFairyLights(root: THREE.Group, L: Lawn): THREE.InstancedMesh {
  const per = 60;
  const lines = 7;
  const bulbs = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.06, 6, 4),
    new THREE.MeshBasicMaterial({ color: T.bulb }),
    per * lines,
  );
  const m4 = new THREE.Matrix4();
  let n = 0;
  const poleMat = std(T.pole, { roughness: 0.5 });
  const capMat = GOLD();
  for (let l = 0; l < lines; l++) {
    const z = -L.halfZ + 2 + (l * (L.halfZ * 2 - 4)) / (lines - 1);
    for (let k = 0; k < per; k++) {
      const f = k / (per - 1);
      const x = -L.halfX + f * L.halfX * 2;
      const y = 5.2 - Math.sin(f * Math.PI * 4) ** 2 * 0.9;
      m4.makeTranslation(x, y, z);
      bulbs.setMatrixAt(n++, m4);
    }
    for (const x of [-L.halfX, 0, L.halfX]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 5.3, 8), poleMat);
      pole.position.set(x, 2.65, z);
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), capMat);
      cap.position.set(x, 5.35, z);
      root.add(pole, cap);
    }
  }
  root.add(bulbs);
  return bulbs;
}

/** Show or hide spare tables and their chairs. */
export function setTableVisible(w: World, t: Table, on: boolean) {
  const m4 = new THREE.Matrix4();
  const sc0 = on ? 1 : 0;
  m4.compose(new THREE.Vector3(t.pos.x, 0, t.pos.z), new THREE.Quaternion(), new THREE.Vector3(sc0, sc0, sc0));
  w.tables.setMatrixAt(t.id, m4);
  m4.compose(new THREE.Vector3(t.pos.x, 0.88, t.pos.z), new THREE.Quaternion(), new THREE.Vector3(sc0, sc0, sc0));
  w.centrepieces.setMatrixAt(t.id, m4);
  w.tables.instanceMatrix.needsUpdate = true;
  w.centrepieces.instanceMatrix.needsUpdate = true;
  for (let k = 0; k < SEATS_PER_TABLE; k++) {
    const p = chairPos(t, k);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), chairYaw(k) + Math.PI);
    m4.compose(new THREE.Vector3(p.x, 0, p.z), q, new THREE.Vector3(sc0, sc0, sc0));
    w.chairs.setMatrixAt(t.id * SEATS_PER_TABLE + k, m4);
  }
  w.chairs.instanceMatrix.needsUpdate = true;
}
