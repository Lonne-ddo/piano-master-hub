/* ─── Admin, page élève, section Sessions : logique pure ───
 * Statut d'un cours, résumé de session, bandeau « Prochain cours »,
 * heure chez l'élève (champ « fuseau » de la fiche).
 * Dates des cours : 'YYYY-MM-DD' + 'HH:MM', heure de Montréal.
 * Needs: MHBooking (booking-core.js).
 */
(function (root) {
  'use strict';

  var B = root.MHBooking;
  var DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  var MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  var STATES = {
    done: 'Fait',
    booked: 'Réservé',
    to_book: 'À réserver',
    past: 'Passé sans fiche'
  };

  function isoParts(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  }
  function isoOf(dt) {
    return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
  }

  // « jeu. 17 déc. » (+ année si demandé)
  function fmtDate(iso, withYear) {
    var p = isoParts(iso);
    if (!p) return 'À planifier';
    var dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
    return DAYS[dt.getUTCDay()] + ' ' + p.d + ' ' + MONTHS[p.m - 1] + (withYear ? ' ' + p.y : '');
  }

  // Lundi de la semaine du cours (ISO)
  function weekStart(iso) {
    var p = isoParts(iso);
    if (!p) return null;
    var dt = new Date(Date.UTC(p.y, p.m - 1, p.d));
    dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
    return isoOf(dt);
  }

  // « 19 h » / « 19 h 30 »
  function fmtHour(hh, mm) {
    return String(hh).padStart(2, '0') + ' h' + (mm ? ' ' + String(mm).padStart(2, '0') : '');
  }
  function fmtHeure(heure) {
    var m = /^(\d{2}):(\d{2})$/.exec(heure || '');
    return m ? fmtHour(+m[1], +m[2]) : '';
  }

  // Statut d'un cours : fiche publiée > passé > réservé > à réserver
  function coursState(c, published, today) {
    if (published) return 'done';
    if (c.date && c.date < today) return 'past';
    if (c.booked_by || c.booked) return 'booked';
    return 'to_book';
  }

  // Date affichée : heure seulement pour un cours réservé ;
  // « semaine du lun. 14 déc. » pour un cours à réserver.
  function dateLabel(c, state) {
    if (!c.date) return 'À planifier';
    if (state === 'to_book') return 'semaine du ' + fmtDate(weekStart(c.date), false);
    var h = (state === 'booked' || c.booked_by || c.booked) ? fmtHeure(c.heure) : '';
    return fmtDate(c.date, false) + (h ? ' · ' + h : '');
  }

  function firstName(nom) {
    return String(nom || '').trim().split(/\s+/)[0] || 'l’élève';
  }

  // « · 01 h chez Japhet » (jour ajouté s'il change) ; '' sans fuseau
  // ou quand l'heure chez l'élève est la même qu'à Montréal.
  function studentTime(date, heure, tz, nom) {
    if (!tz || !B.validTz(tz)) return '';
    var t = B.montrealToMs(date, heure);
    if (t === null) return '';
    var a = B.wall(t, tz), b = B.wall(t, B.MTL);
    if (a.key === b.key && a.hh === b.hh && a.mm === b.mm) return '';
    var day = a.key !== b.key ? DAYS[new Date(Date.UTC(a.y, a.m - 1, a.d)).getUTCDay()] + ' ' : '';
    return '· ' + day + fmtHour(a.hh, a.mm) + ' chez ' + firstName(nom);
  }

  // « Session 2 · 3/8 faits · 2/8 réservés · fin prévue jeu. 4 févr. 2027 · décalée de 1 sem. »
  function sessionSummary(sess, isPublished, today) {
    var done = 0, booked = 0;
    sess.cours.forEach(function (c) {
      var s = coursState(c, isPublished(c.n), today);
      if (s === 'done') done++;
      if (s === 'booked') booked++;
    });
    var total = sess.cours.length;
    var last = sess.cours[total - 1] || {};
    var end = last.date ? fmtDate(last.date, true) : 'à planifier';
    var weeks = 0;
    if (last.date && last.initial_date) {
      var a = isoParts(last.initial_date), b = isoParts(last.date);
      weeks = Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 604800000);
    }
    return 'Session ' + sess.n + ' · ' + done + '/' + total + ' faits · ' + booked + '/' + total +
      ' réservés · fin prévue ' + end + (weeks > 0 ? ' · décalée de ' + weeks + ' sem.' : '');
  }

  // Bandeau « Prochain cours » : 1er cours non fait daté d'aujourd'hui ou après.
  // isPublished(sessionN, coursN) → bool
  function nextBanner(sessions, isPublished, today, tz, nom) {
    for (var i = 0; i < (sessions || []).length; i++) {
      var sess = sessions[i];
      for (var k = 0; k < sess.cours.length; k++) {
        var c = sess.cours[k];
        if (!c.date || c.date < today || isPublished(sess.n, c.n)) continue;
        var booked = coursState(c, false, today) === 'booked';
        return {
          state: booked ? 'booked' : 'to_book',
          label: booked ? 'Réservé' : 'À réserver',
          what: 'Cours ' + c.n + ' · session ' + sess.n,
          when: booked
            ? fmtDate(c.date, false) + (c.heure ? ' · ' + fmtHeure(c.heure) + ' à Montréal' : '')
            : 'semaine du ' + fmtDate(weekStart(c.date), false),
          student: booked && c.heure ? studentTime(c.date, c.heure, tz, nom) : '',
          link: booked && c.event_link && /^https:\/\//.test(c.event_link) ? c.event_link : null,
          session: sess.n, cours: c.n
        };
      }
    }
    return null;
  }

  root.MHAdminSessions = {
    STATES: STATES, fmtDate: fmtDate, weekStart: weekStart, fmtHeure: fmtHeure,
    coursState: coursState, dateLabel: dateLabel, studentTime: studentTime,
    sessionSummary: sessionSummary, nextBanner: nextBanner, firstName: firstName
  };
})(typeof window !== 'undefined' ? window : globalThis);
