/* ─── Native booking screen (maquette « Réservation A » + « B ») ───
 * Opened by « Réserver » / « Changer » on the home page (index.html).
 * Screen A: habitual slot + 4 nearest + « Voir tous les créneaux ».
 * Screen B: 21-day strip, 3-column time grid (taken = crossed out), « Jour suivant ».
 * A bottom sheet confirms, then shows « C'est réservé ».
 * Times in the student's zone: the « fuseau » set in the admin (status.tz),
 * else the browser zone; « heure de Montréal : … » when different.
 * Falls back to Koalendar (koalendarToggle) when BOOKING_MODE=koalendar or
 * when Google is not configured.
 * Needs: MHBooking (booking-core.js), MHCours.escapeHtml (cours-core.js).
 */
var MHBookingUI = (function () {
  'use strict';

  var B = window.MHBooking;
  var esc = function (s) { return window.MHCours.escapeHtml(s); };
  var st = {
    status: null, statusPromise: null, slug: null,
    slots: [], taken: [], days: [], view: 'A', dayIndex: 0,
    sel: null, phase: 'idle', dry: null, error: '', loading: false, opener: null,
    onDone: null, fallback: null
  };
  var viewTz = B.browserTz();

  // ── Status (prefetched with the dashboard) ──
  function prefetch(slug) {
    st.slug = slug;
    st.statusPromise = fetch('/api/booking/status', { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) { st.status = j; viewTz = zoneOf(j); return j; });
    return st.statusPromise;
  }

  // The student's « fuseau » (admin) wins over the browser zone.
  function zoneOf(s) { return s && s.tz && B.validTz(s.tz) ? s.tz : B.browserTz(); }

  function isNative(s) { return !!(s && s.ok && s.mode === 'native' && s.configured); }

  // ── Open / close ──
  function open(opener, opts) {
    opts = opts || {};
    st.opener = opener || null;
    st.onDone = opts.onDone || null;
    st.fallback = opts.fallback || null;
    var p = st.statusPromise || prefetch(st.slug);
    p.then(function (s) {
      if (!isNative(s)) { if (st.fallback) st.fallback(opener); return; }
      st.view = 'A'; st.sel = null; st.phase = 'idle'; st.error = ''; st.dry = null;
      mount();
      loadSlots();
    });
  }

  function close() {
    var el = document.getElementById('bk-screen');
    if (el) el.remove();
    document.body.classList.remove('bk-open');
    document.removeEventListener('keydown', onKey);
    var done = st.phase === 'done';
    st.sel = null; st.phase = 'idle';
    if (st.opener && st.opener.focus) st.opener.focus();
    if (done) {
      var cb = st.onDone;
      prefetch(st.slug).then(function () { if (cb) cb(); });
    }
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    if (st.sel && st.phase !== 'busy' && st.phase !== 'done') { clearSel(); return; }
    close();
  }

  function mount() {
    var el = document.getElementById('bk-screen');
    if (!el) {
      el = document.createElement('div');
      el.id = 'bk-screen';
      el.className = 'bk-screen';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-labelledby', 'bk-title');
      document.body.appendChild(el);
      document.body.classList.add('bk-open');
      document.addEventListener('keydown', onKey);
      el.addEventListener('click', onClick);
    }
    render();
    var first = el.querySelector('.bk-back');
    if (first) first.focus();
  }

  function loadSlots() {
    st.loading = true; st.error = '';
    render();
    return fetch('/api/booking/slots', { credentials: 'include' })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j }; });
      })
      .then(function (res) {
        st.loading = false;
        if (res.status === 503 && st.fallback) { var o = st.opener; close(); st.fallback(o); return; }
        if (!res.ok) { st.error = B.errorMessage(res.j && res.j.error); render(); return; }
        st.slots = res.j.slots || [];
        st.taken = res.j.taken || [];
        st.days = B.buildDays(st.slots, st.taken, Date.now(), viewTz, 21);
        var firstFree = 0;
        for (var i = 0; i < st.days.length; i++) { if (st.days[i].free) { firstFree = i; break; } }
        st.dayIndex = firstFree;
        render();
      })
      .catch(function () {
        st.loading = false;
        st.error = B.errorMessage('calendar_unavailable');
        render();
      });
  }

  // ── Rendering ──
  function kicker() {
    var s = st.status || {};
    var t = s.target || {};
    if (t.kind === 'cours') return 'Session ' + t.session + ' · cours ' + t.cours + ' sur ' + (t.total || 8) + ' · 1 h 30';
    return 'Cours de piano · 1 h 30';
  }

  function zoneLine() {
    return 'Heures affichées à ton heure (' + esc(B.zoneLabel(viewTz)) + ') · 1 h 30 de cours';
  }

  function slotLabel(s) { return B.fmtTime(s.start, viewTz); }

  function render() {
    var el = document.getElementById('bk-screen');
    if (!el) return;
    var s = st.status || {};
    var changing = !!s.booked;
    var html = '<div class="bk-inner">' +
      '<header class="bk-head">' +
        '<button type="button" class="bk-back press" data-act="' + (st.view === 'B' ? 'toA' : 'close') + '">‹ ' + (st.view === 'B' ? 'Suggestions' : 'Accueil') + '</button>' +
        '<span class="bk-lbl">' + esc(kicker()) + '</span>' +
        '<h1 class="bk-title" id="bk-title">' + (changing ? 'Change ton créneau' : 'Choisis ton créneau') + '</h1>' +
        (changing && s.booked_start
          ? '<span class="bk-current">Actuellement : ' + esc(B.fmtDayLong(s.booked_start, viewTz) + ' · ' + B.fmtTime(s.booked_start, viewTz)) + '</span>'
          : '') +
      '</header>';

    if (changing && s.can_change === false) {
      html += '<div class="bk-body"><p class="bk-msg">' + esc(B.errorMessage('too_late_to_change')) + '</p></div>';
    } else if (st.loading) {
      html += '<div class="bk-body" aria-busy="true"><div class="bk-skel"></div><div class="bk-skel"></div><div class="bk-skel short"></div></div>';
    } else if (st.error && !st.sel) {
      html += '<div class="bk-body"><p class="bk-msg" role="alert">' + esc(st.error) + '</p>' +
        '<button type="button" class="bk-ghost press" data-act="reload">Réessayer</button></div>';
    } else if (!st.slots.length) {
      html += '<div class="bk-body"><p class="bk-msg">Aucun créneau libre dans les 3 prochaines semaines. Écris-moi sur Telegram.</p></div>';
    } else if (st.view === 'A') {
      html += renderA();
    } else {
      html += renderB();
    }
    html += '</div>' + renderSheet();
    el.innerHTML = html;
    if (st.view === 'B') {
      var on = el.querySelector('.bk-day[aria-pressed="true"]');
      if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  function renderA() {
    var s = st.status || {};
    var habit = B.habitualSlot(s.reference, st.slots);
    var near = B.nearest(st.slots, viewTz, 4);
    var html = '<div class="bk-body">';
    if (habit) {
      var dst = B.dstNotice(habit.start, s.reference, viewTz);
      html += '<section class="bk-habit">' +
        '<span class="bk-lbl bk-lbl--gold">Ton créneau habituel</span>' +
        '<span class="bk-habit-when">' + esc(B.fmtDayLong(habit.start, viewTz) + ' · ' + slotLabel(habit)) + '</span>' +
        '<span class="bk-habit-sub">Même jour et même heure que ton dernier cours' +
          (B.montrealNote(habit.start, viewTz) ? ' · ' + esc(B.montrealNote(habit.start, viewTz)) : '') + '</span>' +
        (dst ? '<span class="bk-dst">' + esc(dst) + '</span>' : '') +
        '<button type="button" class="bk-gold press" data-act="pick" data-start="' + esc(habit.start) + '">Réserver en 1 clic</button>' +
      '</section>';
    }
    html += '<span class="bk-lbl bk-lbl--pad">Les plus proches</span><div class="bk-list">';
    near.forEach(function (n) {
      var on = st.sel && st.sel.start === n.start;
      var note = B.montrealNote(n.start, viewTz);
      html += '<button type="button" class="bk-row press' + (on ? ' is-on' : '') + '" data-act="pick" data-start="' + esc(n.start) + '">' +
        '<span class="bk-row-day">' + esc(B.fmtDayLong(n.start, viewTz)) +
          (n.late ? '<small class="bk-late">tard chez toi</small>' : '') +
          (note ? '<small>' + esc(note) + '</small>' : '') + '</span>' +
        '<span class="bk-row-t">' + esc(slotLabel(n)) + '</span></button>';
    });
    html += '</div>' +
      '<button type="button" class="bk-ghost press" data-act="toB">Voir tous les créneaux</button>' +
      '<span class="bk-foot">' + zoneLine() + '</span></div>';
    return html;
  }

  function renderB() {
    var day = st.days[st.dayIndex] || st.days[0];
    var html = '<div class="bk-strip-head"><span class="bk-month">' + esc(B.monthTitle(day.key)) + '</span>' +
      '<span class="bk-zone">Ton heure : ' + esc(B.zoneLabel(viewTz)) + '</span></div>' +
      '<div class="bk-strip" role="group" aria-label="Jours">';
    st.days.forEach(function (d, i) {
      var on = i === st.dayIndex;
      html += '<button type="button" class="bk-day press' + (d.free ? '' : ' is-full') + '" aria-pressed="' + on + '" data-act="day" data-i="' + i + '"' +
        ' aria-label="' + esc(d.long + (d.free ? ', ' + d.free + ' créneau' + (d.free > 1 ? 'x' : '') : ', complet')) + '">' +
        '<span class="bk-day-dow">' + esc(d.dow) + '</span><span class="bk-day-n">' + d.d + '</span>' +
        (d.free ? '<span class="bk-dot" aria-hidden="true"></span>' : '<span class="bk-full" aria-hidden="true">complet</span>') +
      '</button>';
    });
    html += '</div><div class="bk-body bk-body--b">' +
      '<div class="bk-day-head"><span class="bk-day-long">' + esc(day.long) + '</span>' +
      '<span class="bk-day-cnt">' + (day.free ? day.free + ' créneau' + (day.free > 1 ? 'x' : '') : 'complet') + '</span></div>';
    if (day.blocks.length) {
      html += '<div class="bk-grid">';
      day.blocks.forEach(function (b) {
        var on = st.sel && st.sel.start === b.start;
        if (b.free) {
          html += '<button type="button" class="bk-cell press' + (on ? ' is-on' : '') + '" data-act="pick" data-start="' + esc(b.start) + '"' +
            (on ? ' aria-pressed="true"' : '') + '>' + esc(B.fmtTime(b.start, viewTz)) + '</button>';
        } else {
          html += '<button type="button" class="bk-cell is-taken" disabled aria-label="' + esc(B.fmtTime(b.start, viewTz)) + ', pris">' +
            esc(B.fmtTime(b.start, viewTz)) + '</button>';
        }
      });
      html += '</div>';
    } else {
      html += '<p class="bk-msg">Pas de cours ce jour-là.</p>';
    }
    if (st.dayIndex < st.days.length - 1) {
      html += '<button type="button" class="bk-next press" data-act="nextDay">Jour suivant ›</button>';
    }
    html += '<span class="bk-foot">Les heures barrées sont déjà prises. ' + zoneLine() + '</span></div>';
    return html;
  }

  function renderSheet() {
    if (!st.sel) return '';
    var s = st.sel;
    var long = B.fmtDayLong(s.start, viewTz) + ' · ' + B.fmtTime(s.start, viewTz);
    var range = B.fmtRange(s.start, s.end, viewTz);
    var note = B.montrealNote(s.start, viewTz);
    var html = '<div class="bk-scrim" data-act="' + (st.phase === 'done' ? 'close' : 'clear') + '"></div>' +
      '<div class="bk-sheet" role="region" aria-live="polite" aria-label="Ton cours">';
    if (st.phase === 'done') {
      html += '<div class="bk-done"><span class="bk-check" aria-hidden="true">✓</span>' +
        '<div class="bk-done-text"><span class="bk-done-title">C’est réservé</span>' +
        '<span class="bk-sub">' + esc(B.fmtDayLong(s.start, viewTz) + ' · ' + range) + '</span></div></div>' +
        (note ? '<span class="bk-sub">' + esc(note) + '</span>' : '') +
        (st.dry && st.dry.shift_weeks ? '<span class="bk-warn">' + esc(shiftText(st.dry.shift_weeks, true)) + '</span>' : '') +
        '<span class="bk-sub bk-sub--lh">' + (st.mailSent ? 'Un mail avec l’invitation pour ton agenda arrive. ' : '') +
        'Tu peux changer jusqu’à 24 h avant.</span>' +
        '<button type="button" class="bk-ghost bk-ghost--solid press" data-act="close">Retour à l’accueil</button>';
    } else {
      var dst = B.dstNotice(s.start, (st.status || {}).reference, viewTz);
      html += '<span class="bk-lbl">Ton cours</span>' +
        '<span class="bk-sheet-when">' + esc(long) + '</span>' +
        '<span class="bk-sub">' + esc(range) + ' · ton heure (' + esc(B.zoneLabel(viewTz)) + ') · cours en visio</span>' +
        (note ? '<span class="bk-sub bk-sub--mtl">' + esc(note) + '</span>' : '') +
        (dst ? '<span class="bk-dst">' + esc(dst) + '</span>' : '') +
        (st.dry && st.dry.shift_weeks ? '<span class="bk-warn">' + esc(shiftText(st.dry.shift_weeks, false)) + '</span>' : '') +
        (st.error ? '<span class="bk-err" role="alert">' + esc(st.error) + '</span>' : '') +
        '<div class="bk-actions">' +
          '<button type="button" class="bk-cancel press" data-act="clear">Annuler</button>' +
          '<button type="button" class="bk-gold bk-gold--grow press" data-act="confirm"' +
            (st.phase === 'busy' || st.phase === 'checking' || st.phase === 'blocked' ? ' disabled' : '') + '>' +
            (st.phase === 'busy' ? 'Réservation…' : st.phase === 'checking' ? 'Vérification…' : (st.status && st.status.booked ? 'Déplacer ici' : 'Réserver ce créneau')) +
          '</button>' +
        '</div>';
    }
    return html + '</div>';
  }

  function shiftText(weeks, done) {
    var w = weeks === 1 ? 'd’une semaine' : 'de ' + weeks + ' semaines';
    return done ? 'Tes cours suivants ont été décalés ' + w + '.' : 'Tes cours suivants seront décalés ' + w + '.';
  }

  // ── Actions ──
  function findSlot(start) {
    for (var i = 0; i < st.slots.length; i++) if (st.slots[i].start === start) return st.slots[i];
    return null;
  }

  function pick(start) {
    var slot = findSlot(start);
    if (!slot) return;
    st.sel = slot; st.phase = 'checking'; st.error = ''; st.dry = null; st.mailSent = false;
    render();
    focusSheet();
    post({ start: slot.start, dryRun: true }).then(function (res) {
      if (!st.sel || st.sel.start !== slot.start) return;
      if (res.ok) { st.dry = res.j; st.phase = 'ready'; }
      else { st.error = B.errorMessage(res.j && res.j.error); st.phase = 'blocked'; }
      render();
      focusSheet();
    });
  }

  function confirm() {
    if (!st.sel || st.phase !== 'ready') return;
    st.phase = 'busy'; st.error = '';
    render();
    post({ start: st.sel.start, tz: viewTz }).then(function (res) {
      if (res.ok) {
        st.phase = 'done';
        st.mailSent = !!(res.j && res.j.mail);
        if (res.j && typeof res.j.shift_weeks === 'number') st.dry = { shift_weeks: res.j.shift_weeks };
        render();
        focusSheet();
        return;
      }
      var code = res.j && res.j.error;
      st.error = B.errorMessage(code);
      st.phase = 'blocked';
      render();
      if (code === 'slot_taken') {
        // Refresh the grid behind the sheet; the taken slot disappears.
        var keep = st.error;
        loadSlots().then(function () { st.error = keep; render(); });
      }
    });
  }

  function post(body) {
    return fetch('/api/booking/book', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; });
    }).catch(function () { return { ok: false, j: { error: 'calendar_unavailable' } }; });
  }

  function clearSel() {
    st.sel = null; st.phase = 'idle'; st.error = ''; st.dry = null;
    render();
  }

  function focusSheet() {
    var el = document.querySelector('#bk-screen .bk-sheet button:not([disabled])');
    if (el) el.focus();
  }

  function onClick(e) {
    var t = e.target.closest('[data-act]');
    if (!t || t.disabled) return;
    var act = t.getAttribute('data-act');
    if (act === 'close') close();
    else if (act === 'toB') { st.view = 'B'; render(); }
    else if (act === 'toA') { st.view = 'A'; render(); }
    else if (act === 'reload') loadSlots();
    else if (act === 'day') { st.dayIndex = +t.getAttribute('data-i'); render(); }
    else if (act === 'nextDay') { st.dayIndex = Math.min(st.dayIndex + 1, st.days.length - 1); render(); }
    else if (act === 'pick') pick(t.getAttribute('data-start'));
    else if (act === 'clear') { if (st.phase !== 'busy') clearSel(); }
    else if (act === 'confirm') confirm();
  }

  return {
    prefetch: prefetch, open: open, close: close,
    status: function () { return st.status; },
    viewTz: function () { return viewTz; },
    isNative: function () { return isNative(st.status); }
  };
})();
