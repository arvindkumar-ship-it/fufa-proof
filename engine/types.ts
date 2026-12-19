// Shared types for the Fufa-Proof engine. No DOM, no Three.js: this package
// runs the same in the browser and in Node (Lambda).

export type Side = 'ladkiwale' | 'baraat';
export type Tier = 'samdhi' | 'kareebi' | 'baaki';
export type Status = 'pakka' | 'shayad' | 'mushkil';
export type AgeGroup = 'bujurg' | 'adult' | 'bachcha';

export interface Vec2 {
  x: number;
  z: number;
}

export type Role =
  | 'fufa'
  | 'bua'
  | 'mausa-kanpur'
  | 'mausa-agra'
  | 'dada'
  | 'dadi'
  | 'nana'
  | 'nani'
  | 'samdhi'
  | 'samdhan'
  | 'dulhe-dada';

export interface Member {
  id: number;
  familyId: number;
  age: AgeGroup;
  wheelchair: boolean;
  /** Named characters the player can find and seat (Fufa ji, Dada ji, the two Mausa ji...). */
  role?: Role;
}

export interface Family {
  id: number;
  name: string;
  city: string;
  side: Side;
  tier: Tier;
  status: Status;
  /** Brings 0-2 people nobody mentioned. */
  bringsExtra: boolean;
  members: Member[];
  /** True only for the family that calls at 9 PM. Not on the original card list. */
  lateRsvp?: boolean;
}

export interface Table {
  id: number;
  pos: Vec2;
  seats: number;
  /** Reachable by wheelchair through aisles at least 0.9 m wide. */
  accessible: boolean;
  /** Path from the gate: list of waypoints ending next to the table. */
  path: Vec2[];
  /** Distance to the stage centre, metres. */
  stageDist: number;
  /** Spare table: only set up if a re-plan asks the tent house for it. */
  spare?: boolean;
  /** 0..1, how loud the DJ is here. */
  noise: number;
}

export interface HeaterSpot {
  id: number;
  pos: Vec2;
}

export interface HourWeather {
  /** Hour of day, 19 = 7 PM, 24 = midnight, 25 = 1 AM. */
  hour: number;
  tempC: number;
  windKmh: number;
  /** Meteorological direction the wind comes FROM, degrees (0 = north, 90 = east). */
  windFromDeg: number;
}

export interface Weather {
  city: string;
  date: string;
  source: 'open-meteo' | 'fixture';
  hours: HourWeather[];
}

export interface Lawn {
  /** Half extents: lawn spans x in [-halfX, halfX], z in [-halfZ, halfZ]. North is -z. */
  halfX: number;
  halfZ: number;
  gate: Vec2;
  stage: Vec2;
  buffet: Vec2[];
  dj: Vec2;
  danceFloor: { x0: number; x1: number; z0: number; z1: number };
  /** Edges with kanaat (fabric side walls). */
  kanaat: { north: boolean; south: boolean; east: boolean; west: boolean };
  mainAisleZ: number;
  crossAislesX: number[];
}

export interface Scenario {
  seed: number;
  lawn: Lawn;
  tables: Table[];
  heaterSpots: HeaterSpot[];
  heaterBudget: number;
  /** Spare chairs the tent house brings (shared by both modes). */
  spareChairs: number;
  families: Family[];
  /** The family that calls at 9 PM; not in `families` until the call. */
  rsvpFamily: Family;
  /** Pairs of family ids whose members must not sit near each other. */
  feuds: [number, number][];
  weather: Weather;
}

export interface Plan {
  /** familyId -> tableId. Families planned at 0 expected people are absent. */
  assign: Record<number, number>;
  heaters: number[];
  /** Comfort score the plan expects (higher is better), for display. */
  score: number;
  /** Planned head count per family. */
  plannedSize: Record<number, number>;
  /** Spare chairs staged next to tables likely to overflow (tent house sheet). */
  spareAt: Record<number, number>;
  /** Spare tables the tent house has been asked to set up. */
  spareTables: number[];
  solver: 'heuristic' | 'cp-sat';
}

export interface Move {
  familyId: number;
  from: number | null;
  /** Table id, or -1 when a naive re-plan leaves the family with no table. */
  to: number;
}

export type RsvpPolicy = 'none' | 'naive' | 'minChurn';

export interface SimOptions {
  mode: 'noPlan' | 'plan';
  plan?: Plan;
  runSeed: number;
  rsvpPolicy: RsvpPolicy;
  /** The player's own seating choices made before the night (familyId -> tableId). */
  manual?: Record<number, number>;
}

/** How good a table is for a family right now, with reasons in Hinglish. */
export interface TableRating {
  tableId: number;
  allowed: boolean;
  /** 0-100; meaningful only when allowed. */
  score: number;
  level: 'good' | 'ok' | 'bad' | 'no';
  feelsC: number;
  freeSeats: number;
  need: number;
  reasons: string[];
  /** If the table is full: the family that would swap places (adla-badli) to make room. */
  swapWith?: number;
}

export interface Metrics {
  /** Bujurg-minutes spent below the bujurg comfort line. */
  elderColdMin: number;
  /** Number of bujurg with more than 30 minutes in the cold. */
  eldersColdOver30: number;
  feudIncidents: number;
  wheelchairBlocked: number;
  /** Person-minutes standing with no seat. */
  standingMin: number;
  /** Families the organiser had to physically move. */
  familiesMoved: number;
  /** Minutes the organiser spent moving families. */
  organiserBusyMin: number;
  fufaMeterMax: number;
  fufaLeft: boolean;
  /** Average family mood at the end, 0-100. */
  avgMood: number;
  guestsArrived: number;
}

export interface SimEvent {
  /** Minutes after 7 PM. */
  t: number;
  kind:
    | 'arrive'
    | 'baraat'
    | 'rsvp'
    | 'move'
    | 'feud'
    | 'heater-out'
    | 'heater-back'
    | 'wheelchair'
    | 'fufa'
    | 'varmala'
    | 'standing'
    | 'leave'
    | 'player';
  text: string;
  /** Where to show a marker in 3D, if any. */
  at?: Vec2;
}
