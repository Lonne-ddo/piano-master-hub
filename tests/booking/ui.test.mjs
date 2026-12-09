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
