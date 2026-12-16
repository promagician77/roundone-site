// Three ringside judges on the 10-point must system. Each judge weighs the four criteria in the
// unified rules (clean punching, effective aggressiveness, ring generalship, defense) a little
// differently and does not see every punch the same way, so cards can split on close rounds.

import { makeRng } from './rng.mjs';

export const JUDGES = [
  { id: 'J1', label: 'Judge 1', style: 'clean punching first', w: { clean: 0.70, aggr: 0.10, gen: 0.10, def: 0.10 }, seeJab: 0.70, seePower: 0.93, seeBody: 0.78, ghost: 0.04 },
  { id: 'J2', label: 'Judge 2', style: 'rewards pressure', w: { clean: 0.55, aggr: 0.25, gen: 0.12, def: 0.08 }, seeJab: 0.62, seePower: 0.92, seeBody: 0.72, ghost: 0.07 },
  { id: 'J3', label: 'Judge 3', style: 'rewards ring craft', w: { clean: 0.60, aggr: 0.08, gen: 0.14, def: 0.18 }, seeJab: 0.75, seePower: 0.90, seeBody: 0.75, ghost: 0.05 },
];

// Applies the must rule plus knockdowns and deductions to a margin from one judge.
export function mustScore(margin, kdAgainst = { R: 0, B: 0 }, deduct = { R: 0, B: 0 }) {
  let r = 10, b = 10;
  if (Math.abs(margin) >= 0.02) { if (margin > 0) b = 9; else r = 9; }
  if (Math.abs(margin) > 0.5 && !kdAgainst.R && !kdAgainst.B) { if (margin > 0) b = 8; else r = 8; }
  r -= kdAgainst.R; b -= kdAgainst.B;
  const top = Math.max(r, b);
  r += 10 - top; b += 10 - top;
  r -= deduct.R; b -= deduct.B;
  return { R: r, B: b };
}

export function scoreRound(idx, opts = {}) {
  const record = idx.record;
  const end = idx.crit[idx.crit.length - 1];
  const kdAgainst = { R: 0, B: 0 };
  for (const k of idx.kds) kdAgainst[k.f]++;
  const cards = [];
  for (const j of opts.judges || JUDGES) {
    const rng = makeRng((record.seed * 2654435761) ^ 0x51ed27);
    const pts = { R: { clean: 0, aggr: end.R.aggr, gen: end.R.gen, def: end.R.def }, B: { clean: 0, aggr: end.B.aggr, gen: end.B.gen, def: end.B.def } };
    for (const k of ['R', 'B']) for (const e of idx.impacts[k]) {
      const landed = e.outcome === 'landed' || e.outcome === 'glancing';
      const pSee = e.target === 'body' ? j.seeBody : e.punch === 'jab' ? j.seeJab : j.seePower;
      if (landed) {
        if (rng.u(`${j.id}.see`, e.id) < pSee) {
          const w = (e.punch === 'jab' ? 0.4 : 1) * (e.outcome === 'landed' ? 1 : 0.5) * (0.6 + 0.8 * e.impact);
          pts[k].clean += w * Math.exp(0.25 * rng.n(`${j.id}.weigh`, e.id));
        }
      } else if (e.outcome === 'blocked' && e.power && rng.u(`${j.id}.ghost`, e.id) < j.ghost) pts[k].clean += 0.5;
    }
    const total = (k) => j.w.clean * pts[k].clean + j.w.aggr * pts[k].aggr + j.w.gen * pts[k].gen + j.w.def * pts[k].def;
    const sR = total('R'), sB = total('B');
    const margin = (sR - sB) / Math.max(1e-6, sR + sB);
    const score = mustScore(margin, kdAgainst, opts.deduct || { R: 0, B: 0 });
    cards.push({ judge: j.id, label: j.label, style: j.style, points: { R: round2(sR), B: round2(sB) }, criteria: { R: mapRound(pts.R), B: mapRound(pts.B) }, margin: round3(margin), score });
  }
  const wins = { R: 0, B: 0, even: 0 };
  for (const c of cards) { if (c.score.R > c.score.B) wins.R++; else if (c.score.B > c.score.R) wins.B++; else wins.even++; }
  const winner = wins.R > wins.B ? 'R' : wins.B > wins.R ? 'B' : null;
  const kind = record.end.reason === 'ko' ? 'ko' : wins.R === 3 || wins.B === 3 ? 'unanimous' : (wins.R && wins.B) ? 'split' : winner ? 'majority' : 'even';
  return { cards, wins, winner: record.end.reason === 'ko' ? record.end.winner : winner, kind, kdAgainst };
}
const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;
const mapRound = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round2(v)]));
