// Fighter ratings: the CSV schema, a forgiving-but-strict importer, and normalisation.
// The importer never guesses silently: every repair it makes is reported as a warning,
// and anything it cannot repair safely is an error that stops the run.

export const RATING_KEYS = [
  'hand_speed', 'power', 'accuracy', 'defense', 'footwork', 'ring_iq', 'aggression',
  'work_rate', 'stamina', 'chin', 'counter', 'jab_share', 'body_share',
];

export const RATING_HELP = {
  hand_speed: 'How fast punches travel from launch to target.',
  power: 'Damage per clean punch.',
  accuracy: 'Share of punches that arrive on target when not defended.',
  defense: 'Reaction time and the chance a seen punch is blocked, slipped or rolled.',
  footwork: 'Top speed and acceleration; escaping the ropes; making punches fall short.',
  ring_iq: 'Decision rate, cutting off the ring, picking moments.',
  aggression: 'Preferred distance (inside vs outside) and pressure.',
  work_rate: 'How often the fighter chooses to throw.',
  stamina: 'How slowly hand speed, power and defense fade.',
  chin: 'How much damage it takes to be hurt or knocked down.',
  counter: 'Chance and quality of counters when the opponent throws.',
  jab_share: 'Tendency to lead with and throw the jab.',
  body_share: 'Tendency to target the body.',
};

export const COLUMNS = [
  'id', 'corner', 'name', 'nickname', 'stance', 'height_cm', 'reach_cm', 'weight_kg', ...RATING_KEYS,
];
const REQUIRED = ['id', 'corner', 'name', 'stance', 'height_cm', 'reach_cm', ...RATING_KEYS];
const OPTIONAL_SD = RATING_KEYS.map((k) => `${k}_sd`);

export function parseCsvText(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const ch of firstLine) { if (ch === '"') q = !q; else if (!q && ch in counts) counts[ch]++; }
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ',';
  const rows = [];
  let row = [], cell = '', inQ = false, line = 1, rowLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else { if (ch === '\n') line++; cell += ch; }
    } else if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push({ cells: row, line: rowLine }); row = []; cell = ''; line++; rowLine = line;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push({ cells: row, line: rowLine }); }
  return { delim, rows: rows.filter((r) => r.cells.some((c) => c.trim() !== '')) };
}

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

function normHeader(h) {
  return h.trim().toLowerCase().replace(/[%()]/g, '').replace(/[\s\-.]+/g, '_').replace(/_+$/, '');
}

function parseNumber(raw, delim) {
  let s = String(raw).trim();
  if (s === '') return { value: null };
  let note = null;
  if (s.endsWith('%')) { s = s.slice(0, -1).trim(); note = 'percent sign removed'; }
  if (/^-?\d+,\d+$/.test(s)) { s = s.replace(',', '.'); note = 'decimal comma read as a point'; }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return { error: `"${raw}" is not a number` };
  return { value: Number(s), note };
}

// Returns { fighters, errors[], warnings[] }. Each message: { line, column, message }.
export function importRatings(text) {
  const errors = [], warnings = [];
  const { delim, rows } = parseCsvText(text);
  if (!rows.length) return { fighters: [], errors: [{ line: 1, column: '', message: 'The file is empty.' }], warnings };
  const header = rows[0].cells.map(normHeader);
  const known = new Set([...COLUMNS, ...OPTIONAL_SD]);
  const colIndex = {};
  header.forEach((h, i) => {
    if (h === '') return;
    if (known.has(h)) {
      if (h in colIndex) errors.push({ line: rows[0].line, column: h, message: `Column "${h}" appears twice.` });
      colIndex[h] = i;
      return;
    }
    let best = null, bestD = 99;
    for (const k of known) { const dd = editDistance(h, k); if (dd < bestD) { bestD = dd; best = k; } }
    if (best && bestD <= 2 && !(best in colIndex) && !header.includes(best)) {
      warnings.push({ line: rows[0].line, column: h, message: `Unknown column "${h}" read as "${best}".` });
      colIndex[best] = i;
    } else warnings.push({ line: rows[0].line, column: h, message: `Unknown column "${h}" ignored.` });
  });
  for (const k of REQUIRED) if (!(k in colIndex)) errors.push({ line: rows[0].line, column: k, message: `Required column "${k}" is missing.` });
  if (errors.length) return { fighters: [], errors, warnings };

  const fighters = [];
  for (const r of rows.slice(1)) {
    const get = (k) => (k in colIndex ? (r.cells[colIndex[k]] ?? '') : '');
    const f = { line: r.line };
    for (const k of ['id', 'corner', 'name', 'nickname', 'stance']) {
      const raw = get(k);
      if (raw !== raw.trim()) warnings.push({ line: r.line, column: k, message: `Spaces around "${raw}" trimmed.` });
      f[k] = raw.trim();
    }
    if (!f.id) errors.push({ line: r.line, column: 'id', message: 'Fighter id is empty.' });
    if (!f.name) errors.push({ line: r.line, column: 'name', message: 'Fighter name is empty.' });
    const corner = f.corner.toLowerCase();
    if (!['red', 'blue'].includes(corner)) errors.push({ line: r.line, column: 'corner', message: `Corner "${f.corner}" must be red or blue.` });
    f.corner = corner;
    const stance = f.stance.toLowerCase();
    const st = stance.startsWith('orth') ? 'orthodox' : stance.startsWith('south') ? 'southpaw' : null;
    if (!st) errors.push({ line: r.line, column: 'stance', message: `Stance "${f.stance}" must be orthodox or southpaw.` });
    else if (st !== stance) warnings.push({ line: r.line, column: 'stance', message: `Stance "${f.stance}" read as ${st}.` });
    f.stance = st;
    for (const k of ['height_cm', 'reach_cm', 'weight_kg']) {
      const p = parseNumber(get(k), delim);
      if (p.error) { errors.push({ line: r.line, column: k, message: p.error }); continue; }
      if (p.value === null) { if (k !== 'weight_kg') errors.push({ line: r.line, column: k, message: `${k} is empty.` }); f[k] = null; continue; }
      let v = p.value;
      if ((k === 'height_cm' || k === 'reach_cm') && v >= 48 && v <= 90) {
        warnings.push({ line: r.line, column: k, message: `${k} ${v} looks like inches; converted to ${Math.round(v * 2.54)} cm.` });
        v = Math.round(v * 2.54);
      }
      if (k !== 'weight_kg' && (v < 140 || v > 230)) errors.push({ line: r.line, column: k, message: `${k} ${v} is outside 140-230 cm.` });
      f[k] = v;
    }
    f.ratings = {}; f.sd = {};
    for (const k of RATING_KEYS) {
      const p = parseNumber(get(k), delim);
      if (p.error) { errors.push({ line: r.line, column: k, message: p.error }); continue; }
      if (p.value === null) { errors.push({ line: r.line, column: k, message: `${k} is empty.` }); continue; }
      if (p.note) warnings.push({ line: r.line, column: k, message: `${k}: ${p.note}.` });
      let v = p.value;
      if (v > 0 && v <= 1 && !Number.isInteger(v)) {
        warnings.push({ line: r.line, column: k, message: `${k} ${v} looks like a 0-1 fraction; read as ${Math.round(v * 100)}.` });
        v = Math.round(v * 100);
      }
      if (v < 0 || v > 100) errors.push({ line: r.line, column: k, message: `${k} ${v} is outside 0-100.` });
      f.ratings[k] = v;
      const sd = parseNumber(get(`${k}_sd`), delim);
      if (sd.value !== null && sd.value !== undefined) {
        if (sd.value < 0 || sd.value > 40) errors.push({ line: r.line, column: `${k}_sd`, message: `${k}_sd ${sd.value} is outside 0-40.` });
        else f.sd[k] = sd.value;
      }
    }
    fighters.push(f);
  }
  const ids = new Map();
  for (const f of fighters) {
    if (ids.has(f.id)) errors.push({ line: f.line, column: 'id', message: `Fighter id "${f.id}" also used on line ${ids.get(f.id)}.` });
    else ids.set(f.id, f.line);
  }
  return { fighters, errors, warnings };
}

// Picks the two fighters for a bout: one red, one blue.
export function pickBout(fighters, redId, blueId) {
  const errors = [];
  const red = redId ? fighters.find((f) => f.id === redId) : fighters.find((f) => f.corner === 'red');
  const blue = blueId ? fighters.find((f) => f.id === blueId) : fighters.find((f) => f.corner === 'blue' && f !== red);
  if (!red) errors.push('No red-corner fighter found.');
  if (!blue) errors.push('No blue-corner fighter found.');
  if (red && blue && red === blue) errors.push('The same fighter cannot be in both corners.');
  return { red, blue, errors };
}

export function fightersToCsv(list) {
  const cols = COLUMNS;
  const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [cols.join(',')];
  for (const f of list) lines.push(cols.map((c) => esc(RATING_KEYS.includes(c) ? f.ratings[c] : f[c])).join(','));
  return lines.join('\n') + '\n';
}
