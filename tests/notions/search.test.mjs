// Notions search (assets/js/notions-search.js) on the real data:
// name, then keywords, then fiche text; accents and case ignored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

globalThis.window = globalThis;
await import('../../assets/js/notions-search.js');
const S = globalThis.MHNotionsSearch;

const root = new URL('../../data/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('notions.json', root), 'utf8'));
const fiches = readdirSync(new URL('fiches/', root)).map((f) => JSON.parse(readFileSync(new URL('fiches/' + f, root), 'utf8')));
const text = S.buildTextIndex(fiches);
const ids = (q, t = text) => S.search(index, q, 'all', t).map((h) => h.notion.id);

test('Drop 2: in the index right after Voicing, with its fiche', () => {
  const i = index.notions.findIndex((n) => n.id === 'voicing');
  assert.deepEqual(index.notions[i + 1], { id: 'drop-2', name: 'Drop 2', family: 'accords-harmonie', fiche: true, keywords: ['drop', 'drop 2', 'voicing ouvert'] });
  const f = fiches.find((x) => x.id === 'drop-2');
  assert.equal(f.title, 'Drop 2');
  assert.deepEqual(f.keyboard.options.map((o) => o.notes), [['C4', 'D4', 'E4', 'G4'], ['E3', 'C4', 'D4', 'G4']]);
  assert.ok(fiches.find((x) => x.id === 'voicing').related.includes('drop-2'));
});

test('« drop », « Drop 2 », « drop2 », « DROP » find Drop 2 first', () => {
  for (const q of ['drop', 'Drop 2', 'drop2', 'DROP', '  drop  ']) assert.equal(ids(q)[0], 'drop-2', q);
});

test('a word only in a fiche finds it, ranked as fiche text', () => {
  const hits = S.search(index, 'Cadd9', 'all', text);
  assert.deepEqual(hits.map((h) => h.notion.id), ['accords-enrichis-add9-9-11-13']);
  assert.equal(hits[0].rank, S.RANK_TEXT);
  assert.deepEqual(ids('cadd9', null), [], 'fiche text not loaded yet: no hit');
});

test('order: name, then keywords, then fiche text', () => {
  const hits = S.search(index, 'voicing', 'all', text);
  assert.equal(hits[0].notion.id, 'voicing');
  assert.equal(hits[0].rank, S.RANK_NAME);
  const drop = hits.find((h) => h.notion.id === 'drop-2');
  assert.equal(drop.rank, S.RANK_KEYWORD, '« voicing ouvert » keyword');
  const ranks = hits.map((h) => h.rank);
  assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b));
  // Keywords, accents ignored.
  assert.equal(ids('demi diminue')[0], 'demi-diminue-m7b5');
  assert.equal(ids('Extensions')[0], 'accords-enrichis-add9-9-11-13');
  assert.ok(ids('shell').includes('shells-3e-7e'));
});

test('empty query: the full list, unchanged', () => {
  assert.deepEqual(ids(''), index.notions.map((n) => n.id));
  assert.deepEqual(ids('   '), index.notions.map((n) => n.id));
  assert.deepEqual(S.search(index, '', 'oreille', text).map((h) => h.notion.id),
    index.notions.filter((n) => n.family === 'oreille').map((n) => n.id));
});

test('no regression on « renversement », « triton », « gamme »', () => {
  const fam = (n) => { const f = index.families.find((x) => x.id === n.family); return S.normalize(f.name + ' ' + f.short); };
  for (const q of ['renversement', 'triton', 'gamme']) {
    const before = index.notions.filter((n) => S.normalize(n.name).includes(q) || fam(n).includes(q)).map((n) => n.id);
    const now = ids(q);
    for (const id of before) assert.ok(now.includes(id), q + ' → ' + id);
    assert.ok(before.includes(now[0]), q + ': a name match comes first');
  }
  assert.equal(ids('renversement')[0], 'renversements');
  assert.equal(ids('triton')[0], 'triton');
  assert.equal(ids('gamme')[0], 'gamme-majeure');
});
