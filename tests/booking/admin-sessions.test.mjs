// Admin, page élève, section Sessions: statuses, summary, « Prochain cours »
// banner, time at the student's (fuseau) vs no fuseau.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
await import('../../assets/js/booking-core.js');
await import('../../assets/js/admin-sessions-core.js');
const A = globalThis.MHAdminSessions;

const TODAY = '2026-12-13';
// Session 2: Thursdays 19:00 Montréal from 3 Dec 2026.
function session() {
  const cours = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => {
    const d = new Date(Date.UTC(2026, 11, 3 + 7 * (k - 1))).toISOString().slice(0, 10);
    return { n: k, date: d, heure: '19:00', initial_date: d };
  });
  cours[2].booked_by = 'eleve';               // 17 Dec: booked
  cours[2].event_link = 'https://www.google.com/calendar/event?eid=abc';
  return { n: 2, cours };
}
const published = new Set([1]);               // cours 1 has its fiche
const isPub = (n) => published.has(n);

test('statuses: fait / passé sans fiche / réservé / à réserver', () => {
  const s = session();
  assert.equal(A.coursState(s.cours[0], isPub(1), TODAY), 'done');
  assert.equal(A.coursState(s.cours[1], isPub(2), TODAY), 'past');      // 10 Dec, no fiche
  assert.equal(A.coursState(s.cours[2], isPub(3), TODAY), 'booked');
  assert.equal(A.coursState(s.cours[3], isPub(4), TODAY), 'to_book');
  assert.equal(A.STATES.past, 'Passé sans fiche');
  // A booked lesson whose fiche is published is « Fait ».
  assert.equal(A.coursState({ ...s.cours[2] }, true, TODAY), 'done');
});

test('dates: booked shows the time, to book shows « semaine du »', () => {
  const s = session();
  assert.equal(A.dateLabel(s.cours[2], 'booked'), 'jeu. 17 déc. · 19 h');
  assert.equal(A.dateLabel(s.cours[3], 'to_book'), 'semaine du lun. 21 déc.');
  assert.equal(A.dateLabel(s.cours[1], 'past'), 'jeu. 10 déc.');
  assert.equal(A.dateLabel({ n: 1, date: null }, 'to_book'), 'À planifier');
});

test('summary line, with shift', () => {
  const s = session();
  assert.equal(A.sessionSummary(s, isPub, TODAY),
    'Session 2 · 1/8 faits · 1/8 réservés · fin prévue jeu. 21 janv. 2027');
  s.cours[7].date = '2027-01-28';
  assert.match(A.sessionSummary(s, isPub, TODAY), /fin prévue jeu\. 28 janv\. 2027 · décalée de 1 sem\.$/);
});

test('banner, student in Paris: Montréal time + « · 01 h chez Japhet » + link', () => {
  const b = A.nextBanner([session()], (sn, n) => isPub(n), TODAY, 'Europe/Paris', 'Japhet Kouassi');
  assert.equal(b.state, 'booked');
  assert.equal(b.what, 'Cours 3 · session 2');
  assert.equal(b.when, 'jeu. 17 déc. · 19 h à Montréal');
  assert.equal(b.student, '· ven. 01 h chez Japhet');
  assert.match(b.link, /^https:\/\/www\.google\.com\/calendar/);
});

test('banner, student without fuseau: Montréal time only', () => {
  const b = A.nextBanner([session()], (sn, n) => isPub(n), TODAY, null, 'Japhet');
  assert.equal(b.when, 'jeu. 17 déc. · 19 h à Montréal');
  assert.equal(b.student, '');
  // Same zone as Montréal: nothing to add either.
  assert.equal(A.studentTime('2026-12-17', '19:00', 'America/Toronto', 'Tara'), '');
});

test('banner: next lesson not booked → « À réserver », week, no link', () => {
  const s = session();
  delete s.cours[2].booked_by;
  const b = A.nextBanner([s], (sn, n) => isPub(n), TODAY, 'Europe/Paris', 'Japhet');
  assert.equal(b.state, 'to_book');
  assert.equal(b.label, 'À réserver');
  assert.equal(b.when, 'semaine du lun. 14 déc.');
  assert.equal(b.student, '');
  assert.equal(b.link, null);
  assert.equal(A.nextBanner([], () => false, TODAY, null, 'X'), null);
});

test('student time: same day, minutes, Abidjan', () => {
  assert.equal(A.studentTime('2026-12-17', '10:30', 'Europe/Paris', 'Japhet'), '· 16 h 30 chez Japhet');
  assert.equal(A.studentTime('2026-12-17', '19:00', 'Africa/Abidjan', 'Awa'), '· ven. 00 h chez Awa');
  assert.equal(A.studentTime('2026-12-17', '19:00', 'Pas/UneZone', 'X'), '');
});
