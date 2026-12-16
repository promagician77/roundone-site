// Counter-based random numbers. Every draw is a pure function of (seed, stream label, a, b),
// so a draw never depends on how many other draws happened before it. That is what lets two
// runs with one rating changed share the same luck everywhere the change has no effect
// (common random numbers), and what makes a replay of the same inputs byte-identical.

function mix32(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

const labelCache = new Map();
function hashLabel(s) {
  let h = labelCache.get(s);
  if (h !== undefined) return h;
  h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h = mix32(h >>> 0);
  labelCache.set(s, h);
  return h;
}

export function makeRng(seed) {
  const s = mix32((seed >>> 0) ^ 0x9e3779b9);
  // uniform in [0, 1)
  const u = (label, a = 0, b = 0) => {
    let h = mix32(s ^ hashLabel(label));
    h = mix32(h ^ Math.imul((a | 0) + 1, 0x85ebca6b));
    h = mix32(h ^ Math.imul((b | 0) + 1, 0xc2b2ae35));
    return h / 4294967296;
  };
  // standard normal (Box-Muller on two independent counters)
  const n = (label, a = 0, b = 0) => {
    const u1 = Math.max(u(label, a, b * 2 + 7), 1e-12);
    const u2 = u(label, a, b * 2 + 8);
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const pick = (label, a, b, weights) => {
    let total = 0;
    for (const w of weights) total += Math.max(0, w);
    let x = u(label, a, b) * total;
    for (let i = 0; i < weights.length; i++) { x -= Math.max(0, weights[i]); if (x < 0) return i; }
    return weights.length - 1;
  };
  return { u, n, pick };
}

// Small deterministic string hash used for input and record fingerprints in both Node and the
// browser (FNV-1a 64 emulated with two 32-bit lanes, hex). Not cryptographic; it labels runs.
export function fingerprint(str) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) ^ (h2 >>> 13);
  }
  return (mix32(h1 >>> 0).toString(16).padStart(8, '0') + mix32((h2 ^ h1) >>> 0).toString(16).padStart(8, '0'));
}
