// ─── Cours élève : helpers partagés (accueil index.html + cours.js) ──
// Expose window.MHCours. Données : GET /api/eleves/:slug/seances
//   { sessions: [{ n, cours: [{ n, date, heure }] }], seances: [{ id, n, date,
//     titre, resume, devoirs, livrable, session, cours, notions: [{ id, name, fiche }] }] }
// Les devoirs cochés restent dans le navigateur (localStorage) : aucune
// écriture vers l'API côté élève.
(function (global) {
    'use strict';

    var MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
    var MONTHS_LONG = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
    var DAYS_SHORT = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function parseIso(iso) {
        var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    }

    function todayIso() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    // « 8 mars » / « 7 avr. »
    function fmtShort(iso) {
        var d = parseIso(iso);
        return d ? d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()] : '';
    }
    // « 22 avril »
    function fmtLong(iso) {
        var d = parseIso(iso);
        return d ? d.getDate() + ' ' + MONTHS_LONG[d.getMonth()] : '';
    }
    // « 15 décembre »
    function fmtDayMonth(iso) { return fmtLong(iso); }
    // « 8/3 »
    function fmtDot(iso) {
        var d = parseIso(iso);
        return d ? d.getDate() + '/' + (d.getMonth() + 1) : '—';
    }
    // « Mar. 15 déc. · 19 h 00 »
    function fmtNext(iso, heure) {
        var d = parseIso(iso);
        if (!d) return '';
        var s = DAYS_SHORT[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS_SHORT[d.getMonth()];
        if (heure) s += ' · ' + heure.replace(':', ' h ');
        return s;
    }

    // Date + heure d'un cours en ms (sans heure : fin de journée)
    function coursTime(c) {
        var d = parseIso(c && c.date);
        if (!d) return null;
        var m = String(c.heure || '').match(/^(\d{2}):(\d{2})$/);
        if (m) d.setHours(+m[1], +m[2], 0, 0);
        else d.setHours(23, 59, 0, 0);
        return d.getTime();
    }

    // ── Recherche : sans accents, sans casse, apostrophes droites/courbes ──
    function foldChar(c) {
        return c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’‘`´]/g, "'");
    }
    function fold(s) {
        return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
            .toLowerCase().replace(/[’‘`´]/g, "'");
    }
    // Texte plié + correspondance index plié → index d'origine
    function foldWithMap(s) {
        var text = '', map = [];
        s = String(s == null ? '' : s);
        for (var i = 0; i < s.length; i++) {
            var f = foldChar(s[i]);
            for (var k = 0; k < f.length; k++) { text += f[k]; map.push(i); }
        }
        return { text: text, map: map };
    }
    // Plages [début, fin[ (indices d'origine) où apparaît la requête
    function matchRanges(s, q) {
        var fq = fold(q).trim();
        if (!fq) return [];
        var fm = foldWithMap(s);
        var out = [], from = 0, idx;
        while ((idx = fm.text.indexOf(fq, from)) !== -1) {
            out.push([fm.map[idx], fm.map[idx + fq.length - 1] + 1]);
            from = idx + fq.length;
        }
        return out;
    }
    // HTML échappé avec <mark> autour des occurrences
    function highlight(s, q) {
        s = String(s == null ? '' : s);
        var ranges = matchRanges(s, q);
        if (!ranges.length) return escapeHtml(s);
        var html = '', pos = 0;
        ranges.forEach(function (r) {
            html += escapeHtml(s.slice(pos, r[0])) + '<mark>' + escapeHtml(s.slice(r[0], r[1])) + '</mark>';
            pos = r[1];
        });
        return html + escapeHtml(s.slice(pos));
    }
    // Extrait court autour de la 1re occurrence, surligné
    function excerpt(s, q, radius) {
        s = String(s == null ? '' : s);
        radius = radius || 34;
        var r = matchRanges(s, q)[0];
        if (!r) return '';
        var start = Math.max(0, r[0] - radius);
        var end = Math.min(s.length, r[1] + radius);
        if (start > 0) { var sp = s.indexOf(' ', start); if (sp !== -1 && sp < r[0]) start = sp + 1; }
        if (end < s.length) { var sp2 = s.lastIndexOf(' ', end); if (sp2 > r[1]) end = sp2; }
        return (start > 0 ? '…' : '') + highlight(s.slice(start, end), q) + (end < s.length ? '…' : '');
    }

    // ── Cours / sessions ──────────────────────────────────────────
    function coursNumber(s) {
        return s && s.session ? s.cours : (s && s.n);
    }
    function coursLabel(s) {
        var k = coursNumber(s);
        return k ? 'Cours ' + k : 'Cours';
    }

    function seanceFor(seances, sessionN, coursN) {
        for (var i = 0; i < seances.length; i++) {
            if (seances[i].session === sessionN && seances[i].cours === coursN) return seances[i];
        }
        return null;
    }

    // Prochain cours non passé (date + heure), toutes sessions confondues
    function nextCours(sessions, now) {
        now = now || Date.now();
        for (var i = 0; i < (sessions || []).length; i++) {
            var sess = sessions[i];
            for (var k = 0; k < sess.cours.length; k++) {
                var t = coursTime(sess.cours[k]);
                if (t !== null && t > now) return { session: sess.n, cours: sess.cours[k].n, date: sess.cours[k].date, heure: sess.cours[k].heure, booked: sess.cours[k].booked === true };
            }
        }
        return null;
    }

    // Session affichée : la dernière commencée, sinon la 1re
    function displaySession(sessions, today) {
        today = today || todayIso();
        var current = null;
        (sessions || []).forEach(function (s) {
            var first = s.cours[0] && s.cours[0].date;
            if (first && first <= today) current = s;
        });
        return current || (sessions && sessions.length ? sessions[0] : null);
    }

    function sessionState(sess, today) {
        today = today || todayIso();
        var dates = sess.cours.map(function (c) { return c.date; }).filter(Boolean);
        if (!dates.length || dates[0] > today) return 'à venir';
        var last = sess.cours[sess.cours.length - 1].date;
        if (last && last < today) return 'terminée';
        return 'en cours';
    }

    // ── Devoirs cochés (localStorage, jamais envoyés) ──────────────
    function doneKey(slug, id) { return 'mh-devoirs:' + slug + ':' + id; }
    function readDone(slug, id) {
        try {
            var arr = JSON.parse(localStorage.getItem(doneKey(slug, id)) || '[]');
            return Array.isArray(arr) ? arr.filter(function (n) { return typeof n === 'number'; }) : [];
        } catch (e) { return []; }
    }
    function writeDone(slug, id, arr) {
        try { localStorage.setItem(doneKey(slug, id), JSON.stringify(arr)); } catch (e) { /* stockage indisponible */ }
    }
    function toggleDone(slug, id, index) {
        var done = readDone(slug, id);
        var at = done.indexOf(index);
        if (at === -1) done.push(index); else done.splice(at, 1);
        done.sort(function (a, b) { return a - b; });
        writeDone(slug, id, done);
        return done.indexOf(index) !== -1;
    }

    // « Les bugs rencontrés » → « les bugs rencontrés » (sauf sigle)
    function lowerFirst(s) {
        s = String(s || '');
        if (s.length > 1 && s[1] === s[1].toUpperCase() && s[1] !== s[1].toLowerCase()) return s;
        return s.charAt(0).toLowerCase() + s.slice(1);
    }

    // URLs
    function coursUrl(slug, id) { return '/cours?eleve=' + encodeURIComponent(slug) + '&id=' + encodeURIComponent(id); }
    function ficheUrl(slug, id) { return '/notions?eleve=' + encodeURIComponent(slug) + '&fiche=' + encodeURIComponent(id); }

    // Séances triées par date croissante (navigation précédent / suivant)
    function chronological(seances) {
        return (seances || []).slice().sort(function (a, b) {
            if (a.date !== b.date) return a.date < b.date ? -1 : 1;
            return (a.n || 0) - (b.n || 0);
        });
    }

    global.MHCours = {
        escapeHtml: escapeHtml, parseIso: parseIso, todayIso: todayIso,
        fmtShort: fmtShort, fmtLong: fmtLong, fmtDayMonth: fmtDayMonth, fmtDot: fmtDot, fmtNext: fmtNext,
        fold: fold, highlight: highlight, excerpt: excerpt, matchRanges: matchRanges,
        coursNumber: coursNumber, coursLabel: coursLabel, seanceFor: seanceFor,
        nextCours: nextCours, displaySession: displaySession, sessionState: sessionState,
        readDone: readDone, toggleDone: toggleDone, lowerFirst: lowerFirst,
        coursUrl: coursUrl, ficheUrl: ficheUrl, chronological: chronological
    };
})(window);
