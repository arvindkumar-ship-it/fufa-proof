// Interactive seating: the player picks a family (Fufa ji, Dada ji, anyone) and
// puts them at a table. Every table gets a coloured ring for how good it is for
// that family, with the reasons on hover. Before the night starts a choice is a
// "Reserved" board (kept for every new night); during the night the organiser
// walks over and moves them.

import * as THREE from 'three';
import { ROLE_NAMES, familyStar } from '../../engine/scenario';
import type { Simulation } from '../../engine/sim';
import type { Family, Scenario, TableRating } from '../../engine/types';
import { makeLabel } from './people';
import type { World } from './scene';

const LEVEL_COLOR: Record<TableRating['level'], string> = {
  good: '#3ddc97',
  ok: '#f4c542',
  bad: '#ff6b4a',
  no: '#4b5268',
};

export interface SeatingHost {
  sim(): Simulation;
  scenario(): Scenario;
  world(): World;
  camera: THREE.PerspectiveCamera;
  /** Fly the camera to look at a point on the lawn. */
  focus(x: number, z: number): void;
  /** Called after the player changed something, so the HUD and boards redraw. */
  changed(): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Phones show one panel at a time over the scene: close it so the tables can be tapped. */
export const closePanelsOnPhone = (): void => {
  if (window.matchMedia('(max-width: 1100px)').matches) document.body.classList.remove('show-left', 'show-right');
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class Seating {
  selected: number | null = null;
  /** Choices made before the night starts; every new night starts with them. */
  readonly overrides = new Map<number, number>();
  private ratings: TableRating[] = [];
  private rings!: THREE.InstancedMesh;
  private feet!: THREE.InstancedMesh;
  private labels: { sprite: THREE.Sprite; member: number }[] = [];
  private labelRoot = new THREE.Group();
  private ray = new THREE.Raycaster();
  private showNames = true;
  private families: Family[] = [];

  constructor(private host: SeatingHost) {}

  /** Build the meshes once the world exists. */
  private bound = false;

  /** Add the rings and labels to the current 3D world; wire the panel once. */
  attach(): void {
    const w = this.host.world();
    const ringGeo = new THREE.RingGeometry(1.9, 2.25, 40).rotateX(-Math.PI / 2);
    this.rings = new THREE.InstancedMesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92, toneMapped: false, depthWrite: false }),
      this.host.scenario().tables.length,
    );
    this.rings.count = 0;
    this.rings.renderOrder = 2;
    w.root.add(this.rings);
    this.feet = new THREE.InstancedMesh(
      new THREE.RingGeometry(0.28, 0.4, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffd54f', transparent: true, opacity: 0.95, toneMapped: false, depthWrite: false }),
      24,
    );
    this.feet.count = 0;
    this.feet.frustumCulled = false;
    w.root.add(this.feet, this.labelRoot);
    if (this.bound) {
      // The 3D world was rebuilt (theme change): meshes re-added, listeners already in place.
      if (this.selected !== null) this.rate();
      return;
    }
    this.bound = true;

    $('select-cancel').addEventListener('click', () => this.deselect());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.deselect();
    });
    $<HTMLInputElement>('names').addEventListener('change', (e) => {
      this.showNames = (e.target as HTMLInputElement).checked;
    });
    const search = $<HTMLInputElement>('fam-search');
    const pick = (exactOnly: boolean): void => {
      const q = search.value.trim().toLowerCase();
      if (!q) return;
      const f =
        this.families.find((x) => x.name.toLowerCase() === q) ??
        (exactOnly ? undefined : this.families.find((x) => x.name.toLowerCase().includes(q)));
      if (f) {
        closePanelsOnPhone();
        this.select(f.id);
        search.value = '';
        search.blur();
      } else if (!exactOnly) {
        this.toast(`"${search.value.trim()}" naam ki koi family nahi mili`, false);
      }
    };
    // Picking from the list fires 'change' with the full name; Enter takes the first partial match.
    search.addEventListener('change', () => pick(true));
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') pick(false);
    });
    $('vip-list').addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      const fid = Number(b.dataset.fid);
      closePanelsOnPhone(); // on a phone the panel covers the tables you need to tap
      if (b.dataset.act === 'seat') this.select(fid);
      else this.lookAt(fid);
    });
    $('toast').addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button[data-fid]') as HTMLElement | null;
      if (b) this.select(Number(b.dataset.fid));
    });
    $('clear-manual').addEventListener('click', () => {
      this.overrides.clear();
      this.host.changed();
      this.toast('Aapke saare badlav hata diye. Naye night se plan wali seating.', true);
      this.renderManualNote();
    });
  }

  /** A new night started (new Simulation). */
  newNight(): void {
    const sim = this.host.sim();
    this.selected = null;
    this.ratings = [];
    this.rings.count = 0;
    for (const l of this.labels) this.labelRoot.remove(l.sprite);
    this.labels = [];
    sim.people.forEach((m, i) => {
      if (!m.role) return;
      const isFufa = m.role === 'fufa';
      const sp = makeLabel(ROLE_NAMES[m.role], isFufa ? '#ff5252' : m.role.startsWith('mausa') ? '#ff8a65' : '#f4b43c', 0.62);
      sp.visible = false;
      this.labelRoot.add(sp);
      this.labels.push({ sprite: sp, member: i });
    });
    this.families = [...this.host.scenario().families, this.host.scenario().rsvpFamily];
    const dl = $('fam-list');
    dl.innerHTML = this.families.map((f) => `<option value="${esc(f.name)}"></option>`).join('');
    this.renderVipList();
    this.renderManualNote();
    $('select-bar').classList.add('hidden');
  }

  private vipFamilies(): Family[] {
    return this.families.filter((f) => f.members.some((m) => m.role)).sort((a, b) => a.id - b.id);
  }

  renderVipList(): void {
    const sim = this.host.sim();
    $('vip-list').innerHTML = this.vipFamilies()
      .map((f) => {
        const names = f.members.filter((m) => m.role).map((m) => ROLE_NAMES[m.role!]).join(' + ');
        return `<div class="vip" data-fid="${f.id}">
          <div class="vip-name">${esc(names)}${f.members.some((m) => m.wheelchair) ? ' <span title="wheelchair">♿</span>' : ''}</div>
          <div class="vip-fam">${esc(f.name)} · ${f.members.length} log</div>
          <div class="vip-where" data-where="${f.id}">${esc(sim.whereIs(f.id))}</div>
          <div class="vip-btns"><button data-act="seat" data-fid="${f.id}">Bithao</button><button data-act="look" data-fid="${f.id}">Dekho</button></div>
        </div>`;
      })
      .join('');
  }

  private renderManualNote(): void {
    const n = this.overrides.size;
    $('manual-note').textContent = n ? `${n} families aapki pasand ki table pe (har nayi raat mein bhi)` : '';
    $('clear-manual').classList.toggle('hidden', n === 0);
  }

  /** Once a simulated minute: statuses and ring colours. */
  minute(): void {
    const sim = this.host.sim();
    document.querySelectorAll<HTMLElement>('[data-where]').forEach((el) => {
      el.textContent = sim.whereIs(Number(el.dataset.where));
    });
    document.querySelectorAll<HTMLElement>('.vip').forEach((el) => el.classList.toggle('on', Number(el.dataset.fid) === this.selected));
    if (this.selected !== null) this.rate();
  }

  select(fid: number): void {
    const sim = this.host.sim();
    const fs = sim.famState(fid);
    if (!fs) return;
    this.selected = fid;
    this.rate();
    const star = familyStar(fs.fam);
    const who = star && !fs.fam.name.includes(star) ? `${star} (${fs.fam.name})` : fs.fam.name;
    const good = this.ratings.filter((r) => r.level === 'good').length;
    $('select-text').innerHTML = `<b>${esc(who)}</b> ko kahan bithayein? <span class="lg good">●</span> achhi <span class="lg ok">●</span> theek <span class="lg bad">●</span> thandi/mushkil <span class="lg no">●</span> nahi ho sakta · ${good} achhi tables · table pe click karo`;
    $('select-bar').classList.remove('hidden');
    this.minute();
    const home = fs.table >= 0 ? fs.table : sim.manual.get(fid) ?? sim.plan?.assign[fid];
    if (home !== undefined) {
      const t = this.host.scenario().tables[home];
      this.host.focus(t.pos.x, t.pos.z);
    }
  }

  deselect(): void {
    this.selected = null;
    this.rings.count = 0;
    this.feet.count = 0;
    $('select-bar').classList.add('hidden');
    this.minute();
  }

  private rate(): void {
    const sim = this.host.sim();
    const sc = this.host.scenario();
    if (this.selected === null) return;
    this.ratings = sc.tables.map((t) => sim.rateTable(this.selected!, t.id));
    const m4 = new THREE.Matrix4();
    const fs = sim.famState(this.selected)!;
    let n = 0;
    sc.tables.forEach((t, i) => {
      if (t.spare && !sim.spareOn.has(t.id)) return;
      m4.makeTranslation(t.pos.x, 0.06, t.pos.z);
      this.rings.setMatrixAt(n, m4);
      const here = fs.table === t.id || (fs.table < 0 && (sim.manual.get(fs.fam.id) ?? sim.plan?.assign[fs.fam.id]) === t.id);
      this.rings.setColorAt(n, new THREE.Color(here ? '#ffffff' : LEVEL_COLOR[this.ratings[i].level]));
      (this.rings.userData.ids ??= [])[n] = t.id;
      n++;
    });
    this.rings.count = n;
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.rings.computeBoundingSphere();
  }

  /** Per frame: rings under the chosen family's feet, and name labels. */
  frame(alpha: number, time: number): void {
    const sim = this.host.sim();
    const m4 = new THREE.Matrix4();
    let n = 0;
    if (this.selected !== null) {
      const fs = sim.famState(this.selected);
      const pulse = 1 + Math.sin(time * 5) * 0.12;
      for (const mi of fs?.members ?? []) {
        if (!sim.visible[mi] || n >= 24) continue;
        const x = sim.px[mi] + (sim.x[mi] - sim.px[mi]) * alpha;
        const z = sim.pz[mi] + (sim.z[mi] - sim.pz[mi]) * alpha;
        m4.compose(new THREE.Vector3(x, 0.07, z), new THREE.Quaternion(), new THREE.Vector3(pulse, 1, pulse));
        this.feet.setMatrixAt(n++, m4);
      }
    }
    this.feet.count = n;
    this.feet.instanceMatrix.needsUpdate = true;
    for (const l of this.labels) {
      const i = l.member;
      const on = this.showNames && sim.visible[i] === 1;
      l.sprite.visible = on;
      if (!on) continue;
      const x = sim.px[i] + (sim.x[i] - sim.px[i]) * alpha;
      const z = sim.pz[i] + (sim.z[i] - sim.pz[i]) * alpha;
      const seated = sim.seated[i] === 1 || sim.people[i].wheelchair;
      l.sprite.position.set(x, seated ? 1.75 : 2.15, z);
    }
  }

  private tableUnder(ndc: THREE.Vector2): number | null {
    this.ray.setFromCamera(ndc, this.host.camera);
    const w = this.host.world();
    const targets: THREE.Object3D[] = [w.tables];
    if (this.rings.count) targets.push(this.rings);
    const hit = this.ray.intersectObjects(targets, false)[0];
    if (!hit || hit.instanceId === undefined) return null;
    if (hit.object === this.rings) return (this.rings.userData.ids as number[])[hit.instanceId] ?? null;
    return hit.instanceId;
  }

  /** A click on the lawn. `person` is the member index under the pointer, if any. */
  click(ndc: THREE.Vector2, person: number | null): void {
    const sim = this.host.sim();
    // With a family chosen, a click near a table means "seat them here", even if
    // the pointer is over a guest sitting at that table.
    const tid = this.tableUnder(ndc);
    if (this.selected === null || tid === null) {
      if (person !== null) {
        this.select(sim.familyOfMember(person).fam.id);
        return;
      }
      if (tid !== null) this.tableMenu(tid);
      return;
    }
    const fid = this.selected;
    const res = sim.playerSeat(fid, tid);
    this.toast(res.text, res.ok);
    if (!res.ok) return;
    if (sim.t < 1) {
      // Before the night: these are plan choices, kept for every new night.
      this.overrides.clear();
      for (const [f, t] of sim.manual) this.overrides.set(f, t);
      this.renderManualNote();
    }
    this.deselect();
    this.host.changed();
  }

  /** Without a selection, clicking a table lists who sits (or will sit) there. */
  private tableMenu(tid: number): void {
    const sim = this.host.sim();
    const ids = new Set<number>(sim.reservedBy[tid]);
    for (const f of sim.fams) if (f.table === tid && f.phase !== 'gone') ids.add(f.fam.id);
    const rows = [...ids].map((fid) => sim.famState(fid)!).filter(Boolean);
    if (!rows.length) {
      this.toast(`Table ${tid + 1}: abhi khaali. Pehle kisi family ko chuno, fir yahan click karo.`, true);
      return;
    }
    $('toast').innerHTML = `<b>Table ${tid + 1}</b> · kisko hilana hai? ${rows
      .map((f) => `<button data-fid="${f.fam.id}">${esc(familyStar(f.fam) ?? f.fam.name)} (${f.members.length})</button>`)
      .join(' ')}`;
    this.showToast(6000);
  }

  /** Tooltip text for the table under the pointer while a family is chosen. */
  hover(ndc: THREE.Vector2): string | null {
    if (this.selected === null) return null;
    const tid = this.tableUnder(ndc);
    if (tid === null) return null;
    const r = this.ratings[tid];
    if (!r) return null;
    const head = r.allowed ? `${r.freeSeats >= r.need ? `${r.freeSeats} khaali / ${r.need} chahiye` : 'adla-badli se'}` : 'nahi ho sakta';
    return `<b>Table ${tid + 1}</b> · ${head}<br>${r.reasons.map((x) => `• ${esc(x)}`).join('<br>')}`;
  }

  lookAt(fid: number): void {
    const sim = this.host.sim();
    const fs = sim.famState(fid);
    if (!fs) return;
    const mi = fs.members.find((i) => sim.visible[i]);
    if (mi !== undefined) {
      this.host.focus(sim.x[mi], sim.z[mi]);
      return;
    }
    const board = sim.manual.get(fid) ?? sim.plan?.assign[fid];
    if (board !== undefined) {
      const t = this.host.scenario().tables[board];
      this.host.focus(t.pos.x, t.pos.z);
      this.toast(`${fs.fam.name} abhi aaye nahi. Unka board Table ${board + 1} pe hai.`, true);
    } else this.toast(`${fs.fam.name} abhi aaye nahi.`, true);
  }

  private toastTimer = 0;
  toast(text: string, ok: boolean): void {
    const el = $('toast');
    el.textContent = text;
    el.classList.toggle('bad', !ok);
    this.showToast(ok ? 3500 : 4500);
  }

  private showToast(ms: number): void {
    const el = $('toast');
    el.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('show', 'bad'), ms);
  }
}
