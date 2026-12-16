// One call from ratings CSV to every output. Used by the CLI, the tests, the site build and the
// browser (the page runs this same module when you edit a rating).

import { importRatings, pickBout } from './ratings.mjs';
import { simulateRound } from './sim.mjs';
import { buildIndex, statsAt } from './index.mjs';
import { scoreRound } from './scoring.mjs';
import { buildCues } from './commentary.mjs';
import { buildRecap, recapMarkdown, summaryText } from './recap.mjs';

export const VIDEO_PREROLL_MS = 3000;

export function runFromCsv(csvText, opts = {}) {
  const imp = importRatings(csvText);
  if (imp.errors.length) return { ok: false, errors: imp.errors, warnings: imp.warnings };
  const bout = pickBout(imp.fighters, opts.red, opts.blue);
  if (bout.errors.length) return { ok: false, errors: bout.errors.map((m) => ({ line: 0, column: '', message: m })), warnings: imp.warnings };
  return { ok: true, warnings: imp.warnings, ...runBout(applyOverrides(bout, opts.set), opts) };
}

export function applyOverrides(bout, set = {}) {
  const clone = (f) => ({ ...f, ratings: { ...f.ratings } });
  const out = { red: clone(bout.red), blue: clone(bout.blue) };
  for (const [k, v] of Object.entries(set || {})) {
    const [who, key] = k.split('.');
    const f = out.red.id === who || who === 'red' || who === 'R' ? out.red : out.blue.id === who || who === 'blue' || who === 'B' ? out.blue : null;
    if (!f) throw new Error(`Unknown fighter "${who}" in override ${k}`);
    if (key in f.ratings) f.ratings[key] = Number(v); else if (key in f) f[key] = Number(v); else throw new Error(`Unknown rating "${key}"`);
  }
  return out;
}

export function runBout(bout, opts = {}) {
  const sim = simulateRound({ red: bout.red, blue: bout.blue }, { seed: opts.seed ?? 1, trace: opts.trace });
  const idx = buildIndex(sim.record);
  const score = scoreRound(idx);
  const { cues, dropped, candidates } = buildCues(idx);
  const recap = buildRecap(idx, score, cues);
  return {
    bout, record: sim.record, truth: sim.truth, trace: sim.trace, samples: sim.samples, idx, score, cues, dropped, candidates, recap,
    recapMd: recapMarkdown(idx, recap), summary: summaryText(idx, recap, score, cues), stats: statsAt(idx, idx.endT),
  };
}

// Compares two runs that differ in one input. With the same seed the luck is shared wherever the
// change has no effect, so the first differing event is where the change started to matter.
export function compareRuns(a, b) {
  const ea = a.record.events.filter((e) => e.type !== 'move'), eb = b.record.events.filter((e) => e.type !== 'move');
  const strip = (e) => { const { seq, ...rest } = e; return JSON.stringify(rest); };
  let first = null;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) {
    if (!ea[i] || !eb[i] || strip(ea[i]) !== strip(eb[i])) { first = { index: i, t: Math.min(ea[i]?.t ?? Infinity, eb[i]?.t ?? Infinity), a: ea[i] || null, b: eb[i] || null }; break; }
  }
  const sa = a.stats, sb = b.stats;
  const keys = ['thrown', 'landed', 'jabLanded', 'powerLanded', 'kd'];
  const delta = {};
  for (const k of ['R', 'B']) delta[k] = Object.fromEntries(keys.map((m) => [m, sb[k][m] - sa[k][m]]));
  return { identical: first === null, first, delta, cardsA: a.score.cards.map((c) => c.score), cardsB: b.score.cards.map((c) => c.score), winnerA: a.score.winner, winnerB: b.score.winner };
}

// Monte Carlo over seeds with common random numbers: both variants see the same seeds.
export function sweep(boutA, boutB, seeds) {
  const acc = (bout) => {
    const r = { n: 0, winR: 0, winB: 0, even: 0, kd: 0, R: { landed: 0, thrown: 0, powerLanded: 0 }, B: { landed: 0, thrown: 0, powerLanded: 0 } };
    return r;
  };
  const A = acc(), B = acc();
  for (const seed of seeds) for (const [bout, r] of [[boutA, A], [boutB, B]]) {
    const sim = simulateRound({ red: bout.red, blue: bout.blue }, { seed });
    const idx = buildIndex(sim.record);
    const sc = scoreRound(idx);
    const s = statsAt(idx, idx.endT);
    r.n++; if (sc.winner === 'R') r.winR++; else if (sc.winner === 'B') r.winB++; else r.even++;
    if (idx.kds.length) r.kd++;
    for (const k of ['R', 'B']) { r[k].landed += s[k].landed; r[k].thrown += s[k].thrown; r[k].powerLanded += s[k].powerLanded; }
  }
  return { A, B };
}
