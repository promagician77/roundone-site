// A readable recap and a plain-text summary, both written from the event record and the cards.

import { statsAt, fmtElapsed, fmtClock, critAt } from './index.mjs';
import { surname, punchPhrase } from './commentary.mjs';
import { RATING_KEYS } from './ratings.mjs';

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const into = (t) => `${Math.floor(t / 60000)}:${String(Math.floor((t % 60000) / 1000)).padStart(2, '0')}`;

export function keyMoments(idx, cues) {
  const F = idx.fighters, nm = (k) => surname(F[k]);
  const out = [];
  for (const e of idx.record.events) {
    if (e.type === 'hurt') out.push({ t: e.t, w: 6, text: `${nm(e.by)} hurts ${nm(e.f)} with a ${punchPhrase(F[e.by], idx.punch.get(e.punch).impact)}.` });
    if (e.type === 'knockdown') {
      const p = [...idx.impacts[e.by]].reverse().find((i) => i.t <= e.t && i.outcome === 'landed');
      out.push({ t: e.t, w: 9, text: `${nm(e.by)} drops ${nm(e.f)} with a ${p ? punchPhrase(F[e.by], p) : 'punch'}.` });
    }
    if (e.type === 'getup') out.push({ t: e.t, w: 7, text: `${nm(e.f)} is up at ${Math.max(1, e.count)} and takes the mandatory eight count.` });
    if (e.type === 'ko') out.push({ t: e.t, w: 10, text: `${nm(e.f)} cannot beat the count.` });
  }
  for (const k of ['R', 'B']) {
    const best = idx.impacts[k].filter((e) => e.outcome === 'landed' && e.power).sort((a, b) => b.impact - a.impact)[0];
    if (best && !out.some((m) => Math.abs(m.t - best.t) < 1500)) out.push({ t: best.t, w: 4, text: `${nm(k)}'s hardest clean shot of the round, a ${punchPhrase(F[k], best)}${best.counter ? ' on the counter' : ''}.` });
  }
  for (const c of cues || []) if (c.key.startsWith('ropes.')) { out.push({ t: c.t, w: 3, text: c.text.replace(/\.$/, '') + '.' }); break; }
  const top = out.sort((a, b) => b.w - a.w || a.t - b.t).slice(0, 6).sort((a, b) => a.t - b.t);
  return top.map((m) => ({ ...m, into: into(m.t), clock: fmtClock(m.t, idx.roundMs) }));
}

export function buildRecap(idx, score, cues) {
  const F = idx.fighters, nm = (k) => surname(F[k]), full = (k) => F[k].name;
  const s = statsAt(idx, idx.endT), c = critAt(idx, idx.endT);
  const W = score.winner, L = W === 'R' ? 'B' : W === 'B' ? 'R' : null;
  const kd = idx.kds;
  let headline;
  if (idx.record.end.reason === 'ko') headline = `${full(W)} stops ${full(L)} in round one`;
  else if (kd.length && W && kd.every((k) => k.by === W)) headline = `${full(W)} drops ${full(L)} and takes round one`;
  else if (!W) headline = `Round one is even on the cards`;
  else if (score.kind === 'unanimous') headline = `${full(W)} takes round one on all three cards`;
  else headline = `${full(W)} edges a ${score.kind} round one`;

  const presser = c.R.press >= c.B.press ? 'R' : 'B', mover = presser === 'R' ? 'B' : 'R';
  const p1 = `${nm(presser)} came forward for ${Math.round(c[presser].press)} seconds of the round against ${Math.round(c[mover].press)} for ${nm(mover)}, `
    + (c[presser].gen > c[mover].gen ? `and controlled the ring, pinning ${nm(mover)} near the ropes. ` : `but ${nm(mover)} kept the fight in the middle on his terms. `)
    + `${nm('R')} landed ${s.R.landed} of ${s.R.thrown} punches (${pct(s.R.landed, s.R.thrown)}%), ${nm('B')} ${s.B.landed} of ${s.B.thrown} (${pct(s.B.landed, s.B.thrown)}%). `
    + `In power punches it was ${s.R.powerLanded} of ${s.R.powerThrown} for ${nm('R')} and ${s.B.powerLanded} of ${s.B.powerThrown} for ${nm('B')}.`;
  const km = keyMoments(idx, cues);
  const p2 = km.length ? km.map((m) => `At ${m.into} (${m.clock} on the clock) ${m.text.charAt(0).toLowerCase()}${m.text.slice(1)}`).join(' ') : 'There was no single standout moment; it was a round of exchanges.';
  const cardsTxt = score.cards.map((cd) => `${cd.score.R}-${cd.score.B}`).join(', ');
  const leadOn = (k) => ['clean', 'aggr', 'gen', 'def'].filter((m) => score.cards[0].criteria[k][m] > score.cards[0].criteria[k === 'R' ? 'B' : 'R'][m]);
  const names = { clean: 'clean punching', aggr: 'effective aggression', gen: 'ring generalship', def: 'defense' };
  const p3 = W
    ? `The judges scored it ${cardsTxt} (${nm('R')} first), a ${score.kind} round for ${nm(W)}, who led on ${leadOn(W).map((m) => names[m]).join(' and ') || 'the judges\' overall impression'}.` + (kd.length ? ` The knockdown cost ${nm(kd[0].f)} a point on every card.` : '')
    : `The judges scored it ${cardsTxt} (${nm('R')} first).`;
  return { headline, paragraphs: [p1, p2, p3], moments: km, stats: s, cards: score.cards };
}

export function recapMarkdown(idx, recap) {
  const F = idx.fighters;
  const lines = [`# ${recap.headline}`, '', `*${F.R.name} (red) vs ${F.B.name} (blue), round 1. Simulated from ratings with seed ${idx.record.seed}; engine ${idx.record.engine.version}.*`, ''];
  for (const p of recap.paragraphs) lines.push(p, '');
  lines.push('## Key moments', '');
  for (const m of recap.moments) lines.push(`- **${m.into}** into the round (${m.clock} on the clock): ${m.text}`);
  lines.push('', '## Cards', '', `| Judge | Style | ${surname(F.R)} | ${surname(F.B)} |`, '|---|---|---|---|');
  for (const c of recap.cards) lines.push(`| ${c.label} | ${c.style} | ${c.score.R} | ${c.score.B} |`);
  return lines.join('\n') + '\n';
}

export function summaryText(idx, recap, score, cues) {
  const F = idx.fighters, rec = idx.record, s = recap.stats;
  const W = 72, rule = '='.repeat(W), thin = '-'.repeat(W);
  const pad = (x, n) => String(x).padEnd(n), lpad = (x, n) => String(x).padStart(n);
  const out = [];
  out.push(rule, 'ROUND ONE - PLAIN-TEXT SUMMARY', rule);
  out.push(`Red corner : ${F.R.name}${F.R.nickname ? ` "${F.R.nickname}"` : ''} (${F.R.stance}, ${F.R.height_cm} cm, reach ${F.R.reach_cm} cm)`);
  out.push(`Blue corner: ${F.B.name}${F.B.nickname ? ` "${F.B.nickname}"` : ''} (${F.B.stance}, ${F.B.height_cm} cm, reach ${F.B.reach_cm} cm)`);
  out.push(`Seed ${rec.seed}, engine ${rec.engine.name} ${rec.engine.version}, input ${rec.inputHash}, record ${rec.recordHash}`);
  out.push(`Round ended: ${rec.end.reason === 'ko' ? 'knockout at ' + fmtElapsed(rec.end.t) : 'bell at 3:00'}`);
  out.push('', 'RESULT', thin, recap.headline + '.');
  out.push('', 'CARDS (10-point must)', thin);
  out.push(`${pad('Judge', 10)}${pad('Style', 26)}${lpad(surname(F.R), 12)}${lpad(surname(F.B), 12)}`);
  for (const c of score.cards) out.push(`${pad(c.label, 10)}${pad(c.style, 26)}${lpad(c.score.R, 12)}${lpad(c.score.B, 12)}`);
  out.push('', 'PUNCH STATS (thrown counted at launch, landed at impact)', thin);
  out.push(`${pad('', 22)}${lpad(surname(F.R), 14)}${lpad(surname(F.B), 14)}`);
  const row = (label, a, b) => out.push(`${pad(label, 22)}${lpad(a, 14)}${lpad(b, 14)}`);
  row('Total landed/thrown', `${s.R.landed}/${s.R.thrown} ${pct(s.R.landed, s.R.thrown)}%`, `${s.B.landed}/${s.B.thrown} ${pct(s.B.landed, s.B.thrown)}%`);
  row('Jabs', `${s.R.jabLanded}/${s.R.jabThrown} ${pct(s.R.jabLanded, s.R.jabThrown)}%`, `${s.B.jabLanded}/${s.B.jabThrown} ${pct(s.B.jabLanded, s.B.jabThrown)}%`);
  row('Power punches', `${s.R.powerLanded}/${s.R.powerThrown} ${pct(s.R.powerLanded, s.R.powerThrown)}%`, `${s.B.powerLanded}/${s.B.powerThrown} ${pct(s.B.powerLanded, s.B.powerThrown)}%`);
  row('Knockdowns scored', s.R.kd, s.B.kd);
  row('Punches blocked', s.R.blocked, s.B.blocked);
  out.push('', 'KEY MOMENTS (time into the round, broadcast clock)', thin);
  for (const m of recap.moments) out.push(`${pad(m.into, 6)}${pad('(' + m.clock + ')', 8)}${m.text}`);
  out.push('', `COMMENTARY CUES: ${cues.length} (announcer slots; see announcer-cues.csv)`, thin);
  for (const c of cues) out.push(`${c.id} ${fmtElapsed(c.start)} ${lpad(c.slotSec.toFixed(1) + 's', 6)}  ${c.text}`);
  out.push('', 'RATINGS (0-100)', thin);
  out.push(`${pad('', 14)}${lpad(surname(F.R), 12)}${lpad(surname(F.B), 12)}`);
  for (const k of RATING_KEYS) out.push(`${pad(k, 14)}${lpad(F.R.ratings[k], 12)}${lpad(F.B.ratings[k], 12)}`);
  out.push('', 'NOTES', thin, 'Fictional fighters. Every number above is computed from the event record of this run;', 'running the same CSV with the same seed reproduces it exactly.', rule);
  return out.join('\n') + '\n';
}
