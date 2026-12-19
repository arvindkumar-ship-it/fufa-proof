// Synthetic wedding generator. Every name is made up from a pool of common
// surnames; no real people. All shares below are assumptions, stated here so
// they can be checked and changed.
//
//   ~110 families on the card list, ~72 ladkiwale and ~38 baraat
//   size 2-8, mean about 4  -> about 440 invited, about 400 expected to come
//   status: 70% pakka, 20% shayad (40% no-show), 10% mushkil (80% no-show)
//   28% of families have 1-2 bujurg, 35% have 1-2 bachche, 3 wheelchair users
//   25% of families "bring someone extra" (0-2 people nobody mentioned)

import { Rng } from './rng';
import { makeHeaterSpots, makeLawn, makeTables } from './layout';
import { fixtureWeather } from './weather';
import type { AgeGroup, Family, Member, Role, Scenario, Side, Status, Tier, Weather } from './types';

/** How each named character is called on screen. */
export const ROLE_NAMES: Record<Role, string> = {
  fufa: 'Fufa ji',
  bua: 'Bua ji',
  'mausa-kanpur': 'Mausa ji (Kanpur)',
  'mausa-agra': 'Mausa ji (Agra)',
  dada: 'Dada ji',
  dadi: 'Dadi ji',
  nana: 'Nana ji',
  nani: 'Nani ji',
  samdhi: 'Samdhi ji',
  samdhan: 'Samdhan ji',
  'dulhe-dada': 'Dulhe ke Dada ji',
};

/** Elders whose comfort and izzat the whole family watches. */
export const VIP_ELDER_ROLES: Role[] = ['dada', 'dadi', 'nana', 'nani', 'dulhe-dada'];

const SURNAMES = [
  'Sharma', 'Gupta', 'Verma', 'Agarwal', 'Srivastava', 'Saxena', 'Mishra', 'Tiwari', 'Pandey',
  'Yadav', 'Singh', 'Chauhan', 'Rastogi', 'Bansal', 'Mittal', 'Goel', 'Jain', 'Khanna', 'Kapoor',
  'Tripathi', 'Dubey', 'Shukla', 'Rawat', 'Bisht', 'Maurya', 'Gangwar', 'Rathore', 'Tomar',
  'Sinha', 'Bhatnagar', 'Kashyap', 'Mehrotra', 'Awasthi', 'Bajpai', 'Dixit', 'Nigam',
];
const CITIES = [
  'Bareilly', 'Moradabad', 'Rampur', 'Pilibhit', 'Shahjahanpur', 'Badaun', 'Lucknow', 'Kanpur',
  'Agra', 'Delhi', 'Meerut', 'Aligarh', 'Haldwani', 'Noida', 'Ghaziabad', 'Dehradun',
];
const RELATIONS = ['Mama ji', 'Bua ji', 'Mausi ji', 'Chacha ji', 'Taau ji', 'Nanihal', 'Sasural', 'Bhaiya-Bhabhi'];

const SIZE_WEIGHTS: [number, number][] = [
  [2, 15], [3, 22], [4, 28], [5, 18], [6, 10], [7, 5], [8, 2],
];

function pickSize(r: Rng): number {
  const total = SIZE_WEIGHTS.reduce((s, [, w]) => s + w, 0);
  let x = r.next() * total;
  for (const [n, w] of SIZE_WEIGHTS) {
    x -= w;
    if (x < 0) return n;
  }
  return 4;
}

function pickStatus(r: Rng): Status {
  const x = r.next();
  if (x < 0.7) return 'pakka';
  if (x < 0.9) return 'shayad';
  return 'mushkil';
}

/** Probability the family turns up at all. */
export const ATTEND_P: Record<Status, number> = { pakka: 0.97, shayad: 0.6, mushkil: 0.2 };

let memberSeq = 0;

function makeMembers(r: Rng, familyId: number, size: number, bujurg: number, bachche: number): Member[] {
  const ms: Member[] = [];
  for (let i = 0; i < size; i++) {
    let age: AgeGroup = 'adult';
    if (i < bujurg) age = 'bujurg';
    else if (i >= size - bachche) age = 'bachcha';
    ms.push({ id: memberSeq++, familyId, age, wheelchair: false });
  }
  return ms;
}

function makeFamily(
  r: Rng,
  id: number,
  side: Side,
  tier: Tier,
  opts: Partial<{ name: string; city: string; size: number; bujurg: number; bachche: number; status: Status }> = {},
): Family {
  const size = opts.size ?? pickSize(r);
  let bujurg = opts.bujurg ?? (r.chance(0.28) ? (r.chance(0.7) ? 1 : 2) : 0);
  let bachche = opts.bachche ?? (r.chance(0.35) ? r.int(1, 2) : 0);
  bujurg = Math.min(bujurg, size - 1);
  bachche = Math.min(bachche, size - 1 - bujurg);
  const surname = r.pick(SURNAMES);
  const city = opts.city ?? r.pick(CITIES);
  let name = opts.name;
  if (!name) {
    if (tier === 'kareebi') name = `${surname} parivaar (${r.pick(RELATIONS)})`;
    else name = `${surname} ji, ${city}`;
  }
  return {
    id,
    name,
    city,
    side,
    tier,
    status: opts.status ?? (tier === 'baaki' ? pickStatus(r) : r.chance(0.9) ? 'pakka' : 'shayad'),
    bringsExtra: r.chance(0.25),
    members: makeMembers(r, id, size, bujurg, bachche),
  };
}

export function createScenario(seed = 42, weather?: Weather): Scenario {
  memberSeq = 0;
  const r = new Rng(seed).fork('scenario');
  const lawn = makeLawn();
  const tables = makeTables(lawn);
  const heaterSpots = makeHeaterSpots();
  const families: Family[] = [];
  let id = 0;

  // The special characters first, so their ids are stable across seeds.
  const fufa = makeFamily(r, id++, 'ladkiwale', 'kareebi', {
    name: 'Bua ji aur Fufa ji (Lucknow)', city: 'Lucknow', size: 4, bujurg: 0, bachche: 1, status: 'pakka',
  });
  fufa.members[0].role = 'fufa';
  families.push(fufa);

  const mausaK = makeFamily(r, id++, 'ladkiwale', 'kareebi', {
    name: 'Mausi ji aur Mausa ji (Kanpur)', city: 'Kanpur', size: 4, bujurg: 1, bachche: 0, status: 'pakka',
  });
  mausaK.members[1].role = 'mausa-kanpur';
  families.push(mausaK);

  const mausaA = makeFamily(r, id++, 'ladkiwale', 'kareebi', {
    name: 'Mausi ji aur Mausa ji (Agra)', city: 'Agra', size: 5, bujurg: 1, bachche: 1, status: 'pakka',
  });
  mausaA.members[1].role = 'mausa-agra';
  families.push(mausaA);

  families.push(
    makeFamily(r, id++, 'baraat', 'samdhi', {
      name: 'Samdhi ji (dulhe ke mummy-papa)', city: 'Lucknow', size: 5, bujurg: 2, bachche: 0, status: 'pakka',
    }),
  );

  for (let i = 0; i < 24; i++) families.push(makeFamily(r, id++, 'ladkiwale', 'kareebi'));
  for (let i = 0; i < 45; i++) families.push(makeFamily(r, id++, 'ladkiwale', 'baaki'));
  for (let i = 0; i < 8; i++) families.push(makeFamily(r, id++, 'baraat', 'kareebi'));
  for (let i = 0; i < 29; i++) families.push(makeFamily(r, id++, 'baraat', 'baaki'));

  // Three wheelchair users: a bujurg in three different mid-size families.
  const wcCandidates = families.filter(
    (f) => f.members.some((m) => m.age === 'bujurg') && f.members.length <= 6 && !f.members.some((m) => m.role),
  );
  for (const f of r.shuffle([...wcCandidates]).slice(0, 3)) {
    const b = f.members.find((m) => m.age === 'bujurg');
    if (b) b.wheelchair = true;
    f.status = 'pakka';
  }

  // Feuds: the two Mausa ji, plus three other baat-band pairs among ordinary guests.
  const feuds: [number, number][] = [[mausaK.id, mausaA.id]];
  const plain = r.shuffle(families.filter((f) => f.tier !== 'samdhi' && f.id > 3).map((f) => f.id));
  for (let i = 0; i < 3; i++) feuds.push([plain[2 * i], plain[2 * i + 1]]);

  // Named characters. Picked after every random draw above, using no randomness,
  // so the rest of the wedding stays exactly as it was.
  fufa.members[1].role = 'bua';
  const samdhi = families[3];
  samdhi.members[0].role = 'samdhi';
  samdhi.members[1].role = 'samdhan';
  const used = new Set([0, 1, 2, 3]);
  const elders = (f: Family) => f.members.filter((m) => m.age === 'bujurg');
  const pickElderFamily = (side: Side): Family | undefined => {
    const pool = families.filter((f) => !used.has(f.id) && f.side === side && f.tier === 'kareebi');
    return pool.find((f) => elders(f).length >= 2) ?? pool.find((f) => elders(f).length >= 1);
  };
  // [side, name for two elders, name for one, first role, second role]
  const named: [Side, string, string, Role, Role | null][] = [
    ['ladkiwale', 'Dada ji aur Dadi ji (ghar ke)', 'Dada ji (ghar ke)', 'dada', 'dadi'],
    ['ladkiwale', 'Nana ji aur Nani ji (Nanihal)', 'Nani ji (Nanihal)', 'nani', 'nana'],
    ['baraat', 'Dulhe ke Dada ji', 'Dulhe ke Dada ji', 'dulhe-dada', null],
  ];
  for (const [side, both, one, first, second] of named) {
    const f = pickElderFamily(side);
    if (!f) continue;
    used.add(f.id);
    f.status = 'pakka';
    const es = elders(f);
    es[0].role = first;
    if (es[1] && second) es[1].role = second;
    f.name = es[1] && second ? both : one;
  }

  const rsvpFamily: Family = {
    id: 999,
    name: 'Sharma ji (Meerut)',
    city: 'Meerut',
    side: 'ladkiwale',
    tier: 'kareebi',
    status: 'pakka',
    bringsExtra: false,
    lateRsvp: true,
    members: [],
  };
  rsvpFamily.members = makeMembers(r, 999, 6, 2, 1);

  return {
    seed,
    lawn,
    tables,
    heaterSpots,
    heaterBudget: 8,
    spareChairs: 24,
    families,
    rsvpFamily,
    feuds,
    weather: weather ?? fixtureWeather(),
  };
}

/** Display name of a family's most important character, if it has one. */
export function familyStar(f: Family): string | null {
  const order: Role[] = ['fufa', 'dada', 'dadi', 'nana', 'nani', 'samdhi', 'dulhe-dada', 'mausa-kanpur', 'mausa-agra', 'bua', 'samdhan'];
  for (const r of order) if (f.members.some((m) => m.role === r)) return ROLE_NAMES[r];
  return null;
}

export function countGuests(fs: Family[]): number {
  return fs.reduce((s, f) => s + f.members.length, 0);
}

export function bujurgCount(f: Family): number {
  return f.members.filter((m) => m.age === 'bujurg').length;
}

export function hasWheelchair(f: Family): boolean {
  return f.members.some((m) => m.wheelchair);
}

/** Expected head count, used by the planner. */
export function expectedSize(f: Family): number {
  const base = f.members.length * ATTEND_P[f.status];
  const extra = f.bringsExtra ? 1 : 0;
  return base + extra * ATTEND_P[f.status];
}

/** Seats a family needs at a table: a wheelchair takes one chair's place plus room beside it. */
export function seatNeed(f: Family, people: number): number {
  return people + (hasWheelchair(f) ? 1 : 0);
}
