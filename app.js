import { runBout, compareRuns, applyOverrides } from './engine/run.mjs';
import { importRatings, pickBout, RATING_KEYS, RATING_HELP } from './engine/ratings.mjs';
import { statsAt, fmtElapsed, fmtClock } from './engine/index.mjs';
import { surname } from './engine/commentary.mjs';
import { simulateRound } from './engine/sim.mjs';
import { buildIndex } from './engine/index.mjs';
import { scoreRound } from './engine/scoring.mjs';
import { createReplay, PREROLL, POSTROLL } from './web/replay.mjs';

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  return n;
};
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const wrap = (table, label) => el('div', { class: 'tablewrap', tabindex: '0', role: 'region', 'aria-label': label }, table);
const into = (t) => `${Math.floor(Math.max(0, t) / 60000)}:${String(Math.floor((Math.max(0, t) % 60000) / 1000)).padStart(2, '0')}`;

// ---------- data ----------
const [csvText, showcase, site, shippedRecord] = await Promise.all([
  fetch('data/fighters.csv').then((r) => r.text()),
  fetch('data/showcase.json').then((r) => r.json()),
  fetch('data/site.json').then((r) => r.json()),
  fetch('files/record.json').then((r) => r.json()),
]);
const sampleImport = importRatings(csvText);
const sampleBout = pickBout(sampleImport.fighters);
let working = applyOverrides(sampleBout, {});
let seed = showcase.seed;
let run = runBout(working, { seed });
let base = run;
const parity = run.record.recordHash === shippedRecord.recordHash;

// ---------- tabs ----------
const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(id, focus = false) {
  for (const t of tabs) {
    const on = t.getAttribute('aria-controls') === id;
    t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    if (on && focus) t.focus();
  }
  if (location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  if (id !== 'replay') pause();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t.getAttribute('aria-controls')));
  t.addEventListener('keydown', (e) => {
    const k = e.key; let j = null;
    if (k === 'ArrowRight') j = (i + 1) % tabs.length; else if (k === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length; else if (k === 'Home') j = 0; else if (k === 'End') j = tabs.length - 1;
    if (j !== null) { e.preventDefault(); selectTab(tabs[j].getAttribute('aria-controls'), true); }
  });
});
const initial = location.hash.slice(1);
if (tabs.some((t) => t.getAttribute('aria-controls') === initial)) selectTab(initial);

// ---------- replay player: one clock ----------
await Promise.all([document.fonts.load('32px "League Gothic"'), document.fonts.load('500 20px Asap'), document.fonts.load('600 20px Asap')]);
const canvas = $('#stage');
let replay = createReplay(canvas, run.idx, run.cues);
const player = { t: -PREROLL, playing: false, speed: 1, anchorT: 0, anchorPerf: 0, anchorCtx: 0, ctx: null, buffer: null, src: null, lastCue: null };
const endT = () => run.idx.endT + POSTROLL;
const seek = $('#seek');

function clockNow() {
  if (!player.playing) return player.t;
  if (player.src) return player.anchorT + (player.ctx.currentTime - player.anchorCtx) * 1000;
  return player.anchorT + (performance.now() - player.anchorPerf) * player.speed;
}
function frame() {
  const t = clockNow();
  if (t >= endT()) { player.t = endT(); pause(); }
  else player.t = t;
  const info = replay.draw(player.t, { score: run.score });
  seek.value = String(Math.round(player.t));
  status(player.t, info.cue);
  if (player.playing) requestAnimationFrame(frame);
}
function status(t, cue) {
  const s = statsAt(run.idx, Math.max(0, Math.min(t, run.idx.endT)));
  const F = run.idx.fighters;
  $('#now-time').textContent = t < 0 ? 'Before the opening bell' : t > run.idx.endT ? 'After the final bell' : `${into(t)} into the round, ${fmtClock(t, run.idx.roundMs)} on the clock`;
  $('#now-stats').textContent = `${surname(F.R)} has landed ${s.R.landed} of ${s.R.thrown}; ${surname(F.B)} ${s.B.landed} of ${s.B.thrown}.`;
  $('#now-cue').textContent = cue ? `Cue ${cue.id}: ${cue.text}` : '';
  if (cue && cue !== player.lastCue && $('#announce').checked && player.playing) $('#live').textContent = cue.text;
  player.lastCue = cue;
}
async function ensureAudio() {
  if (player.buffer || !$('#sound').checked) return;
  player.ctx = player.ctx || new AudioContext();
  const data = await fetch('media/replay-audio.m4a').then((r) => r.arrayBuffer());
  player.buffer = await player.ctx.decodeAudioData(data);
}
async function play() {
  if (player.t >= endT() - 50) player.t = -PREROLL;
  const sampleAudio = run === base && run.record.recordHash === shippedRecord.recordHash;
  if ($('#sound').checked && sampleAudio && player.speed === 1) {
    try { await ensureAudio(); } catch { $('#sound').checked = false; }
  }
  player.playing = true;
  player.anchorT = player.t;
  if ($('#sound').checked && player.buffer && sampleAudio && player.speed === 1) {
    if (player.ctx.state === 'suspended') await player.ctx.resume();
    player.src = player.ctx.createBufferSource(); player.src.buffer = player.buffer; player.src.connect(player.ctx.destination);
    const offset = Math.max(0, (player.t + PREROLL) / 1000);
    player.anchorCtx = player.ctx.currentTime + 0.05; player.src.start(player.anchorCtx, offset);
  } else { player.src = null; player.anchorPerf = performance.now(); }
  $('#play').textContent = 'Pause';
  requestAnimationFrame(frame);
}
function pause() {
  if (!player.playing) return;
  player.t = clockNow(); player.playing = false;
  if (player.src) { try { player.src.stop(); } catch { /* already stopped */ } player.src = null; }
  $('#play').textContent = 'Play';
  replay.draw(player.t, { score: run.score });
}
function seekTo(t) {
  const was = player.playing; if (was) pause();
  player.t = Math.max(-PREROLL, Math.min(endT(), t));
  const info = replay.draw(player.t, { score: run.score }); seek.value = String(Math.round(player.t)); status(player.t, info.cue);
  if (was) play();
}
$('#play').addEventListener('click', () => (player.playing ? pause() : play()));
seek.addEventListener('input', () => seekTo(Number(seek.value)));
$('#speed').addEventListener('change', () => { const was = player.playing; if (was) pause(); player.speed = Number($('#speed').value); if (was) play(); });
$('#sound').addEventListener('change', () => { const was = player.playing; if (was) { pause(); play(); } });
function momentTimes() {
  const ts = [0, ...run.recap.moments.map((m) => m.t)];
  const clap = run.record.events.find((e) => e.type === 'clapper'); if (clap) ts.push(clap.t);
  ts.push(run.idx.endT);
  return [...new Set(ts)].sort((a, b) => a - b);
}
$('#prev').addEventListener('click', () => { const ts = momentTimes().filter((x) => x < player.t - 1500); seekTo(ts.length ? ts[ts.length - 1] - 1500 : -PREROLL); });
$('#next').addEventListener('click', () => { const ts = momentTimes().filter((x) => x > player.t + 1600); if (ts.length) seekTo(ts[0] - 1500); });
document.addEventListener('keydown', (e) => {
  if ($('#replay').hidden || e.target.closest('input, select, textarea, [role=tab]') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); player.playing ? pause() : play(); }
  else if (e.key === 'ArrowLeft' && !e.target.closest('button')) { e.preventDefault(); $('#prev').click(); }
  else if (e.key === 'ArrowRight' && !e.target.closest('button')) { e.preventDefault(); $('#next').click(); }
  else if (e.key === 'j' || e.key === 'J') seekTo(player.t - 5000);
  else if (e.key === 'l' || e.key === 'L') seekTo(player.t + 5000);
});

// ---------- render every view from the current run ----------
function renderAll() {
  replay = createReplay(canvas, run.idx, run.cues);
  seek.max = String(endT());
  const F = run.idx.fighters;
  $('#rh-R').textContent = F.R.name; $('#rh-B').textContent = F.B.name;
  const list = $('#moments'); list.replaceChildren();
  const items = [{ t: 0, text: 'Opening bell.' }, ...run.recap.moments];
  for (const m of items) list.append(el('li', {}, el('button', { onclick: () => { selectTab('replay'); seekTo(m.t - 1500); } }, el('span', { class: 't', text: into(m.t) }), el('span', { text: m.text }))));
  renderRecap(); renderEvents(); renderCues();
  seekTo(Math.min(player.t, endT()));
}

function renderRecap() {
  const r = run.recap, F = run.idx.fighters;
  const body = $('#recap-body'); body.replaceChildren();
  body.append(el('h1', { text: r.headline }), el('p', { class: 'byline', text: `${F.R.name} (red) against ${F.B.name} (blue), round one. Simulated from the ratings with seed ${run.record.seed}.` }));
  for (const p of r.paragraphs) body.append(el('p', { text: p }));
  const t = el('table', {}, el('caption', { text: 'Judges’ cards, 10-point must' }), el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Judge' }), el('th', { scope: 'col', text: 'Leaning' }), el('th', { scope: 'col', class: 'num', text: surname(F.R) }), el('th', { scope: 'col', class: 'num', text: surname(F.B) }))),
    el('tbody', {}, r.cards.map((c) => el('tr', {}, el('td', { text: c.label }), el('td', { text: c.style }), el('td', { class: 'num', text: String(c.score.R) }), el('td', { class: 'num', text: String(c.score.B) })))));
  body.append(el('h2', { text: 'Cards' }), wrap(t, 'Cards'));
  $('#summary').textContent = run.summary;
}

const TYPES = ['throw', 'impact', 'defend', 'hurt', 'knockdown', 'count', 'getup', 'resume', 'clinch', 'break', 'clapper', 'bell', 'end'];
TYPES.forEach((t) => $('#f-type').append(el('option', { value: t, text: t })));
let eventLimit = 250;
function detail(e) {
  const F = run.idx.fighters;
  switch (e.type) {
    case 'throw': return `${e.side} ${e.punch.replace('_', ' ')} to the ${e.target}${e.counter ? ', counter' : ''}; lands at ${fmtElapsed(e.tImpact)} (punch ${e.id}, combination ${e.combo}.${e.idx + 1})`;
    case 'impact': return `${e.punch.replace('_', ' ')} ${e.outcome}${e.impact ? `, impact ${e.impact.toFixed(2)}` : ''}${e.counter ? ', counter' : ''} (punch ${e.id}, distance ${e.dist.toFixed(2)} m)`;
    case 'defend': return `${e.kind} against punch ${e.vs}, ${e.dur} ms`;
    case 'hurt': return `hurt by punch ${e.punch} from ${surname(F[e.by])}, stunned until ${fmtElapsed(e.until)}`;
    case 'knockdown': return `knocked down by ${surname(F[e.by])}`;
    case 'count': return `referee's count: ${e.n}`;
    case 'getup': return `up at ${e.count}`;
    case 'move': return `footwork keyframe x ${e.x.toFixed(3)} m, y ${e.y.toFixed(3)} m`;
    case 'clinch': return `clinch started by ${surname(F[e.by])}`;
    case 'bell': return `${e.what} bell`;
    case 'end': return `round over (${e.reason})`;
    default: return e.type;
  }
}
function renderEvents() {
  const type = $('#f-type').value, f = $('#f-fighter').value, moves = $('#f-moves').checked;
  const rows = run.record.events.filter((e) => (moves || e.type !== 'move') && (!type || e.type === type) && (!f || e.f === f || (e.type === 'clinch' && e.by === f)));
  const tb = $('#events tbody'); tb.replaceChildren();
  for (const e of rows.slice(0, eventLimit)) {
    tb.append(el('tr', {}, el('td', { text: fmtElapsed(e.t) }), el('td', { text: fmtClock(e.t, run.idx.roundMs) }),
      el('td', { class: e.type === 'impact' && e.outcome === 'landed' ? 'type-impact-landed' : null, text: e.type }),
      el('td', {}, e.f ? el('span', { class: `tag ${e.f}`, text: surname(run.idx.fighters[e.f]) }) : ''),
      el('td', { text: detail(e) }),
      el('td', {}, el('button', { 'aria-label': `Play from ${fmtElapsed(e.t)}`, onclick: () => { selectTab('replay'); seekTo(e.t - 1200); } }, 'Play'))));
  }
  $('#f-count').textContent = `${rows.length} events${rows.length > eventLimit ? `, showing the first ${eventLimit}` : ''}`;
  const more = $('#f-more'); more.replaceChildren();
  if (rows.length > eventLimit) more.append(el('button', { onclick: () => { eventLimit += 500; renderEvents(); } }, 'Show 500 more'));
}
['#f-type', '#f-fighter', '#f-moves'].forEach((s) => $(s).addEventListener('change', () => { eventLimit = 250; renderEvents(); }));

function renderCues() {
  const cues = run.cues;
  const shortened = cues.filter((c) => c.shortened).length;
  const lag = cues.filter((c) => c.kind === 'pbp').map((c) => c.start - c.t).sort((a, b) => a - b);
  const median = lag.length ? lag[Math.floor(lag.length / 2)] : 0;
  const fig = $('#cue-stats'); fig.replaceChildren();
  const add = (b, s) => fig.append(el('div', {}, el('b', { text: b }), el('span', { text: s })));
  add(String(cues.length), 'cues placed on the round clock');
  add('0', 'overlapping lines');
  add(`${median} ms`, 'median delay from moment to play-by-play call');
  add(String(shortened), 'calls cut to their short version to fit');
  add(String(run.dropped.length), 'candidate lines left out (low priority, no room)');
  const tb = $('#cue-table tbody'); tb.replaceChildren();
  for (const c of cues) tb.append(el('tr', { class: c.prio >= 5 ? 'prio-hi' : null }, el('td', { text: c.id }), el('td', { text: `${fmtElapsed(c.start)} (${fmtClock(c.start, run.idx.roundMs)})` }),
    el('td', { class: 'num', text: `${c.slotSec.toFixed(1)} s` }), el('td', { class: 'num', text: `${c.words} of ${c.maxWords}` }), el('td', { text: c.text }), el('td', { text: c.refs.join(', ') })));
}

// ---------- ratings ----------
const ROWS = [['height_cm', 'Height in centimetres; scales the figure.'], ['reach_cm', 'Reach in centimetres; sets how far each punch travels.'], ...RATING_KEYS.map((k) => [k, RATING_HELP[k]])];
const LABEL = { height_cm: 'Height (cm)', reach_cm: 'Reach (cm)', hand_speed: 'Hand speed', ring_iq: 'Ring IQ', work_rate: 'Work rate', jab_share: 'Jab share', body_share: 'Body share' };
const label = (k) => LABEL[k] || k.charAt(0).toUpperCase() + k.slice(1);
function renderRatings() {
  const tb = $('#ratings-table tbody'); tb.replaceChildren();
  for (const [k, help] of ROWS) {
    const cell = (side) => {
      const f = side === 'R' ? working.red : working.blue;
      const val = k in f.ratings ? f.ratings[k] : f[k];
      const input = el('input', { type: 'number', min: k.endsWith('_cm') ? 140 : 0, max: k.endsWith('_cm') ? 230 : 100, step: 1, value: String(val), 'aria-label': `${label(k)} for ${f.name}` });
      input.addEventListener('change', () => {
        const v = Number(input.value); if (!Number.isFinite(v)) return;
        if (k in f.ratings) f.ratings[k] = v; else f[k] = v;
        markChanged();
      });
      return el('td', {}, input);
    };
    tb.append(el('tr', { 'data-key': k }, el('th', { scope: 'row' }, el('span', { class: 'rname', text: label(k) }), el('span', { class: 'help', text: help })), cell('R'), cell('B')));
  }
  $('#seed').value = String(seed);
  markChanged();
}
function markChanged() {
  for (const tr of document.querySelectorAll('#ratings-table tbody tr')) {
    const k = tr.dataset.key;
    const get = (f) => (k in f.ratings ? f.ratings[k] : f[k]);
    tr.classList.toggle('changed', get(working.red) !== get(sampleBout.red) || get(working.blue) !== get(sampleBout.blue));
  }
}
function changesText() {
  const out = [];
  for (const [k] of ROWS) for (const [f, s] of [[working.red, sampleBout.red], [working.blue, sampleBout.blue]]) {
    const a = k in s.ratings ? s.ratings[k] : s[k], b = k in f.ratings ? f.ratings[k] : f[k];
    if (a !== b) out.push(`${surname(f)} ${label(k).toLowerCase()} ${a} to ${b}`);
  }
  return out;
}
$('#run').addEventListener('click', () => {
  seed = Math.max(1, Math.floor(Number($('#seed').value) || 1));
  const baseline = runBout(sampleBout, { seed });
  run = runBout(working, { seed });
  base = baseline.record.recordHash === run.record.recordHash ? run : baseline;
  if (run.record.recordHash === base.record.recordHash) base = run;
  renderAll();
  const d = $('#diff'); d.replaceChildren();
  const ch = changesText();
  const cmp = compareRuns(baseline, run);
  d.append(el('h3', { text: ch.length ? 'What changed' : 'Sample ratings' }));
  d.append(el('p', { text: ch.length ? `Changed: ${ch.join('; ')}. Seed ${seed} for both.` : `No ratings changed. Seed ${seed}.` }));
  if (cmp.identical) d.append(el('p', { text: 'The event record is identical: in this round the change never came into play.' }));
  else {
    d.append(el('p', { text: `The two rounds are identical until ${into(cmp.first.t)} into the round (${fmtClock(cmp.first.t)} on the clock), when the first event differs.` }));
    const F = run.idx.fighters;
    const row = (k) => el('tr', {}, el('th', { scope: 'row', text: F[k].name }), ...['thrown', 'landed', 'powerLanded', 'kd'].map((m) => { const v = cmp.delta[k][m]; return el('td', { class: `num ${v > 0 ? 'delta-up' : v < 0 ? 'delta-down' : ''}`, text: (v > 0 ? '+' : '') + v }); }));
    d.append(wrap(el('table', {}, el('caption', { text: 'Difference from the sample ratings, same seed' }), el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Fighter' }), ...['Thrown', 'Landed', 'Power landed', 'Knockdowns'].map((h) => el('th', { scope: 'col', class: 'num', text: h })))), el('tbody', {}, row('R'), row('B'))), 'Difference, same seed'));
    d.append(el('p', { text: `Cards before: ${cmp.cardsA.map((c) => `${c.R}-${c.B}`).join(', ')}. After: ${cmp.cardsB.map((c) => `${c.R}-${c.B}`).join(', ')}.` }));
  }
  if (run !== base || ch.length) d.append(el('p', { class: 'hint', text: 'Edited runs play without sound: the soundtrack is generated per run by the build script.' }));
});
$('#reset').addEventListener('click', () => { working = applyOverrides(sampleBout, {}); seed = showcase.seed; renderRatings(); $('#run').click(); $('#import-msgs').replaceChildren(); });
function loadCsv(text) {
  const imp = importRatings(text);
  const box = $('#import-msgs'); box.replaceChildren();
  const list = el('ul');
  for (const e of imp.errors) list.append(el('li', { class: 'err', text: `Line ${e.line}${e.column ? `, ${e.column}` : ''}: ${e.message}` }));
  for (const w of imp.warnings) list.append(el('li', { class: 'warn', text: `Line ${w.line}${w.column ? `, ${w.column}` : ''}: ${w.message}` }));
  if (imp.errors.length) { box.append(el('p', { text: 'The file was not loaded:' }), list); return; }
  const b = pickBout(imp.fighters);
  if (b.errors.length) { box.append(el('p', { text: b.errors.join(' ') })); return; }
  working = applyOverrides(b, {});
  box.append(el('p', { text: `Loaded ${b.red.name} (red) and ${b.blue.name} (blue).` }), imp.warnings.length ? list : '');
  renderRatings();
}
$('#csvfile').addEventListener('change', async () => { const f = $('#csvfile').files[0]; if (f) loadCsv(await f.text()); });
$('#csvload').addEventListener('click', () => loadCsv($('#csvtext').value));
$('#sweep').addEventListener('click', async () => {
  const n = Number($('#nseeds').value), out = $('#sweep-out'), btn = $('#sweep');
  btn.disabled = true;
  const acc = () => ({ n: 0, R: 0, B: 0, even: 0, kd: 0, lR: 0, lB: 0 });
  const A = acc(), B = acc();
  for (let s = 1; s <= n; s++) {
    for (const [bout, r] of [[sampleBout, A], [working, B]]) {
      const sim = simulateRound({ red: bout.red, blue: bout.blue }, { seed: s });
      const idx = buildIndex(sim.record); const sc = scoreRound(idx); const st = statsAt(idx, idx.endT);
      r.n++; if (sc.winner === 'R') r.R++; else if (sc.winner === 'B') r.B++; else r.even++;
      if (idx.kds.length) r.kd++; r.lR += st.R.landed; r.lB += st.B.landed;
    }
    if (s % 10 === 0) { out.textContent = `Running seed ${s} of ${n}`; await new Promise((ok) => setTimeout(ok, 0)); }
  }
  const F = run.idx.fighters;
  const row = (label, r) => el('tr', {}, el('th', { scope: 'row', text: label }), el('td', { class: 'num', text: `${(r.R / r.n * 100).toFixed(1)}%` }), el('td', { class: 'num', text: `${(r.B / r.n * 100).toFixed(1)}%` }), el('td', { class: 'num', text: (r.lR / r.n).toFixed(1) }), el('td', { class: 'num', text: (r.lB / r.n).toFixed(1) }), el('td', { class: 'num', text: `${(r.kd / r.n * 100).toFixed(1)}%` }));
  out.replaceChildren(wrap(el('table', {}, el('caption', { text: `${n} seeds each, the same seeds for both` }),
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Ratings' }), el('th', { scope: 'col', class: 'num', text: `${surname(F.R)} wins` }), el('th', { scope: 'col', class: 'num', text: `${surname(F.B)} wins` }), el('th', { scope: 'col', class: 'num', text: `${surname(F.R)} landed` }), el('th', { scope: 'col', class: 'num', text: `${surname(F.B)} landed` }), el('th', { scope: 'col', class: 'num', text: 'Knockdown rounds' }))),
    el('tbody', {}, row('Sample', A), row(changesText().length ? 'Your ratings' : 'Your ratings (unchanged)', B))), 'Comparison across seeds'));
  btn.disabled = false;
});
function renderExample() {
  const ex = site.example; const box = $('#example'); box.replaceChildren();
  if (!ex) return;
  box.append(el('p', { text: ex.sentence }));
  box.append(wrap(el('table', {}, el('caption', { text: `${ex.seeds} seeds each way, same seeds` }), el('thead', {}, el('tr', {}, ...['Ratings', ...ex.columns].map((h, i) => el('th', { scope: 'col', class: i ? 'num' : null, text: h })))),
    el('tbody', {}, ex.rows.map((r) => el('tr', {}, el('th', { scope: 'row', text: r[0] }), r.slice(1).map((v) => el('td', { class: 'num', text: v })))))), 'Worked example'));
}

// ---------- sync proof, footage plan, handoff ----------
function renderSync() {
  const s = site.sync, body = $('#sync-body'); body.replaceChildren();
  const fig = el('div', { class: 'figures' });
  const add = (b, t) => fig.append(el('div', {}, el('b', { text: b }), el('span', { text: t })));
  add(`${s.frames.framesOffByOneOrMore} of ${s.frames.frames.toLocaleString('en-US')}`, 'video frames whose own time code is off by a frame or more');
  add(`${s.captions.textMatches} of ${s.captions.cuesExpected}`, `caption cues in the MP4 at exactly their scheduled time (worst ${s.captions.maxStartErrorMs} ms)`);
  add(`${s.audio.within1ms} of ${s.audio.sounds}`, `sounds within 1 ms of their event in the encoded audio`);
  add(`${s.ticks}`, 'engine ticks where the record alone reproduces every punch counter');
  add(`${s.posCm} cm`, 'largest gap between the replay path and the engine path');
  add(`${s.tests.pass} of ${s.tests.total}`, 'engine tests passing');
  body.append(fig);
  body.append(el('h2', { text: 'The rule that keeps them together' }));
  body.append(el('ol', {},
    el('li', { text: 'The engine writes one record: every event with its time in milliseconds from the opening bell.' }),
    el('li', { text: 'The player keeps one clock. With sound on, the clock is the audio device’s own clock; without sound it is the page’s high-resolution timer. Each frame asks it for the round time once.' }),
    el('li', { text: 'Fighters, clock, punch stats, scoring tracker, banners and the caption are all drawn from that one time. No animation, caption or sound effect runs on a timer of its own.' }),
    el('li', { text: 'Cues are scheduled ahead of time on the same round clock and point at their events, so a recorded announcer line can be dropped into its slot by time code.' }),
    el('li', { text: 'The MP4 is rendered by stepping the clock frame by frame, never in real time, so a slow machine cannot drop or stretch frames.' })));
  body.append(el('h2', { text: 'Measured in a browser: one clock against separate timers' }));
  const b = s.browser;
  body.append(el('p', { text: b.sentence }));
  body.append(wrap(el('table', {}, el('caption', { text: b.caption }), el('thead', {}, el('tr', {}, ...b.columns.map((h, i) => el('th', { scope: 'col', class: i ? 'num' : null, text: h })))), el('tbody', {}, b.rows.map((r) => el('tr', {}, el('th', { scope: 'row', text: r[0] }), r.slice(1).map((v) => el('td', { class: 'num', text: v })))))), 'Clock test'));
  body.append(el('h2', { text: 'Browser and build agree' }));
  body.append(el('p', { text: parity ? `This page re-ran the sample round in your browser from the CSV and got the same record as the build (record ${run.record.recordHash}).` : 'This page re-ran the sample round in your browser and got a different record from the build. Please report the browser and version.' }));
}
async function renderDocs() {
  const [footage, handoff] = await Promise.all([fetch('data/footage-plan.html').then((r) => r.text()), fetch('data/handoff.html').then((r) => r.text())]);
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html').body.childNodes;
  $('#footage-body').replaceChildren(...parse(footage));
  $('#handoff-body').replaceChildren(...parse(handoff));
}

renderRatings(); renderAll(); renderExample(); renderSync(); renderDocs();
if (new URLSearchParams(location.search).has('t')) seekTo(Number(new URLSearchParams(location.search).get('t')));
window.__app = { get run() { return run; }, seekTo, player, parity };
