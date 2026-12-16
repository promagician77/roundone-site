// Reads a record once and answers "what is true at time t?" for everything downstream:
// the replay, the graphics, the commentary cues and the recap. Nothing here looks at the
// engine; it only folds the event record. That is the contract that keeps them in sync.

export const SAMPLE_MS = 250;
const H = 3.05;

function bsearch(arr, t, key = (x) => x.t) {
  // index of last element with key <= t, or -1
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (key(arr[mid]) <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

export function buildIndex(record) {
  const idx = {
    record, endT: record.end.t, roundMs: record.roundMs,
    fighters: Object.fromEntries(record.fighters.map((f) => [f.key, f])),
    moves: { R: [], B: [] }, throws: { R: [], B: [] }, impacts: { R: [], B: [] }, defends: { R: [], B: [] },
    punch: new Map(), marks: [], hurts: { R: [], B: [] }, kds: [], counts: [], getups: [], resumes: [], clinches: [], breaks: [],
    statSteps: [],
  };
  for (const e of record.events) {
    switch (e.type) {
      case 'move': idx.moves[e.f].push([e.t, e.x, e.y]); break;
      case 'throw': idx.throws[e.f].push(e); idx.punch.set(e.id, { throw: e, impact: null }); break;
      case 'impact': idx.impacts[e.f].push(e); idx.punch.get(e.id).impact = e; break;
      case 'defend': idx.defends[e.f].push(e); break;
      case 'hurt': idx.hurts[e.f].push(e); idx.marks.push(e); break;
      case 'knockdown': idx.kds.push(e); idx.marks.push(e); break;
      case 'count': idx.counts.push(e); break;
      case 'getup': idx.getups.push(e); idx.marks.push(e); break;
      case 'resume': idx.resumes.push(e); break;
      case 'clinch': idx.clinches.push(e); idx.marks.push(e); break;
      case 'break': idx.breaks.push(e); break;
      default: if (e.type !== 'move') idx.marks.push(e);
    }
  }
  // exact punch statistics: thrown counts at launch, landed at impact
  const z = () => ({ thrown: 0, landed: 0, jabThrown: 0, jabLanded: 0, powerThrown: 0, powerLanded: 0, kd: 0, blocked: 0, avoided: 0 });
  const cur = { R: z(), B: z() };
  idx.statSteps.push({ t: -1, R: { ...cur.R }, B: { ...cur.B } });
  for (const e of record.events) {
    let changed = false;
    if (e.type === 'throw') {
      const s = cur[e.f]; s.thrown++; if (e.punch === 'jab') s.jabThrown++; else s.powerThrown++; changed = true;
    } else if (e.type === 'impact') {
      const s = cur[e.f], o = cur[e.f === 'R' ? 'B' : 'R'];
      if (e.outcome === 'landed' || e.outcome === 'glancing') { s.landed++; if (e.punch === 'jab') s.jabLanded++; else s.powerLanded++; }
      else if (e.outcome === 'blocked') o.blocked++;
      if (e.outcome === 'slipped' || e.outcome === 'rolled' || e.outcome === 'blocked') o.avoided++;
      changed = true;
    } else if (e.type === 'knockdown') { cur[e.by].kd++; changed = true; }
    if (changed) idx.statSteps.push({ t: e.t, seq: e.seq, R: { ...cur.R }, B: { ...cur.B } });
  }
  // 250 ms samples of the criteria judges weigh (clean punching, effective aggression,
  // ring generalship, defense), accumulated from the record only.
  const crit = { R: { clean: 0, aggr: 0, gen: 0, def: 0, press: 0 }, B: { clean: 0, aggr: 0, gen: 0, def: 0, press: 0 } };
  idx.crit = [{ t: 0, R: { ...crit.R }, B: { ...crit.B } }];
  const imps = record.events.filter((e) => e.type === 'impact');
  let ii = 0;
  let prev = { R: positionAt(idx, 'R', 0), B: positionAt(idx, 'B', 0) };
  for (let t = SAMPLE_MS; t <= idx.endT + SAMPLE_MS - 1; t += SAMPLE_MS) {
    const tt = Math.min(t, idx.endT);
    const pos = { R: positionAt(idx, 'R', tt), B: positionAt(idx, 'B', tt) };
    for (const k of ['R', 'B']) {
      const o = k === 'R' ? 'B' : 'R';
      const d0 = Math.hypot(prev[o].x - prev[k].x, prev[o].y - prev[k].y);
      const toward = ((pos[k].x - prev[k].x) * (prev[o].x - prev[k].x) + (pos[k].y - prev[k].y) * (prev[o].y - prev[k].y)) / (d0 || 1);
      const rope = (p) => Math.min(H - Math.abs(p.x), H - Math.abs(p.y));
      if (toward > 0.025 && d0 < 1.7) crit[k].press += SAMPLE_MS / 1000;
      if (rope(pos[o]) < 0.6 && rope(pos[k]) > rope(pos[o]) + 0.4) crit[k].gen += 0.06 * SAMPLE_MS / 1000 * 4;
      if (Math.hypot(pos[k].x, pos[k].y) + 0.5 < Math.hypot(pos[o].x, pos[o].y)) crit[k].gen += 0.01 * SAMPLE_MS / 1000 * 4;
    }
    while (ii < imps.length && imps[ii].t <= tt) {
      const e = imps[ii++]; const k = e.f, o = k === 'R' ? 'B' : 'R';
      if (e.outcome === 'landed' || e.outcome === 'glancing') {
        const w = (e.punch === 'jab' ? 0.4 : 1) * (e.outcome === 'landed' ? 1 : 0.5) * (0.6 + 0.8 * e.impact);
        crit[k].clean += w;
        if (crit[k].press > crit[o].press) crit[k].aggr += 0.35 * w;
      } else if (e.outcome !== 'missed') crit[o].def += 0.16;
      else crit[o].def += 0.06;
    }
    idx.crit.push({ t: tt, R: { ...crit.R }, B: { ...crit.B } });
    prev = pos;
    if (tt === idx.endT) break;
  }
  return idx;
}

export function positionAt(idx, f, t) {
  const m = idx.moves[f];
  const i = bsearch(m, t, (k) => k[0]);
  if (i < 0) return { x: m[0][1], y: m[0][2] };
  if (i >= m.length - 1) return { x: m[m.length - 1][1], y: m[m.length - 1][2] };
  const [t0, x0, y0] = m[i], [t1, x1, y1] = m[i + 1];
  const a = (t - t0) / (t1 - t0);
  return { x: x0 + (x1 - x0) * a, y: y0 + (y1 - y0) * a };
}

export function statsAt(idx, t) {
  const i = bsearch(idx.statSteps, t);
  return idx.statSteps[Math.max(0, i)];
}

export function critAt(idx, t) {
  const i = bsearch(idx.crit, t);
  return idx.crit[Math.max(0, i)];
}

// The round clock as a broadcast shows it: counts down from 3:00, keeps running through a count.
export function clockAt(idx, t) {
  const left = Math.max(0, idx.roundMs - Math.max(0, t));
  const s = Math.ceil(left / 1000);
  return { left, text: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` };
}

export function fmtElapsed(t) {
  const s = Math.floor(t / 1000), ms = t % 1000;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}
export function fmtClock(t, roundMs = 180000) {
  const left = Math.max(0, roundMs - t), s = Math.ceil(left / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export { bsearch };
