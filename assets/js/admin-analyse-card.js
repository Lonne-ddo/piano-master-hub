/* ─── Fiche élève (admin) : carte « Analyse » ───
 * Morceaux assignés à l'élève (titre, ♪ audio / ▶ vidéo, date, statut,
 * « Ouvrir dans Analyse ») + formulaire « Ajouter un morceau » (même
 * champs que la page Analyse). L'envoi passe par MHAnalyseUpload.
 * Handlers inline (admin/eleves.html) : toggleAnalyseForm, submitAnalyseUpload,
 * setAnalyseVideoVisible.
 */
(function (root) {
  'use strict';

  var MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  // Morceaux assignés à l'élève, le plus récent d'abord.
  function forStudent(items, slug) {
    return (items || []).filter(function (v) {
      return Array.isArray(v.assignedTo) && v.assignedTo.indexOf(slug) !== -1;
    }).sort(function (a, b) { return (b.uploadedAt || 0) - (a.uploadedAt || 0); });
  }

  // L'élève voit le morceau quand le traitement est terminé (status success).
  function status(v) {
    if (v.status === 'failed') return { cls: 'is-failed', label: 'Échec du traitement' };
    if (v.status === 'pending') return { cls: 'is-pending', label: 'Séparation des pistes en cours…' };
    return { cls: 'is-ready', label: 'Prêt · visible par l’élève' };
  }

  function rowHtml(v) {
    var st = status(v);
    var video = !!v.hasVideo;
    return '<li class="an-row">' +
      '<span class="an-kind" aria-label="' + (video ? 'Vidéo' : 'Audio') + '">' + (video ? '▶' : '♪') + '</span>' +
      '<span class="an-text">' +
        '<span class="an-title">' + esc(v.title || 'Sans titre') + '</span>' +
        '<span class="an-meta"><span class="sc-date">' + esc(fmtDate(v.uploadedAt)) + '</span>' +
          '<span class="an-status ' + st.cls + '">' + esc(st.label) + '</span></span>' +
        (video
          ? '<label class="an-video"><input type="checkbox" role="switch"' + (v.videoVisible ? ' checked' : '') +
            ' onchange="setAnalyseVideoVisible(\'' + esc(v.id) + '\', this.checked, this)"> Vidéo visible pour l’élève</label>'
          : '') +
      '</span>' +
      '<a class="sc-btn an-open" href="/admin/analyse?id=' + encodeURIComponent(v.id) + '">Ouvrir dans Analyse</a>' +
    '</li>';
  }

  function listHtml(items, slug) {
    var mine = forStudent(items, slug);
    if (!mine.length) return '<p class="empty-note">Aucun morceau assigné pour l’instant.</p>';
    return '<ul class="sc-list an-list">' + mine.map(rowHtml).join('') + '</ul>';
  }

  // state : { formOpen, folders: [{id,name}], sending, pct, label, error }
  function formHtml(sid, state) {
    var folders = state.folders || [];
    return '<form class="an-form" onsubmit="event.preventDefault(); submitAnalyseUpload(\'' + esc(sid) + '\')">' +
      '<label class="an-field">Fichier<input type="file" id="anFile" required accept="' +
        esc(root.MHAnalyseUpload ? root.MHAnalyseUpload.ACCEPT : '') + '"></label>' +
      '<label class="an-field">Titre<input type="text" id="anTitle" maxlength="200" placeholder="Optionnel — sinon nom du fichier"></label>' +
      '<fieldset class="an-field an-mode"><legend>Traitement</legend>' +
        '<label><input type="radio" name="anMode" value="solo" checked> Piano solo <em>— gratuit, instant</em></label>' +
        '<label><input type="radio" name="anMode" value="multi"> Multipiste <em>— séparation des pistes</em></label>' +
      '</fieldset>' +
      '<label class="an-field">Dossier<select id="anFolder"><option value="">Sans dossier</option>' +
        folders.map(function (f) { return '<option value="' + esc(f.id) + '">' + esc(f.name) + '</option>'; }).join('') +
      '</select></label>' +
      '<p class="an-hint">Une vidéo reste masquée pour l’élève : active « Vidéo visible pour l’élève » une fois envoyée.</p>' +
      (state.sending || state.error
        ? '<div class="an-progress' + (state.error ? ' is-error' : '') + '" role="status">' +
            '<div class="an-progress-bar"><div class="an-progress-fill" style="width:' + Math.round(state.pct || 0) + '%"></div></div>' +
            '<span>' + esc(state.error || state.label || '') + '</span></div>'
        : '') +
      '<div class="an-actions">' +
        '<button type="submit" class="sc-btn an-send"' + (state.sending ? ' disabled' : '') + '>Envoyer</button>' +
        '<button type="button" class="sc-btn" onclick="toggleAnalyseForm(\'' + esc(sid) + '\')"' + (state.sending ? ' disabled' : '') + '>Annuler</button>' +
      '</div>' +
    '</form>';
  }

  function cardHtml(sid, slug, items, state) {
    state = state || {};
    var n = forStudent(items, slug).length;
    return '<div class="card-title">🎧 Analyse <span class="sc-label">' + n + '</span>' +
        (state.formOpen ? '' : '<button type="button" class="ds-quick-btn an-add" onclick="toggleAnalyseForm(\'' + esc(sid) + '\')">Ajouter un morceau</button>') +
      '</div>' +
      (state.formOpen ? formHtml(sid, state) : '') +
      (items === null ? '<p class="empty-note">Chargement des morceaux…</p>' : listHtml(items, slug));
  }

  root.MHAnalyseCard = {
    forStudent: forStudent, status: status, fmtDate: fmtDate,
    listHtml: listHtml, formHtml: formHtml, cardHtml: cardHtml
  };
})(typeof window !== 'undefined' ? window : globalThis);
