// The round engine. Input: two fighters' ratings and a seed. Output: one event record.
// Nobody controls either boxer: each fighter decides from its ratings, the distance, the ropes,
// its stamina and damage, and what the opponent is doing. Every random draw is keyed by
// (seed, fighter, purpose, tick), so the same inputs give the same record, byte for byte.

import { makeRng, fingerprint } from './rng.mjs';
import { RATING_KEYS } from './ratings.mjs';

export const ENGINE = { name: 'roundone', version: '1.0.0', schema: 'roundone.record/1' };
export const DT = 50;                 // ms per tick (20 Hz)
export const RING = { inside: 6.1, half: 3.05 };   // 20 ft inside the ropes
export const PUNCHES = ['jab', 'cross', 'lead_hook', 'rear_hook', 'lead_uppercut', 'rear_uppercut'];
export const POWER = new Set(['cross', 'lead_hook', 'rear_hook', 'lead_uppercut', 'rear_uppercut']);

// Calibration constants (asset 2 tunes these against CompuBox ranges; values here are the tuned ones).
export const K = {
  attack: 0.062, stepIn: 0.5, late: 1.35, ropesBonus: 1.3, stunBonus: 1.9,
  ext: { jab: [380, 160], cross: [430, 170], lead_hook: [470, 170], rear_hook: [500, 180], lead_uppercut: [460, 160], rear_uppercut: [480, 170] },
  rt: { base: 335, def: 165, iq: 50, tired: 100, stun: 200, busy: 120, combo: 45, noise: 40 },
  pDef: { base: 0.34, def: 0.50, iq: 0.10, hs: 0.30, acc: 0.15, combo: 0.06, tired: 0.10, stun: 0.35, jab: 0 },
  pOn: { base: 0.37, acc: 0.42, tired: 0.12, jab: -0.17 },
  clean: { base: 0.58, acc: 0.30 },
  typeMult: { jab: 0.34, cross: 0.80, lead_hook: 0.86, rear_hook: 0.92, lead_uppercut: 0.78, rear_uppercut: 0.88 },
  hurt: { base: 0.66, chin: 0.55, wear: 0.03, sd: 0.12 },
  kd: { stunned: 0.86, flash: 1.32, pStunned: 0.3, pFlash: 0.5 },
  counter: { p: 0.34 },
};

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const hyp = Math.hypot;
const r3 = (x) => Math.round(x * 1000) / 1000;

function makeFighter(src, key, corner) {
  const r = {};
  for (const k of RATING_KEYS) r[k] = clamp(src.ratings[k], 0, 100) / 100;
  const armLen = src.reach_cm / 200 - 0.18;
  const start = corner === 'red' ? [-2.55, -2.55] : [2.55, 2.55];
  return {
    key, corner, src, r, armLen, stance: src.stance,
    x: start[0], y: start[1], vx: 0, vy: 0,
    stamina: 1, head: 0, body: 0, stunUntil: -1, state: 'box',
    queue: [], busyUntil: 0, defend: null, nextDecide: 600 + (corner === 'red' ? 0 : 150),
    intent: 'center', intentUntil: 0, circleDir: corner === 'red' ? 1 : -1, burstUntil: 0,
    prefShift: 0, lastLaunch: -9999, lastMissedBy: -9999, comboSeq: 0,
    st: { thrown: 0, landed: 0, jabThrown: 0, jabLanded: 0, powerThrown: 0, powerLanded: 0, kd: 0, headLanded: 0, bodyLanded: 0 },
  };
}

export function punchRange(f, type, target = 'head') {
  const a = f.armLen;
  let r;
  if (type === 'jab') r = 0.32 + a + 0.12;
  else if (type === 'cross') r = 0.20 + a + 0.16;
  else if (type === 'lead_hook' || type === 'rear_hook') r = 0.30 + a * 0.72;
  else r = 0.24 + a * 0.66;
  return target === 'body' ? r - 0.04 : r;
}

export function simulateRound(input, opts = {}) {
  const seed = (opts.seed ?? 1) >>> 0;
  const roundMs = opts.roundMs ?? 180000;
  const rng = makeRng(seed);
  const R = makeFighter(input.red, 'R', 'red');
  const B = makeFighter(input.blue, 'B', 'blue');
  const F = [R, B];
  const opp = (f) => (f === R ? B : R);
  const events = [];
  let seq = 0;
  const emit = (e) => { e.seq = seq++; events.push(e); return e; };
  const pending = [];          // punches in flight, resolved at tImpact
  let punchId = 0;
  const trace = opts.trace ? [] : null;
  const samples = { R: [], B: [] };
  let down = null;             // { f, at, getUpAt, countStart, lastCount, risen, resumeAt }
  let clinch = null;           // { until }
  let ended = null;
  const H = RING.half;

  emit({ t: 0, type: 'bell', what: 'start' });

  const stam = (f) => 0.55 + 0.45 * f.stamina;
  const stunned = (f, t) => t < f.stunUntil;
  const late = (t) => t >= roundMs - 10000;
  const ropeDist = (f) => Math.min(H - Math.abs(f.x), H - Math.abs(f.y));
  const prefDist = (f) => {
    const jab = punchRange(f, 'jab'), hook = punchRange(f, 'lead_hook');
    const a = f.r.aggression;
    return clamp(jab - 0.03 + (hook + 0.08 - (jab - 0.03)) * a, 0.7, 1.6) + f.prefShift;
  };
  const extMs = (f, type) => {
    const [base, k] = K.ext[type];
    return Math.round((base - k * f.r.hand_speed) * (1 + 0.25 * (1 - f.stamina)));
  };

  function sideOf(f, hand) {
    // orthodox: lead = left hand; southpaw: lead = right hand
    if (f.stance === 'orthodox') return hand === 'lead' ? 'left' : 'right';
    return hand === 'lead' ? 'right' : 'left';
  }

  function chooseCombo(f, t, d) {
    const j = f.r.jab_share, wr = f.r.work_rate;
    const inside = d < punchRange(f, 'lead_hook') + 0.12;
    const C = [
      [['jab'], inside ? 0.25 * j : 1.7 * j],
      [['jab', 'jab'], inside ? 0.1 : 0.7 * j],
      [['jab', 'cross'], inside ? 0.4 : 1.0],
      [['jab', 'cross', 'lead_hook'], 0.6 * (0.5 + wr)],
      [['cross', 'lead_hook'], (inside ? 0.9 : 0.45) * (1 - j)],
      [['lead_hook'], (inside ? 0.8 : 0.3) * (1 - j)],
      [['cross'], 0.45 * (1 - j)],
      [['jab', 'rear_uppercut', 'lead_hook'], (inside ? 0.5 : 0.15) * (1 - j)],
      [['lead_hook', 'cross'], (inside ? 0.6 : 0.25) * (1 - j)],
      [['jab', 'cross', 'lead_hook', 'cross'], 0.28 * wr],
      [['lead_uppercut', 'cross'], inside ? 0.35 : 0.08],
      [['rear_hook', 'lead_hook'], inside ? 0.45 * (1 - j) : 0.05],
    ];
    const i = rng.pick(`${f.key}.combo`, t, 0, C.map((c) => c[1]));
    const seqArr = C[i][0];
    const gap = Math.round(clamp(235 - 95 * f.r.hand_speed + 30 * (1 - f.stamina), 120, 260));
    f.comboSeq++;
    return seqArr.map((type, k) => {
      const bodyP = type === 'jab' ? 0.08 * f.r.body_share : (type.includes('hook') || type.includes('upper') ? 0.55 : 0.3) * f.r.body_share;
      const target = rng.u(`${f.key}.target`, t, k) < bodyP ? 'body' : 'head';
      return { at: t + k * gap + (k ? Math.round(rng.n(`${f.key}.gap`, t, k) * 20) : 0), type, target, combo: f.comboSeq, idx: k, counter: false };
    });
  }

  function launch(f, p, t) {
    const o = opp(f);
    const hand = p.type === 'jab' || p.type.startsWith('lead') ? 'lead' : 'rear';
    const ext = extMs(f, p.type);
    const id = ++punchId;
    const tImpact = t + ext;
    const tEnd = tImpact + Math.round(ext * 0.7);
    const thr = emit({ t, type: 'throw', f: f.key, id, punch: p.type, hand, side: sideOf(f, hand), target: p.target, tImpact, tEnd, combo: p.combo, idx: p.idx, counter: !!p.counter });
    f.busyUntil = tImpact + Math.round(ext * 0.35);
    f.lastLaunch = t;
    const cost = (p.type === 'jab' ? 0.0028 : 0.0048) * (1.15 - 0.4 * f.r.stamina);
    f.stamina = clamp(f.stamina - cost, 0, 1);
    f.st.thrown++;
    if (p.type === 'jab') f.st.jabThrown++; else f.st.powerThrown++;
    if (!p.counter && p.idx === 0 && p.target === 'head' && p.type !== 'jab') f.vx += 0; // step-in handled by intent
    // defender reaction
    let dfn = null;
    if (o.state === 'box' && !(clinch)) {
      const k = K.rt;
      const rt = k.base - k.def * o.r.defense - k.iq * o.r.ring_iq + k.tired * (1 - o.stamina)
        + (stunned(o, t) ? k.stun : 0) + (t < o.busyUntil ? k.busy : 0) + k.combo * p.idx + k.noise * rng.n(`${o.key}.rt`, t, id);
      if (rt < ext - 30 && !(o.defend && o.defend.until > t + rt)) {
        const straight = p.type === 'jab' || p.type === 'cross';
        const hook = p.type.includes('hook');
        const roomBack = ropeDist(o) > 0.55 ? 1 : 0.15;
        const w = straight
          ? [0.2 + 0.5 * o.r.defense, 0, 0.5, 0.4 * o.r.footwork * roomBack, p.type === 'jab' ? 0.25 * o.r.defense : 0]
          : hook ? [0, 0.1 + 0.45 * o.r.defense, 0.6, 0.35 * o.r.footwork * roomBack, 0]
            : [0, 0, 0.6, 0.4 * o.r.footwork * roomBack, 0];
        const kinds = ['slip', 'roll', 'block', 'pull', 'parry'];
        const kind = kinds[rng.pick(`${o.key}.dkind`, t, id, w)];
        const at = t + Math.max(60, Math.round(rt));
        const dur = Math.max(260, tImpact - at + 180);
        const dir = rng.u(`${o.key}.ddir`, t, id) < 0.5 ? -1 : 1;
        dfn = { kind, at, until: at + dur, vs: id };
        o.defend = dfn;
        emit({ t: at, type: 'defend', f: o.key, kind, dir, dur, vs: id });
        if (kind === 'pull') { o.burstUntil = at + 320; o.burstDir = -1; }
        // counter
        if (kind !== 'pull' && !stunned(o, t) && t >= o.busyUntil) {
          const pc = K.counter.p * o.r.counter * (0.5 + 0.5 * o.stamina) * (p.type === 'jab' ? 0.6 : 1);
          if (rng.u(`${o.key}.counter`, t, id) < pc) {
            const type = rng.u(`${o.key}.ctype`, t, id) < 0.6 ? 'cross' : (rng.u(`${o.key}.ctype2`, t, id) < 0.5 ? 'lead_hook' : 'rear_hook');
            o.queue = [{ at: Math.max(at + 40, tImpact - extMs(o, type) + 70), type, target: 'head', combo: ++o.comboSeq, idx: 0, counter: true }];
          }
        }
      }
    }
    pending.push({ id, f, o, p, t, tImpact, thr, dfn });
    pending.sort((a, b) => a.tImpact - b.tImpact || a.id - b.id);
  }

  function resolve(pp, t) {
    const { f, o, p, id, tImpact } = pp;
    const d = hyp(o.x - f.x, o.y - f.y);
    const range = punchRange(f, p.type, p.target);
    let outcome, impact = 0;
    const dfn = pp.dfn && o.defend === pp.dfn && pp.dfn.at <= tImpact ? pp.dfn : null;
    if (o.state !== 'box' || f.state !== 'box' || clinch) outcome = 'missed';
    else if (d > range + 0.08) outcome = 'missed';
    else {
      let defended = false;
      if (dfn) {
        const k = K.pDef;
        const pd = clamp(k.base + k.def * o.r.defense + k.iq * o.r.ring_iq - k.hs * f.r.hand_speed - k.acc * f.r.accuracy
          - k.combo * p.idx - k.tired * (1 - o.stamina) - (stunned(o, tImpact) ? k.stun : 0) + (p.counter ? -0.12 : 0) + (p.type === 'jab' ? k.jab : 0), 0.04, 0.92);
        if (rng.u(`${o.key}.pdef`, tImpact, id) < pd) {
          defended = true;
          outcome = dfn.kind === 'block' || dfn.kind === 'parry' ? 'blocked' : dfn.kind === 'roll' ? 'rolled' : 'slipped';
        }
      }
      if (!defended) {
        const k = K.pOn;
        const pon = clamp(k.base + k.acc * f.r.accuracy - k.tired * (1 - f.stamina) + (p.type === 'jab' ? k.jab : 0)
          + (p.counter ? 0.08 : 0) + (stunned(o, tImpact) ? 0.15 : 0), 0.05, 0.95);
        if (rng.u(`${f.key}.pon`, tImpact, id) < pon) {
          const clean = rng.u(`${f.key}.clean`, tImpact, id) < K.clean.base + K.clean.acc * f.r.accuracy;
          outcome = clean ? 'landed' : 'glancing';
        } else outcome = 'missed';
      }
    }
    if (outcome === 'landed' || outcome === 'glancing') {
      const oppBusy = tImpact < o.busyUntil;
      impact = (0.35 + 0.65 * f.r.power) * K.typeMult[p.type] * (outcome === 'landed' ? 1 : 0.45)
        * (p.counter || oppBusy ? 1.3 : 1) * (0.7 + 0.3 * f.stamina) * (p.target === 'body' ? 0.85 : 1);
      f.st.landed++;
      if (p.type === 'jab') f.st.jabLanded++; else f.st.powerLanded++;
      if (p.target === 'body') { f.st.bodyLanded++; o.body += impact; o.stamina = clamp(o.stamina - impact * 0.05, 0, 1); }
      else { f.st.headLanded++; o.head += impact * (0.55 - 0.3 * o.r.chin); }
    } else if (outcome === 'missed') {
      f.stamina = clamp(f.stamina - 0.002, 0, 1);
      if (o.state === 'box') o.lastMissedBy = tImpact;
    }
    const ev = emit({ t: tImpact, type: 'impact', f: f.key, id, punch: p.type, target: p.target, outcome, impact: r3(impact), power: POWER.has(p.type), counter: !!p.counter, dist: r3(d) });
    if (outcome === 'landed' && p.target === 'head' && o.state === 'box') {
      const thr = (K.hurt.base + K.hurt.chin * o.r.chin - K.hurt.wear * o.head) * (1 + K.hurt.sd * rng.n(`${o.key}.chin`, tImpact, id));
      const wasStunned = stunned(o, tImpact);
      let kd = false;
      if (wasStunned && impact > thr * K.kd.stunned && rng.u(`${o.key}.kd`, tImpact, id) < K.kd.pStunned) kd = true;
      else if (impact > thr * K.kd.flash && rng.u(`${o.key}.kdflash`, tImpact, id) < K.kd.pFlash) kd = true;
      if (kd) knockdown(o, f, tImpact);
      else if (impact > thr && !wasStunned) {
        const until = tImpact + Math.round(1300 + 2600 * clamp((impact - thr) / 0.4 + 0.3, 0, 1));
        o.stunUntil = Math.max(o.stunUntil, until);
        emit({ t: tImpact, type: 'hurt', f: o.key, by: f.key, until: o.stunUntil, punch: id });
      }
    }
    return ev;
  }

  function knockdown(o, f, t) {
    o.state = 'down'; f.state = 'neutral'; o.queue = []; f.queue = []; o.defend = null;
    f.st.kd++;               // knockdowns scored
    emit({ t, type: 'knockdown', f: o.key, by: f.key });
    const secs = 2.6 + 6.5 * (o.head / (o.head + 2.5)) + 2.5 * (1 - o.r.chin) + 1.1 * rng.n(`${o.key}.getup`, t, 0);
    down = { f: o, by: f, at: t, countStart: t + 1000, lastCount: 0, getUpAt: t + Math.round(clamp(secs, 1.8, 14) * 1000), risen: false, resumeAt: null };
    clinch = null;
    for (const pp of pending) pp.cancelled = true;
  }

  function decide(f, t) {
    const o = opp(f);
    const d = hyp(o.x - f.x, o.y - f.y);
    const jr = punchRange(f, 'jab');
    f.nextDecide = t + Math.round(620 - 360 * (0.5 * f.r.ring_iq + 0.5 * f.r.footwork) + 90 * rng.u(`${f.key}.dt`, t));
    if (f.state !== 'box' || clinch) return;
    const meStun = stunned(f, t), oStun = stunned(o, t);
    // clinch when hurt, or a smart outside fighter smothering pressure up close
    if (d < 0.95 && !o.queue.length) {
      const pc = meStun ? 0.5 * (1 - 0.4 * f.r.aggression) : (d < 0.8 && f.r.aggression < 0.55 && o.r.aggression > 0.65 ? 0.07 * f.r.ring_iq : 0);
      if (rng.u(`${f.key}.clinch`, t) < pc) {
        clinch = { by: f.key, until: t + 1500 + Math.round(2000 * rng.u('ref.break', t)) };
        f.queue = []; o.queue = [];
        emit({ t, type: 'clinch', by: f.key });
        return;
      }
    }
    if (f.queue.length || t < f.busyUntil) return;
    let rangeF = d <= jr + 0.05 ? 1 : d <= jr + 0.45 ? K.stepIn : 0;
    let pa = K.attack * (0.35 + 0.9 * f.r.work_rate) * (0.6 + 0.8 * f.r.aggression) * (0.45 + 0.55 * f.stamina) * rangeF;
    if (ropeDist(o) < 0.6) pa *= 1 + (K.ropesBonus - 1) * f.r.aggression * 1.5;
    if (oStun) pa *= K.stunBonus;
    if (late(t)) pa *= K.late;
    if (t - f.lastMissedBy < 450) pa *= 1 + f.r.counter;
    if (meStun) pa *= 0.45;
    if (rng.u(`${f.key}.attack`, t) < clamp(pa, 0, 0.95)) {
      f.queue = chooseCombo(f, t, d);
      if (d > jr) { f.intent = 'in'; f.intentUntil = t + 450; }
      return;
    }
    // movement intent
    const onRopes = ropeDist(f) < 0.6;
    const w = {
      hold: 0.6,
      circle: 0.25 + 0.9 * f.r.footwork * (1 - f.r.aggression) + (onRopes ? 0.8 * f.r.footwork : 0),
      cut: 0.9 * f.r.aggression * f.r.ring_iq,
      reset: meStun ? 1.2 : 0.15 * (1 - f.r.aggression),
    };
    const names = Object.keys(w);
    f.intent = names[rng.pick(`${f.key}.intent`, t, 0, names.map((n) => w[n]))];
    f.intentUntil = t + 500 + Math.round(700 * rng.u(`${f.key}.idur`, t));
    if (f.intent === 'circle' && rng.u(`${f.key}.cdir`, t) < 0.25) f.circleDir *= -1;
    if (f.intent === 'circle') {
      // circle away from the opponent's rear (power) hand when possible
      const ux = (o.x - f.x) / (d || 1), uy = (o.y - f.y) / (d || 1);
      const rearRight = o.stance === 'orthodox';
      const lx = -uy, ly = ux; // f's left
      const towardRight = rearRight ? -1 : 1;
      if (rng.u(`${f.key}.csmart`, t) < 0.5 + 0.4 * f.r.ring_iq) f.circleDir = -towardRight;
      void lx; void ly;
    }
  }

  function steer(f, t) {
    const o = opp(f);
    const dx = o.x - f.x, dy = o.y - f.y, d = hyp(dx, dy) || 1e-6;
    const ux = dx / d, uy = dy / d, lx = -uy, ly = ux;
    const vmax = (0.75 + 1.35 * f.r.footwork) * stam(f) * (stunned(f, t) ? 0.55 : 1);
    let vx = 0, vy = 0;
    if (f.state === 'neutral') {
      const nc = Math.abs((-H + 0.45) - o.x) + Math.abs((H - 0.45) - o.y) > Math.abs((H - 0.45) - o.x) + Math.abs((-H + 0.45) - o.y)
        ? [-H + 0.45, H - 0.45] : [H - 0.45, -H + 0.45];
      vx = clamp((nc[0] - f.x) * 2, -1, 1) * 0.9; vy = clamp((nc[1] - f.y) * 2, -1, 1) * 0.9;
    } else if (f.state === 'down' || f.state === 'rising') { vx = 0; vy = 0; }
    else if (clinch) { const gap = d - 0.48; vx = ux * gap * 3; vy = uy * gap * 3; }
    else {
      let pref = prefDist(f);
      if (f.intent === 'in' && t < f.intentUntil) pref = Math.min(pref, punchRange(f, f.queue[0]?.type || 'jab') - 0.1);
      if (f.queue.length) pref = Math.min(pref, punchRange(f, f.queue[0].type, f.queue[0].target) - 0.06);
      if (f.intent === 'reset' && t < f.intentUntil) pref += 0.5;
      const radial = clamp((d - pref) * 2.4, -1, 1) * vmax;
      vx += ux * radial; vy += uy * radial;
      if (f.intent === 'circle' && t < f.intentUntil) { vx += lx * f.circleDir * 0.6 * vmax; vy += ly * f.circleDir * 0.6 * vmax; }
      if (f.intent === 'cut' && t < f.intentUntil) {
        const cx = -o.x, cy = -o.y, cn = hyp(cx, cy) || 1;
        const ax = o.x + (cx / cn) * pref, ay = o.y + (cy / cn) * pref;
        const tx = ax - f.x, ty = ay - f.y, tn = hyp(tx, ty) || 1;
        const sp = Math.min(vmax, tn * 2.2);
        const wcut = 0.55 + 0.4 * f.r.ring_iq;
        vx = vx * (1 - wcut) + (tx / tn) * sp * wcut; vy = vy * (1 - wcut) + (ty / tn) * sp * wcut;
      }
      if (f.intent === 'center' && t < 4000) { vx += -f.x * 0.25; vy += -f.y * 0.25; }
      // escape the ropes along them, toward the side with more room
      const rd = ropeDist(f);
      if (rd < 0.55 && f.r.aggression < 0.7) {
        const esc = (0.55 - rd) / 0.55 * vmax * (0.4 + 0.6 * f.r.footwork);
        const ex = -f.x, ey = -f.y, en = hyp(ex, ey) || 1;
        const side = (lx * ex + ly * ey) >= 0 ? 1 : -1;
        vx += (lx * side * 0.8 + ex / en * 0.4) * esc; vy += (ly * side * 0.8 + ey / en * 0.4) * esc;
      }
      if (t < f.burstUntil) { vx += -ux * vmax * 1.1; vy += -uy * vmax * 1.1; }
      if (t < f.busyUntil) { vx *= 0.55; vy *= 0.55; }
    }
    const sp = hyp(vx, vy), cap = f.state === 'box' ? vmax * 1.25 : 1.0;
    if (sp > cap) { vx *= cap / sp; vy *= cap / sp; }
    const acc = (4.5 + 4 * f.r.footwork) * DT / 1000;
    const dvx = vx - f.vx, dvy = vy - f.vy, dv = hyp(dvx, dvy);
    if (dv > acc) { f.vx += dvx / dv * acc; f.vy += dvy / dv * acc; } else { f.vx = vx; f.vy = vy; }
  }

  function integrate() {
    for (const f of F) {
      const nx = f.x + f.vx * DT / 1000, ny = f.y + f.vy * DT / 1000;
      const lim = H - 0.32;
      f.x = clamp(nx, -lim, lim); f.y = clamp(ny, -lim, lim);
      if (f.x !== nx) f.vx = 0;
      if (f.y !== ny) f.vy = 0;
      const moved = hyp(f.vx, f.vy) * DT / 1000;
      f.stamina = clamp(f.stamina - moved * 0.0009 * (1.2 - 0.5 * f.r.stamina), 0, 1);
    }
    const minSep = clinch ? 0.44 : 0.56;
    const dx = B.x - R.x, dy = B.y - R.y, d = hyp(dx, dy) || 1e-6;
    if (d < minSep) {
      const push = (minSep - d) / 2;
      R.x -= dx / d * push; R.y -= dy / d * push; B.x += dx / d * push; B.y += dy / d * push;
    }
  }

  for (let tick = 0; ; tick++) {
    const t = tick * DT;
    if (t === roundMs - 10000) emit({ t, type: 'clapper' });
    // punches in flight
    while (pending.length && pending[0].tImpact <= t) {
      const pp = pending.shift();
      if (pp.cancelled) {
        emit({ t: pp.tImpact, type: 'impact', f: pp.f.key, id: pp.id, punch: pp.p.type, target: pp.p.target, outcome: 'missed', impact: 0, power: POWER.has(pp.p.type), counter: !!pp.p.counter, dist: r3(hyp(pp.o.x - pp.f.x, pp.o.y - pp.f.y)) });
        continue;
      }
      resolve(pp, t);
    }
    // knockdown count
    if (down) {
      const dn = down;
      const n = Math.floor((t - dn.countStart) / 1000) + 1;
      if (t >= dn.countStart && n > dn.lastCount && n <= 10 && (!dn.resumeAt)) {
        dn.lastCount = n;
        if (n === 10 && !dn.risen) {
          emit({ t, type: 'count', n });
          emit({ t, type: 'ko', f: dn.f.key, by: dn.by.key });
          ended = { t, reason: 'ko', winner: dn.by.key };
        } else if (n <= 8 || !dn.risen) emit({ t, type: 'count', n });
        if (n === 8 && dn.risen) dn.resumeAt = t + 1500;
      }
      if (!dn.risen && t >= dn.getUpAt && dn.lastCount < 10) {
        dn.risen = true; dn.f.state = 'rising';
        emit({ t, type: 'getup', f: dn.f.key, count: dn.lastCount });
        if (dn.lastCount >= 8) dn.resumeAt = t + 1500;
      }
      if (dn.risen && dn.f.state === 'rising' && t >= dn.getUpAt + 900) dn.f.state = 'standing';
      if (dn.resumeAt && t >= dn.resumeAt) {
        emit({ t, type: 'resume' });
        dn.f.state = 'box'; dn.by.state = 'box';
        dn.f.stunUntil = Math.max(dn.f.stunUntil, t + 1800);
        dn.f.nextDecide = t + 300; dn.by.nextDecide = t + 200;
        dn.f.stamina = clamp(dn.f.stamina + 0.08, 0, 1);
        down = null;
        if (t >= roundMs) { ended = { t, reason: 'bell' }; }
      }
    }
    if (ended) break;
    if (t >= roundMs && !down) { ended = { t: roundMs, reason: 'bell' }; break; }
    // clinch break
    if (clinch && t >= clinch.until) {
      emit({ t, type: 'break' });
      clinch = null;
      for (const f of F) { f.intent = 'reset'; f.intentUntil = t + 600; f.nextDecide = t + 350; }
    }
    // launches and decisions
    for (const f of F) {
      if (f.state !== 'box' || clinch || t >= roundMs) { if (f.state !== 'box') f.queue = []; continue; }
      if (f.queue.length && t >= f.queue[0].at && t >= f.busyUntil - 120) {
        const p = f.queue[0];
        const o = opp(f);
        const d = hyp(o.x - f.x, o.y - f.y);
        if (d <= punchRange(f, p.type, p.target) + 0.18 || p.counter) { f.queue.shift(); launch(f, p, t); for (const q of f.queue) q.at = Math.max(q.at, t + 60); }
        else if (t - p.at > 420) f.queue = [];
      }
      if (t >= f.nextDecide) decide(f, t);
      if (f.defend && t > f.defend.until) f.defend = null;
      if (f.prefShift > 0) f.prefShift = Math.max(0, f.prefShift - 0.01);
    }
    // stamina recovery when not throwing
    for (const f of F) if (t - f.lastLaunch > 1500) f.stamina = clamp(f.stamina + 0.00006 * (0.4 + 0.6 * f.r.stamina) * (1 - 0.15 * f.body), 0, 1);
    for (const f of F) steer(f, t);
    integrate();
    for (const f of F) samples[f.key].push([t, f.x, f.y]);
    if (trace) trace.push({ t, R: { x: R.x, y: R.y, ...R.st, stamina: R.stamina }, B: { x: B.x, y: B.y, ...B.st, stamina: B.stamina } });
  }
  emit({ t: ended.t, type: 'bell', what: 'end' });
  emit({ t: ended.t, type: 'end', reason: ended.reason, winner: ended.winner || null });

  // Movement keyframes: each fighter's path, simplified to within 1 cm of every 50 ms sample.
  for (const key of ['R', 'B']) for (const k of simplifyPath(samples[key], 0.01)) {
    emit({ t: k[0], type: 'move', f: key, x: r3(k[1]), y: r3(k[2]) });
  }
  events.sort((a, b) => a.t - b.t || a.seq - b.seq);
  events.forEach((e, i) => { e.seq = i; });

  const fighters = [R, B].map((f) => ({
    key: f.key, corner: f.corner, id: f.src.id, name: f.src.name, nickname: f.src.nickname || '', stance: f.stance,
    height_cm: f.src.height_cm, reach_cm: f.src.reach_cm, weight_kg: f.src.weight_kg ?? null,
    ratings: Object.fromEntries(RATING_KEYS.map((k) => [k, f.src.ratings[k]])),
  }));
  const inputHash = fingerprint(JSON.stringify({ fighters, seed, roundMs, engine: ENGINE.version }));
  const record = {
    schema: ENGINE.schema, engine: { name: ENGINE.name, version: ENGINE.version }, seed, round: opts.round ?? 1,
    roundMs, tickMs: DT, ring: RING, inputHash, fighters, end: ended, events,
  };
  record.recordHash = fingerprint(JSON.stringify(events));
  const truth = { R: { ...R.st, stamina: R.stamina, head: R.head, body: R.body }, B: { ...B.st, stamina: B.stamina, head: B.head, body: B.body } };
  return { record, truth, trace, samples };
}

// Ramer-Douglas-Peucker in time: keep the fewest samples so that linear interpolation between
// kept samples is within tol metres of every original sample.
export function simplifyPath(s, tol) {
  const keep = new Uint8Array(s.length);
  keep[0] = 1; keep[s.length - 1] = 1;
  const stack = [[0, s.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j <= i + 1) continue;
    let worst = -1, wd = 0;
    const [ti, xi, yi] = s[i], [tj, xj, yj] = s[j];
    for (let k = i + 1; k < j; k++) {
      const a = (s[k][0] - ti) / (tj - ti);
      const dd = hyp(s[k][1] - (xi + (xj - xi) * a), s[k][2] - (yi + (yj - yi) * a));
      if (dd > wd) { wd = dd; worst = k; }
    }
    if (wd > tol) { keep[worst] = 1; stack.push([i, worst], [worst, j]); }
  }
  const out = [];
  for (let k = 0; k < s.length; k++) if (keep[k]) out.push(s[k]);
  return out;
}
