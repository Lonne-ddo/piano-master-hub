// Home page "Prochain cours" card: booked lesson vs lesson to book vs nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
await import('../../assets/js/cours-core.js');
await import('../../assets/js/booking-core.js');
const C = globalThis.MHCours;
const B = globalThis.MHBooking;

const NOW = Date.parse('2026-12-10T12:00:00-05:00');
function sessions(bookedFirst) {
  const s1 = { n: 1, cours: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ n: k, date: '2026-0' + (k < 9 ? '3' : '4') + '-' + String(k + 1).padStart(2, '0'), heure: '19:00' })) };
  const s2 = { n: 2, cours: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ n: k, date: new Date(Date.UTC(2026, 11, 15 + 7 * (k - 1))).toISOString().slice(0, 10), heure: '17:00' })) };
  if (bookedFirst) s2.cours[0].booked = true;
  return [s1, s2];
}

test('booked lesson: date as an appointment + « Changer »', () => {
  const next = C.nextCours(sessions(true), NOW);
  assert.equal(next.booked, true);
  const m = B.nextCardModel(next, null, 'America/Toronto');
  assert.equal(m.state, 'booked');
  assert.equal(m.button, 'Changer');
  assert.equal(m.kicker, 'Prochain cours · Session 2');
  assert.equal(m.when, null, 'same clock: the page formats the Montréal date');
  assert.equal(C.fmtNext(next.date, next.heure), 'Mar. 15 déc. · 17 h 00');
});

test('booked lesson seen from Paris: local time + Montréal note', () => {
  const m = B.nextCardModel(C.nextCours(sessions(true), NOW), null, 'Europe/Paris');
  assert.equal(m.when, 'Mardi 15 déc. · 23 h 00');
  assert.equal(m.note, 'heure de Montréal : 17 h 00');
});

test('planned lesson not booked: no date, « à réserver » + « Réserver »', () => {
  const next = C.nextCours(sessions(false), NOW);
  assert.equal(next.booked, false);
  const m = B.nextCardModel(next, null, 'Europe/Paris');
  assert.equal(m.state, 'to_book');
  assert.equal(m.when.replace(/\u00a0/g, ' '), 'Cours 1 de la session 2 · à réserver');
  assert.equal(m.button, 'Réserver');
  assert.ok(!/15|déc|17 h/.test(m.when + m.note + m.sub), 'the planned date is not shown');
});

test('a booking elsewhere does not turn an unbooked lesson into an appointment', () => {
  const m = B.nextCardModel(C.nextCours(sessions(false), NOW), { booked: true, booked_start: '2026-12-15T17:00:00-05:00' }, 'America/Toronto');
  assert.equal(m.state, 'to_book');
});

test('no session, nothing booked: « Aucun cours prévu » + « Réserver »', () => {
  assert.equal(C.nextCours([], NOW), null);
  const m = B.nextCardModel(null, { booked: false }, 'America/Toronto');
  assert.equal(m.state, 'none');
  assert.equal(m.when, 'Aucun cours prévu');
  assert.equal(m.sub, 'Choisis ton prochain créneau.');
  assert.equal(m.button, 'Réserver');
});

test('no session but a booked « prochaine réservation » (sans fin): appointment + « Changer »', () => {
  const m = B.nextCardModel(null, { booked: true, booked_start: '2026-12-16T18:00:00-05:00' }, 'America/Toronto');
  assert.equal(m.state, 'booked');
  assert.equal(m.when, 'Mercredi 16 déc. · 18 h 00');
  assert.equal(m.button, 'Changer');
});
