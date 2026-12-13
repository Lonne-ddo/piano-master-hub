/* ─── Envoi d'un morceau dans Analyse (partagé) ───
 * Utilisé par la page Analyse (admin/analyse.html) et par la carte
 * « Analyse » de la fiche élève (admin/eleves.html).
 *   MHAnalyseUpload.send(file, { title, pianoSolo, folderId, assignedTo }, cb)
 *     → contrôle du fichier, durée, POST /api/analyse/upload (XHR, progression).
 *     cb.onProgress(pct, label) · cb.onSuccess(resp) · cb.onError(message)
 *   MHAnalyseUpload.poll(id, predictionId, cb)
 *     → attend la séparation des pistes (multipiste) : cb.onDone('success'|'failed'|'timeout', detail)
 */
(function (root) {
  'use strict';

  var MAX_SIZE_BYTES = 100 * 1024 * 1024; // 100 Mo
  var MAX_DURATION_S = 30 * 60;
  var ALLOWED_MIME = new Set([
    // Audio
    'audio/mpeg', 'audio/mp3',
    'audio/wav', 'audio/x-wav',
    'audio/x-m4a', 'audio/mp4', 'audio/aac',
    'audio/flac', 'audio/x-flac',
    // Vidéo (audio extrait à la lecture/séparation)
    'video/mp4', 'video/quicktime', 'video/webm'
  ]);
  var ACCEPT = 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/x-m4a,audio/mp4,audio/aac,audio/flac,audio/x-flac,video/mp4,video/quicktime,video/webm';
  var POLL_MS = 5000;
  var POLL_MAX_TRIES = 120; // 10 min
  var pollHandles = {};     // id → setInterval handle

  // Titre optionnel : sinon le nom du fichier (sans extension)
  function titleFor(file, typed) {
    var t = String(typed || '').trim();
    if (!t) t = String((file && file.name) || '').replace(/\.[^.]+$/, '').trim();
    return t || 'Analyse sans titre';
  }

  function isVideoFile(file) { return String((file && file.type) || '').indexOf('video/') === 0; }

  // '' si le fichier est acceptable, sinon le message à afficher.
  function checkFile(file) {
    if (!file) return 'Aucun fichier';
    if (!ALLOWED_MIME.has(file.type)) return 'Type non supporté : ' + (file.type || 'inconnu');
    if (file.size > MAX_SIZE_BYTES) {
      return isVideoFile(file)
        ? 'Vidéo trop lourde (100 Mo maximum) : exporte en 1080p ou compresse-la.'
        : 'Fichier trop lourd (100 Mo maximum).';
    }
    return '';
  }

  function readMediaDuration(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var audio = document.createElement('audio');
      audio.preload = 'metadata';
      audio.onloadedmetadata = function () {
        var d = Number.isFinite(audio.duration) ? audio.duration : 0;
        URL.revokeObjectURL(url);
        resolve(d);
      };
      audio.onerror = function () { URL.revokeObjectURL(url); reject(new Error('metadata_failed')); };
      audio.src = url;
    });
  }

  // Champs du formulaire multipart (assignedTo : slug de l'élève, optionnel)
  function buildForm(o) {
    var fd = new FormData();
    fd.append('file', o.file);
    fd.append('title', o.title);
    fd.append('duration_sec', String(Math.round(o.durationSec || 0)));
    fd.append('filename', o.file.name);
    fd.append('pianoSolo', o.pianoSolo ? 'true' : 'false');
    if (o.folderId) fd.append('folderId', o.folderId);
    if (o.assignedTo) fd.append('assignedTo', o.assignedTo);
    return fd;
  }

  function errorMessage(status, resp) {
    // 413 : message du serveur, ou refus en amont (corps > 100 Mo) sans JSON
    if (status === 413) return resp.message || 'Fichier trop lourd (100 Mo maximum) : pour une vidéo, exporte en 1080p ou compresse-la.';
    if (resp.error === 'assignedTo_invalid') return 'Élève introuvable : morceau non envoyé.';
    if (resp.error === 'monthly_cap_reached') return 'Plafond mensuel de séparations atteint (' + (resp.cap || 20) + ') : choisis « Piano solo ».';
    return 'Erreur upload : ' + (resp.error || ('HTTP ' + status));
  }

  // Contrôle + durée + envoi. Résout { ok, resp } ou { ok: false, message }.
  function send(file, opts, cb) {
    opts = opts || {}; cb = cb || {};
    var bad = checkFile(file);
    if (bad) { if (cb.onError) cb.onError(bad); return Promise.resolve({ ok: false, message: bad }); }
    var title = titleFor(file, opts.title);
    var pianoSolo = !!opts.pianoSolo;
    var kind = pianoSolo ? 'upload single' : 'upload multitrack';
    return readMediaDuration(file).catch(function () { return 0; }).then(function (durationSec) {
      if (durationSec > MAX_DURATION_S) {
        var msg = 'Audio trop long (max 30 min)';
        if (cb.onError) cb.onError(msg);
        return { ok: false, message: msg };
      }
      return new Promise(function (resolve) {
        var xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/analyse/upload', true);
        xhr.withCredentials = true;
        if (cb.onProgress) cb.onProgress(0, '0% — ' + kind);
        xhr.upload.addEventListener('progress', function (e) {
          if (!e.lengthComputable || !cb.onProgress) return;
          var pct = (e.loaded / e.total) * 100;
          cb.onProgress(pct, pct.toFixed(0) + '% — ' + kind);
        });
        xhr.addEventListener('load', function () {
          var resp;
          try { resp = JSON.parse(xhr.responseText); } catch (e) { resp = { error: 'invalid_json' }; }
          if (xhr.status >= 200 && xhr.status < 300 && resp.ok) {
            if (cb.onProgress) cb.onProgress(100, pianoSolo ? '100% — single OK' : '100% — séparation Demucs lancée');
            if (cb.onSuccess) cb.onSuccess(resp, { pianoSolo: pianoSolo, title: title });
            resolve({ ok: true, resp: resp });
          } else {
            var m = errorMessage(xhr.status, resp);
            if (cb.onError) cb.onError(m, xhr.status);
            resolve({ ok: false, message: m });
          }
        });
        xhr.addEventListener('error', function () {
          var m = 'Erreur réseau pendant l\'upload';
          if (cb.onError) cb.onError(m, 0);
          resolve({ ok: false, message: m });
        });
        xhr.send(buildForm({
          file: file, title: title, durationSec: durationSec, pianoSolo: pianoSolo,
          folderId: opts.folderId || '', assignedTo: opts.assignedTo || ''
        }));
      });
    });
  }

  // Séparation des pistes (multipiste en attente) → success | failed | timeout
  function poll(id, predictionId, cb) {
    cb = cb || {};
    if (pollHandles[id]) return false; // déjà en cours
    var tries = 0;
    function stop(status, detail) {
      clearInterval(pollHandles[id]); delete pollHandles[id];
      if (cb.onDone) cb.onDone(status, detail || '');
    }
    pollHandles[id] = setInterval(function () {
      tries++;
      if (tries > POLL_MAX_TRIES) { stop('timeout'); return; }
      fetch('/api/analyse/status?id=' + encodeURIComponent(id) + '&predictionId=' + encodeURIComponent(predictionId),
        { credentials: 'same-origin' })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { r: r, j: j }; }); })
        .then(function (x) {
          if (!x.r.ok) return;
          if (x.j.status === 'success') stop('success');
          else if (x.j.status === 'failed') stop('failed', x.j.detail);
          // pending : on continue
        })
        .catch(function () { /* silencieux, on continue */ });
    }, POLL_MS);
    return true;
  }

  function isPolling(id) { return !!pollHandles[id]; }

  // Reprend le suivi des morceaux multipiste encore en attente.
  function resume(items, cb) {
    (items || []).forEach(function (v) {
      if (v.type === 'multitrack' && v.status === 'pending' && v.replicateId && !pollHandles[v.id]) {
        poll(v.id, v.replicateId, { onDone: function (s, d) { if (cb && cb.onDone) cb.onDone(v, s, d); } });
      }
    });
  }

  root.MHAnalyseUpload = {
    MAX_SIZE_BYTES: MAX_SIZE_BYTES, MAX_DURATION_S: MAX_DURATION_S, ALLOWED_MIME: ALLOWED_MIME, ACCEPT: ACCEPT,
    titleFor: titleFor, checkFile: checkFile, readMediaDuration: readMediaDuration, buildForm: buildForm,
    errorMessage: errorMessage, send: send, poll: poll, isPolling: isPolling, resume: resume
  };
})(typeof window !== 'undefined' ? window : globalThis);
