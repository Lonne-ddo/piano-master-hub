/* ─── Recherche des notions (page /notions) ───
 * Cherche dans le nom de la notion (et de sa famille), ses « keywords »
 * (data/notions.json) et le texte de sa fiche (title, summary, essentials,
 * tips, avoid, exercise). Sans accents ni majuscules ; « drop2 » trouve
 * « Drop 2 » (espaces et tirets ignorés pour le nom et les mots-clés).
 * Ordre : nom, puis mots-clés, puis texte de fiche.
 * L'index du texte des fiches se construit une seule fois (buildTextIndex).
 */
(function (root) {
  'use strict';

  var RANK_NAME = 0, RANK_KEYWORD = 1, RANK_TEXT = 2;

  function normalize(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’‘]/g, "'");
  }
  function compact(s) { return s.replace(/[\s\-_'.]+/g, ''); }

  // Normalized text matches the normalized query (also without spaces/dashes).
  function matches(text, q, qc, loose) {
    if (!text) return false;
    if (text.indexOf(q) !== -1) return true;
    return !!(loose && qc && compact(text).indexOf(qc) !== -1);
  }

  // Searchable text of one fiche.
  function ficheText(f) {
    if (!f) return '';
    var out = [f.title, f.summary, f.avoid];
    (f.essentials || []).forEach(function (e) {
      (e.parts || []).forEach(function (p) { out.push(p.term, p.text); });
    });
    (f.tips || []).forEach(function (t) { if (t.status === 'ok') out.push(t.text); });
    (f.exercise || []).forEach(function (t) { if (t.status === 'ok') out.push(t.text); });
    return normalize(out.filter(Boolean).join(' \n '));
  }

  // { id: normalized text } from loaded fiches.
  function buildTextIndex(fiches) {
    var idx = {};
    (fiches || []).forEach(function (f) { if (f && f.id) idx[f.id] = ficheText(f); });
    return idx;
  }

  // Rank of a notion for the query, or -1. familyText: normalized family name.
  function rank(n, q, familyText, textIndex) {
    var qc = compact(q);
    if (matches(normalize(n.name), q, qc, true)) return RANK_NAME;
    if (matches(familyText || '', q, qc, false)) return RANK_KEYWORD;
    var kws = n.keywords || [];
    for (var i = 0; i < kws.length; i++) if (matches(normalize(kws[i]), q, qc, true)) return RANK_KEYWORD;
    if (textIndex && matches(textIndex[n.id] || '', q, qc, false)) return RANK_TEXT;
    return -1;
  }

  // Hits [{ notion, rank }], best rank first, index order inside a rank.
  // Empty query: every notion of the family filter, in index order.
  function search(index, query, family, textIndex) {
    var q = normalize(String(query || '').trim());
    var families = {};
    (index.families || []).forEach(function (f) { families[f.id] = normalize(f.name + ' ' + f.short); });
    var hits = [];
    (index.notions || []).forEach(function (n, i) {
      if (family && family !== 'all' && n.family !== family) return;
      var r = q ? rank(n, q, families[n.family], textIndex) : RANK_NAME;
      if (r >= 0) hits.push({ notion: n, rank: r, order: i });
    });
    hits.sort(function (a, b) { return a.rank - b.rank || a.order - b.order; });
    return hits;
  }

  root.MHNotionsSearch = {
    RANK_NAME: RANK_NAME, RANK_KEYWORD: RANK_KEYWORD, RANK_TEXT: RANK_TEXT,
    normalize: normalize, ficheText: ficheText, buildTextIndex: buildTextIndex,
    rank: rank, search: search
  };
})(typeof window !== 'undefined' ? window : globalThis);
