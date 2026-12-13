// Booking screen logic (assets/js/booking-core.js) — time zones, habit, DST.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import '../../assets/js/booking-core.js';
import { zonedToUtc, toZonedIso } from '../../functions/api/_lib/tz.js';

const B = globalThis.MHBooking;
function at(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
}
const slot = (s) => ({ start: toZonedIso(at(s)), end: toZonedIso(at(s) + 90 * 60000) });

test('Europe/Paris student: local time shown, Montréal time in small', () => {
  const s = slot('2026-12-15 17:00');
  assert.equal(B.fmtTime(s.start, 'Europe/Paris'), '23 h 00');
  assert.equal(B.fmtRange(s.start, s.end, 'Europe/Paris'), '23 h 00 – 0 h 30');
  assert.equal(B.montrealNote(s.start, 'Europe/Paris'), 'heure de Montréal : 17 h 00');
  assert.equal(B.montrealNote(s.start, 'America/Toronto'), '');
  assert.equal(B.montrealNote(s.start, 'America/New_York'), '', 'same clock, no note');
  // late evening in Montréal = next day in Paris: the day is named
  assert.equal(B.montrealNote(slot('2026-12-15 19:30').start, 'Europe/Paris'), 'heure de Montréal : mardi 19 h 30');
});

test('habitual slot: same weekday and Montréal time, first free date', () => {
  const ref = toZonedIso(at('2026-12-08 17:00')); // Tuesday
  const slots = [slot('2026-12-14 17:00'), slot('2026-12-15 16:30'), slot('2026-12-22 17:00'), slot('2026-12-29 17:00')];
  assert.equal(B.habitualSlot(ref, slots).start, slot('2026-12-22 17:00').start);
});

test('habitual slot taken: no card', () => {
  const ref = toZonedIso(at('2026-12-08 17:00'));
  const slots = [slot('2026-12-15 17:30'), slot('2026-12-16 17:00')];
  assert.equal(B.habitualSlot(ref, slots), null);
});

test('student without history: no habitual card', () => {
  assert.equal(B.habitualSlot(null, [slot('2026-12-15 17:00')]), null);
});

test('nearest: 4 slots, one per day, earliest first', () => {
  const slots = [slot('2026-12-11 18:00'), slot('2026-12-10 17:00'), slot('2026-12-10 16:00'),
    slot('2026-12-12 16:00'), slot('2026-12-14 16:00'), slot('2026-12-15 16:00')];
  const n = B.nearest(slots, 'America/Toronto');
  assert.deepEqual(n.map((s) => s.start), [slot('2026-12-10 16:00'), slot('2026-12-11 18:00'), slot('2026-12-12 16:00'), slot('2026-12-14 16:00')].map((s) => s.start));
});

test('nearest uses the student day (Paris): 19:30 Montréal belongs to the next Paris day', () => {
  const slots = [slot('2026-12-10 19:30'), slot('2026-12-11 16:00')];
  const n = B.nearest(slots, 'Europe/Paris');
  assert.equal(n.length, 1, 'both fall on Friday 11 in Paris');
});

test('days strip: 21 days, free count, taken blocks crossed', () => {
  const now = at('2026-12-09 12:00');
  const days = B.buildDays([slot('2026-12-15 17:00')], [slot('2026-12-15 16:00'), slot('2026-12-16 16:00')], now, 'America/Toronto');
  assert.equal(days.length, 21);
  assert.equal(days[0].key, '2026-12-09');
  const d15 = days.find((d) => d.key === '2026-12-15');
  assert.equal(d15.free, 1);
  assert.deepEqual(d15.blocks.map((b) => b.free), [false, true]);
  const d16 = days.find((d) => d.key === '2026-12-16');
  assert.equal(d16.free, 0, 'complet');
  assert.equal(d16.long, 'Mercredi 16 déc.');
});

test('March 2027: Montréal changed (14 Mar), Europe not yet (28 Mar) → warning', () => {
  const ref = toZonedIso(at('2027-03-09 17:00')); // 23 h in Paris
  const s = slot('2027-03-16 17:00');             // 22 h in Paris
  assert.equal(B.habitualSlot(ref, [s]).start, s.start, 'habit stays in Montréal time');
  assert.equal(B.fmtTime(s.start, 'Europe/Paris'), '22 h 00');
  assert.equal(B.dstNotice(s.start, ref, 'Europe/Paris'), 'Attention : 22 h chez toi cette semaine (changement d’heure)');
  // the week after Europe changed too: back to 23 h → warning vs the 22 h week
  assert.equal(B.dstNotice(slot('2027-03-30 17:00').start, s.start, 'Europe/Paris'), 'Attention : 23 h chez toi cette semaine (changement d’heure)');
  // Montréal student: never a warning
  assert.equal(B.dstNotice(s.start, ref, 'America/Toronto'), '');
});

test('Autumn 2027: Europe changed (31 Oct), Montréal not yet (7 Nov) → warning', () => {
  const ref = toZonedIso(at('2027-10-26 17:00')); // 23 h Paris
  const s = slot('2027-11-02 17:00');             // 22 h Paris
  assert.equal(B.dstNotice(s.start, ref, 'Europe/Paris'), 'Attention : 22 h chez toi cette semaine (changement d’heure)');
});

test('no warning when the student picks another Montréal time', () => {
  const ref = toZonedIso(at('2027-03-09 17:00'));
  assert.equal(B.dstNotice(slot('2027-03-16 18:00').start, ref, 'Europe/Paris'), '');
});

test('error codes have a French message', () => {
  assert.match(B.errorMessage('slot_taken'), /vient d’être pris/);
  assert.match(B.errorMessage('???'), /n’a pas abouti/);
});

test('Montréal wall clock → instant, across DST', () => {
  assert.equal(B.montrealToMs('2026-12-15', '17:00'), at('2026-12-15 17:00'));
  assert.equal(B.montrealToMs('2027-03-16', '17:00'), at('2027-03-16 17:00'));
  assert.equal(B.montrealToMs('2027-03-16', ''), null);
  assert.equal(B.zoneLabel('Europe/Paris'), 'Paris');
  assert.equal(B.zoneLabel('America/Toronto'), 'Montréal');
});

// 21 days from Wed 9 Dec 2026: weekdays 16:00–21:00 Montréal (22 h–3 h in
// Paris), weekends 10:00–14:00 Montréal (16 h–20 h in Paris). Every 30 min.
function threeWeeks({ weekends = true } = {}) {
  const out = [];
  for (let i = 0; i < 21; i++) {
    const day = new Date(Date.UTC(2026, 11, 9 + i));
    const key = day.toISOString().slice(0, 10);
    const we = day.getUTCDay() === 0 || day.getUTCDay() === 6;
    if (we && !weekends) continue;
    const [from, to] = we ? [10 * 60, 14 * 60] : [16 * 60, 21 * 60];
    for (let m = from; m + 90 <= to; m += 30) {
      out.push(slot(key + ' ' + String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')));
    }
  }
  return out;
}
const dayOf = (s, tz) => B.wall(Date.parse(s.start), tz).key;

test('nearest, Paris student: Saturdays/Sundays first (8 h–21 h 30 at home)', () => {
  const n = B.nearest(threeWeeks(), 'Europe/Paris', 4);
  assert.deepEqual(n.map((s) => dayOf(s, 'Europe/Paris')), ['2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20']);
  assert.ok(n.every((s) => !s.late));
  assert.equal(B.fmtTime(n[0].start, 'Europe/Paris'), '16 h 00');
});

test('nearest, Paris student: fewer than 4 in hours → completed, marked late', () => {
  const slots = threeWeeks().filter((s) => Date.parse(s.start) < at('2026-12-15 00:00')); // one weekend
  const n = B.nearest(slots, 'Europe/Paris', 4);
  assert.equal(n.length, 4);
  assert.deepEqual(n.map((s) => !!s.late), [false, false, true, true], 'in-hours first, then late');
  assert.deepEqual(n.slice(0, 2).map((s) => dayOf(s, 'Europe/Paris')), ['2026-12-12', '2026-12-13']);
  // Late ones: earliest days not already listed, at the time shown in Paris.
  assert.deepEqual(n.slice(2).map((s) => dayOf(s, 'Europe/Paris')), ['2026-12-09', '2026-12-10']);
  assert.equal(B.fmtTime(n[2].start, 'Europe/Paris'), '22 h 00');
  assert.equal(slots.some((s) => s.late), false, 'input not modified');
  // No weekend at all: the 4 earliest, all late.
  const none = B.nearest(threeWeeks({ weekends: false }), 'Europe/Paris', 4);
  assert.deepEqual(none.map((s) => !!s.late), [true, true, true, true]);
});

test('nearest, Montréal student: unchanged (first slot of the 4 earliest days)', () => {
  const slots = threeWeeks();
  const before = [];                         // previous algorithm
  const seen = {};
  for (const s of slots) {
    const k = dayOf(s, 'America/Toronto');
    if (before.length < 4 && !seen[k]) { seen[k] = 1; before.push(s); }
  }
  const n = B.nearest(slots, 'America/Toronto', 4);
  assert.deepEqual(n.map((s) => s.start), before.map((s) => s.start));
  assert.ok(n.every((s) => !s.late));
  assert.deepEqual(n.map((s) => dayOf(s, 'America/Toronto')), ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
});

test('student hours bounds: 8 h 00 and 21 h 30 in, 7 h 30 and 22 h 00 out', () => {
  const tz = 'Europe/Paris';
  assert.equal(B.inStudentHours(slot('2026-12-15 02:00').start, tz), true);   // 08:00 Paris
  assert.equal(B.inStudentHours(slot('2026-12-15 15:30').start, tz), true);   // 21:30 Paris
  assert.equal(B.inStudentHours(slot('2026-12-15 01:30').start, tz), false);  // 07:30 Paris
  assert.equal(B.inStudentHours(slot('2026-12-15 16:00').start, tz), false);  // 22:00 Paris
});
