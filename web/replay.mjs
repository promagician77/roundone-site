// Broadcast-style replay on a 2D canvas. draw(t) is a pure function of the event record and t:
// the fighters, the clock, the punch stats, the scoring tracker, the caption and the sync strip
// all read the same record at the same t, so they cannot drift apart.

import { makePoser } from '../engine/pose.mjs';
import { statsAt, critAt, clockAt, positionAt } from '../engine/index.mjs';
import { surname, punchPhrase } from '../engine/commentary.mjs';
import { JUDGES } from '../engine/scoring.mjs';

export const W = 1280, H = 720;
export const PREROLL = 3000, POSTROLL = 9000;
const C = {
  night: '#0c1424', night2: '#1a2944', apron: '#14213a', canvas: '#d7dee6', canvasEdge: '#b9c4d0', seam: 'rgba(30,45,70,0.07)',
  rope: '#f1f3f6', ropeShade: '#9aa6b5', post: '#c9ced6', red: '#c3242f', blue: '#1d5fb8', white: '#f4f5f7',
  ink: '#0f1a2e', paper: '#f7f8fa', gold: '#e0b13a', dim: 'rgba(15,26,46,0.78)',
};
const KIT = {
  R: { skin: '#d6a07a', skinShade: '#b9845f', trunks: '#9e1b25', trim: '#e0b13a', glove: '#c3242f', gloveHi: '#e2525b', shoe: '#1f2330', hair: '#3a2a1e' },
  B: { skin: '#7b4a2f', skinShade: '#643a23', trunks: '#173f7a', trim: '#f4f5f7', glove: '#1d5fb8', gloveHi: '#4f86d6', shoe: '#f0f0f0', hair: '#141414' },
  ref: { skin: '#c99272', shirt: '#f4f5f7', pants: '#1b1f29', tie: '#1b1f29' },
};

// The camera follows the action like a hard camera on a broadcast: it aims at the fighters'
// midpoint averaged over the last 1.2 s, so it is still a pure function of t.
export function cameraTarget(idx, t) {
  let sx = 0, sy = 0, n = 0;
  for (let k = 0; k <= 12; k++) {
    const tt = Math.max(0, Math.min(idx.endT, t - k * 100));
    const a = positionAt(idx, 'R', tt), b = positionAt(idx, 'B', tt);
    sx += (a.x + b.x) / 2; sy += (a.y + b.y) / 2; n++;
  }
  const lim = 1.9;
  return { x: Math.max(-lim, Math.min(lim, (sx / n) * 0.95)), y: Math.max(-lim, Math.min(lim, (sy / n) * 0.8)) };
}

function camera(tg = { x: 0, y: 0 }) {
  const Cp = { x: tg.x * 0.85, y: tg.y - 8.9, z: 4.1 }, L = { x: tg.x, y: tg.y + 0.35, z: 0.82 };
  let fx = L.x - Cp.x, fy = L.y - Cp.y, fz = L.z - Cp.z; const fl = Math.hypot(fx, fy, fz); fx /= fl; fy /= fl; fz /= fl;
  // right = fwd x up(0,0,1)
  let rx = fy, ry = -fx, rz = 0; const rl = Math.hypot(rx, ry, rz); rx /= rl; ry /= rl;
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const fpx = (H / 2) / Math.tan((31 / 2) * Math.PI / 180);
  return {
    proj(p) {
      const dx = p.x - Cp.x, dy = p.y - Cp.y, dz = p.z - Cp.z;
      const x = dx * rx + dy * ry + dz * rz, y = dx * ux + dy * uy + dz * uz, z = dx * fx + dy * fy + dz * fz;
      return { x: W / 2 + fpx * x / z, y: H / 2 - fpx * y / z, d: z, k: fpx / z };
    },
  };
}

// 24-bit Gray-coded time code in 8 px cells, bottom right: lets a checker read the frame's own
// time back out of the encoded video.
export function drawSyncStrip(g, ms) {
  const v = Math.max(0, Math.round(ms)) & 0xffffff, gray = v ^ (v >>> 1);
  const cells = [1, 0];
  for (let b = 23; b >= 0; b--) cells.push((gray >>> b) & 1);
  cells.push(1);
  const x0 = W - 12 - cells.length * 8, y0 = H - 12;
  g.fillStyle = '#000'; g.fillRect(x0 - 4, y0 - 4, cells.length * 8 + 8, 16);
  cells.forEach((c, i) => { g.fillStyle = c ? '#fff' : '#000'; g.fillRect(x0 + i * 8, y0, 8, 8); });
}
export const SYNC_STRIP = { cells: 27, cell: 8, x0: W - 12 - 27 * 8, y0: H - 12 };

const lerpJ = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
function seeded(n) { let s = n >>> 0; return () => { s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return s / 4294967296; }; }

export function createReplay(canvas, idx, cues, opts = {}) {
  const g = canvas.getContext('2d');
  let cam = camera();
  const poseAt = makePoser(idx);
  const F = idx.fighters;
  const nm = { R: surname(F.R).toUpperCase(), B: surname(F.B).toUpperCase() };
  const fontD = opts.fontDisplay || '"League Gothic", "Arial Narrow", sans-serif';
  const fontB = opts.fontBody || 'Asap, Arial, sans-serif';
  const crowd = (() => { const r = seeded(7); const pts = []; for (let i = 0; i < 520; i++) pts.push({ x: r() * W, y: 70 + r() * 150 + (r() < 0.3 ? r() * 40 : 0), s: 1.5 + r() * 2.6, a: 0.15 + r() * 0.35, ph: r() * 6.28 }); return pts; })();
  const cueAt = (t) => { for (const c of cues) if (t >= c.start && t < c.end) return c; return null; };
  const jw = { clean: 0, aggr: 0, gen: 0, def: 0 };
  for (const j of JUDGES) for (const k of Object.keys(jw)) jw[k] += j.w[k] / JUDGES.length;

  function line3(a, b, width, color, cap = 'round') {
    const p = cam.proj(a), q = cam.proj(b);
    g.strokeStyle = color; g.lineWidth = width * (p.k + q.k) / 2; g.lineCap = cap;
    g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
  }
  function poly3(pts, fill, stroke, lw = 1) {
    g.beginPath(); pts.forEach((p, i) => { const q = cam.proj(p); if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y); }); g.closePath();
    if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
  }
  function ball(p, r, color, hi) {
    const q = cam.proj(p); const rr = r * q.k;
    g.fillStyle = color; g.beginPath(); g.arc(q.x, q.y, rr, 0, Math.PI * 2); g.fill();
    if (hi) { g.fillStyle = hi; g.beginPath(); g.arc(q.x - rr * 0.3, q.y - rr * 0.35, rr * 0.42, 0, Math.PI * 2); g.fill(); }
  }

  function drawArena(t) {
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, C.night); sky.addColorStop(0.55, C.night2); sky.addColorStop(1, '#0a111d');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    for (const c of crowd) { g.fillStyle = `rgba(205,215,232,${c.a * (0.8 + 0.2 * Math.sin(c.ph + t / 900))})`; g.beginPath(); g.arc(c.x, c.y, c.s, 0, Math.PI * 2); g.fill(); }
    const glow = g.createRadialGradient(W / 2, 330, 40, W / 2, 330, 620);
    glow.addColorStop(0, 'rgba(255,248,230,0.16)'); glow.addColorStop(1, 'rgba(255,248,230,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
  }

  function drawRing() {
    const h = 3.05, a = 3.55, drop = -1.1;
    // apron skirt and canvas
    poly3([{ x: -a, y: -a, z: 0 }, { x: a, y: -a, z: 0 }, { x: a, y: -a, z: drop }, { x: -a, y: -a, z: drop }], C.apron);
    poly3([{ x: -a, y: -a, z: 0 }, { x: -a, y: a, z: 0 }, { x: -a, y: a, z: drop }, { x: -a, y: -a, z: drop }], '#101b30');
    poly3([{ x: a, y: -a, z: 0 }, { x: a, y: a, z: 0 }, { x: a, y: a, z: drop }, { x: a, y: -a, z: drop }], '#101b30');
    poly3([{ x: -a, y: -a, z: 0 }, { x: a, y: -a, z: 0 }, { x: a, y: a, z: 0 }, { x: -a, y: a, z: 0 }], C.canvasEdge);
    poly3([{ x: -h, y: -h, z: 0 }, { x: h, y: -h, z: 0 }, { x: h, y: h, z: 0 }, { x: -h, y: h, z: 0 }], C.canvas);
    for (let i = -2; i <= 2; i++) { const x = i * 1.22; line3({ x, y: -h, z: 0.001 }, { x, y: h, z: 0.001 }, 0.012, C.seam, 'butt'); line3({ x: -h, y: x, z: 0.001 }, { x: h, y: x, z: 0.001 }, 0.012, C.seam, 'butt'); }
    // centre mark: a plain circle, no branding
    const ring = []; for (let i = 0; i <= 48; i++) { const an = i / 48 * Math.PI * 2; ring.push({ x: Math.cos(an) * 0.9, y: Math.sin(an) * 0.9, z: 0.002 }); }
    poly3(ring, null, 'rgba(20,33,58,0.16)', 3);
  }

  const POSTS = [
    { x: -3.05, y: -3.05, pad: C.red }, { x: 3.05, y: 3.05, pad: C.blue }, { x: -3.05, y: 3.05, pad: C.white }, { x: 3.05, y: -3.05, pad: C.white },
  ];
  const ROPE_Z = [0.46, 0.76, 1.07, 1.37];
  function drawRopes(front) {
    const h = 3.05;
    const sides = [
      [{ x: -h, y: h }, { x: h, y: h }, false], [{ x: -h, y: -h }, { x: -h, y: h }, false], [{ x: h, y: -h }, { x: h, y: h }, false],
      [{ x: -h, y: -h }, { x: h, y: -h }, true],
    ];
    if (!front) for (const p of POSTS) if (p.y > 0 || Math.abs(p.x) > 0) {
      if (p.y < 0) continue;
      line3({ x: p.x, y: p.y, z: 0 }, { x: p.x, y: p.y, z: 1.48 }, 0.09, C.post);
      line3({ x: p.x, y: p.y, z: 0.4 }, { x: p.x, y: p.y, z: 1.44 }, 0.17, p.pad, 'butt');
    }
    for (const [a, b, isFront] of sides) {
      if (isFront !== front) continue;
      for (const z of ROPE_Z) { line3({ ...a, z }, { ...b, z }, 0.045, C.ropeShade); line3({ ...a, z: z + 0.008 }, { ...b, z: z + 0.008 }, 0.03, C.rope); }
    }
    if (front) for (const p of POSTS) if (p.y < 0) {
      line3({ x: p.x, y: p.y, z: 0 }, { x: p.x, y: p.y, z: 1.48 }, 0.09, C.post);
      line3({ x: p.x, y: p.y, z: 0.4 }, { x: p.x, y: p.y, z: 1.44 }, 0.17, p.pad, 'butt');
    }
  }

  function figureParts(P, kit, isRef) {
    const J = P.J, s = P.s || 1, parts = [];
    const cap = (a, b, r, color) => parts.push({ d: (cam.proj(a).d + cam.proj(b).d) / 2, draw: () => line3(a, b, r * 2, color) });
    const far = (j) => cam.proj(j).d;
    const shade = (a, b, c1, c2) => (far(a) > far(b) ? c2 : c1);
    if (isRef) {
      cap(J.leadFoot, J.leadKnee, 0.07, kit.pants); cap(J.leadKnee, J.leadHip, 0.08, kit.pants);
      cap(J.rearFoot, J.rearKnee, 0.07, kit.pants); cap(J.rearKnee, J.rearHip, 0.08, kit.pants);
      parts.push({ d: far(J.chest), draw: () => { poly3([J.leadShoulder, J.rearShoulder, J.rearHip, J.leadHip], kit.shirt, kit.shirt, 10 * cam.proj(J.chest).k * 0.02); } });
      cap(J.leadShoulder, J.leadElbow, 0.055, kit.shirt); cap(J.leadElbow, J.leadGlove, 0.045, kit.skin);
      cap(J.rearShoulder, J.rearElbow, 0.055, kit.shirt); cap(J.rearElbow, J.rearGlove, 0.045, kit.skin);
      parts.push({ d: far(J.head) - 0.01, draw: () => { ball(J.head, 0.11, kit.skin); line3({ ...J.neck, z: J.neck.z - 0.02 }, { ...J.neck, z: J.neck.z - 0.06 }, 0.05, kit.tie); } });
      return parts;
    }
    cap(J.leadFoot, J.leadKnee, 0.068 * s, shade(J.leadFoot, J.rearFoot, kit.skin, kit.skinShade));
    cap(J.rearFoot, J.rearKnee, 0.068 * s, shade(J.rearFoot, J.leadFoot, kit.skin, kit.skinShade));
    cap(J.leadKnee, J.leadHip, 0.075 * s, kit.skin); cap(J.rearKnee, J.rearHip, 0.075 * s, kit.skinShade);
    cap(lerpJ(J.leadHip, J.leadKnee, 0.05), lerpJ(J.leadHip, J.leadKnee, 0.42), 0.092 * s, kit.trunks); cap(lerpJ(J.rearHip, J.rearKnee, 0.05), lerpJ(J.rearHip, J.rearKnee, 0.42), 0.092 * s, kit.trunks);
    parts.push({ d: far(J.leadFoot) + 0.02, draw: () => ball({ ...J.leadFoot, z: 0.05 }, 0.075 * s, kit.shoe) });
    parts.push({ d: far(J.rearFoot) + 0.02, draw: () => ball({ ...J.rearFoot, z: 0.05 }, 0.075 * s, kit.shoe) });
    parts.push({ d: far(J.chest) + 0.02, draw: () => {
      const mid = { x: (J.chest.x + J.hip.x) / 2, y: (J.chest.y + J.hip.y) / 2, z: (J.chest.z + J.hip.z) / 2 };
      line3(J.chest, mid, 0.33 * s, kit.skin);
      line3(J.leadShoulder, J.rearShoulder, 0.17 * s, kit.skin);
      line3(mid, { ...J.hip, z: J.hip.z + 0.04 * s }, 0.27 * s, kit.skinShade);
      line3({ ...J.hip, z: J.hip.z + 0.03 * s }, { ...J.hip, z: J.hip.z - 0.12 * s }, 0.33 * s, kit.trunks, 'butt');
      line3({ ...J.hip, z: J.hip.z + 0.045 * s }, { ...J.hip, z: J.hip.z + 0.015 * s }, 0.34 * s, kit.trim, 'butt');
    } });
    const arm = (sh, el, gl) => {
      cap(sh, el, 0.055 * s, shade(sh, gl, kit.skin, kit.skinShade)); cap(el, gl, 0.05 * s, shade(el, gl, kit.skin, kit.skinShade));
      parts.push({ d: far(gl) - 0.02, draw: () => ball(gl, 0.094 * s, kit.glove, kit.gloveHi) });
    };
    arm(J.leadShoulder, J.leadElbow, J.leadGlove); arm(J.rearShoulder, J.rearElbow, J.rearGlove);
    parts.push({ d: far(J.head), draw: () => { line3(J.neck, J.head, 0.11 * s, kit.skin); ball(J.head, 0.115 * s, kit.skin); ball({ ...J.head, z: J.head.z + 0.05 * s }, 0.1 * s, kit.hair); ball({ x: J.head.x, y: J.head.y, z: J.head.z - 0.01 }, 0.105 * s, kit.skin); } });
    return parts;
  }

  function shadow(p, r) {
    const q = cam.proj({ x: p.x, y: p.y, z: 0.001 });
    g.fillStyle = 'rgba(12,20,36,0.22)'; g.beginPath(); g.ellipse(q.x, q.y, r * q.k, r * q.k * 0.33, 0, 0, Math.PI * 2); g.fill();
  }

  function scoreBug(t, s) {
    const x = 26, y = 22, w = 330;
    g.fillStyle = C.dim; roundRect(x, y, w + 108, 98, 6); g.fill();
    const row = (k, yy, col) => {
      g.fillStyle = col; g.fillRect(x + 10, yy, 7, 34);
      g.fillStyle = C.paper; g.font = `32px ${fontD}`; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText(nm[k], x + 28, yy + 18);
      g.font = `600 19px ${fontB}`; g.textAlign = 'right';
      g.fillText(`${s[k].landed}/${s[k].thrown}`, x + w - 8, yy + 18);
      g.font = `12px ${fontB}`; g.fillStyle = 'rgba(247,248,250,0.7)';
      g.fillText('landed/thrown', x + w - 8, yy + 34);
    };
    row('R', y + 10, C.red); row('B', y + 54, C.blue);
    const ck = clockAt(idx, t);
    g.fillStyle = '#0b1220'; g.fillRect(x + w + 4, y + 8, 96, 82);
    g.fillStyle = C.gold; g.font = `18px ${fontD}`; g.textAlign = 'center'; g.fillText('ROUND 1', x + w + 52, y + 24);
    g.fillStyle = C.paper; g.font = `46px ${fontD}`; g.fillText(t < 0 ? '3:00' : ck.text, x + w + 52, y + 62);
    // scoring tracker: the judges' average weights applied to the criteria so far
    const c = critAt(idx, Math.max(0, t));
    const pr = jw.clean * c.R.clean + jw.aggr * c.R.aggr + jw.gen * c.R.gen + jw.def * c.R.def;
    const pb = jw.clean * c.B.clean + jw.aggr * c.B.aggr + jw.gen * c.B.gen + jw.def * c.B.def;
    const share = pr + pb > 0 ? pr / (pr + pb) : 0.5;
    const bx = x, by = y + 104, bw = w + 108;
    g.fillStyle = C.dim; roundRect(bx, by, bw, 26, 5); g.fill();
    g.fillStyle = C.red; g.fillRect(bx + 120, by + 9, (bw - 130) * share, 8);
    g.fillStyle = C.blue; g.fillRect(bx + 120 + (bw - 130) * share, by + 9, (bw - 130) * (1 - share), 8);
    g.fillStyle = C.paper; g.font = `12px ${fontB}`; g.textAlign = 'left'; g.fillText('Scoring tracker', bx + 10, by + 13);
  }

  function roundRect(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

  function caption(t) {
    const c = cueAt(t);
    const y = H - 92;
    if (!c) return null;
    g.fillStyle = 'rgba(247,248,250,0.94)'; roundRect(150, y, W - 300, 58, 6); g.fill();
    g.fillStyle = c.prio >= 5 ? C.red : C.ink; g.fillRect(150, y, 8, 58);
    g.fillStyle = '#4a5568'; g.font = `600 12px ${fontB}`; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText(`ANNOUNCER CUE ${c.id}  ·  ${c.slotSec.toFixed(1)} s slot`, 174, y + 15);
    g.fillStyle = C.ink; g.font = `500 22px ${fontB}`;
    g.fillText(c.text, 174, y + 38, W - 340);
    return c;
  }

  function flashes(t, pose) {
    for (const k of ['R', 'B']) {
      const imp = idx.impacts[k];
      for (let i = imp.length - 1; i >= 0; i--) {
        const e = imp[i]; if (e.t > t) continue; if (t - e.t > 1100) break;
        if (!(e.outcome === 'landed' || e.outcome === 'glancing') || !e.power) continue;
        const a = 1 - (t - e.t) / 1100;
        const head = pose[k].J.head; const q = cam.proj({ ...head, z: head.z + 0.45 });
        const txt = punchPhrase(F[k], e).toUpperCase();
        g.font = `26px ${fontD}`; const tw = g.measureText(txt).width;
        g.globalAlpha = Math.min(1, a * 1.6);
        g.fillStyle = k === 'R' ? C.red : C.blue; roundRect(q.x - tw / 2 - 10, q.y - 34, tw + 20, 30, 4); g.fill();
        g.fillStyle = C.paper; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, q.x, q.y - 19);
        g.globalAlpha = 1;
        break;
      }
    }
  }

  function banners(t) {
    const kd = idx.kds.find((e) => t >= e.t && t < (idx.resumes.find((r) => r.t > e.t)?.t ?? Infinity));
    if (kd) {
      const cnt = idx.counts.filter((c) => c.t <= t && c.t >= kd.t);
      const bx = W - 300;
      g.fillStyle = 'rgba(195,36,47,0.95)'; roundRect(bx, 64, 274, 62, 6); g.fill();
      g.fillStyle = C.paper; g.font = `46px ${fontD}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('KNOCKDOWN', bx + 137, 96);
      if (cnt.length) { g.fillStyle = C.dim; roundRect(bx + 87, 132, 100, 86, 6); g.fill(); g.fillStyle = C.paper; g.font = `76px ${fontD}`; g.fillText(String(cnt[cnt.length - 1].n), bx + 137, 177); }
    }
    const clap = idx.record.events.find((e) => e.type === 'clapper');
    if (clap && t >= clap.t && t < clap.t + 1600) { g.fillStyle = C.gold; roundRect(W - 220, 62, 190, 44, 5); g.fill(); g.fillStyle = C.ink; g.font = `30px ${fontD}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('10 SECONDS', W - 125, 85); }
  }

  function intro(t) {
    const a = t < -600 ? 1 : Math.max(0, (-t) / 600);
    g.globalAlpha = a;
    g.fillStyle = 'rgba(12,20,36,0.86)'; g.fillRect(0, 0, W, H);
    g.fillStyle = C.gold; g.font = `30px ${fontD}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('ROUND 1', W / 2, 240);
    g.fillStyle = C.paper; g.font = `84px ${fontD}`;
    g.fillText(`${F.R.name.toUpperCase()}`, W / 2, 318); g.font = `34px ${fontD}`; g.fillStyle = 'rgba(247,248,250,0.7)'; g.fillText('VS', W / 2, 372);
    g.fillStyle = C.paper; g.font = `84px ${fontD}`; g.fillText(`${F.B.name.toUpperCase()}`, W / 2, 430);
    g.fillStyle = C.red; g.fillRect(W / 2 - 300, 296, 10, 46); g.fillStyle = C.blue; g.fillRect(W / 2 - 300, 408, 10, 46);
    g.font = `16px ${fontB}`; g.fillStyle = 'rgba(247,248,250,0.75)'; g.fillText(`Fictional fighters · simulated from ratings · seed ${idx.record.seed}`, W / 2, 500);
    g.globalAlpha = 1;
  }

  function outro(t, score) {
    const since = t - idx.endT - 4200;
    if (since < 0 || !score) return;
    const a = Math.min(1, since / 500);
    g.globalAlpha = a;
    g.fillStyle = 'rgba(12,20,36,0.88)'; roundRect(W / 2 - 330, 150, 660, 330, 8); g.fill();
    g.fillStyle = C.gold; g.font = `30px ${fontD}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('JUDGES’ CARDS · ROUND 1', W / 2, 190);
    g.font = `26px ${fontD}`; g.fillStyle = C.paper;
    g.textAlign = 'left'; g.fillText(nm.R, W / 2 - 40, 240); g.textAlign = 'right'; g.fillText(nm.B, W / 2 + 290, 240);
    score.cards.forEach((c, i) => {
      const y = 290 + i * 54;
      g.textAlign = 'left'; g.font = `500 18px ${fontB}`; g.fillStyle = 'rgba(247,248,250,0.8)'; g.fillText(`${c.label} · ${c.style}`, W / 2 - 300, y);
      g.font = `44px ${fontD}`; g.fillStyle = c.score.R > c.score.B ? C.paper : 'rgba(247,248,250,0.55)'; g.textAlign = 'center'; g.fillText(String(c.score.R), W / 2 + 10, y);
      g.fillStyle = c.score.B > c.score.R ? C.paper : 'rgba(247,248,250,0.55)'; g.fillText(String(c.score.B), W / 2 + 230, y);
    });
    g.globalAlpha = 1;
  }

  function timeline(t) {
    const x = 26, y = H - 18, w = W - 52 - (opts.sync ? 240 : 0);
    g.fillStyle = 'rgba(247,248,250,0.18)'; g.fillRect(x, y, w, 4);
    g.fillStyle = C.gold; g.fillRect(x, y, w * Math.min(1, Math.max(0, t) / idx.roundMs), 4);
    for (const e of idx.marks) if (e.type === 'knockdown' || e.type === 'hurt') { g.fillStyle = e.type === 'knockdown' ? C.red : C.paper; g.fillRect(x + w * e.t / idx.roundMs - 1, y - 4, 3, 12); }
  }

  function draw(t, extra = {}) {
    const tt = Math.min(Math.max(t, 0), idx.endT);
    cam = camera(cameraTarget(idx, tt));
    const pose = poseAt(tt);
    drawArena(t);
    drawRing();
    drawRopes(false);
    shadow(pose.R.J.hip, 0.42); shadow(pose.B.J.hip, 0.42); shadow(pose.ref.J.hip, 0.36);
    const parts = [...figureParts(pose.R, KIT.R), ...figureParts(pose.B, KIT.B), ...figureParts(pose.ref, KIT.ref, true)];
    parts.sort((a, b) => b.d - a.d);
    for (const p of parts) p.draw();
    drawRopes(true);
    const s = statsAt(idx, tt);
    flashes(tt, pose);
    banners(tt);
    scoreBug(t, s);
    g.fillStyle = C.dim; roundRect(W - 248, 24, 222, 30, 5); g.fill();
    g.fillStyle = 'rgba(247,248,250,0.85)'; g.font = `12px ${fontB}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(`Simulation · seed ${idx.record.seed} · record ${idx.record.recordHash.slice(0, 8)}`, W - 137, 39);
    const cue = t <= idx.endT + POSTROLL ? caption(t) : null;
    timeline(t);
    if (t < 0) intro(t);
    outro(t, extra.score);
    if (opts.sync) drawSyncStrip(g, t + PREROLL);
    return { t, pose, stats: s, cue };
  }

  return { draw, poseAt, cueAt, camera: cam };
}
