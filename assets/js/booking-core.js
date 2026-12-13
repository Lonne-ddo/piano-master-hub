/* ─── Booking screen logic (pure, no DOM) ─────────────────────────
 * Shared by index.html and the node tests (tests/booking/ui.test.mjs).
 * Instants are ISO strings with offset (from /api/booking/slots).
 * viewTz = the student's browser zone; the server zone is Montréal.
 * Exposes window.MHBooking (or globalThis.MHBooking).
 */
(function (root) {
  'use strict';

  var MTL = 'America/Toronto';
  var DAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  var DAYS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  var MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  var MONTHS_LONG = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  var fmtCache = {};

  function browserTz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || MTL; } catch (e) { return MTL; }
  }

  function validTz(tz) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }

  // Wall clock of an instant in a zone: { y, m, d, wd, hh, mm, key: 'YYYY-MM-DD', hm: 'HH:MM' }
  function wall(ms, tz) {
    var f = fmtCache[tz];
    if (!f) {
      f = fmtCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', weekday: 'short',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
      });
    }
    var o = {};
    f.formatToParts(new Date(ms)).forEach(function (p) { if (p.type !== 'literal') o[p.type] = p.value; });
    var out = {
      y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute,
      wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday)
    };
    out.key = o.year + '-' + o.month + '-' + o.day;
    out.hm = o.hour + ':' + o.minute;
    return out;
  }

  function ms(iso) { return typeof iso === 'number' ? iso : Date.parse(iso); }

  function fmtTime(t, tz) {
    var w = wall(ms(t), tz);
    return w.hh + ' h ' + (w.mm < 10 ? '0' : '') + w.mm;
  }
  function fmtDayLong(t, tz) {
    var w = wall(ms(t), tz);
    return DAYS[w.wd] + ' ' + w.d + ' ' + MONTHS[w.m - 1];
  }
  function fmtRange(start, end, tz) { return fmtTime(start, tz) + ' – ' + fmtTime(end, tz); }
  function monthTitle(key) {
    var p = key.split('-');
    return MONTHS_LONG[+p[1] - 1] + ' ' + p[0];
  }

  // Does the wall clock in viewTz differ from Montréal at that instant?
  function differsFromMontreal(t, viewTz) {
    if (!viewTz || viewTz === MTL) return false;
    var a = wall(ms(t), viewTz), b = wall(ms(t), MTL);
    return a.key !== b.key || a.hm !== b.hm;
  }

  // "heure de Montréal : mardi 17 h 00" (or "" when the same clock).
  function montrealNote(t, viewTz) {
    if (!differsFromMontreal(t, viewTz)) return '';
    var a = wall(ms(t), viewTz), b = wall(ms(t), MTL);
    var day = a.key !== b.key ? DAYS[b.wd].toLowerCase() + ' ' : '';
    return 'heure de Montréal : ' + day + fmtTime(t, MTL);
  }

  function addDaysKey(key, n) {
    var p = key.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return d.toISOString().slice(0, 10);
  }

  // Days strip: `count` days from today (viewTz), each with its blocks.
  // block: { start, end, free }. Sorted by start.
  function buildDays(slots, taken, now, viewTz, count) {
    count = count || 21;
    var today = wall(now, viewTz).key;
    var days = [], byKey = {};
    for (var i = 0; i < count; i++) {
      var key = addDaysKey(today, i);
      var p = key.split('-');
      var wd = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
      var day = { key: key, d: +p[2], m: +p[1], wd: wd, dow: DAYS_SHORT[wd],
        long: DAYS[wd] + ' ' + (+p[2]) + ' ' + MONTHS[+p[1] - 1], blocks: [], free: 0 };
      days.push(day); byKey[key] = day;
    }
    function add(list, free) {
      (list || []).forEach(function (s) {
        var day = byKey[wall(ms(s.start), viewTz).key];
        if (!day) return;
        day.blocks.push({ start: s.start, end: s.end, free: free, t: ms(s.start) });
        if (free) day.free++;
      });
    }
    add(slots, true);
    add(taken, false);
    days.forEach(function (day) {
      day.blocks.sort(function (a, b) { return a.t - b.t; });
      // A free and a taken block at the same start: keep the free one.
      day.blocks = day.blocks.filter(function (b, i, arr) {
        return !(i > 0 && arr[i - 1].t === b.t) || b.free;
      });
    });
    return days;
  }

  // Start between 8 h and 21 h 30 on the student's clock (viewTz).
  var DAY_FIRST = 8 * 60, DAY_LAST = 21 * 60 + 30;
  function inStudentHours(start, viewTz) {
    var w = wall(ms(start), viewTz), m = w.hh * 60 + w.mm;
    return m >= DAY_FIRST && m <= DAY_LAST;
  }

  // "Les plus proches": first slot of each day (viewTz) that starts between
  // 8 h and 21 h 30 for the student, the `n` earliest days. Fewer than `n`?
  // Completed with the first slot of other days, flagged late: true
  // (« tard chez toi »), after the others.
  function nearest(slots, viewTz, n) {
    n = n || 4;
    var good = [], goodDays = {}, late = [], lateDays = {};
    slots.slice().sort(function (a, b) { return ms(a.start) - ms(b.start); }).forEach(function (s) {
      var key = wall(ms(s.start), viewTz).key;
      if (inStudentHours(s.start, viewTz)) {
        if (!goodDays[key]) { goodDays[key] = true; good.push(s); }
      } else if (!lateDays[key]) {
        lateDays[key] = true; late.push({ s: s, key: key });
      }
    });
    var out = good.slice(0, n);
    late.forEach(function (l) {
      if (out.length >= n || goodDays[l.key]) return;
      var copy = {};
      for (var k in l.s) copy[k] = l.s[k];
      copy.late = true;
      out.push(copy);
    });
    return out;
  }

  // "Ton créneau habituel": same weekday and same time IN MONTRÉAL as the
  // reference lesson, first free date. null if none / no history.
  function habitualSlot(reference, slots) {
    if (!reference) return null;
    var ref = wall(ms(reference), MTL);
    var best = null;
    slots.forEach(function (s) {
      var w = wall(ms(s.start), MTL);
      if (w.wd === ref.wd && w.hm === ref.hm && ms(s.start) > ms(reference)) {
        if (!best || ms(s.start) < ms(best.start)) best = s;
      }
    });
    return best;
  }

  // Time-change warning: same Montréal time as the previous lesson but a
  // different local time for the student (zones change on different dates).
  function dstNotice(start, reference, viewTz) {
    if (!reference || !viewTz || viewTz === MTL) return '';
    var refMtl = wall(ms(reference), MTL), newMtl = wall(ms(start), MTL);
    if (refMtl.hm !== newMtl.hm) return '';
    var refLoc = wall(ms(reference), viewTz), newLoc = wall(ms(start), viewTz);
    if (refLoc.hm === newLoc.hm) return '';
    var h = newLoc.mm ? fmtTime(start, viewTz) : newLoc.hh + ' h';
    return 'Attention : ' + h + ' chez toi cette semaine (changement d’heure)';
  }

  // Montréal "YYYY-MM-DD" + "HH:MM" → epoch ms (null if invalid).
  function montrealToMs(date, hm) {
    var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''), tm = /^(\d{2}):(\d{2})$/.exec(hm || '');
    if (!dm || !tm) return null;
    var want = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]);
    var guess = want + 5 * 3600000;
    for (var i = 0; i < 3; i++) {
      var w = wall(guess, MTL);
      guess += want - Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm);
    }
    return guess;
  }

  // Short label of a zone: "Montréal", "Paris", "New York".
  function zoneLabel(tz) {
    if (!tz || tz === MTL || tz === 'America/Montreal') return 'Montréal';
    return String(tz).split('/').pop().replace(/_/g, ' ');
  }

  // "Prochain cours" card on the home page.
  // Only a lesson booked through the native booking (event_id → booked)
  // is shown as an appointment (date + « Changer »). A planned lesson
  // without booking reads "Cours K de la session N · à réserver".
  // next: MHCours.nextCours(...) or null; status: /api/booking/status or null.
  // state: 'booked' | 'to_book' | 'none'. `when` null = caller formats the
  // Montréal date itself (same clock as the student).
  function nextCardModel(next, status, viewTz) {
    if (next && next.booked) {
      var t = montrealToMs(next.date, next.heure);
      var differs = t !== null && differsFromMontreal(t, viewTz);
      return {
        state: 'booked', kicker: 'Prochain cours · Session ' + next.session,
        when: differs ? fmtDayLong(t, viewTz) + ' · ' + fmtTime(t, viewTz) : null,
        note: differs ? montrealNote(t, viewTz) : '', sub: '', button: 'Changer'
      };
    }
    if (next) {
      return {
        state: 'to_book', kicker: 'Prochain cours',
        // non-breaking spaces: "session 2 · à réserver" stays on one line
        when: 'Cours ' + next.cours + ' de la session\u00a0' + next.session + '\u00a0·\u00a0à\u00a0réserver',
        note: '', sub: '', button: 'Réserver'
      };
    }
    if (status && status.booked && status.booked_start) {
      return {
        state: 'booked', kicker: 'Prochain cours',
        when: fmtDayLong(status.booked_start, viewTz) + ' · ' + fmtTime(status.booked_start, viewTz),
        note: montrealNote(status.booked_start, viewTz), sub: '', button: 'Changer'
      };
    }
    return { state: 'none', kicker: 'Prochain cours', when: 'Aucun cours prévu', note: '', sub: 'Choisis ton prochain créneau.', button: 'Réserver' };
  }

  // Server error code → French message for the student.
  var ERRORS = {
    slot_taken: 'Ce créneau vient d’être pris. Choisis-en un autre.',
    too_soon: 'Ce créneau est dans moins de 24 h : choisis-en un plus tard.',
    too_late_to_change: 'Ton cours est dans moins de 24 h : il ne peut plus être déplacé ici. Écris-moi sur Telegram.',
    before_previous_cours: 'Ce créneau tombe avant ton cours précédent.',
    would_overlap_next_session: 'Ce créneau déborderait sur ta session suivante. Écris-moi sur Telegram.',
    cours_passed: 'Ce cours est déjà passé.',
    too_many_requests: 'Trop de tentatives : réessaie dans une heure.',
    booking_not_configured: 'La réservation n’est pas encore ouverte.',
    calendar_unavailable: 'L’agenda ne répond pas. Réessaie dans un instant.'
  };
  function errorMessage(code) { return ERRORS[code] || 'La réservation n’a pas abouti. Réessaie.'; }

  root.MHBooking = {
    MTL: MTL, browserTz: browserTz, validTz: validTz, wall: wall,
    fmtTime: fmtTime, fmtDayLong: fmtDayLong, fmtRange: fmtRange, monthTitle: monthTitle,
    differsFromMontreal: differsFromMontreal, montrealNote: montrealNote,
    buildDays: buildDays, nearest: nearest, inStudentHours: inStudentHours, habitualSlot: habitualSlot, dstNotice: dstNotice,
    errorMessage: errorMessage, montrealToMs: montrealToMs, zoneLabel: zoneLabel, nextCardModel: nextCardModel
  };
})(typeof window !== 'undefined' ? window : globalThis);
