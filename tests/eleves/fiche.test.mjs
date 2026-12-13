// Fiche élève (admin) : « Théorie couverte » (notions des séances publiées)
// et « Quiz » (lecture seule). assets/js/admin-fiche-core.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = globalThis;
await import('../../assets/js/admin-fiche-core.js');
const F = globalThis.MHFicheCore;

const index = JSON.parse(readFileSync(new URL('../../data/notions.json', import.meta.url), 'utf8'));
const byId = new Map(index.notions.map((n) => [n.id, { id: n.id, name: n.name, fiche: n.fiche === true }]));

// Japhet: notions of his 8 published lessons (ids only).
const japhetSeances = [
  [],
  ['transposition', 'degres', 'gamme-majeure', 'gammes-relatives'],
  ['renversements', 'transposition'],
  ['accord-maj7', 'accord-min7', 'voicing', 'accords-sus2-sus4', 'triton', 'trouver-les-accords-d-un-morceau'],
  ['accord-maj7', 'accord-min7', 'accord-de-7e-de-dominante', 'cadence-v-i', 'accords-enrichis-add9-9-11-13', 'maj9-min9-min11', 'gammes-relatives', 'trouver-la-tonalite-a-l-oreille'],
  ['accord-diminue', 'triton', 'accords-de-passage', 'accord-slash-c-e', 'accords-diatoniques', 'accords-enrichis-add9-9-11-13'],
  ['maj9-min9-min11', 'accords-enrichis-add9-9-11-13', 'trouver-les-accords-d-un-morceau', 'intervalles', 'voicing'],
  ['accords-diatoniques', 'demi-diminue-m7b5', 'progression-ii-v-i', 'melodie-md-accompagnement-mg', 'accord-maj7', 'voicing'],
].map((notions, i) => ({ id: 's' + i, notions }));

const quiz10 = {
  total: 10,
  sessions: [
    ['notes', 8], ['notes', 10], ['notes', 9], ['intervals', 6], ['intervals', 7],
    ['chords', 5], ['chords', 7], ['chords', 6], ['scales', 9], ['progressions', 4],
  ].map(([mode, score], i) => ({ mode, score, total: 10, ts: Date.UTC(2026, 11, 1 + i, 15) })),
};

test('Japhet: notions aggregated over 8 lessons, Voicing and Accord maj7 at the top', () => {
  const t = F.theoryCounts(japhetSeances, byId);
  const top = t.filter((x) => x.count === t[0].count);
  assert.equal(t[0].count, 3);
  assert.deepEqual(top.map((x) => x.name), ['Accord maj7', 'Accords enrichis (add9, 9, 11, 13)', 'Voicing'], 'frequency, then name');
  assert.ok(top.some((x) => x.id === 'voicing') && top.some((x) => x.id === 'accord-maj7'));
  // Then frequency 2, sorted by name.
  const two = t.filter((x) => x.count === 2).map((x) => x.name);
  assert.deepEqual(two, two.slice().sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' })));
  assert.ok(two.includes('Triton') && two.includes('Transposition'));
  for (let i = 1; i < t.length; i++) assert.ok(t[i - 1].count >= t[i].count);
  // A notion listed twice in the same lesson counts once.
  assert.equal(F.theoryCounts([{ notions: ['voicing', 'voicing'] }], byId)[0].count, 1);
});

test('pills: « Voicing 3 », link to the Notions fiche when it exists', () => {
  const html = F.theoryHtml(F.theoryCounts(japhetSeances, byId), 'japhet');
  assert.match(html, /<a class="th-pill is-link" href="\/notions\?eleve=japhet&amp;fiche=voicing"[^>]*><span class="th-name">Voicing<\/span><span class="th-count">3<\/span><\/a>/);
  // No fiche (unknown or "bientôt") → plain pill, no link.
  const plain = F.theoryHtml(F.theoryCounts([{ notions: ['shells-3e-7e'] }], byId), 'japhet');
  assert.match(plain, /<span class="th-pill"[^>]*><span class="th-name">Shells \(3e \+ 7e\)<\/span>/);
  assert.doesNotMatch(plain, /href/);
});

test('Japhet: 10 quizzes, average out of 10, by type, last date', () => {
  const q = F.quizSummary(quiz10);
  assert.equal(q.total, 10);
  assert.equal(q.avg.toFixed(1), '7.1');
  assert.deepEqual(q.byMode.map((m) => [m.label, m.count, m.avg.toFixed(1)]),
    [['Notes', 3, '9.0'], ['Intervalles', 2, '6.5'], ['Accords', 3, '6.0'], ['Gammes', 1, '9.0'], ['Progressions', 1, '4.0']]);
  const html = F.quizHtml(q);
  assert.match(html, />10<\/span><span class="qz-lbl">essais/);
  assert.match(html, />7,1<small>\/10<\/small>/);
  assert.match(html, /10 déc\. 2026/);
  assert.match(html, /Intervalles<\/span><span class="qz-mode-val">6,5\/10 · 2 essais/);
  // Score out of another total is put back on 10.
  assert.equal(F.quizSummary({ sessions: [{ mode: 'notes', score: 15, total: 20, ts: 1 }] }).avg, 7.5);
});

test('Tara (sans fin) and a student with no lesson nor quiz: empty states', () => {
  assert.equal(F.theoryHtml(F.theoryCounts([], byId), 'tara'), '<p class="empty-note">Aucune notion pour l’instant.</p>');
  assert.equal(F.theoryHtml(F.theoryCounts([{ notions: [] }, { notions: [] }], byId), 'tara'), '<p class="empty-note">Aucune notion pour l’instant.</p>');
  assert.equal(F.quizHtml(F.quizSummary(null)), '<p class="empty-note">Aucun quiz fait.</p>');
  assert.equal(F.quizHtml(F.quizSummary({ total: 0, sessions: [] })), '<p class="empty-note">Aucun quiz fait.</p>');
});
