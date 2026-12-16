// Commentary cues from the event record. Every cue points at the event(s) it describes and is
// timed on the round clock, so the replay, the captions and a recorded announcer line all hang
// off the same timestamps. The scheduler never lets two lines overlap and never lets a
// play-by-play call land after the moment has gone stale.

import { makeRng } from './rng.mjs';
import { positionAt, statsAt, critAt, SAMPLE_MS } from './index.mjs';

export const SPEECH = { wps: 2.8, pad: 250, gap: 150, lag: 250, stalePbp: 1200, staleBig: 1600, staleColor: 5000 };
const H = 3.05;

export function surname(f) { const parts = f.name.trim().split(/\s+/); return parts[parts.length - 1]; }

export function punchPhrase(f, ev) {
  const lead = ev.punch === 'jab' || ev.punch.startsWith('lead');
  const side = f.stance === 'orthodox' ? (lead ? 'left' : 'right') : (lead ? 'right' : 'left');
  const base = ev.punch === 'jab' ? 'jab' : ev.punch === 'cross' ? `straight ${side}` : ev.punch.includes('hook') ? `${side} hook` : `${side} uppercut`;
  return ev.target === 'body' && ev.punch !== 'jab' ? `${base} to the body` : base;
}

const words = (s) => s.trim().split(/\s+/).length;

export function candidates(idx) {
  const rec = idx.record;
  const rng = makeRng(rec.seed ^ 0xc0ffee);
  const F = idx.fighters;
  const nm = (k) => surname(F[k]);
  const other = (k) => (k === 'R' ? 'B' : 'R');
  const out = [];
  const recent = new Map();
  const add = (t, prio, kind, key, options, refs, short) => {
    let i = Math.floor(rng.u(`line.${key}`, t) * options.length);
    for (let k = 0; k < options.length; k++) {
      const cand = options[(i + k) % options.length];
      if (!(recent.has(cand) && t - recent.get(cand) < 25000)) { i = (i + k) % options.length; break; }
    }
    const text = options[i];
    recent.set(text, t);
    out.push({ t, prio, kind, key, text, options: short ? [short] : [], refs });
  };
  add(0, 5, 'pbp', 'bell', ['Round one, and we are under way.', 'There is the opening bell for round one.'], ['bell:start']);
  // the matchup, from the ratings and measurements in the CSV: used in the opening quiet spells
  const reachGap = F.R.reach_cm - F.B.reach_cm, longer = reachGap >= 0 ? 'R' : 'B';
  if (Math.abs(reachGap) >= 5) add(5000, 1, 'color', 'reach', [`${nm(longer)} has a ${Math.abs(reachGap)}-centimetre reach advantage to work with.`, `Watch the reach: ${nm(longer)} has ${Math.abs(reachGap)} centimetres on him.`, `${nm(longer)} has the longer arms by ${Math.abs(reachGap)} centimetres.`], ['ratings:reach_cm']);
  if (F.R.stance !== F.B.stance) add(9000, 1, 'color', 'stance', ['Orthodox against southpaw: watch the battle for the outside lead foot.', 'Orthodox against southpaw, so the lead-foot position matters.'], ['ratings:stance']);
  const pr = F.R.ratings.aggression >= F.B.ratings.aggression ? 'R' : 'B';
  if (Math.abs(F.R.ratings.aggression - F.B.ratings.aggression) >= 20) add(15000, 1, 'color', 'style', [`${nm(pr)} wants this fight inside; ${nm(other(pr))} wants it at the end of the jab.`, `Pressure against movement: ${nm(pr)} coming forward, ${nm(other(pr))} boxing.`], ['ratings:aggression']);
  const special = new Set();
  for (const e of rec.events) if (e.type === 'hurt') special.add(e.punch);
  for (const k of idx.kds) { const p = [...idx.impacts[k.by]].reverse().find((i) => i.t <= k.t && i.outcome === 'landed'); if (p) special.add(p.id); }
  const firstLanded = { R: false, B: false };
  const bodyRun = { R: [], B: [] };
  const impacts = rec.events.filter((e) => e.type === 'impact');
  for (const e of impacts) {
    const landed = e.outcome === 'landed' || e.outcome === 'glancing';
    if (!landed) continue;
    const ph = punchPhrase(F[e.f], e);
    if (e.target === 'body') {
      const run = bodyRun[e.f]; run.push(e);
      while (run.length && e.t - run[0].t > 15000) run.shift();
      if (run.length === 3) { add(e.t, 2, 'color', `body.${e.f}.${e.id}`, [`${nm(e.f)} is investing in the body.`, `Good body work from ${nm(e.f)}; that adds up later.`], run.map((x) => `punch:${x.id}`)); run.length = 0; }
    }
    if (special.has(e.id)) { firstLanded[e.f] = true; continue; }
    if (e.power && e.impact >= 0.45 && e.impact < 0.62 && e.outcome === 'landed') {
      add(e.t, 3, 'pbp', `mid.${e.id}`, [`${nm(e.f)} with the ${ph}.`, `${ph.charAt(0).toUpperCase() + ph.slice(1)} from ${nm(e.f)}.`, `${nm(e.f)} gets the ${ph} in.`, `${nm(e.f)} finds a home for the ${ph}.`], [`punch:${e.id}`]);
    } else if (e.power && e.impact >= 0.62) {
      const big = e.impact >= 0.8;
      const opts = e.counter
        ? [`Counter ${ph} from ${nm(e.f)}!`, `${nm(e.f)} times the counter, a ${ph}!`]
        : big ? [`Big ${ph} lands for ${nm(e.f)}!`, `${nm(e.f)} connects with a hard ${ph}!`, `What a ${ph} from ${nm(e.f)}!`]
          : [`${nm(e.f)} lands the ${ph}.`, `Good ${ph} from ${nm(e.f)}.`, `${ph.charAt(0).toUpperCase() + ph.slice(1)} lands for ${nm(e.f)}.`, `Solid ${ph} by ${nm(e.f)}.`];
      add(e.t, big ? 5 : 4, 'pbp', `big.${e.id}`, opts, [`punch:${e.id}`]);
    } else if (!firstLanded[e.f]) {
      add(e.t, 2, 'pbp', `first.${e.f}`, [`First clean shot for ${nm(e.f)}, a ${ph}.`, `${nm(e.f)} gets through with a ${ph}.`], [`punch:${e.id}`]);
    }
    firstLanded[e.f] = true;
  }
  // combinations: three or more punches, at least two landing
  const combos = new Map();
  for (const e of rec.events) if (e.type === 'throw') {
    const k = `${e.f}.${e.combo}`;
    if (!combos.has(k)) combos.set(k, []);
    combos.get(k).push(idx.punch.get(e.id));
  }
  for (const [k, list] of combos) {
    if (list.length < 3) continue;
    const landed = list.filter((p) => p.impact && (p.impact.outcome === 'landed' || p.impact.outcome === 'glancing'));
    if (landed.length < 2) continue;
    const f = list[0].throw.f, last = [...list].reverse().find((p) => p.impact)?.impact;
    if (!last) continue;
    add(last.t, 3, 'pbp', `combo.${k}`, [`${list.length}-punch combination from ${nm(f)}, ${landed.length} of them land.`, `${nm(f)} lets the hands go: ${list.length} punches, ${landed.length} get through.`], list.map((p) => `punch:${p.throw.id}`));
  }
  for (const e of rec.events) {
    if (e.type === 'hurt') { const ph = punchPhrase(F[e.by], idx.punch.get(e.punch).impact); add(e.t + 1, 6, 'pbp', `hurt.${e.t}`, [`${nm(e.f)} is hurt by that ${ph}! ${nm(e.by)} has him in trouble.`, `That ${ph} stung ${nm(e.f)}. ${nm(e.by)} smells it.`], [`hurt:${e.t}`, `punch:${e.punch}`], `${nm(e.f)} is hurt!`); }
    if (e.type === 'knockdown') {
      const p = idx.punch.get([...idx.impacts[e.by]].reverse().find((i) => i.t <= e.t && i.outcome === 'landed')?.id);
      const ph = p ? punchPhrase(F[e.by], p.impact) : 'punch';
      add(e.t + 2, 7, 'pbp', `kd.${e.t}`, [`Down goes ${nm(e.f)}! A ${ph} from ${nm(e.by)} puts him on the canvas.`, `Down goes ${nm(e.f)}! ${nm(e.by)} drops him with a ${ph}.`], [`knockdown:${e.t}`], `Down goes ${nm(e.f)}!`);
    }
    if (e.type === 'getup') add(e.t, 6, 'pbp', `up.${e.t}`, [`${nm(e.f)} is up at ${Math.max(1, e.count)}.`, `${nm(e.f)} beats the count, up at ${Math.max(1, e.count)}.`], [`getup:${e.t}`]);
    if (e.type === 'resume') add(e.t, 4, 'pbp', `resume.${e.t}`, ['The referee waves them back in.', 'The referee lets them fight on.'], [`resume:${e.t}`]);
    if (e.type === 'clinch') add(e.t, 2, 'pbp', `clinch.${e.t}`, ['They tie up, and the referee steps in.', 'Into the clinch they go.'], [`clinch:${e.t}`]);
    if (e.type === 'clapper') add(e.t, 5, 'pbp', 'clapper', ['Ten seconds to go in the round.', 'There is the ten-second warning.'], ['clapper']);
    if (e.type === 'ko') add(e.t + 1, 8, 'pbp', 'ko', [`That is it! ${nm(e.f)} cannot beat the count!`], ['ko']);
  }
  const endT = idx.endT;
  add(endT, 7, 'pbp', 'bell.end', ['And there is the bell to end round one.', 'That is the bell. Round one is in the books.'], ['bell:end']);
  // ropes: one fighter pinned for three seconds with the other within range
  for (const k of ['R', 'B']) {
    let since = null, last = -30000;
    for (let t = 0; t <= endT; t += SAMPLE_MS) {
      const p = positionAt(idx, k, t), o = positionAt(idx, other(k), t);
      const onRopes = Math.min(H - Math.abs(p.x), H - Math.abs(p.y)) < 0.55 && Math.hypot(p.x - o.x, p.y - o.y) < 1.4;
      if (onRopes) { if (since === null) since = t; if (t - since >= 3000 && t - last > 20000) { add(t, 3, 'pbp', `ropes.${k}.${t}`, [`${nm(other(k))} has ${nm(k)} on the ropes.`, `${nm(k)} is backed up on the ropes now.`], [`ropes:${k}:${since}`]); last = t; } }
      else since = null;
    }
  }
  // jab streaks and defensive streaks
  for (const k of ['R', 'B']) {
    const jabs = idx.impacts[k].filter((e) => e.punch === 'jab' && (e.outcome === 'landed' || e.outcome === 'glancing'));
    let lastStreak = -30000;
    for (let i = 2; i < jabs.length; i++) if (jabs[i].t - jabs[i - 2].t <= 8000 && jabs[i].t - lastStreak > 25000) {
      add(jabs[i].t, 2, 'color', `jabs.${k}.${i}`, [`That jab is working for ${nm(k)}.`, `${nm(k)} keeps finding a home for the jab.`], jabs.slice(i - 2, i + 1).map((e) => `punch:${e.id}`));
      lastStreak = jabs[i].t;
    }
    const avoided = idx.impacts[other(k)].filter((e) => e.outcome === 'slipped' || e.outcome === 'rolled');
    let lastD = -30000;
    for (let i = 2; i < avoided.length; i++) if (avoided[i].t - avoided[i - 2].t <= 5000 && avoided[i].t - lastD > 25000) {
      add(avoided[i].t, 2, 'color', `def.${k}.${i}`, [`Lovely head movement from ${nm(k)}.`, `${nm(other(k))} is swinging at air; ${nm(k)} is hard to find.`], avoided.slice(i - 2, i + 1).map((e) => `punch:${e.id}`));
      lastD = avoided[i].t;
    }
  }
  // window colour: what the last 15 seconds looked like, offered every 10 seconds for quiet spells
  const lastWin = {};
  for (let t = 25000; t < endT - 8000; t += 10000) {
    const win = (list) => list.filter((e) => e.t > t - 15000 && e.t <= t);
    const thr = { R: win(idx.throws.R).length, B: win(idx.throws.B).length };
    const miss = { R: win(idx.impacts.R).filter((e) => e.outcome !== 'landed' && e.outcome !== 'glancing').length, B: win(idx.impacts.B).filter((e) => e.outcome !== 'landed' && e.outcome !== 'glancing').length };
    const c0 = critAt(idx, t - 15000), c1 = critAt(idx, t);
    const press = { R: c1.R.press - c0.R.press, B: c1.B.press - c0.B.press };
    for (const k of ['R', 'B']) {
      const o = other(k);
      const cool = (type) => { const key = `${type}.${k}`; if (t - (lastWin[key] ?? -1e9) < 35000) return false; lastWin[key] = t; return true; };
      if (thr[k] >= 6 && thr[k] >= 2 * thr[o]) { if (cool('busy')) add(t, 1, 'color', `busy.${k}.${t}`, [`${nm(k)} is the busier man right now.`, `${nm(k)} is outworking him in this stretch.`], [`window:${t - 15000}-${t}`]); }
      else if (miss[o] >= 4) { if (cool('miss')) add(t, 1, 'color', `miss.${k}.${t}`, [`${nm(k)} is making ${nm(o)} miss.`, `${nm(o)} is finding nothing but air.`], [`window:${t - 15000}-${t}`]); }
      else if (press[k] >= 7) { if (cool('press')) add(t, 1, 'color', `press.${k}.${t}`, [`${nm(k)} keeps walking him down.`, `${nm(k)} is applying steady pressure.`], [`window:${t - 15000}-${t}`]); }
    }
  }
  // late flurry: six or more punches in the last ten seconds
  for (const k of ['R', 'B']) {
    const late = idx.throws[k].filter((e) => e.t >= idx.roundMs - 10000 && e.t < endT);
    if (late.length >= 6) add(late[5].t, 3, 'pbp', `flurry.${k}`, [`${nm(k)} is letting his hands go to close the round.`, `${nm(k)} trying to steal it late.`], late.slice(0, 6).map((e) => `punch:${e.id}`));
  }
  // stat interludes, every 20 s on the clock; the scheduler only uses them in quiet moments
  for (let t = 20000; t < endT - 12000; t += 20000) {
    const s = statsAt(idx, t);
    const text = `${nm('R')} has landed ${s.R.landed} of ${s.R.thrown}; ${nm('B')}, ${s.B.landed} of ${s.B.thrown}.`;
    out.push({ t, prio: 1, kind: 'color', key: `stats.${t}`, text, options: [text], refs: [`stats:${t}`], stats: true });
  }
  const s = statsAt(idx, endT);
  const post = `Round one ends with ${nm('R')} landing ${s.R.landed} of ${s.R.thrown}, ${nm('B')} ${s.B.landed} of ${s.B.thrown}.`;
  out.push({ t: endT + 1800, prio: 6, kind: 'color', key: 'post', text: post, options: [post], refs: [`stats:${endT}`], stats: true });
  return out;
}

export function schedule(cands, opts = {}) {
  const sp = { ...SPEECH, ...opts };
  const order = [...cands].sort((a, b) => b.prio - a.prio || a.t - b.t);
  const placed = [], dropped = [];
  for (const c of order) {
    const earliest = c.t + sp.lag;
    const latest = c.t + (c.kind === 'color' ? sp.staleColor : c.prio >= 5 ? sp.staleBig : sp.stalePbp);
    const texts = [c.text, ...(c.options || []).filter((x) => x !== c.text && words(x) < words(c.text))];
    let done = false;
    for (const text of texts) {
      const dur = Math.round(words(text) / sp.wps * 1000) + sp.pad;
      let start = earliest, ok = false;
      for (let guard = 0; guard < 400 && start <= latest; guard++) {
        const clash = placed.find((p) => start < p.end + sp.gap && start + dur + sp.gap > p.start);
        if (!clash) { ok = true; break; }
        start = clash.end + sp.gap;
      }
      if (ok) { placed.push({ ...c, text, start, end: start + dur, dur, words: words(text), shortened: text !== c.text, window: { earliest, latest } }); done = true; break; }
    }
    if (!done) dropped.push(c);
  }
  placed.sort((a, b) => a.start - b.start);
  placed.forEach((c, i) => {
    c.id = `C${String(i + 1).padStart(2, '0')}`;
    const next = placed[i + 1];
    c.slotMs = (next ? next.start - sp.gap : c.end + 4000) - c.start;   // never shorter than the line itself
    c.slotSec = c.slotMs / 1000;
    c.maxWords = Math.floor(c.slotSec * sp.wps);
  });
  return { cues: placed, dropped };
}

// The naive way, for comparison: every moment queued in time order and read back to back.
export function scheduleFifo(cands, opts = {}) {
  const sp = { ...SPEECH, ...opts };
  const order = [...cands].sort((a, b) => a.t - b.t || b.prio - a.prio);
  let free = 0;
  return order.map((c) => {
    const dur = Math.round(words(c.text) / sp.wps * 1000) + sp.pad;
    const start = Math.max(c.t + sp.lag, free);
    free = start + dur + sp.gap;
    return { ...c, start, end: start + dur, dur };
  });
}

export function buildCues(idx, opts) {
  const cands = candidates(idx);
  const { cues, dropped } = schedule(cands, opts);
  // stat lines say what the graphics show at the moment the line starts, not when it was queued
  const nm = (k) => surname(idx.fighters[k]);
  for (const c of cues) if (c.stats && c.key !== 'post') {
    const s = statsAt(idx, c.start);
    c.text = `${nm('R')} has landed ${s.R.landed} of ${s.R.thrown}; ${nm('B')}, ${s.B.landed} of ${s.B.thrown}.`;
    c.statsAtStart = { R: { landed: s.R.landed, thrown: s.R.thrown }, B: { landed: s.B.landed, thrown: s.B.thrown } };
  }
  return { cues, dropped, candidates: cands };
}
