// File formats for handoff: events CSV, cues (JSON, WebVTT, SRT) and the announcer cue sheet.

import { fmtElapsed, fmtClock } from './index.mjs';

const esc = (v) => { const s = v === undefined || v === null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export const EVENT_COLUMNS = ['seq', 't_ms', 'elapsed', 'clock', 'type', 'fighter', 'id', 'punch', 'hand', 'side', 'target', 'outcome', 'impact', 'counter', 'combo', 'idx', 't_impact', 'kind', 'n', 'x', 'y', 'detail'];

export function eventsCsv(record, { includeMoves = true } = {}) {
  const lines = [EVENT_COLUMNS.join(',')];
  for (const e of record.events) {
    if (!includeMoves && e.type === 'move') continue;
    const detail = e.type === 'bell' ? e.what : e.type === 'end' ? e.reason : e.type === 'clinch' ? `by ${e.by}` : e.type === 'knockdown' || e.type === 'hurt' || e.type === 'ko' ? `by ${e.by}` : e.type === 'defend' ? `vs ${e.vs}` : '';
    const row = {
      seq: e.seq, t_ms: e.t, elapsed: fmtElapsed(e.t), clock: fmtClock(e.t, record.roundMs), type: e.type, fighter: e.f || '',
      id: e.id ?? '', punch: e.punch ?? '', hand: e.hand ?? '', side: e.side ?? '', target: e.target ?? '', outcome: e.outcome ?? '',
      impact: e.impact ?? '', counter: e.counter === undefined ? '' : e.counter ? 1 : 0, combo: e.combo ?? '', idx: e.idx ?? '', t_impact: e.tImpact ?? '',
      kind: e.kind ?? '', n: e.n ?? e.count ?? '', x: e.x ?? '', y: e.y ?? '', detail,
    };
    lines.push(EVENT_COLUMNS.map((c) => esc(row[c])).join(','));
  }
  return lines.join('\n') + '\n';
}

const vttTime = (ms) => { const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), x = ms % 1000; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(x).padStart(3, '0')}`; };

export function cuesVtt(cues, offsetMs = 0) {
  const out = ['WEBVTT', '', 'NOTE Commentary cues from the round event record. Times are video time (round time + ' + offsetMs + ' ms).', ''];
  for (const c of cues) out.push(c.id, `${vttTime(c.start + offsetMs)} --> ${vttTime(c.end + offsetMs)}`, `<v Announcer>${c.text}`, '');
  return out.join('\n');
}
export function cuesSrt(cues, offsetMs = 0) {
  const out = [];
  cues.forEach((c, i) => out.push(String(i + 1), `${vttTime(c.start + offsetMs).replace('.', ',')} --> ${vttTime(c.end + offsetMs).replace('.', ',')}`, c.text, ''));
  return out.join('\n');
}
export function cuesJson(cues, offsetMs = 0) {
  return JSON.stringify({ offsetMs, wordsPerSecond: 2.8, cues: cues.map((c) => ({ id: c.id, eventMs: c.t, startMs: c.start, endMs: c.end, videoStartMs: c.start + offsetMs, slotSec: c.slotSec, maxWords: c.maxWords, kind: c.kind, priority: c.prio, text: c.text, refs: c.refs })) }, null, 2) + '\n';
}
export function announcerCsv(cues, roundMs, offsetMs = 0) {
  const cols = ['slot', 'cue', 'round_elapsed', 'round_clock', 'video_time', 'event_ms', 'start_ms', 'slot_seconds', 'max_words', 'kind', 'priority', 'suggested_line', 'event_refs'];
  const lines = [cols.join(',')];
  cues.forEach((c, i) => lines.push([i + 1, c.id, fmtElapsed(c.start), fmtClock(c.start, roundMs), vttTime(c.start + offsetMs), c.t, c.start, c.slotSec.toFixed(3), c.maxWords, c.kind, c.prio, c.text, c.refs.join(' ')].map(esc).join(',')));
  return lines.join('\n') + '\n';
}
