// Fiche élève : carte « Analyse » (assets/js/admin-analyse-card.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis;
await import('../../assets/js/analyse-upload.js');
await import('../../assets/js/admin-analyse-card.js');
const C = globalThis.MHAnalyseCard;
const U = globalThis.MHAnalyseUpload;

const items = [
  { id: 'a1', title: 'Hallelujah', type: 'single', status: 'success', assignedTo: ['japhet'], uploadedAt: Date.UTC(2026, 11, 1, 12), hasVideo: false },
  { id: 'a2', title: 'Clip <live>', type: 'single', status: 'success', assignedTo: ['japhet', 'tara'], uploadedAt: Date.UTC(2026, 11, 10, 12), hasVideo: true, videoVisible: false },
  { id: 'a3', title: 'Gospel', type: 'multitrack', status: 'pending', assignedTo: ['japhet'], uploadedAt: Date.UTC(2026, 11, 12, 12), hasVideo: false },
  { id: 'a4', title: 'Pour Tara', type: 'single', status: 'success', assignedTo: ['tara'], uploadedAt: Date.UTC(2026, 11, 11, 12) },
  { id: 'a5', title: 'Raté', type: 'multitrack', status: 'failed', assignedTo: ['japhet'], uploadedAt: Date.UTC(2026, 10, 1, 12) },
];

test('no piece: empty message, add button, count 0', () => {
  const html = C.cardHtml('messon', 'messon', items, {});
  assert.match(html, /Aucun morceau assigné pour l’instant\./);
  assert.match(html, /Ajouter un morceau/);
  assert.match(html, /<span class="sc-label">0<\/span>/);
  assert.doesNotMatch(html, /an-row/);
  assert.match(C.cardHtml('x', 'x', null, {}), /Chargement des morceaux/);
});

test('several pieces: only this student, newest first, kind, date, status, link', () => {
  const html = C.cardHtml('japhet', 'japhet', items, {});
  assert.match(html, /<span class="sc-label">4<\/span>/);
  const titles = [...html.matchAll(/class="an-title">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Gospel', 'Clip &lt;live&gt;', 'Hallelujah', 'Raté'], 'escaped, newest first, not Tara’s');
  assert.equal((html.match(/>▶</g) || []).length, 1);
  assert.equal((html.match(/>♪</g) || []).length, 3);
  assert.match(html, /Séparation des pistes en cours…/);
  assert.match(html, /Prêt · visible par l’élève/);
  assert.match(html, /Échec du traitement/);
  assert.match(html, /href="\/admin\/analyse\?id=a3">Ouvrir dans Analyse/);
  // Video: visibility switch, unchecked by default.
  assert.match(html, /<input type="checkbox" role="switch" onchange="setAnalyseVideoVisible\('a2'/);
  assert.equal((html.match(/Vidéo visible pour l’élève<\/label>/g) || []).length, 1);
});

test('form: same fields as the Analyse page, progress and error', () => {
  const html = C.cardHtml('japhet', 'japhet', items, { formOpen: true, folders: [{ id: 'f1', name: 'Gospel' }] });
  assert.match(html, /id="anFile" required accept="audio\/mpeg/);
  assert.match(html, /id="anTitle"/);
  assert.match(html, /value="solo" checked> Piano solo/);
  assert.match(html, /value="multi"> Multipiste/);
  assert.match(html, /<option value="f1">Gospel<\/option>/);
  assert.doesNotMatch(html, /an-add/, 'no second add button while open');
  const sending = C.formHtml('japhet', { sending: true, pct: 42.4, label: '42% — upload single' });
  assert.match(sending, /width:42%/);
  assert.match(sending, /an-send" disabled/);
  assert.match(C.formHtml('japhet', { error: 'Fichier trop lourd (100 Mo maximum).' }), /is-error/);
});

test('shared upload module: title, file checks, form fields with assignedTo', () => {
  assert.equal(U.titleFor({ name: 'Mon morceau.mp3' }, ''), 'Mon morceau');
  assert.equal(U.titleFor({ name: 'x.mp3' }, '  Titre  '), 'Titre');
  assert.equal(U.checkFile({ type: 'text/plain', size: 10 }), 'Type non supporté : text/plain');
  assert.match(U.checkFile({ type: 'video/mp4', size: 101 * 1024 * 1024 }), /Vidéo trop lourde/);
  assert.equal(U.checkFile({ type: 'audio/mpeg', size: 1000 }), '');
  const file = new File([new Uint8Array(10)], 'a.mp3', { type: 'audio/mpeg' });
  const withStudent = U.buildForm({ file, title: 'A', durationSec: 61.6, pianoSolo: true, folderId: 'f1', assignedTo: 'japhet' });
  assert.equal(withStudent.get('assignedTo'), 'japhet');
  assert.equal(withStudent.get('duration_sec'), '62');
  assert.equal(withStudent.get('pianoSolo'), 'true');
  const page = U.buildForm({ file, title: 'A', durationSec: 0, pianoSolo: false });
  assert.equal(page.get('assignedTo'), null, 'Analyse page: no assignedTo');
  assert.equal(page.get('folderId'), null);
  assert.equal(U.errorMessage(400, { error: 'assignedTo_invalid' }), 'Élève introuvable : morceau non envoyé.');
});
