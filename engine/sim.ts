// The night, simulated. 7 PM to 1 AM in fixed 5-second ticks.
//
// Two modes on the same random draws (same runSeed => same people turn up at
// the same minute), so the comparison is fair:
//   noPlan: guests find seats themselves. Everyone heads for the warmest table
//           with room; heaters are spread evenly by the tent house.
//   plan:   Fufa-Proof plan. Reserved boards on tables, heaters where the plan
//           put them, plates served at the table for bujurg.
//
// Realism that is simulated (all parameters below are assumptions):
//   arrival waves (ladkiwale from ~7:30 PM, baraat as one wave at ~10:25 PM)
//   no-shows and unannounced extra people
//   self-seating: first come takes the warm table
//   chairs stay "held" (shawl on the chair) while a family is at the buffet or stage
//   buffet queue on the draughty north edge
//   heater gas cylinders run out and take 12 minutes to swap
//   wheelchairs only move on carpeted aisles; a wrong table means getting stuck
//   two Mausa ji who must not sit near each other
//   Fufa ji's naraz meter
//   the 9 PM phone call: 6 more people, 2 of them bujurg
//   the organiser has to walk over and ask a family to move: moves cost time and mood

import { Rng } from './rng';
import {
  CHAIR_RADIUS,
  SEATS_PER_TABLE,
  chairPos,
  chairYaw,
  dist,
  pathBetweenTables,
  pathFromTable,
  pathTableToBuffet,
  pathTableToStage,
  pathToGate,
  pathToTable,
} from './layout';
import { ATTEND_P, VIP_ELDER_ROLES, bujurgCount, hasWheelchair } from './scenario';
import { COMFORT, feelsLike } from './thermal';
import { FEUD_MIN_DIST, replan, spreadHeaters } from './planner';
import type {
  Family,
  HeaterSpot,
  Member,
  Metrics,
  Move,
  Plan,
  Scenario,
  SimEvent,
  SimOptions,
  TableRating,
  Table,
  Vec2,
} from './types';

export const DT_SEC = 5;
export const NIGHT_MIN = 360; // 7 PM -> 1 AM
export const RSVP_CALL_MIN = 120; // 9:00 PM
export const RSVP_ARRIVE_MIN = 160; // 9:40 PM
export const BARAAT_MIN = 205; // 10:25 PM
export const VARMALA_MIN = 228; // 10:48 PM
const GAS_SWAP_MIN = 12;
const EXTRA_CHAIR_AFTER_MIN = 15;
const CONVINCE_MIN = 1.5;
const BOARD_EXPIRY_MIN = 150; // 9:30 PM
const WHEELCHAIR_HELP_MIN = 3;

export function clock(min: number): string {
  const total = 19 * 60 + Math.round(min);
  let h = Math.floor(total / 60) % 24;
  const m = total % 60;
  const ampm = h >= 12 && h < 24 ? 'PM' : 'AM';
  h = h % 12 === 0 ? 12 : h % 12;
  return `${h}:${String(m).padStart(2, '0')} ${ampm}`;
}

type Phase =
  | 'notYet'
  | 'walking'
  | 'seated'
  | 'queue'
  | 'photo'
  | 'blocked'
  | 'waitMove'
  | 'gone';

type Goal = 'seat' | 'buffet' | 'back' | 'stage' | 'exit' | 'move' | 'blocked';

interface FamState {
  fam: Family;
  idx: number;
  attending: boolean;
  members: number[]; // indices into sim member arrays
  arriveAt: number;
  eatAt: number;
  photoAt: number;
  leaveAt: number;
  phase: Phase;
  goal: Goal;
  path: Vec2[];
  cum: number[];
  progress: number;
  speed: number; // m per minute
  waitUntil: number;
  table: number; // main table id or -1
  moveTo: number; // pending move target
  ateDone: boolean;
  photoDone: boolean;
  mood: number;
  respectsBoards: boolean;
  anchor: Vec2;
  plateSeva: boolean;
  /** Current round trip, so bujurg with plate seva stay seated only for the buffet. */
  trip: 'none' | 'buffet' | 'stage';
}

interface OrgTask {
  kind: 'move' | 'help';
  famIdx: number;
  to: number;
  /** Asked for by the player (not by a re-plan). */
  player?: boolean;
}

const HELD = -3; // chair held for a wheelchair (cleared space)

export class Simulation {
  readonly sc: Scenario;
  readonly opts: SimOptions;
  t = 0;
  tick = 0;
  done = false;

  // Members (render arrays).
  readonly people: Member[] = [];
  readonly famOf: Int32Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly px: Float32Array;
  readonly pz: Float32Array;
  readonly yaw: Float32Array;
  readonly visible: Uint8Array;
  readonly seated: Uint8Array;
  readonly coldMin: Float32Array;
  readonly seatTable: Int32Array;
  readonly seatK: Int32Array; // chair index, or -1, or 100+ for an extra chair
  readonly standingSince: Float32Array;

  // Tables.
  readonly chairs: Int32Array[]; // per table, SEATS_PER_TABLE entries: -1 free, HELD, or member index
  readonly extra: number[][]; // per table, member indices on extra chairs
  readonly reservedBy: Set<number>[];

  // Heaters.
  activeHeaters: number[];
  readonly heaterOutUntil = new Map<number, number>();
  readonly heaterGasEnd = new Map<number, number>();

  // Organiser.
  org: Vec2;
  orgPrev: Vec2;
  private orgPath: Vec2[] = [];
  private orgCum: number[] = [];
  private orgProg = 0;
  private orgTasks: OrgTask[] = [];
  private orgBusyUntil = 0;
  private orgCurrent: OrgTask | null = null;

  fufaMeter = 0;
  /** The player's own seating choices (familyId -> tableId). */
  readonly manual = new Map<number, number>();
  /** Families the player seated or moved. */
  playerMoves = 0;
  private readonly famIndex = new Map<number, number>();
  /** Spare tables the tent house has set up. */
  readonly spareOn = new Set<number>();
  /** Spare chairs still stacked at the gate. */
  spareLeft: number;
  /** Spare chairs staged next to each table (plan mode). */
  readonly staged: number[];
  readonly events: SimEvent[] = [];
  plan: Plan | null;
  readonly fams: FamState[] = [];
  private readonly tableById: Map<number, Table>;
  private readonly rng: Rng;
  private readonly feudCooldown = new Map<string, number>();
  private readonly tableFeels = new Map<number, number>();
  readonly metrics: Metrics = {
    elderColdMin: 0,
    eldersColdOver30: 0,
    feudIncidents: 0,
    wheelchairBlocked: 0,
    standingMin: 0,
    familiesMoved: 0,
    organiserBusyMin: 0,
    fufaMeterMax: 0,
    fufaLeft: false,
    avgMood: 0,
    guestsArrived: 0,
  };
  rsvpMoves: Move[] = [];

  constructor(sc: Scenario, opts: SimOptions) {
    this.sc = sc;
    this.opts = opts;
    this.rng = new Rng(opts.runSeed).fork('night');
    this.tableById = new Map(sc.tables.map((t) => [t.id, t]));
    // A copy: the player's choices change this night's plan, never the caller's.
    this.plan = opts.mode === 'plan' && opts.plan ? { ...opts.plan, assign: { ...opts.plan.assign } } : null;
    this.activeHeaters = this.plan ? [...this.plan.heaters] : spreadHeaters(sc);

    // Build member list: card list, extras, and the late family.
    const all: Family[] = [...sc.families, sc.rsvpFamily];
    const famMembers: number[][] = [];
    let extraId = 100000;
    for (const f of all) {
      const fr = this.famRng(f.id, 'extra');
      const ids: number[] = [];
      for (const m of f.members) {
        ids.push(this.people.length);
        this.people.push(m);
      }
      if (f.bringsExtra) {
        const n = fr.int(0, 2);
        for (let i = 0; i < n; i++) {
          ids.push(this.people.length);
          this.people.push({ id: extraId++, familyId: f.id, age: 'adult', wheelchair: false });
        }
      }
      famMembers.push(ids);
    }
    const N = this.people.length;
    this.famOf = new Int32Array(N);
    this.x = new Float32Array(N);
    this.z = new Float32Array(N);
    this.px = new Float32Array(N);
    this.pz = new Float32Array(N);
    this.yaw = new Float32Array(N);
    this.visible = new Uint8Array(N);
    this.seated = new Uint8Array(N);
    this.coldMin = new Float32Array(N);
    this.seatTable = new Int32Array(N).fill(-1);
    this.seatK = new Int32Array(N).fill(-1);
    this.standingSince = new Float32Array(N).fill(-1);

    this.chairs = sc.tables.map(() => new Int32Array(SEATS_PER_TABLE).fill(-1));
    this.extra = sc.tables.map(() => []);
    this.reservedBy = sc.tables.map(() => new Set<number>());
    if (this.plan) this.applyBoards(this.plan);
    this.spareLeft = sc.spareChairs;
    this.staged = sc.tables.map(() => 0);
    if (this.plan) {
      for (const [tid, n] of Object.entries(this.plan.spareAt ?? {})) {
        const k = Math.min(n, this.spareLeft);
        this.staged[Number(tid)] += k;
        this.spareLeft -= k;
      }
    }

    this.org = { ...sc.lawn.gate, x: sc.lawn.gate.x + 2, z: 2.2 };
    this.orgPrev = { ...this.org };

    all.forEach((f, idx) => {
      const fr = this.famRng(f.id, 'night');
      // The draw is always made, so other families' nights do not change. Named characters
      // (Fufa ji, both Mausa ji, Dada-Dadi, Samdhi ji...) always come: the story needs them.
      const shows = fr.chance(ATTEND_P[f.status]);
      const attending = f.lateRsvp || f.members.some((m) => m.role !== undefined) || shows;
      let arriveAt: number;
      if (f.lateRsvp) arriveAt = RSVP_ARRIVE_MIN;
      else if (f.side === 'baraat') arriveAt = BARAAT_MIN + fr.range(0, 14);
      else arriveAt = Math.max(8, Math.min(170, fr.normal(52, 26)));
      const hasB = bujurgCount(f) > 0;
      const eatAt =
        f.side === 'baraat' ? fr.range(250, 300) : Math.max(arriveAt + 25, fr.range(115, 205));
      const photoAt =
        f.side === 'baraat' ? fr.range(235, 330) : Math.max(arriveAt + 15, fr.range(95, 300));
      let leaveAt: number;
      if (f.side === 'baraat') leaveAt = 999;
      else if (hasB) leaveAt = eatAt + fr.range(45, 85);
      else leaveAt = fr.range(250, 345);
      for (const mi of famMembers[idx]) this.famOf[mi] = idx;
      const slow = f.members.some((m) => m.wheelchair) ? 36 : hasB ? 48 : 72; // m per minute
      this.fams.push({
        fam: f,
        idx,
        attending,
        members: famMembers[idx],
        arriveAt,
        eatAt,
        photoAt,
        leaveAt,
        phase: 'notYet',
        goal: 'seat',
        path: [],
        cum: [0],
        progress: 0,
        speed: slow,
        waitUntil: 0,
        table: -1,
        moveTo: -1,
        ateDone: false,
        photoDone: false,
        mood: 80,
        respectsBoards: fr.chance(0.9),
        anchor: { ...sc.lawn.gate },
        plateSeva: false,
        trip: 'none',
      });
    });

    // Gas: each heater spot has its own cylinder life (same in both modes).
    for (const s of sc.heaterSpots) {
      const r = new Rng(opts.runSeed).fork(`gas-${s.id}`);
      this.heaterGasEnd.set(s.id, r.range(225, 330));
    }

    this.fams.forEach((f, i) => this.famIndex.set(f.fam.id, i));
    for (const [fid, tid] of Object.entries(opts.manual ?? {})) {
      const t = this.tableById.get(tid);
      if (t && !t.spare && this.famIndex.has(Number(fid))) this.setManual(Number(fid), tid);
    }
  }

  /** The family Fufa ji came with. */
  private get fufaFam(): FamState {
    return this.fams.find((f) => f.fam.members.some((m) => m.role === 'fufa')) ?? this.fams[0];
  }

  private famRng(fid: number, label: string): Rng {
    return new Rng(this.opts.runSeed).fork(`fam-${fid}-${label}`);
  }

  private applyBoards(plan: Plan): void {
    for (const s of this.reservedBy) s.clear();
    for (const [fid, tid] of Object.entries(plan.assign)) {
      if (!this.manual.has(Number(fid))) this.reservedBy[tid].add(Number(fid));
    }
    for (const [fid, tid] of this.manual) this.reservedBy[tid].add(fid);
  }

  /** Put the player's "Reserved" board for a family on a table. */
  private setManual(fid: number, tid: number): void {
    this.manual.set(fid, tid);
    for (const set of this.reservedBy) set.delete(fid);
    this.reservedBy[tid].add(fid);
    if (this.plan) {
      this.plan.assign[fid] = tid;
      if (this.plan.plannedSize[fid] === undefined) {
        this.plan.plannedSize = { ...this.plan.plannedSize, [fid]: this.famState(fid)!.fam.members.length };
      }
    }
  }

  famState(fid: number): FamState | undefined {
    const i = this.famIndex.get(fid);
    return i === undefined ? undefined : this.fams[i];
  }

  private log(kind: SimEvent['kind'], text: string, at?: Vec2): void {
    this.events.push({ t: this.t, kind, text: `${clock(this.t)} · ${text}`, at });
  }

  heaterSpotsOn(): HeaterSpot[] {
    const out: HeaterSpot[] = [];
    for (const id of this.activeHeaters) {
      const until = this.heaterOutUntil.get(id);
      if (until !== undefined && this.t < until) continue;
      out.push(this.sc.heaterSpots[id]);
    }
    return out;
  }

  isHeaterOn(id: number): boolean {
    if (!this.activeHeaters.includes(id)) return false;
    const until = this.heaterOutUntil.get(id);
    return !(until !== undefined && this.t < until);
  }

  // ---------- path helpers ----------
  private setPath(fs: FamState, path: Vec2[], goal: Goal): void {
    fs.path = path;
    fs.cum = [0];
    for (let i = 1; i < path.length; i++) fs.cum.push(fs.cum[i - 1] + dist(path[i - 1], path[i]));
    fs.progress = 0;
    fs.goal = goal;
    fs.phase = 'walking';
  }

  private pointAt(path: Vec2[], cum: number[], s: number): { p: Vec2; dir: number } {
    if (path.length === 1) return { p: path[0], dir: 0 };
    const total = cum[cum.length - 1];
    const d = Math.max(0, Math.min(total, s));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const a = path[i - 1];
    const b = path[i];
    const seg = cum[i] - cum[i - 1] || 1;
    const f = (d - cum[i - 1]) / seg;
    return {
      p: { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f },
      dir: Math.atan2(b.x - a.x, b.z - a.z),
    };
  }

  // ---------- seating ----------
  private freeChairs(tid: number): number {
    let n = 0;
    for (const c of this.chairs[tid]) if (c === -1) n++;
    return n;
  }

  /** Seat the given members at a table. Returns members that did not fit. */
  private seatMembers(fs: FamState, tid: number, mems: number[]): number[] {
    const ch = this.chairs[tid];
    const left: number[] = [];
    const sorted = [...mems].sort((a, b) => Number(this.people[b].wheelchair) - Number(this.people[a].wheelchair));
    for (const mi of sorted) {
      const m = this.people[mi];
      let k = -1;
      if (m.wheelchair && !this.tableById.get(tid)!.accessible) {
        // A wheelchair cannot reach a table off the carpet.
        left.push(mi);
        continue;
      }
      if (m.wheelchair) {
        for (let i = 0; i < SEATS_PER_TABLE; i++) {
          if (ch[i] === -1 && ch[(i + 1) % SEATS_PER_TABLE] === -1) {
            k = i;
            break;
          }
        }
        if (k >= 0) ch[(k + 1) % SEATS_PER_TABLE] = HELD;
      } else {
        k = ch.indexOf(-1);
      }
      if (k < 0) {
        left.push(mi);
        continue;
      }
      ch[k] = mi;
      this.seatTable[mi] = tid;
      this.seatK[mi] = k;
    }
    if (fs.table < 0 && left.length < mems.length) fs.table = tid;
    return left;
  }

  private releaseSeats(fs: FamState): void {
    for (const mi of fs.members) {
      const tid = this.seatTable[mi];
      if (tid < 0) continue;
      const ch = this.chairs[tid];
      const k = this.seatK[mi];
      if (k >= 0 && k < SEATS_PER_TABLE) {
        ch[k] = -1;
        if (this.people[mi].wheelchair) {
          const n = (k + 1) % SEATS_PER_TABLE;
          if (ch[n] === HELD) ch[n] = -1;
        }
      } else if (k >= 100) {
        const ex = this.extra[tid];
        const i = ex.indexOf(mi);
        if (i >= 0) ex.splice(i, 1);
      }
      this.seatTable[mi] = -1;
      this.seatK[mi] = -1;
      this.seated[mi] = 0;
    }
    fs.table = -1;
  }

  /**
   * Reserved boards expire: if a ladkiwale family has not come by 9:30 PM, the
   * organiser takes the board away. Baraat boards hold until the varmala.
   */
  private boardHolds(fid: number): boolean {
    const other = this.famState(fid);
    if (!other || other.phase === 'gone') return false;
    if (other.phase !== 'notYet') return other.table < 0; // on the way: still needs the seats
    const expiry = other.fam.side === 'baraat' ? VARMALA_MIN + 15 : BOARD_EXPIRY_MIN;
    return this.t < expiry;
  }

  /** Free chairs at a table that this family may use, honouring boards if it respects them. */
  private usableSeats(tid: number, fs: FamState, honourBoards = fs.respectsBoards): number {
    const free = this.freeChairs(tid);
    if (!honourBoards || (!this.plan && this.manual.size === 0)) return free;
    let held = 0;
    for (const fid of this.reservedBy[tid]) {
      if (fid === fs.fam.id) continue;
      if (this.boardHolds(fid)) held += this.plan?.plannedSize[fid] ?? this.famState(fid)?.fam.members.length ?? 0;
    }
    return Math.max(0, free - held);
  }

  /** Where an unplanned or no-plan family wants to sit. */
  private chooseSelf(fs: FamState, accessibleOnly: boolean): number {
    const n = fs.members.length + (hasWheelchair(fs.fam) ? 1 : 0);
    let best = -1;
    let bestS = -Infinity;
    for (const t of this.sc.tables) {
      if (t.spare && !this.spareOn.has(t.id)) continue;
      if (accessibleOnly && !t.accessible) continue;
      const free = this.usableSeats(t.id, fs);
      if (free <= 0) continue;
      const warm = this.tableFeels.get(t.id) ?? 0;
      const fits = free >= n ? 25 : -10 * (n - free);
      const stage = 6 * (1 - t.stageDist / 55);
      const side = (fs.fam.side === 'baraat') === t.pos.z > 0 ? 2 : 0;
      const s = fs.members.length * warm + fits + stage * fs.members.length + side;
      if (s > bestS || (s === bestS && t.id < best)) {
        bestS = s;
        best = t.id;
      }
    }
    return best;
  }

  private targetTable(fs: FamState): number {
    const mine = this.manual.get(fs.fam.id);
    if (mine !== undefined) return mine;
    if (this.plan) {
      const tid = this.plan.assign[fs.fam.id];
      if (tid !== undefined) return tid;
    }
    return this.chooseSelf(fs, false);
  }

  private startArrival(fs: FamState): void {
    this.metrics.guestsArrived += fs.members.length;
    for (const mi of fs.members) {
      this.visible[mi] = 1;
      this.x[mi] = this.px[mi] = this.sc.lawn.gate.x;
      this.z[mi] = this.pz[mi] = this.sc.lawn.gate.z;
    }
    if (this.plan) fs.plateSeva = bujurgCount(fs.fam) > 0 && this.plan.assign[fs.fam.id] !== undefined;
    const tid = this.targetTable(fs);
    if (tid < 0) {
      fs.anchor = { x: this.sc.lawn.gate.x + 3, z: -2.5 };
      fs.phase = 'seated';
      for (const mi of fs.members) this.standingSince[mi] = this.t;
      this.log('standing', `${fs.fam.name}: koi table khaali nahi, sab khade hain`, fs.anchor);
      return;
    }
    const t = this.tableById.get(tid)!;
    if (hasWheelchair(fs.fam) && !t.accessible) {
      // Wheelchair heads in, gets stuck where the carpet ends.
      const stuckAt = t.path[1] ?? t.path[0];
      this.setPath(fs, [this.sc.lawn.gate, stuckAt], 'blocked');
      fs.moveTo = tid;
      return;
    }
    fs.moveTo = tid;
    this.setPath(fs, pathToTable(t), 'seat');
  }

  private arriveAtTable(fs: FamState, tid: number): void {
    // Take only the chairs this family may use: chairs held by another family's
    // board on the same table stay free for them.
    const unseated = fs.members.filter((mi) => this.seatTable[mi] < 0);
    const room = this.usableSeats(tid, fs);
    let rest = [...this.seatMembers(fs, tid, unseated.slice(0, room)), ...unseated.slice(room)];
    if (rest.length) {
      // Try a neighbouring table within 6 m.
      const t = this.tableById.get(tid)!;
      const near = this.sc.tables
        .filter((o) => o.id !== tid && (!o.spare || this.spareOn.has(o.id)))
        .filter((o) => dist(o.pos, t.pos) < 7 && this.usableSeats(o.id, fs) > 0)
        .sort((a, b) => dist(a.pos, t.pos) - dist(b.pos, t.pos));
      for (const o of near) {
        if (!rest.length) break;
        const k = this.usableSeats(o.id, fs);
        rest = [...this.seatMembers(fs, o.id, rest.slice(0, k)), ...rest.slice(k)];
      }
    }
    // Spare chairs staged at this table (from the plan's tent-house sheet).
    while (rest.length && this.staged[tid] > 0) {
      const mi = rest.shift()!;
      this.staged[tid]--;
      const ex = this.extra[tid];
      this.seatTable[mi] = tid;
      this.seatK[mi] = 100 + ex.length;
      ex.push(mi);
    }
    if (rest.length) {
      for (const mi of rest) {
        this.standingSince[mi] = this.t;
        this.seatTable[mi] = tid; // standing next to the family's table
        this.seatK[mi] = -1;
      }
      const planned = this.plan?.plannedSize[fs.fam.id];
      const over = planned !== undefined ? fs.members.length - planned : 0;
      // Someone who ignored the board and sat on this family's chairs?
      let squatter: string | undefined;
      if (this.plan && over <= 0) {
        for (let mi = 0; mi < this.people.length && !squatter; mi++) {
          if (this.seatTable[mi] !== tid || this.seatK[mi] < 0 || this.seatK[mi] >= 100) continue;
          const other = this.familyOfMember(mi);
          if (other.fam.id !== fs.fam.id && !other.respectsBoards && !this.reservedBy[tid].has(other.fam.id)) {
            squatter = other.fam.name;
          }
        }
      }
      const why =
        over > 0
          ? `plan se ${over} log zyada aaye, baaki kursiyon pe boards hain. Tent wale se kursi mangwayi`
          : squatter
            ? `${squatter} board hata ke inki kursiyon pe baith gaye`
            : 'jagah nahi bachi';
      this.log('standing', `${fs.fam.name}: ${rest.length} log khade, ${why}`, this.tableById.get(tid)!.pos);
    }
    if (fs.table < 0) fs.table = tid;
    fs.phase = 'seated';
    for (const mi of fs.members) if (this.seatK[mi] >= 0) this.seated[mi] = 1;
    const t = this.tableById.get(fs.table)!;
    if (fs.fam.members.some((m) => m.role === 'fufa') && t.stageDist > 28) {
      this.fufaMeter += 15;
      this.log('fufa', 'Fufa ji ko peeche bitha diya! Naraz meter +15', t.pos);
    }
  }

  // ---------- organiser ----------
  private orgGo(target: Vec2): void {
    const path = [this.org, { x: this.org.x, z: 0 }, { x: target.x, z: 0 }, target];
    this.orgPath = path;
    this.orgCum = [0];
    for (let i = 1; i < path.length; i++) this.orgCum.push(this.orgCum[i - 1] + dist(path[i - 1], path[i]));
    this.orgProg = 0;
  }

  private stepOrganiser(dtMin: number): void {
    this.orgPrev = { ...this.org };
    if (this.orgPath.length) {
      this.orgProg += 80 * dtMin; // the organiser walks briskly
      const total = this.orgCum[this.orgCum.length - 1];
      const { p } = this.pointAt(this.orgPath, this.orgCum, this.orgProg);
      this.org = p;
      if (this.orgProg >= total) {
        this.orgPath = [];
        this.orgBusyUntil = this.t + (this.orgCurrent?.kind === 'help' ? WHEELCHAIR_HELP_MIN : CONVINCE_MIN);
      }
      this.metrics.organiserBusyMin += dtMin;
      return;
    }
    if (this.orgCurrent) {
      this.metrics.organiserBusyMin += dtMin;
      if (this.t < this.orgBusyUntil) return;
      this.finishTask(this.orgCurrent);
      this.orgCurrent = null;
    }
    // Pick the next task whose family is reachable now.
    const i = this.orgTasks.findIndex((task) => {
      const fs = this.fams[task.famIdx];
      if (task.kind === 'help') return fs.phase === 'blocked';
      if (fs.phase === 'gone') return true; // dropped in finishTask
      return fs.phase === 'seated' || fs.phase === 'notYet' || (task.player === true && fs.phase === 'blocked');
    });
    if (i < 0) return;
    const task = this.orgTasks.splice(i, 1)[0];
    this.orgCurrent = task;
    const fs = this.fams[task.famIdx];
    const where = fs.phase === 'notYet' ? this.tableById.get(task.to)!.pos : fs.table >= 0 ? this.tableById.get(fs.table)!.pos : fs.anchor;
    this.orgGo({ x: where.x + 1.2, z: where.z + (where.z > 0 ? -1.6 : 1.6) });
  }

  private finishTask(task: OrgTask): void {
    const fs = this.fams[task.famIdx];
    if (task.kind === 'help') {
      let tid = this.chooseSelf(fs, true);
      if (tid < 0) {
        // No free carpeted table: go to the nearest one anyway; an extra chair follows.
        let best = Infinity;
        for (const t of this.sc.tables) {
          if (!t.accessible || (t.spare && !this.spareOn.has(t.id))) continue;
          const d = dist(t.pos, fs.anchor);
          if (d < best) {
            best = d;
            tid = t.id;
          }
        }
      }
      fs.moveTo = tid;
      this.setPath(fs, [fs.anchor, { x: fs.anchor.x, z: 0 }, ...pathToTable(this.tableById.get(tid)!).slice(1)], 'seat');
      this.log('wheelchair', `${fs.fam.name}: organiser ne carpet wali table dilwayi`, fs.anchor);
      return;
    }
    if (fs.phase === 'notYet' || fs.phase === 'gone') {
      // Only the board changes (or they have left).
      return;
    }
    const to = this.tableById.get(task.to)!;
    if (fs.phase === 'blocked') {
      fs.moveTo = to.id;
      this.setPath(fs, [fs.anchor, { x: fs.anchor.x, z: 0 }, ...pathToTable(to).slice(1)], 'seat');
      this.log('player', `${fs.fam.name}: organiser khud Table ${to.id + 1} tak le gaye`, fs.anchor);
      return;
    }
    if (fs.phase !== 'seated' || fs.table < 0) {
      this.orgTasks.push(task);
      return;
    }
    const from = this.tableById.get(fs.table)!;
    if (from.id === to.id) return;
    const better = this.isBetter(from.id, to.id);
    this.releaseSeats(fs);
    fs.moveTo = to.id;
    this.setPath(fs, pathBetweenTables(from, to), 'move');
    this.metrics.familiesMoved += 1;
    const isFufa = fs.fam.members.some((m) => m.role === 'fufa');
    if (task.player && better) {
      fs.mood = Math.min(90, fs.mood + 4);
      if (isFufa) {
        this.fufaMeter = Math.max(0, this.fufaMeter - 15);
        this.log('fufa', 'Fufa ji khush: aage wali garam table! Naraz meter -15', to.pos);
      }
    } else {
      fs.mood -= 12;
      if (isFufa) {
        this.fufaMeter += 35;
        this.log('fufa', 'Fufa ji ko uthaya! Naraz meter +35', from.pos);
      }
    }
    this.log(task.player ? 'player' : 'move', `${fs.fam.name} ko Table ${from.id + 1} se Table ${to.id + 1} bheja`, from.pos);
  }

  // ---------- the 9 PM call ----------
  private rsvpCall(): void {
    const fs = this.fams[this.fams.length - 1];
    this.log('rsvp', `Phone: "${fs.fam.name} ke 6 log aa rahe hain, 2 bujurg bhi" (9:40 tak)`);
    if (!this.plan || this.opts.rsvpPolicy === 'none') return;
    const seatedIds = new Set(this.fams.filter((s) => s.phase !== 'notYet' && s.attending).map((s) => s.fam.id));
    const { plan, moves } = replan(this.sc, this.plan, fs.fam, this.opts.rsvpPolicy, seatedIds);
    this.rsvpMoves = moves;
    const heaterChange = plan.heaters.filter((h) => !this.plan!.heaters.includes(h)).length;
    for (const tid of plan.spareTables ?? []) {
      if (this.spareOn.has(tid)) continue;
      this.spareOn.add(tid);
      this.log('move', `Tent wale se ek table aur lagwayi (Table ${tid + 1}, dance floor ke paas)`, this.tableById.get(tid)!.pos);
    }
    this.plan = plan;
    this.applyBoards(plan);
    if (heaterChange > 0) {
      this.activeHeaters = [...plan.heaters];
      this.log('move', `Naya plan: ${heaterChange} heater nayi jagah lage`);
    }
    const label = this.opts.rsvpPolicy === 'naive' ? 'Poora plan dobara' : 'Min-churn re-plan';
    const real = moves.filter((m) => m.familyId !== fs.fam.id && m.from !== null && m.to >= 0);
    const dropped = moves.filter((m) => m.to < 0).length;
    this.log(
      'rsvp',
      `${label}: ${real.length} ${real.length === 1 ? 'family' : 'families'} ki jagah badli` +
        (dropped ? `, ${dropped} ki reserved table hi chhin gayi` : ''),
    );
    for (const m of real) {
      const idx = this.fams.findIndex((s) => s.fam.id === m.familyId);
      if (idx >= 0) this.orgTasks.push({ kind: 'move', famIdx: idx, to: m.to });
    }
  }

  // ---------- the player ----------

  /** How good table `tid` is for family `fid`, right now (or at 10:30 PM before the night starts). */
  rateTable(fid: number, tid: number): TableRating {
    const fs = this.famState(fid)!;
    const t = this.tableById.get(tid)!;
    const reasons: string[] = [];
    const wc = hasWheelchair(fs.fam);
    const need = fs.members.length + (wc ? 1 : 0);
    const own = fs.table === tid ? fs.members.filter((mi) => this.seatTable[mi] === tid).length + (wc ? 1 : 0) : 0;
    const freeSeats = this.usableSeats(tid, fs, true) + own;
    const minute = this.t < 1 ? 210 : this.t;
    const feelsC = feelsLike(t.pos, this.sc.lawn, this.sc.weather, minute, this.heaterSpotsOn());
    const base = { tableId: tid, feelsC, freeSeats, need };
    if (fs.phase === 'gone') return { ...base, allowed: false, score: 0, level: 'no', reasons: ['Ghar chale gaye'] };
    if (fs.phase === 'walking' && fs.goal === 'exit') return { ...base, allowed: false, score: 0, level: 'no', reasons: ['Ghar ja rahe hain'] };
    if (t.spare && !this.spareOn.has(tid)) return { ...base, allowed: false, score: 0, level: 'no', reasons: ['Ye table abhi lagi hi nahi'] };
    if (fs.table === tid && fs.phase === 'seated') return { ...base, allowed: false, score: 0, level: 'no', reasons: ['Abhi yahi baithe hain'] };
    if (wc && !t.accessible) {
      return { ...base, allowed: false, score: 0, level: 'no', reasons: ['Wheelchair yahan nahi pahunchegi (carpet nahi, ghaas)'] };
    }
    let swapWith: number | undefined;
    if (freeSeats < need) {
      swapWith = this.findSwap(fs, t, need, freeSeats);
      if (swapWith === undefined) {
        return { ...base, allowed: false, score: 0, level: 'no', reasons: [`Jagah nahi: ${freeSeats} khaali, ${need} chahiye`] };
      }
    }
    let score = 100;
    const hasB = bujurgCount(fs.fam) > 0;
    const comfort = hasB ? COMFORT.bujurg : COMFORT.adult;
    const margin = feelsC - comfort;
    const when = this.t < 1 ? ' (10:30 PM pe)' : '';
    if (margin < 0) {
      score -= (hasB ? 45 : 15) * Math.min(1, -margin / 3);
      reasons.push(`${hasB ? 'Bujurgon ke liye thandi' : 'Thandi'}: ${feelsC.toFixed(1)}°C${when}`);
    } else {
      reasons.push(`Garam: ${feelsC.toFixed(1)}°C${when}`);
    }
    for (const [a, b] of this.sc.feuds) {
      const enemyId = a === fid ? b : b === fid ? a : -1;
      if (enemyId < 0) continue;
      const enemy = this.famState(enemyId);
      if (!enemy || enemy.phase === 'gone') continue;
      const et = enemy.table >= 0 ? enemy.table : this.manual.get(enemyId) ?? this.plan?.assign[enemyId];
      if (et === undefined) continue;
      const d = dist(this.tableById.get(et)!.pos, t.pos);
      if (d < FEUD_MIN_DIST) {
        score -= 50;
        reasons.push(`${enemy.fam.name} sirf ${d.toFixed(0)} m door: bahas pakki`);
      }
    }
    const vip = fs.fam.tier === 'samdhi' || fs.fam.members.some((m) => m.role === 'fufa' || (m.role && VIP_ELDER_ROLES.includes(m.role)));
    if (vip && t.stageDist > 28) {
      score -= 20;
      reasons.push(`Izzat ka sawaal: stage se ${t.stageDist.toFixed(0)} m door`);
    }
    if (hasB && t.noise > 0.5) {
      score -= 10;
      reasons.push('DJ ke paas: bujurgon ko shor');
    }
    // Getting up costs mood; Fufa ji minds a lot, unless the new table is clearly better.
    if (fs.phase === 'seated' && fs.table >= 0) {
      const better = this.isBetter(fs.table, tid);
      if (fs.fam.members.some((m) => m.role === 'fufa')) {
        if (better) reasons.push('Fufa ji khush honge: aage wali ya garam table');
        else {
          score -= 30;
          reasons.push('Fufa ji ko uthaoge toh naraz honge (meter +35)');
        }
      } else if (!better) {
        score -= 8;
        reasons.push('Baithi hui family ko uthana padega: mood girega');
      }
    }
    if (swapWith !== undefined) {
      const g = this.famState(swapWith)!;
      score -= g.phase === 'seated' ? 15 : 5;
      reasons.push(`Adla-badli: ${g.fam.name}${g.phase === 'seated' ? ' (baithe hue)' : ''} ko Table ${this.homeTable(fs)! + 1} pe bhejna padega`);
    }
    if (reasons.length === 1 && margin >= 0) reasons.push('Achhi jagah');
    score = Math.max(0, Math.round(score));
    return { ...base, allowed: true, score, level: score >= 70 ? 'good' : score >= 40 ? 'ok' : 'bad', reasons, swapWith };
  }

  /** Is table b clearly better than a: closer to the stage, or warmer by 2 C? */
  private isBetter(a: number, b: number): boolean {
    const ta = this.tableById.get(a)!;
    const tb = this.tableById.get(b)!;
    const warmer = (this.tableFeels.get(b) ?? 0) - (this.tableFeels.get(a) ?? 0);
    // Closer to the stage is always better. Warmer only counts if it is not a
    // step back: Fufa ji will not thank you for a warm table at the back.
    const closer = tb.stageDist < ta.stageDist - 3;
    const notFurther = tb.stageDist <= ta.stageDist + 3;
    return closer || (warmer >= 2 && notFurther);
  }

  /** The table a family sits at now, or its board says it will. */
  private homeTable(fs: FamState): number | undefined {
    if (fs.table >= 0) return fs.table;
    return this.manual.get(fs.fam.id) ?? this.plan?.assign[fs.fam.id];
  }

  /** Seats a family takes (or holds) at a table. */
  private seatsAt(fs: FamState, tid: number): number {
    const wc = hasWheelchair(fs.fam) ? 1 : 0;
    if (fs.table === tid) return fs.members.filter((mi) => this.seatTable[mi] === tid).length + wc;
    if (this.reservedBy[tid].has(fs.fam.id) && this.boardHolds(fs.fam.id)) {
      return (this.plan?.plannedSize[fs.fam.id] ?? fs.fam.members.length) + wc;
    }
    return 0;
  }

  /**
   * Adla-badli: a family at table t that could take fs's place, so both fit.
   * Picks the smallest family that is enough, preferring ones not yet seated
   * (only their board moves). Never Fufa ji.
   */
  private findSwap(fs: FamState, t: Table, need: number, free: number): number | undefined {
    const home = this.homeTable(fs);
    if (home === undefined || home === t.id) return undefined;
    const ht = this.tableById.get(home)!;
    const mine = this.seatsAt(fs, home);
    let best: { fid: number; cost: number } | undefined;
    const here = new Set<number>([...this.reservedBy[t.id]]);
    for (const f of this.fams) if (f.table === t.id && f.phase !== 'gone') here.add(f.fam.id);
    for (const gid of here) {
      if (gid === fs.fam.id) continue;
      const g = this.famState(gid);
      if (!g || g.phase === 'gone' || (g.phase === 'walking' && g.goal === 'exit')) continue;
      if (g.fam.members.some((m) => m.role === 'fufa')) continue;
      if (g.phase !== 'notYet' && g.phase !== 'seated') continue;
      const theirs = this.seatsAt(g, t.id);
      if (theirs === 0 || free + theirs < need) continue;
      const gNeed = g.fam.members.length + (hasWheelchair(g.fam) ? 1 : 0);
      if (hasWheelchair(g.fam) && !ht.accessible) continue;
      if (this.usableSeats(home, g, true) + mine < gNeed) continue;
      const cost = (g.phase === 'seated' ? 100 : 0) + theirs;
      if (!best || cost < best.cost) best = { fid: gid, cost };
    }
    return best?.fid;
  }

  /** The player seats (or moves) a family. Returns what happened, in Hinglish. */
  playerSeat(fid: number, tid: number): { ok: boolean; text: string } {
    const fs = this.famState(fid);
    if (!fs || !this.tableById.has(tid)) return { ok: false, text: 'Ye family ya table nahi mili' };
    const t = this.tableById.get(tid)!;
    if (fs.phase === 'gone') return { ok: false, text: `${fs.fam.name} ja chuke hain` };
    if (fs.phase === 'walking' && fs.goal === 'exit') return { ok: false, text: `${fs.fam.name} ghar ja rahe hain` };
    const r = this.rateTable(fid, tid);
    if (!r.allowed) return { ok: false, text: r.reasons[0] };
    let swapText = '';
    if (r.swapWith !== undefined) {
      // Move the other family to our old table first, so the seats free up.
      const home = this.homeTable(fs)!;
      const g = this.famState(r.swapWith)!;
      this.setManual(g.fam.id, home);
      if (g.phase === 'seated') {
        this.orgTasks = this.orgTasks.filter((x) => !(x.player && x.famIdx === g.idx));
        this.orgTasks.unshift({ kind: 'move', famIdx: g.idx, to: home, player: true });
      }
      swapText = ` · badle mein ${g.fam.name} Table ${home + 1} pe`;
    }
    this.setManual(fid, tid);
    this.playerMoves++;
    if (fs.phase === 'notYet') {
      this.log('player', `${fs.fam.name} ke liye Table ${tid + 1} pe "Reserved" board laga`, t.pos);
      return { ok: true, text: `Board laga diya: ${fs.fam.name} aayenge toh Table ${tid + 1} pe baithenge${swapText}` };
    }
    if (fs.phase === 'walking' && fs.goal === 'seat') {
      fs.moveTo = tid;
      this.setPath(fs, [fs.anchor, { x: fs.anchor.x, z: 0 }, ...pathToTable(t).slice(1)], 'seat');
      this.log('player', `${fs.fam.name}: raaste mein hi Table ${tid + 1} ki taraf mod diya`, fs.anchor);
      return { ok: true, text: `${fs.fam.name} ab Table ${tid + 1} ki taraf ja rahe hain${swapText}` };
    }
    const task: OrgTask = { kind: 'move', famIdx: fs.idx, to: tid, player: true };
    this.orgTasks = this.orgTasks.filter((x) => !(x.player && x.famIdx === fs.idx));
    // After a swap, the other family's move goes first.
    const first = this.orgTasks[0]?.player && r.swapWith !== undefined ? 1 : 0;
    this.orgTasks.splice(first, 0, task);
    const later = fs.phase === 'seated' || fs.phase === 'blocked' ? '' : ' (wapas table pe aate hi)';
    this.log('player', `Organiser ko bheja: ${fs.fam.name} ko Table ${tid + 1} pe le jao${later}`, t.pos);
    return { ok: true, text: `Organiser bhaiya ja rahe hain${later}${swapText}` };
  }

  /** Where a family is, in words, for the characters panel. */
  whereIs(fid: number): string {
    const fs = this.famState(fid);
    if (!fs) return '';
    if (fs.phase === 'notYet') {
      const board = this.manual.get(fid) ?? this.plan?.assign[fid];
      if (!fs.attending && this.t > fs.arriveAt + 20) {
        // Said they would come, never did.
        return board !== undefined ? `Aaye hi nahi · Table ${board + 1} ka board khaali gaya` : 'Aaye hi nahi';
      }
      const when = clock(fs.arriveAt);
      return board !== undefined ? `Aane wale hain (~${when}) · board Table ${board + 1}` : `Aane wale hain (~${when})`;
    }
    if (fs.phase === 'gone') return 'Ghar chale gaye';
    if (fs.phase === 'blocked') return 'Wheelchair atki hai!';
    if (fs.phase === 'queue') return 'Buffet ki line mein';
    if (fs.phase === 'photo') return 'Stage pe photo';
    if (fs.phase === 'walking') return fs.goal === 'exit' ? 'Ghar ja rahe hain' : fs.goal === 'seat' || fs.goal === 'move' ? `Table ${fs.moveTo + 1} ki taraf` : 'Chal rahe hain';
    if (fs.table < 0) return 'Khade hain, table nahi mili';
    const standing = fs.members.filter((mi) => this.seatK[mi] === -1).length;
    return `Table ${fs.table + 1}${standing ? ` · ${standing} khade` : ''}`;
  }

  // ---------- main loop ----------
  step(): void {
    if (this.done) return;
    const dtMin = DT_SEC / 60;
    this.px.set(this.x);
    this.pz.set(this.z);
    const prevT = this.t;
    this.t += dtMin;
    this.tick++;

    // Scheduled events.
    if (prevT < RSVP_CALL_MIN && this.t >= RSVP_CALL_MIN) this.rsvpCall();
    if (prevT < BARAAT_MIN && this.t >= BARAAT_MIN) this.log('baraat', 'Baraat aa gayi! Dhol baj raha hai, ~38 families ek saath', this.sc.lawn.gate);
    if (prevT < VARMALA_MIN && this.t >= VARMALA_MIN) this.log('varmala', 'Varmala ho rahi hai, sab stage ki taraf', this.sc.lawn.stage);
    for (const id of this.activeHeaters) {
      const end = this.heaterGasEnd.get(id)!;
      if (prevT < end && this.t >= end) {
        this.heaterOutUntil.set(id, end + GAS_SWAP_MIN);
        this.log('heater-out', `Heater ${id + 1} ka gas khatam, cylinder badal rahe hain`, this.sc.heaterSpots[id].pos);
      }
      const back = end + GAS_SWAP_MIN;
      if (prevT < back && this.t >= back) this.log('heater-back', `Heater ${id + 1} phir se chalu`, this.sc.heaterSpots[id].pos);
    }

    // Once a minute: table warmth (used for choices and metrics).
    const minuteTick = Math.floor(prevT) !== Math.floor(this.t);
    if (minuteTick || this.tick === 1) {
      const on = this.heaterSpotsOn();
      for (const tb of this.sc.tables) this.tableFeels.set(tb.id, feelsLike(tb.pos, this.sc.lawn, this.sc.weather, this.t, on));
    }

    for (const fs of this.fams) this.stepFamily(fs, dtMin);
    this.stepOrganiser(dtMin);
    if (minuteTick) this.everyMinute();

    if (this.t >= NIGHT_MIN) this.finish();
  }

  private stepFamily(fs: FamState, dtMin: number): void {
    switch (fs.phase) {
      case 'notYet':
        if (fs.attending && this.t >= fs.arriveAt) this.startArrival(fs);
        break;
      case 'walking': {
        fs.progress += fs.speed * dtMin;
        const total = fs.cum[fs.cum.length - 1];
        const head = this.pointAt(fs.path, fs.cum, fs.progress);
        fs.anchor = head.p;
        fs.members.forEach((mi, i) => {
          if (this.staysSeated(fs, mi)) return;
          const q = this.pointAt(fs.path, fs.cum, fs.progress - i * 0.7);
          this.x[mi] = q.p.x + ((i % 2) - 0.5) * 0.45;
          this.z[mi] = q.p.z;
          this.yaw[mi] = q.dir;
          this.seated[mi] = 0;
        });
        if (fs.progress >= total + fs.members.length * 0.7) this.arrive(fs);
        break;
      }
      case 'seated':
        this.placeSeated(fs);
        this.seatedTimers(fs);
        break;
      case 'queue':
      case 'photo':
        this.placeGroup(fs, fs.anchor);
        if (this.t >= fs.waitUntil) {
          const t = this.tableById.get(fs.table)!;
          const out = fs.phase === 'queue' ? pathTableToBuffet(t, this.sc.lawn, fs.anchor) : pathTableToStage(t, this.sc.lawn);
          this.setPath(fs, [...out].reverse(), 'back');
        }
        break;
      case 'blocked':
        this.placeGroup(fs, fs.anchor);
        break;
      case 'waitMove':
      case 'gone':
        break;
    }
  }

  private arrive(fs: FamState): void {
    switch (fs.goal) {
      case 'seat':
      case 'move':
        this.arriveAtTable(fs, fs.moveTo);
        break;
      case 'blocked':
        fs.phase = 'blocked';
        this.metrics.wheelchairBlocked += 1;
        this.log('wheelchair', `${fs.fam.name}: wheelchair aage nahi ja sakti (ghaas, patla raasta)`, fs.anchor);
        this.orgTasks.push({ kind: 'help', famIdx: fs.idx, to: -1 });
        break;
      case 'buffet': {
        fs.phase = 'queue';
        const peak = this.t > 150 && this.t < 230 ? 4 : 0;
        fs.waitUntil = this.t + 8 + peak + this.rng.range(0, 4);
        break;
      }
      case 'stage':
        fs.phase = 'photo';
        fs.waitUntil = this.t + this.rng.range(6, 11);
        break;
      case 'back':
        fs.phase = 'seated';
        fs.trip = 'none';
        break;
      case 'exit':
        fs.phase = 'gone';
        for (const mi of fs.members) this.visible[mi] = 0;
        break;
    }
  }

  private placeSeated(fs: FamState): void {
    for (const mi of fs.members) {
      const tid = this.seatTable[mi];
      if (tid < 0) continue;
      const t = this.tableById.get(tid)!;
      const k = this.seatK[mi];
      if (k >= 0 && k < SEATS_PER_TABLE) {
        const p = chairPos(t, k);
        this.x[mi] = p.x;
        this.z[mi] = p.z;
        this.yaw[mi] = chairYaw(k);
        this.seated[mi] = 1;
      } else if (k >= 100) {
        const a = ((k - 100) / 6) * Math.PI * 2 + 0.3;
        this.x[mi] = t.pos.x + Math.cos(a) * (CHAIR_RADIUS + 0.85);
        this.z[mi] = t.pos.z + Math.sin(a) * (CHAIR_RADIUS + 0.85);
        this.yaw[mi] = -a - Math.PI / 2;
        this.seated[mi] = 1;
      } else {
        // Standing beside the table.
        const i = fs.members.indexOf(mi);
        const a = (i / Math.max(1, fs.members.length)) * Math.PI * 2;
        this.x[mi] = t.pos.x + Math.cos(a) * (CHAIR_RADIUS + 1.0);
        this.z[mi] = t.pos.z + Math.sin(a) * (CHAIR_RADIUS + 1.0);
        this.yaw[mi] = -a - Math.PI / 2;
        this.seated[mi] = 0;
      }
    }
    if (fs.table < 0) this.placeGroup(fs, fs.anchor);
  }

  /** Bujurg with plate seva stay in their chairs while the family goes to the buffet. */
  private staysSeated(fs: FamState, mi: number): boolean {
    return fs.plateSeva && fs.trip === 'buffet' && this.people[mi].age === 'bujurg' && this.seatK[mi] >= 0;
  }

  private placeGroup(fs: FamState, at: Vec2): void {
    fs.members.forEach((mi, i) => {
      if (this.staysSeated(fs, mi)) return;
      this.x[mi] = at.x + ((i % 3) - 1) * 0.6;
      this.z[mi] = at.z + Math.floor(i / 3) * 0.6;
      this.yaw[mi] = Math.PI / 2;
      if (fs.phase !== 'seated') this.seated[mi] = 0;
    });
  }

  private seatedTimers(fs: FamState): void {
    if (fs.table < 0) {
      // Standing with no table: leave when it is time, otherwise look for a table once a minute.
      if (this.t >= fs.leaveAt) {
        this.releaseSeats(fs);
        this.setPath(fs, pathToGate(fs.anchor, this.sc.lawn), 'exit');
        return;
      }
      if (this.tick % 12 !== 0) return;
      const tid = this.chooseSelf(fs, hasWheelchair(fs.fam));
      if (tid >= 0) {
        fs.moveTo = tid;
        this.setPath(fs, [fs.anchor, { x: fs.anchor.x, z: 0 }, ...pathToTable(this.tableById.get(tid)!).slice(1)], 'seat');
      }
      return;
    }
    const t = this.tableById.get(fs.table)!;
    // Standing people grab a chair that frees up, or get an extra chair after a while.
    for (const mi of fs.members) {
      if (this.seatK[mi] === -1 && this.standingSince[mi] >= 0) {
        // Look around: own table first, then the nearest usable chair within 10 m.
        const here = this.tableById.get(fs.table)!;
        const options = [
          here,
          ...this.sc.tables.filter((o) => o.id !== here.id && (!o.spare || this.spareOn.has(o.id)) && dist(o.pos, here.pos) < 10),
        ]
          .filter((o) => this.usableSeats(o.id, fs) > 0)
          .sort((a, b) => dist(a.pos, here.pos) - dist(b.pos, here.pos));
        if (options.length) {
          const left = this.seatMembers(fs, options[0].id, [mi]);
          if (!left.length) {
            this.standingSince[mi] = -1;
            this.seated[mi] = 1;
            continue;
          }
        }
        // Or pick up a spare chair staged at a table within 10 m.
        const stack = this.sc.tables
          .filter((o) => this.staged[o.id] > 0 && dist(o.pos, here.pos) < 10)
          .sort((a, b) => dist(a.pos, here.pos) - dist(b.pos, here.pos))[0];
        if (stack && !(this.people[mi].wheelchair && !here.accessible)) {
          this.staged[stack.id]--;
          const ex = this.extra[fs.table];
          this.seatTable[mi] = fs.table;
          this.seatK[mi] = 100 + ex.length;
          ex.push(mi);
          this.standingSince[mi] = -1;
          this.seated[mi] = 1;
          continue;
        }
        this.seatTable[mi] = fs.table;
      }
      if (this.seatK[mi] === -1 && this.standingSince[mi] >= 0 && this.t - this.standingSince[mi] > EXTRA_CHAIR_AFTER_MIN && this.spareLeft > 0) {
        this.spareLeft--;
        const ex = this.extra[fs.table];
        this.seatK[mi] = 100 + ex.length;
        ex.push(mi);
        this.standingSince[mi] = -1;
      }
    }
    if (this.t >= fs.leaveAt) {
      this.releaseSeats(fs);
      this.setPath(fs, pathFromTable(t), 'exit');
      return;
    }
    if (!fs.ateDone && this.t >= fs.eatAt) {
      fs.ateDone = true;
      const counter = this.sc.lawn.buffet[fs.fam.id % this.sc.lawn.buffet.length];
      fs.anchor = { x: counter.x, z: -14.2 };
      fs.trip = 'buffet';
      this.setPath(fs, pathTableToBuffet(t, this.sc.lawn, counter), 'buffet');
      return;
    }
    if (!fs.photoDone && this.t >= fs.photoAt && this.t > VARMALA_MIN - 120) {
      fs.photoDone = true;
      fs.anchor = { x: this.sc.lawn.stage.x - 3.2, z: 0.6 };
      fs.trip = 'stage';
      this.setPath(fs, pathTableToStage(t, this.sc.lawn), 'stage');
    }
  }

  private everyMinute(): void {
    const on = this.heaterSpotsOn();
    let fufaCold = false;
    let fufaStanding = false;
    for (const fs of this.fams) {
      if (fs.phase === 'notYet' || fs.phase === 'gone') continue;
      let coldFrac = 0;
      for (const mi of fs.members) {
        const m = this.people[mi];
        const fl =
          this.seated[mi] && this.seatTable[mi] >= 0
            ? this.tableFeels.get(this.seatTable[mi])!
            : feelsLike({ x: this.x[mi], z: this.z[mi] }, this.sc.lawn, this.sc.weather, this.t, on);
        const cold = fl < COMFORT[m.age];
        if (cold) {
          this.coldMin[mi] += 1;
          coldFrac += 1 / fs.members.length;
          if (m.age === 'bujurg') this.metrics.elderColdMin += 1;
        }
        const standing = this.standingSince[mi] >= 0 && this.seatK[mi] === -1;
        if (standing) this.metrics.standingMin += 1;
        if (m.role === 'fufa') {
          fufaCold = fl < 9;
          fufaStanding = standing || fs.phase === 'blocked';
        }
      }
      fs.mood = Math.max(0, Math.min(90, fs.mood - 0.25 * coldFrac + (coldFrac === 0 && fs.phase === 'seated' ? 0.05 : 0)));
    }

    // Fufa ji.
    const fufaFs = this.fufaFam;
    if (fufaFs.phase !== 'notYet' && fufaFs.phase !== 'gone' && !this.metrics.fufaLeft) {
      if (fufaStanding) this.fufaMeter += 1.2;
      if (fufaCold) this.fufaMeter += 0.5;
      if (!fufaStanding && !fufaCold) this.fufaMeter = Math.max(0, this.fufaMeter - 0.15);
      this.metrics.fufaMeterMax = Math.max(this.metrics.fufaMeterMax, this.fufaMeter);
      if (this.fufaMeter >= 100) {
        this.metrics.fufaLeft = true;
        this.log('fufa', 'Fufa ji ruth ke chale gaye!', fufaFs.anchor);
        fufaFs.leaveAt = this.t; // whatever they are doing, they leave as soon as they are back
        if (fufaFs.phase === 'seated' && fufaFs.table >= 0) {
          const t = this.tableById.get(fufaFs.table)!;
          this.releaseSeats(fufaFs);
          this.setPath(fufaFs, pathFromTable(t), 'exit');
        }
      }
    }

    // Feuds.
    for (const [a, b] of this.sc.feuds) {
      const fa = this.fams.find((s) => s.fam.id === a)!;
      const fb = this.fams.find((s) => s.fam.id === b)!;
      if (fa.phase !== 'seated' || fb.phase !== 'seated' || fa.table < 0 || fb.table < 0) continue;
      const ta = this.tableById.get(fa.table)!;
      const tb = this.tableById.get(fb.table)!;
      if (dist(ta.pos, tb.pos) >= FEUD_MIN_DIST) continue;
      const key = `${a}-${b}`;
      if ((this.feudCooldown.get(key) ?? -1) > this.t) continue;
      if (!new Rng(this.opts.runSeed + Math.floor(this.t)).fork(key).chance(0.12)) continue;
      this.feudCooldown.set(key, this.t + 20);
      this.metrics.feudIncidents += 1;
      fa.mood -= 15;
      fb.mood -= 15;
      const mid = { x: (ta.pos.x + tb.pos.x) / 2, z: (ta.pos.z + tb.pos.z) / 2 };
      const main = a === this.sc.feuds[0][0] && b === this.sc.feuds[0][1];
      this.log('feud', main ? 'Mausa ji (Kanpur) aur Mausa ji (Agra) mein bahas shuru!' : `${fa.fam.name} aur ${fb.fam.name} mein taane-baazi`, mid);
      for (const o of this.fams) {
        if (o.phase === 'seated' && o.table >= 0 && dist(this.tableById.get(o.table)!.pos, mid) < 5) o.mood -= 5;
      }
    }
  }

  private finish(): void {
    this.done = true;
    let elders = 0;
    for (let i = 0; i < this.people.length; i++) {
      if (this.people[i].age === 'bujurg' && this.coldMin[i] > 30) elders++;
    }
    this.metrics.eldersColdOver30 = elders;
    const came = this.fams.filter((f) => f.attending && f.phase !== 'notYet');
    this.metrics.avgMood = came.length ? came.reduce((s, f) => s + f.mood, 0) / came.length : 0;
    this.metrics.elderColdMin = Math.round(this.metrics.elderColdMin);
    this.metrics.standingMin = Math.round(this.metrics.standingMin);
    this.metrics.organiserBusyMin = Math.round(this.metrics.organiserBusyMin);
    this.metrics.fufaMeterMax = Math.round(this.metrics.fufaMeterMax);
  }

  run(): Metrics {
    while (!this.done) this.step();
    return this.metrics;
  }

  /** Family label for a member (for hover tooltips). */
  familyOfMember(mi: number): FamState {
    return this.fams[this.famOf[mi]];
  }
}

export function runNight(sc: Scenario, opts: SimOptions): Metrics {
  return new Simulation(sc, opts).run();
}
