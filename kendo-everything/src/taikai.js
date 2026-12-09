// Taikai data kept in events.data, and the views made from it with the shared core.
//
// data = {
//   comps: [{ name, settings: {...}, fighters: [{name, dojo, grade, pool, members[]}],
//             fights: [{order, code, stage, court, pool, red, white, redFrom, whiteFrom,
//                       rm[], wm[], decision, done, encho, shinpan[]}], spirit: [] }],
//   shinpan: [{ name, grade, weight }],
//   schedule: [...]
// }
import { shiaiCompute, shiaiBuildDraw, shiaiSettings, shiaiKey, shiaiClean, shiaiMark, SHIAI_DECISIONS } from './core.js';

const GHOST_PLACES = [1, 2, 3, 4];
const GHOST_MEN_PLACES = [3, 4];

export function emptyTaikai() {
  return { comps: [], shinpan: [], schedule: [] };
}

export function parseData(text) {
  let d;
  try { d = JSON.parse(text || '{}'); } catch { d = {}; }
  d.comps = Array.isArray(d.comps) ? d.comps : [];
  d.shinpan = Array.isArray(d.shinpan) ? d.shinpan : [];
  d.schedule = Array.isArray(d.schedule) ? d.schedule : [];
  return d;
}

const formatOf = (c) => shiaiSettings(c.settings).format;

// Decided pool places of the other competitions, for ghost matches ({ 'men>A3': 'Name' }).
function external(data, comp) {
  const out = {};
  if (formatOf(comp) !== 'ghost') return out;
  for (const c of data.comps) {
    if (c === comp || formatOf(c) === 'ghost') continue;
    for (const p of shiaiCompute(c).pools) {
      if (!p.complete) continue;
      for (const r of p.rows) {
        if (r.tied || p.rows.filter((x) => x.place === r.place).length > 1) continue;
        out[shiaiKey(c.name) + '>' + p.pool + r.place] = r.name;
      }
    }
  }
  return out;
}

// Everything the board and admin show for a taikai, one block per competition.
export function boardOf(data) {
  return {
    comps: data.comps.map((c) => {
      try {
        return { name: c.name, ...shiaiCompute({ ...c, external: external(data, c) }) };
      } catch (e) {
        return { name: c.name, error: String(e.message || e) };
      }
    }),
    schedule: data.schedule,
  };
}

// Ghost match opponents: the shadow-pool competition's pool 3rd and 4th places.
function ghostPairs(data, comp) {
  if (formatOf(comp) !== 'ghost') return [];
  const men = data.comps.find((c) => c !== comp && formatOf(c) === 'shadow');
  if (!men) throw new Error('Ghost matches need a competition with Format: Shadow pool for their opponents.');
  const sizes = {};
  for (const f of men.fighters || []) { const p = shiaiClean(f.pool).toUpperCase(); if (p) sizes[p] = (sizes[p] || 0) + 1; }
  const letters = Object.keys(sizes).sort(), opp = [];
  for (const pl of GHOST_MEN_PLACES) for (const l of letters) if (sizes[l] >= pl) opp.push(men.name + '>' + l + pl);
  if (!opp.length) throw new Error(`Make the ${men.name} draw first: the ghost matches are against its pool 3rd and 4th places.`);
  return GHOST_PLACES.slice(0, opp.length).map((pl, i) => [pl, opp[i]]);
}

// Makes the draw for one competition: pools (keeping fixed pools) and every later fight.
export function drawComp(data, index, { redoPools = false } = {}) {
  const comp = data.comps[index];
  if (!comp) throw new Error('No such competition');
  if ((comp.fights || []).some((f) => f.done || (f.rm || []).length || (f.wm || []).length || f.decision)) {
    throw new Error('Some fights already have scores. Clear them before making the draw again.');
  }
  const fighters = (comp.fighters || []).map((f) => ({ ...f, pool: redoPools ? '' : f.pool || '' }));
  const out = shiaiBuildDraw(fighters, comp.settings || {}, { ghostPairs: ghostPairs(data, comp) });
  comp.fighters = out.fighters;
  comp.fights = out.fights.map((f) => ({ ...f, rm: [], wm: [], decision: '', done: false, encho: false, shinpan: [] }));
  return data;
}

// A scorer's change to one fight (or one bout of a team match, by code). Only score fields move.
export function applyResult(data, index, code, r) {
  const comp = data.comps[index];
  if (!comp) throw new Error('No such competition');
  const f = (comp.fights || []).find((x) => String(x.code).toUpperCase() === String(code).toUpperCase());
  if (!f) throw new Error('No such fight');
  const marks = (a) => (Array.isArray(a) ? a : []).slice(0, 5).map(shiaiMark).filter(Boolean);
  if ('rm' in r) f.rm = marks(r.rm);
  if ('wm' in r) f.wm = marks(r.wm);
  if ('decision' in r) {
    const d = shiaiClean(r.decision);
    if (d && !SHIAI_DECISIONS.includes(d)) throw new Error('Unknown decision');
    f.decision = d;
  }
  if ('done' in r) f.done = !!r.done;
  if ('encho' in r) f.encho = !!r.encho;
  // Team lineups: scorers may set who fights each bout.
  if ('red' in r && f.redFrom === '' && typeof r.red === 'string') f.red = shiaiClean(r.red).slice(0, 80);
  if ('white' in r && f.whiteFrom === '' && typeof r.white === 'string') f.white = shiaiClean(r.white).slice(0, 80);
  return data;
}

// Light shape check for a whole save by an organiser, so a bad client can't store junk.
export function checkData(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.comps)) throw new Error('Event data must have comps');
  if (d.comps.length > 12) throw new Error('At most 12 competitions');
  for (const c of d.comps) {
    if (!c || typeof c.name !== 'string' || !c.name.trim()) throw new Error('Every competition needs a name');
    if (c.fighters && (!Array.isArray(c.fighters) || c.fighters.length > 512)) throw new Error('Too many fighters');
    if (c.fights && (!Array.isArray(c.fights) || c.fights.length > 2048)) throw new Error('Too many fights');
  }
  return d;
}
