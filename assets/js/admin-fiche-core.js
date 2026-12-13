/* ─── Fiche élève (admin) : « Théorie couverte » et « Quiz » ───
 * Théorie : notions des séances publiées (ligne NOTIONS), nombre de cours
 * où chacune apparaît, triées par fréquence puis par nom ; pastille cliquable
 * vers la fiche Notions quand elle existe.
 * Quiz : résumé lecture seule de GET /api/quiz/admin/list?slug=.
 */
(function (root) {
  'use strict';

  var MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  var MODES = [
    ['notes', 'Notes'], ['intervals', 'Intervalles'], ['chords', 'Accords'],
    ['scales', 'Gammes'], ['progressions', 'Progressions']
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function num(x) { return x.toFixed(1).replace('.', ','); }

  // seances: [{ notions: [id…] }] ; notionsById: Map | object id → { name, fiche }
  function theoryCounts(seances, notionsById) {
    var get = function (id) {
      if (!notionsById) return null;
      return typeof notionsById.get === 'function' ? notionsById.get(id) : notionsById[id];
    };
    var counts = {};
    (seances || []).forEach(function (s) {
      var seen = {};
      (s && s.notions || []).forEach(function (x) {
        var id = typeof x === 'string' ? x : x && x.id;
        if (!id || seen[id]) return;
        seen[id] = true;
        counts[id] = (counts[id] || 0) + 1;
      });
    });
    return Object.keys(counts).map(function (id) {
      var n = get(id);
      return { id: id, name: n && n.name ? n.name : id, fiche: !!(n && n.fiche), count: counts[id] };
    }).sort(function (a, b) {
      return b.count - a.count || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    });
  }

  function theoryHtml(list, slug) {
    if (!list.length) return '<p class="empty-note">Aucune notion pour l’instant.</p>';
    return '<div class="th-pills">' + list.map(function (t) {
      var inner = '<span class="th-name">' + esc(t.name) + '</span><span class="th-count">' + t.count + '</span>';
      var label = t.name + ' : ' + t.count + ' cours';
      return t.fiche
        ? '<a class="th-pill is-link" href="/notions?eleve=' + encodeURIComponent(slug) + '&amp;fiche=' + encodeURIComponent(t.id) +
          '" target="_blank" rel="noopener" title="' + esc(label + ' · ouvrir la fiche') + '">' + inner + '</a>'
        : '<span class="th-pill" title="' + esc(label) + '">' + inner + '</span>';
    }).join('') + '</div>';
  }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  // data : entrée data[slug] de l'API (ou null) → résumé
  function quizSummary(data) {
    var sessions = (data && Array.isArray(data.sessions)) ? data.sessions : [];
    var score10 = function (s) { var t = Number(s.total) || 10; return (Number(s.score) || 0) / t * 10; };
    if (!sessions.length) return { total: 0, avg: null, byMode: [], last: null };
    var sum = 0, last = 0, per = {};
    sessions.forEach(function (s) {
      var v = score10(s);
      sum += v;
      if ((s.ts || 0) > last) last = s.ts || 0;
      var m = s.mode || 'autre';
      (per[m] = per[m] || { sum: 0, count: 0 }).sum += v;
      per[m].count++;
    });
    var byMode = [];
    MODES.forEach(function (m) {
      if (per[m[0]]) byMode.push({ mode: m[0], label: m[1], count: per[m[0]].count, avg: per[m[0]].sum / per[m[0]].count });
    });
    Object.keys(per).forEach(function (k) {
      if (!MODES.some(function (m) { return m[0] === k; })) byMode.push({ mode: k, label: k, count: per[k].count, avg: per[k].sum / per[k].count });
    });
    return { total: sessions.length, avg: sum / sessions.length, byMode: byMode, last: last || null };
  }

  function quizHtml(sum) {
    if (!sum || !sum.total) return '<p class="empty-note">Aucun quiz fait.</p>';
    return '<div class="qz-stats">' +
        '<div class="qz-stat"><span class="qz-val">' + sum.total + '</span><span class="qz-lbl">' + (sum.total > 1 ? 'essais' : 'essai') + '</span></div>' +
        '<div class="qz-stat"><span class="qz-val">' + num(sum.avg) + '<small>/10</small></span><span class="qz-lbl">moyenne</span></div>' +
        '<div class="qz-stat"><span class="qz-val qz-date">' + esc(fmtDate(sum.last)) + '</span><span class="qz-lbl">dernier essai</span></div>' +
      '</div>' +
      '<ul class="qz-modes">' + sum.byMode.map(function (m) {
        return '<li><span>' + esc(m.label) + '</span><span class="qz-mode-val">' + num(m.avg) + '/10 · ' + m.count + ' essai' + (m.count > 1 ? 's' : '') + '</span></li>';
      }).join('') + '</ul>';
  }

  root.MHFicheCore = {
    theoryCounts: theoryCounts, theoryHtml: theoryHtml,
    quizSummary: quizSummary, quizHtml: quizHtml, fmtDate: fmtDate
  };
})(typeof window !== 'undefined' ? window : globalThis);
