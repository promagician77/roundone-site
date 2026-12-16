// Joint positions for both fighters and the referee at any time t, computed only from the event
// record. The 2D broadcast replay projects these joints; the 3D view (asset 6) draws the same
// joints with meshes. Positions are metres: x across the ring, y away from the main camera, z up.

import { positionAt, bsearch } from './index.mjs';

const v = (x, y, z) => ({ x, y, z });
const add = (a, b) => v(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a, b) => v(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a, k) => v(a.x * k, a.y * k, a.z * k);
const len = (a) => Math.hypot(a.x, a.y, a.z);
const lerp = (a, b, k) => v(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
const norm = (a) => { const l = len(a) || 1; return mul(a, 1 / l); };
const cross = (a, b) => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const bez = (a, c, b, u) => add(add(mul(a, (1 - u) * (1 - u)), mul(c, 2 * u * (1 - u))), mul(b, u * u));

function window01(t, a, b, inMs = 110, outMs = 150) {
  if (t < a || t > b) return 0;
  return Math.min(smooth((t - a) / inMs), smooth((b - t) / outMs));
}

// Two-bone IK: elbow position for shoulder s, hand h, bone lengths a and b, bending toward pole.
function ik(s, h, a, b, pole) {
  let d = sub(h, s);
  let dl = len(d);
  const maxL = (a + b) * 0.999;
  if (dl > maxL) { h = add(s, mul(d, maxL / dl)); d = sub(h, s); dl = maxL; }
  const x = (a * a - b * b + dl * dl) / (2 * dl);
  const y = Math.sqrt(Math.max(0, a * a - x * x));
  const dn = mul(d, 1 / dl);
  const pp = sub(pole, mul(dn, pole.x * dn.x + pole.y * dn.y + pole.z * dn.z));
  const pn = norm(pp);
  return { elbow: add(add(s, mul(dn, x)), mul(pn, y)), hand: h };
}

export function makePoser(idx) {
  const rec = idx.record, F = idx.fighters;
  const scale = { R: F.R.height_cm / 180, B: F.B.height_cm / 180 };
  const reachK = { R: F.R.reach_cm / F.R.height_cm, B: F.B.reach_cm / F.B.height_cm };
  // cumulative path length for footwork phase
  const cum = {};
  for (const k of ['R', 'B']) {
    const m = idx.moves[k]; const c = [0];
    for (let i = 1; i < m.length; i++) c.push(c[i - 1] + Math.hypot(m[i][1] - m[i - 1][1], m[i][2] - m[i - 1][2]));
    cum[k] = c;
  }
  const pathLen = (k, t) => {
    const m = idx.moves[k]; const i = bsearch(m, t, (e) => e[0]);
    if (i < 0) return 0; if (i >= m.length - 1) return cum[k][m.length - 1];
    const a = (t - m[i][0]) / (m[i + 1][0] - m[i][0]);
    return cum[k][i] + (cum[k][i + 1] - cum[k][i]) * a;
  };
  const kd = idx.kds.map((e) => {
    const up = idx.getups.find((g) => g.t > e.t && g.f === e.f);
    const res = idx.resumes.find((r) => r.t > e.t);
    return { f: e.f, by: e.by, t: e.t, up: up ? up.t : Infinity, resume: res ? res.t : Infinity };
  });
  const clinches = idx.clinches.map((c) => { const b = idx.breaks.find((x) => x.t > c.t); return { t: c.t, end: b ? b.t : idx.endT }; });
  const recentThrows = (k, t) => {
    const arr = idx.throws[k]; const out = [];
    let i = bsearch(arr, t);
    for (; i >= 0 && i > bsearch(arr, t) - 6; i--) { const e = arr[i]; if (t <= e.tEnd) out.push(e); }
    return out;
  };
  const activeDefends = (k, t) => {
    const arr = idx.defends[k]; const out = [];
    let i = bsearch(arr, t);
    for (let n = 0; i >= 0 && n < 6; i--, n++) { const e = arr[i]; if (t <= e.t + e.dur + 160) out.push(e); }
    return out;
  };
  const recentHits = (k, t) => {
    // punches by the opponent that landed on k in the last 400 ms
    const o = k === 'R' ? 'B' : 'R'; const arr = idx.impacts[o]; const out = [];
    let i = bsearch(arr, t);
    for (let n = 0; i >= 0 && n < 8; i--, n++) { const e = arr[i]; if (t - e.t > 450) break; if (e.outcome === 'landed' || e.outcome === 'glancing') out.push(e); }
    return out;
  };

  function frame(k, t) {
    const o = k === 'R' ? 'B' : 'R';
    const p = positionAt(idx, k, t), q = positionAt(idx, o, t);
    let fx = q.x - p.x, fy = q.y - p.y; const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
    const f = v(fx, fy, 0), r = v(fy, -fx, 0), z = v(0, 0, 1);
    return { p: v(p.x, p.y, 0), f, r, z, dist: fl };
  }

  function standing(k, t, fr, guardDrop = 0) {
    const s = scale[k], south = F[k].stance === 'southpaw';
    const lead = south ? 1 : -1;                // lead side as a multiple of r (orthodox: left = -r)
    const { p, f, r, z } = fr;
    const phase = pathLen(k, t) / 0.32 * Math.PI;
    const prev = positionAt(idx, k, t - 120);
    const mv = v(p.x - prev.x, p.y - prev.y, 0); const ml = len(mv); const md = ml > 1e-4 ? mul(mv, 1 / ml) : v(0, 0, 0);
    const moving = clamp(ml / 0.12, 0, 1);
    const bounce = 0.012 * Math.sin(2 * Math.PI * t / 640 + (k === 'R' ? 0 : 1.7));
    const at = (df, dr, dz) => add(add(add(p, mul(f, df)), mul(r, dr)), mul(z, dz));
    const stepA = mul(md, 0.07 * moving * Math.sin(phase)), stepB = mul(md, 0.07 * moving * Math.sin(phase + Math.PI));
    const J = {};
    J.leadFoot = add(at(0.22 * s, lead * 0.10 * s, 0.02 + 0.03 * moving * Math.max(0, Math.sin(phase))), stepA);
    J.rearFoot = add(at(-0.24 * s, -lead * 0.13 * s, 0.02 + 0.03 * moving * Math.max(0, Math.sin(phase + Math.PI))), stepB);
    const hipZ = (0.86 + bounce - 0.01 * moving) * s;
    J.hip = at(0.0, 0, hipZ);
    J.leadHip = add(J.hip, add(mul(r, lead * 0.10 * s), mul(f, 0.03 * s)));
    J.rearHip = add(J.hip, add(mul(r, -lead * 0.10 * s), mul(f, -0.03 * s)));
    J.leadKnee = add(lerp(J.leadHip, J.leadFoot, 0.5), add(mul(f, 0.08 * s), v(0, 0, 0.02)));
    J.rearKnee = add(lerp(J.rearHip, J.rearFoot, 0.5), add(mul(f, 0.07 * s), v(0, 0, 0.0)));
    J.chest = at(0.05 * s, 0, (1.29 + bounce) * s);
    J.neck = at(0.07 * s, 0, (1.43 + bounce) * s);
    J.head = at(0.09 * s, 0, (1.57 + bounce) * s);
    J.leadShoulder = add(J.chest, add(mul(r, lead * 0.17 * s), add(mul(f, 0.07 * s), v(0, 0, 0.09 * s))));
    J.rearShoulder = add(J.chest, add(mul(r, -lead * 0.17 * s), add(mul(f, -0.07 * s), v(0, 0, 0.09 * s))));
    J.leadGlove = at(0.36 * s, lead * 0.09 * s, (1.47 - guardDrop) * s);
    J.rearGlove = at(0.19 * s, -lead * 0.10 * s, (1.50 - guardDrop) * s);
    return { J, s, lead, fr };
  }

  function armChain(P, side, s) {
    const sh = side === 'lead' ? P.J.leadShoulder : P.J.rearShoulder;
    const gl = side === 'lead' ? P.J.leadGlove : P.J.rearGlove;
    const sideSign = side === 'lead' ? P.lead : -P.lead;
    const pole = add(mul(P.fr.r, sideSign * 0.7), v(0, 0, -1));
    const res = ik(sh, gl, 0.30 * s, 0.30 * s, pole);
    return res;
  }

  function poseFighter(k, t) {
    const o = k === 'R' ? 'B' : 'R';
    const fr = frame(k, t);
    const stun = idx.hurts[k].some((h) => t >= h.t && t <= h.until);
    const P = standing(k, t, fr, stun ? 0.07 : 0);
    const { J, s, lead } = P;
    const { f, r } = fr;
    let state = 'box';
    // punches
    const label = [];
    for (const e of recentThrows(k, t)) {
      const side = e.hand;
      const imp = idx.punch.get(e.id).impact;
      const glove = side === 'lead' ? 'leadGlove' : 'rearGlove';
      const sh = side === 'lead' ? J.leadShoulder : J.rearShoulder;
      const oppHead = headOf(o, e.tImpact <= t ? e.tImpact : t);
      let T;
      if (e.target === 'body') T = add(oppHead, v(0, 0, -0.42 * scale[o]));
      else T = oppHead;
      const toT = norm(sub(T, sh));
      const outcome = imp ? imp.outcome : 'missed';
      if (outcome === 'blocked') T = sub(T, mul(toT, 0.16));
      else if (outcome === 'landed' || outcome === 'glancing') T = sub(T, mul(toT, 0.11 * scale[o]));
      const reach = (0.6 * s) * clamp(reachK[k] / 1.0, 0.95, 1.1) + 0.06;
      // straight punches lean the shoulder in; hooks rotate; uppercuts dip
      let u;
      if (t <= e.tImpact) u = smooth((t - e.t) / Math.max(1, e.tImpact - e.t));
      else u = 1 - smooth((t - e.tImpact) / Math.max(1, e.tEnd - e.tImpact));
      const lean = (e.punch === 'jab' || e.punch === 'cross') ? 0.10 : 0.05;
      const shift = mul(f, lean * u * s);
      J.chest = add(J.chest, mul(shift, 0.6)); J.neck = add(J.neck, mul(shift, 0.7)); J.head = add(J.head, mul(shift, 0.7));
      if (side === 'lead') J.leadShoulder = add(J.leadShoulder, shift); else J.rearShoulder = add(J.rearShoulder, add(shift, mul(f, 0.08 * u * s)));
      const sh2 = side === 'lead' ? J.leadShoulder : J.rearShoulder;
      const dT = sub(T, sh2), dl = len(dT);
      const Treach = dl > reach ? add(sh2, mul(dT, reach / dl)) : T;
      const G0 = J[glove];
      const sideSign = side === 'lead' ? lead : -lead;
      let path;
      if (e.punch.includes('hook')) path = (w) => bez(G0, add(add(sh2, mul(r, sideSign * 0.42 * s)), add(mul(f, 0.18 * s), v(0, 0, -0.05 * s))), Treach, w);
      else if (e.punch.includes('upper')) path = (w) => bez(G0, add(add(sh2, mul(f, 0.12 * s)), v(0, 0, -0.42 * s)), Treach, w);
      else path = (w) => lerp(G0, Treach, w);
      J[glove] = path(u);
      if (u > 0.05) label.push({ punch: e.punch, side: e.side, target: e.target, outcome, id: e.id, u, landedAt: e.tImpact, t: e.t });
      // torso turn on power shots
      if (e.punch !== 'jab') {
        const turn = (e.punch.startsWith('rear') || e.punch === 'cross' ? 1 : -1) * 0.06 * u * s;
        J.leadShoulder = add(J.leadShoulder, mul(f, -turn)); J.rearShoulder = add(J.rearShoulder, mul(f, turn));
      }
    }
    // defence
    for (const d of activeDefends(k, t)) {
      const w = window01(t, d.t, d.t + d.dur);
      if (!w) continue;
      if (d.kind === 'slip') { const off = add(mul(r, d.dir * 0.14 * w * s), v(0, 0, -0.06 * w * s)); J.head = add(J.head, off); J.neck = add(J.neck, mul(off, 0.8)); J.chest = add(J.chest, mul(off, 0.45)); }
      else if (d.kind === 'roll') { const off = add(mul(r, d.dir * 0.10 * w * s * Math.sin(Math.PI * clamp((t - d.t) / d.dur, 0, 1))), v(0, 0, -0.17 * w * s)); J.head = add(J.head, off); J.neck = add(J.neck, mul(off, 0.9)); J.chest = add(J.chest, mul(off, 0.6)); J.hip = add(J.hip, v(0, 0, -0.06 * w * s)); }
      else if (d.kind === 'pull') { const off = mul(f, -0.15 * w * s); J.head = add(J.head, off); J.neck = add(J.neck, mul(off, 0.8)); J.chest = add(J.chest, mul(off, 0.5)); }
      else if (d.kind === 'block' || d.kind === 'parry') {
        const cover = add(J.head, mul(f, 0.13 * s));
        J.leadGlove = lerp(J.leadGlove, add(cover, add(mul(r, lead * 0.07 * s), v(0, 0, -0.02))), 0.85 * w);
        J.rearGlove = lerp(J.rearGlove, add(cover, add(mul(r, -lead * 0.07 * s), v(0, 0, 0.01))), 0.85 * w);
      }
    }
    // being hit: the head (or torso) snaps away from the punch
    for (const h of recentHits(k, t)) {
      const a = t - h.t; if (a < 0) continue;
      const kk = Math.exp(-a / 140) * (1 - Math.exp(-a / 25)) * (0.07 + 0.12 * h.impact) * s;
      if (h.target === 'body') { J.chest = add(J.chest, add(mul(f, 0.03 * kk / s), v(0, 0, -kk * 0.6))); J.head = add(J.head, v(0, 0, -kk * 0.6)); }
      else { const back = mul(f, -kk); J.head = add(J.head, add(back, mul(r, (h.punch.includes('hook') ? (h.side === 'left' ? 1 : -1) : 0) * kk * 0.8))); J.neck = add(J.neck, mul(back, 0.4)); }
    }
    if (stun) { const sw = 0.05 * s * Math.sin(2 * Math.PI * t / 760); for (const key of ['head', 'neck', 'chest']) J[key] = add(J[key], mul(r, sw)); J.hip = add(J.hip, v(0, 0, -0.04 * s)); }
    // clinch: arms over the opponent's shoulders
    const cl = clinches.find((c) => t >= c.t && t <= c.end);
    if (cl) {
      state = 'clinch';
      const w = window01(t, cl.t, cl.end, 300, 250);
      const ob = frame(o, t);
      const oc = add(ob.p, v(0, 0, 1.36 * scale[o]));
      J.leadGlove = lerp(J.leadGlove, add(oc, add(mul(ob.r, 0.22), mul(ob.f, -0.12))), w);
      J.rearGlove = lerp(J.rearGlove, add(oc, add(mul(ob.r, -0.22), mul(ob.f, -0.10))), w);
      J.head = add(J.head, mul(f, 0.10 * w * s)); J.neck = add(J.neck, mul(f, 0.08 * w * s)); J.chest = add(J.chest, mul(f, 0.05 * w * s));
    }
    // knockdown: fall, lie, rise, stand for the eight count
    const k0 = kd.find((x) => x.f === k && t >= x.t && t <= x.resume + 400);
    if (k0) {
      state = t < k0.up ? 'down' : t < k0.resume ? 'standing-count' : 'box';
      const lying = lyingPose(J, fr, s);
      let w;
      if (t < k0.up) w = smooth((t - k0.t) / 650);
      else w = 1 - smooth((t - k0.up) / 900);
      for (const key of Object.keys(J)) J[key] = lerp(J[key], lying[key], w);
      if (t >= k0.up && t < k0.resume) {
        J.leadGlove = lerp(J.leadGlove, add(J.chest, add(mul(f, 0.22 * s), v(0, 0, 0.05))), 0.6);
        J.rearGlove = lerp(J.rearGlove, add(J.chest, add(mul(f, 0.18 * s), v(0, 0, 0.08))), 0.6);
      }
    }
    const kOther = kd.find((x) => x.by === k && t >= x.t && t <= x.resume);
    if (kOther) state = 'neutral-corner';
    // arms from IK
    const leadArm = armChain(P, 'lead', s), rearArm = armChain(P, 'rear', s);
    J.leadElbow = leadArm.elbow; J.leadGlove = leadArm.hand;
    J.rearElbow = rearArm.elbow; J.rearGlove = rearArm.hand;
    return { key: k, J, s, lead, state, labels: label };
  }

  function lyingPose(J, fr, s) {
    const { p } = fr;
    // fall backwards unless that would put the head through the ropes; then fall to the side with room
    const inside = (dir) => { const hx = p.x + dir.x * 1.15 * s, hy = p.y + dir.y * 1.15 * s; return Math.max(Math.abs(hx), Math.abs(hy)) < 2.9; };
    const back = mul(fr.f, -1), left = mul(fr.r, -1), right = fr.r;
    const fallDir = [back, left, right, fr.f].find(inside) || back;
    const f = mul(fallDir, -1), r = v(f.y, -f.x, 0);
    const at = (df, dr, dz) => add(add(add(p, mul(f, df)), mul(r, dr)), v(0, 0, dz));
    return {
      leadFoot: at(0.45 * s, -0.18 * s, 0.05), rearFoot: at(0.40 * s, 0.20 * s, 0.05),
      leadKnee: at(0.15 * s, -0.16 * s, 0.22 * s), rearKnee: at(0.05 * s, 0.17 * s, 0.12),
      hip: at(-0.25 * s, 0, 0.14), leadHip: at(-0.25 * s, -0.1 * s, 0.14), rearHip: at(-0.25 * s, 0.1 * s, 0.14),
      chest: at(-0.70 * s, 0, 0.16), neck: at(-0.90 * s, 0, 0.17), head: at(-1.04 * s, 0.03, 0.13),
      leadShoulder: at(-0.82 * s, -0.17 * s, 0.17), rearShoulder: at(-0.82 * s, 0.17 * s, 0.17),
      leadGlove: at(-0.70 * s, -0.42 * s, 0.07), rearGlove: at(-0.95 * s, 0.38 * s, 0.07),
    };
  }

  function headOf(k, t) {
    const fr = frame(k, t);
    const P = standing(k, t, fr);
    let h = P.J.head;
    for (const d of activeDefends(k, t)) {
      const w = window01(t, d.t, d.t + d.dur);
      if (d.kind === 'slip') h = add(h, add(mul(fr.r, d.dir * 0.14 * w * P.s), v(0, 0, -0.06 * w * P.s)));
      else if (d.kind === 'roll') h = add(h, v(0, 0, -0.17 * w * P.s));
      else if (d.kind === 'pull') h = add(h, mul(fr.f, -0.15 * w * P.s));
    }
    return h;
  }

  function referee(t, A, Bf) {
    const pr = positionAt(idx, 'R', t), pb = positionAt(idx, 'B', t);
    const mid = v((pr.x + pb.x) / 2, (pr.y + pb.y) / 2, 0);
    let dx = pb.x - pr.x, dy = pb.y - pr.y; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
    let px = -dy, py = dx; if (py < 0) { px = -px; py = -py; } // the side away from the main camera
    let pos = add(mid, v(px * 1.35, py * 1.35, 0));
    const cl = clinches.find((c) => t >= c.t && t <= c.end);
    if (cl) { const w = window01(t, cl.t + 250, cl.end + 400, 500, 400); pos = lerp(pos, add(mid, v(px * 0.55, py * 0.55, 0)), w); }
    const k0 = kd.find((x) => t >= x.t && t <= x.resume + 600);
    let counting = false;
    if (k0) {
      const dp = positionAt(idx, k0.f, t);
      const tgt = v(dp.x + px * 0.8, dp.y + py * 0.8, 0);
      const w = window01(t, k0.t, k0.resume + 600, 700, 600);
      pos = lerp(pos, tgt, w); counting = t < k0.resume;
    }
    const lim = 2.7; pos = v(clamp(pos.x, -lim, lim), clamp(pos.y, -lim, lim), 0);
    let fx = mid.x - pos.x, fy = mid.y - pos.y; const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
    const f = v(fx, fy, 0), r = v(fy, -fx, 0);
    const at = (df, dr, dz) => add(add(add(pos, mul(f, df)), mul(r, dr)), v(0, 0, dz));
    const cnt = idx.counts.filter((c) => c.t <= t && k0 && c.t >= k0.t).length;
    const armUp = counting ? 0.25 + 0.2 * Math.max(0, Math.sin(Math.PI * ((t - (k0.t + 1000)) % 1000) / 1000)) : 0;
    const J = {
      leadFoot: at(0.08, -0.12, 0.02), rearFoot: at(-0.08, 0.13, 0.02), hip: at(0, 0, 0.92), leadHip: at(0, -0.1, 0.92), rearHip: at(0, 0.1, 0.92),
      leadKnee: at(0.03, -0.11, 0.48), rearKnee: at(-0.02, 0.12, 0.48), chest: at(0, 0, 1.32 - (counting ? 0.12 : 0)), neck: at(0.02, 0, 1.47 - (counting ? 0.12 : 0)), head: at(0.03, 0, 1.6 - (counting ? 0.14 : 0)),
      leadShoulder: at(0, -0.18, 1.42 - (counting ? 0.12 : 0)), rearShoulder: at(0, 0.18, 1.42 - (counting ? 0.12 : 0)),
      leadElbow: at(0.02, -0.24, 1.15), rearElbow: at(0.04, 0.24, 1.18 + armUp * 0.4),
      leadGlove: at(0.06, -0.22, 0.9), rearGlove: at(0.2, 0.24, 0.98 + armUp),
    };
    return { key: 'ref', J, s: 1, counting, count: cnt };
  }

  return function poseAt(t) {
    const R = poseFighter('R', t), B = poseFighter('B', t);
    return { t, R, B, ref: referee(t, R, B) };
  };
}
