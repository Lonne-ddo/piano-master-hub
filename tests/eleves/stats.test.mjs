// Fiche élève, en-tête : « Session en cours » et progression suivent la
// session courante (pas une session terminée). Tara (sans fin) : rien.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeEleveStats } from '../../functions/api/_lib/eleves-stats.js';
import { currentSession } from '../../functions/api/_lib/sessions.js';

function weekly(first, heure = '19:00') {
  const [y, m, d] = first.split('-').map(Number);
  return Array.from({ length: 8 }, (_, k) => ({ n: k + 1, date: new Date(Date.UTC(y, m - 1, d + 7 * k)).toISOString().slice(0, 10), heure }));
}
const session = (n, first) => { const cours = weekly(first); return { n, cours, initial: cours.map((c) => ({ date: c.date, heure: c.heure })) }; };
// Session 1: 19 Mar → 7 May 2026 (done). Session 2: 7 Jan → 25 Feb 2027.
const japhet = () => ({ accompagnement: 'avec_fin', sessions: [session(1, '2026-03-19'), session(2, '2027-01-07')] });

test('Japhet between sessions (13 Dec 2026): session 2, 7 Jan → 25 Feb 2027, 0 %', () => {
  const s = computeEleveStats(japhet(), [], '2026-12-13');
  assert.equal(s.session_courante, 2);
  assert.equal(s.session_debut, '2027-01-07');
  assert.equal(s.date_fin, '2027-02-25');
  assert.equal(s.progression_pct, 0);
  assert.equal(s.date_debut, '2026-03-19', 'start of the coaching unchanged');
});

test('during session 1, then during session 2', () => {
  assert.equal(computeEleveStats(japhet(), [], '2026-04-01').session_courante, 1);
  assert.equal(computeEleveStats(japhet(), [], '2026-05-07').session_courante, 1, 'last lesson day still session 1');
  assert.equal(computeEleveStats(japhet(), [], '2027-01-20').session_courante, 2);
});

test('last session finished, none after: it stays current', () => {
  const rec = { accompagnement: 'avec_fin', sessions: [session(1, '2026-03-19')] };
  assert.equal(computeEleveStats(rec, [], '2026-12-13').session_courante, 1);
  assert.equal(currentSession(rec.sessions, '2026-12-13').n, 1);
});

test('Tara (sans fin): no session, no progression', () => {
  const s = computeEleveStats({ accompagnement: 'sans_fin', sessions: [session(1, '2026-03-19')] }, [{ date: '2026-09-01' }], '2026-12-13');
  assert.equal(s.session_courante, null);
  assert.equal(s.session_debut, null);
  assert.equal(s.progression_pct, null);
  assert.equal(s.date_fin, null);
});
